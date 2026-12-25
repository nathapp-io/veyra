/**
 * Editorial backup and restore in the memory store. The shared cases are the
 * same ones the PostgreSQL suite runs; each one opens fresh memory stores for
 * its source and target sides, so the two never share state.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { sharedBackupCases } from "./backup-store-cases.mjs";
import { openStorage } from "./storage-context.mjs";

const memoryOpener = (t) => () => openStorage(null, { defer: (fn) => t.after(fn) });

for (const [acceptance, name, scenario] of sharedBackupCases) {
  test(`${acceptance} ${name} in the memory store`, async (t) => {
    await scenario(memoryOpener(t));
  });
}

/**
 * More topics than the runtime accepts as one call's arguments, so a restore
 * that published by spreading the topic list would throw there. The archive
 * is generated lazily, one valid topic record at a time.
 */
const MANY_TOPICS = 150000;

function manyTopicIds() {
  return (index) => `00000000-0000-4000-8000-${index.toString(16).padStart(12, "0")}`;
}

test("a restore of many topics publishes every topic into list and lookups", async (t) => {
  const store = await openStorage(null, { defer: (fn) => t.after(fn) });
  const idOf = manyTopicIds();
  async function* topics() {
    for (let index = 0; index < MANY_TOPICS; index += 1) {
      yield {
        type: "topic",
        row: {
          id: idOf(index),
          title: `Topic ${index}`,
          format: "Post",
          style: null,
          archived: false,
        },
      };
    }
  }
  const counts = await store.restoreBackup(topics());
  assert.equal(counts.topic, MANY_TOPICS);

  const listed = await store.list();
  assert.equal(listed.length, MANY_TOPICS);
  // Insertion order is kept: the newest topic heads the list, the oldest ends it.
  assert.equal(listed[0].id, idOf(MANY_TOPICS - 1));
  assert.equal(listed[0].title, `Topic ${MANY_TOPICS - 1}`);
  assert.equal(listed[listed.length - 1].id, idOf(0));
  // Lookups still find a topic from each end of the restored insertion order.
  assert.deepEqual(await store.research(idOf(0)), { sources: [], claims: [] });
  assert.deepEqual(await store.research(idOf(MANY_TOPICS - 1)), {
    sources: [],
    claims: [],
  });
});
