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
  await checkMigrationCleanup(t, false);
});

databaseCase("failed migration drops the schema even after losing the admin session", async (t) => {
  await checkMigrationCleanup(t, true);
});

async function checkMigrationCleanup(t, disconnect) {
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
    if (disconnect) {
      await admin.end();
    }
    throw failure;
  }

  await assert.rejects(
    createTopicFixture({ migrate: failMigration }),
    (error) => error === failure,
  );
  await t.waitFor(async () => {
    assert.deepEqual(await resources(), { schema_exists: false, connected: false });
  });
}

function mockFixtureSessions(t, drop) {
  t.mock.property(process, "env", {
    ...process.env,
    VEYRA_TEST_DATABASE_URL: "postgres://localhost/disposable",
  });
  t.mock.method(pg.Client.prototype, "connect", async () => {});
  t.mock.method(pg.Client.prototype, "query", async function (sql) {
    if (sql.startsWith("DROP SCHEMA")) {
      return drop(this);
    }
    return { rows: [{ tables: 0 }] };
  });
  return t.mock.method(pg.Client.prototype, "end", async () => {});
}

test("an idle pg error during migration triggers cleanup on a new session", async (t) => {
  const setup = new Error("migration failed");
  let original;
  let droppedBy;
  const end = mockFixtureSessions(t, (client) => { droppedBy = client; });
  async function migrate(admin) {
    original = admin;
    admin.emit("error", new Error("connection terminated"));
    throw setup;
  }
  await assert.rejects(createTopicFixture({ migrate }), (error) => error === setup);
  assert.ok(droppedBy);
  assert.notEqual(droppedBy, original);
  assert.equal(end.mock.callCount(), 2);
});

test("fixture reports both setup and cleanup errors if a fresh session also fails", async (t) => {
  const setup = new Error("migration failed");
  const cleanup = new Error("cannot drop schema");
  const attempts = [];
  const end = mockFixtureSessions(t, (client) => {
    attempts.push(client);
    throw cleanup;
  });
  async function migrate() {
    throw setup;
  }
  await assert.rejects(createTopicFixture({ migrate }), (error) => {
    assert.ok(error instanceof AggregateError);
    assert.deepEqual(error.errors, [setup, cleanup]);
    return true;
  });
  assert.equal(attempts.length, 2);
  assert.notEqual(attempts[0], attempts[1]);
  assert.equal(end.mock.callCount(), 2);
});

test("a lost CREATE SCHEMA acknowledgement still cleans up the schema", async (t) => {
  const dropped = [];
  t.mock.property(process, "env", {
    ...process.env,
    VEYRA_TEST_DATABASE_URL: "postgres://localhost/disposable",
  });
  t.mock.method(pg.Client.prototype, "connect", async () => {});
  t.mock.method(pg.Client.prototype, "end", async () => {});
  t.mock.method(pg.Client.prototype, "query", async function (sql) {
    if (sql.startsWith("CREATE SCHEMA")) {
      const lost = new Error("Connection terminated unexpectedly");
      lost.code = "ECONNRESET";
      throw lost;
    }
    if (sql.startsWith("DROP SCHEMA")) {
      dropped.push(sql);
      return { rowCount: 0, rows: [] };
    }
    return { rows: [{ tables: 0 }] };
  });
  await assert.rejects(
    createTopicFixture({ schema: "veyra_lost_ack" }),
    /Connection terminated unexpectedly/,
  );
  assert.deepEqual(dropped, [
    'DROP SCHEMA IF EXISTS "veyra_lost_ack" CASCADE',
  ]);
});

test("a server-rejected CREATE SCHEMA never touches an existing schema", async (t) => {
  const dropped = [];
  t.mock.property(process, "env", {
    ...process.env,
    VEYRA_TEST_DATABASE_URL: "postgres://localhost/disposable",
  });
  t.mock.method(pg.Client.prototype, "connect", async () => {});
  t.mock.method(pg.Client.prototype, "end", async () => {});
  t.mock.method(pg.Client.prototype, "query", async function (sql) {
    if (sql.startsWith("CREATE SCHEMA")) {
      const denied = new Error("permission denied for database disposable");
      denied.code = "42501";
      throw denied;
    }
    if (sql.startsWith("DROP SCHEMA")) {
      dropped.push(sql);
      return { rowCount: 0, rows: [] };
    }
    return { rows: [{ tables: 0 }] };
  });
  await assert.rejects(
    createTopicFixture({ schema: "veyra_existing" }),
    /permission denied/,
  );
  assert.deepEqual(dropped, []);
});
