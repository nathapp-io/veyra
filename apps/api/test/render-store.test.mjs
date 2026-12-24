/**
 * Render job admission and lookup in the memory store. The shared cases are the
 * same ones the PostgreSQL suite runs, plus the deterministic call-order cases
 * only a store with synchronous critical sections can assert.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { createClock, renderSeed, sharedRenderCases } from "./render-store-cases.mjs";
import { openStorage } from "./storage-context.mjs";

const memoryStore = async (t) => {
  const clock = createClock();
  const store = await openStorage(null, { defer: (fn) => t.after(fn) }, { now: clock.now });
  return { store, clock };
};

for (const [acceptance, name, scenario] of sharedRenderCases) {
  test(`${acceptance} ${name} in the memory store`, async (t) => {
    const { store, clock } = await memoryStore(t);
    await scenario(store, clock);
  });
}

test("AC-8 a queue request before the slot write conflicts and stores nothing", async (t) => {
  const { store } = await memoryStore(t);
  const seed = await renderSeed(store);
  const next = { ...seed.slots, Hook: seed.other.id };
  const queued = store.queueRender(seed.subject.id, seed.revisionId, next);
  const written = store.setMedia(seed.subject.id, seed.revisionId, {
    slot: "Hook",
    assetId: seed.other.id,
  });
  assert.deepEqual(await queued, { conflict: true });
  assert.equal((await written).slots.Hook, seed.other.id);
  assert.deepEqual(await store.readRender(seed.subject.id, seed.revisionId), { job: null });
});

test("AC-8 a slot write before the queue request freezes the new selection", async (t) => {
  const { store } = await memoryStore(t);
  const seed = await renderSeed(store);
  const next = { ...seed.slots, Hook: seed.other.id };
  const written = store.setMedia(seed.subject.id, seed.revisionId, {
    slot: "Hook",
    assetId: seed.other.id,
  });
  const queued = store.queueRender(seed.subject.id, seed.revisionId, next);
  assert.equal((await written).slots.Hook, seed.other.id);
  const job = await queued;
  assert.deepEqual(job.slots, next);
  assert.deepEqual(await store.readRender(seed.subject.id, seed.revisionId), { job });
});

test("a new memory store forgets admitted jobs", async (t) => {
  const first = (await memoryStore(t)).store;
  const seed = await renderSeed(first);
  assert.ok((await first.queueRender(seed.subject.id, seed.revisionId, seed.slots)).id);
  const second = (await memoryStore(t)).store;
  assert.equal(await second.readRender(seed.subject.id, seed.revisionId), null);
});
