import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { example, sharedMediaCases, sharedSlotCases, videoSeed } from "./media-store-cases.mjs";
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

test("US-003 AC-12 memory concurrent Hook replacements publish in call order", async (t) => {
  const store = await memoryStore(t);
  const { subject, asset, revisionId } = await videoSeed(store);
  const b = await store.importMedia(subject.id, example());
  for (let round = 0; round < 8; round++) {
    const ids = round % 2 ? [asset.id, b.id] : [b.id, asset.id];
    const results = await Promise.all(ids.map((assetId) => store.setMedia(subject.id, revisionId, { slot: "Hook", assetId })));
    assert.ok(results.every((r) => r.revisionId === revisionId));
    assert.equal((await store.readMedia(subject.id, revisionId)).slots.Hook, ids[1]);
  }
});

test("US-003 readMedia stays consistent with a concurrent import and assignment", async (t) => {
  const store = await memoryStore(t);
  const { subject, revisionId } = await videoSeed(store);
  const realList = store.listMedia.bind(store);
  let reached, release;
  const atList = new Promise((r) => (reached = r));
  const gate = new Promise((r) => (release = r));
  let first = true;
  store.listMedia = async (id) => {
    const snapshot = await realList(id);
    if (first) {
      first = false;
      reached();
      await gate;
    }
    return snapshot;
  };
  const reading = store.readMedia(subject.id, revisionId);
  await atList;
  const added = await store.importMedia(subject.id, example());
  await store.setMedia(subject.id, revisionId, { slot: "Hook", assetId: added.id });
  release();
  const view = await reading;
  for (const id of Object.values(view.slots)) {
    if (id !== null) assert.ok(view.assets.some((a) => a.id === id));
  }
});
