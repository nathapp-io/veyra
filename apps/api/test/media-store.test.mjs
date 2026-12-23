import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { example, sharedMediaCases, sharedSlotCases } from "./media-store-cases.mjs";
import { openStorage } from "./storage-context.mjs";

const memoryStore = (t) => openStorage(null, { defer: (fn) => t.after(fn) });

for (const [acceptance, name, scenario] of sharedMediaCases) {
  test(`${acceptance} ${name} in the memory store`, async (t) => {
    await scenario(await memoryStore(t));
  });
}

for (const [acceptance, name, scenario] of sharedSlotCases) {
  test(`US-003 ${acceptance} ${name} in the memory store`, async (t) => {
    await scenario(await memoryStore(t));
  });
}

test("AC-9 a new demo store lists an empty library for a recreated topic", async (t) => {
  const first = await memoryStore(t);
  const subject = { id: randomUUID(), title: "Recreated", format: "Video", style: "Simple" };
  await first.insert(subject);
  await first.importMedia(subject.id, example());
  assert.equal((await first.listMedia(subject.id)).length, 1);

  const second = await memoryStore(t);
  assert.equal(await second.listMedia(subject.id), null);
  await second.insert(subject);
  assert.deepEqual(await second.listMedia(subject.id), []);
});
