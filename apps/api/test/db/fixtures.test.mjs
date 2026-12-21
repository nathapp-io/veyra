import assert from "node:assert/strict";
import test from "node:test";
import { PostgresTopicStore } from "../../dist/modules/topics/postgres-topic-store.js";
import { createTopicFixture, databaseSkipReason } from "./fixtures.mjs";

// Cases need the disposable database: a database-free runner reports them as
// skipped, while `bun run test:db` refuses to start without the URL.
const databaseCase = (name, fn) =>
  test(name, { skip: databaseSkipReason() }, fn);

databaseCase("AC-12 independent fixtures use distinct empty schemas", async (t) => {
  const first = await createTopicFixture();
  const second = await createTopicFixture();
  const stores = [];
  t.after(async () => {
    for (const store of stores) {
      await store.onModuleDestroy();
    }
    await second.close();
    await first.close();
  });

  assert.notEqual(first.schema, second.schema);
  assert.equal(first.tableCountBeforeMigration, 0);
  assert.equal(second.tableCountBeforeMigration, 0);

  const store = new PostgresTopicStore(first.url);
  stores.push(store);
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
