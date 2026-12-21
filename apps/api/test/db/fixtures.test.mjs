import assert from "node:assert/strict";
import test from "node:test";
import pg from "pg";
import { PostgresTopicStore } from "../../dist/modules/topics/postgres-topic-store.js";
import {
  createTopicFixture,
  databaseSkipReason,
  requireTestDatabaseUrl,
} from "./fixtures.mjs";

// Cases need the disposable database: a database-free runner reports them as
// skipped, while `bun run test:db` refuses to start without the URL.
const databaseCase = (name, fn) =>
  test(name, { skip: databaseSkipReason() }, fn);

databaseCase("AC-12 independent fixtures use distinct empty schemas", async () => {
  await using cleanup = new AsyncDisposableStack();
  const first = await createTopicFixture();
  cleanup.defer(() => first.close());
  const second = await createTopicFixture();
  cleanup.defer(() => second.close());

  assert.notEqual(first.schema, second.schema);
  assert.equal(first.tableCountBeforeMigration, 0);
  assert.equal(second.tableCountBeforeMigration, 0);

  const store = new PostgresTopicStore(first.url);
  cleanup.defer(() => store.onModuleDestroy());
  await store.insert({
    id: "7f3d3a5c-1f4e-4a6e-9d3d-6b6f9f4c1a08",
    title: "Only in the first schema",
    format: "Post",
  });

  assert.deepEqual(await store.list(), [
    {
      id: "7f3d3a5c-1f4e-4a6e-9d3d-6b6f9f4c1a08",
      title: "Only in the first schema",
      format: "Post",
    },
  ]);
  const { rows } = await second.query(
    'SELECT count(*)::int AS topics FROM "topics"',
  );
  assert.deepEqual(rows, [{ topics: 0 }]);
});

databaseCase("failed migration drops the new schema and closes its admin session", async (t) => {
  await using cleanup = new AsyncDisposableStack();
  const observer = new pg.Client({ connectionString: requireTestDatabaseUrl() });
  await observer.connect();
  cleanup.defer(() => observer.end());

  const failure = new Error("synthetic migration failure");
  let schema;
  let pid;
  async function resources() {
    const { rows } = await observer.query(
      `SELECT EXISTS (SELECT FROM pg_namespace WHERE nspname = $1) AS schema_exists,
              EXISTS (SELECT FROM pg_stat_activity WHERE pid = $2) AS connected`,
      [schema, pid],
    );
    return rows[0];
  }

  async function failMigration(admin, name) {
    schema = name;
    pid = admin.processID;
    // Even a regression in fixture cleanup must not leak test resources.
    cleanup.defer(() => observer.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`));
    cleanup.defer(() => admin.end());
    assert.deepEqual(await resources(), { schema_exists: true, connected: true });
    throw failure;
  }

  await assert.rejects(
    createTopicFixture({ migrate: failMigration }),
    (error) => error === failure,
  );
  await t.waitFor(async () => {
    assert.deepEqual(await resources(), { schema_exists: false, connected: false });
  });
});
