import test from "node:test";
import assert from "node:assert/strict";
import { TopicConflictError } from "../dist/modules/topics/topic-store.js";
import { sharedFreezeCases, freezeFixture, freezeFresh } from "./freeze-cases.mjs";
import { openStorage } from "./storage-context.mjs";

const memoryStore = t => openStorage(null, { defer: fn => t.after(fn) });
for (const [ac, name, scenario] of sharedFreezeCases) {
  test(`${ac} ${name} in memory`, async t => scenario(await memoryStore(t)));
}

test("AC-4 inserting an existing topic id is rejected and leaves its research and frozen history intact", async t => {
  const store = await memoryStore(t);
  const { topic } = await freezeFixture(store);
  const frozen = await freezeFresh(store, topic.id);
  const research = await store.research(topic.id);
  const active = await store.list();
  assert.equal(frozen.history.length, 1, "the fixture froze one snapshot");

  await assert.rejects(
    () => store.insert({ ...topic, title: "Duplicate", format: "Video", style: "Color" }),
    error => {
      assert.ok(error instanceof TopicConflictError, error?.message);
      assert.equal(error.topicId, topic.id);
      return true;
    },
  );

  // Neither collection nor lookup record was disturbed by the rejected insert.
  assert.deepEqual(await store.list(), active);
  assert.deepEqual(await store.list(true), []);
  assert.deepEqual(await store.research(topic.id), research);
  assert.deepEqual(await store.readBrief(topic.id), frozen);
  assert.deepEqual(await store.patchTopic(topic.id, { title: "Renamed" }), { ...topic, title: "Renamed" });
});

test("AC-11 returned nested evidence is detached and demo apps are isolated", async t => {
  const store = await memoryStore(t);
  const { topic } = await freezeFixture(store);
  const frozen = await freezeFresh(store, topic.id);
  const expected = structuredClone(frozen);
  frozen.verified[0].value = "Changed preview";
  frozen.history[0].snapshot.evidence[0].text = "Changed history";
  frozen.history[0].snapshot.evidence.push({ ...frozen.verified[0] });
  frozen.history[0].snapshot.direction = "Changed direction";
  assert.deepEqual(await store.readBrief(topic.id), expected);
  const read = await store.readBrief(topic.id);
  read.history[0].snapshot.evidence[0].value = "Changed read";
  assert.deepEqual(await store.readBrief(topic.id), expected);
  const separate = await memoryStore(t);
  assert.equal(await separate.readBrief(topic.id), null);
  await separate.insert(topic);
  assert.deepEqual((await separate.readBrief(topic.id)).history, []);
  assert.deepEqual(await store.readBrief(topic.id), expected);
});
