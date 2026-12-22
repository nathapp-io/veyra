import test from "node:test";
import assert from "node:assert/strict";
import { sharedFreezeCases, freezeFixture, freezeFresh } from "./freeze-cases.mjs";
import { openStorage } from "./storage-context.mjs";

const memoryStore = t => openStorage(null, { defer: fn => t.after(fn) });
for (const [ac, name, scenario] of sharedFreezeCases) {
  test(`${ac} ${name} in memory`, async t => scenario(await memoryStore(t)));
}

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
