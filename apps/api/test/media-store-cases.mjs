/**
 * Shared media import/list scenarios, run against whichever TOPIC_STORE the
 * memory suite or the PostgreSQL suite opened. Synthetic data only.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { saveHead } from "./decision-cases.mjs";
import { cleanBrief } from "./save-revision-cases.mjs";

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

export const example = () => ({
  name: "demo.png",
  mime: "image/png",
  base64: "iVBORw0KGgo=",
  approved: true,
  rights: "Original work",
});

const expected = (id) => ({ id, name: "demo.png", mime: "image/png", size: 8, rights: "Original work" });

async function topic(store, title = "Media topic") {
  const subject = { id: randomUUID(), title, format: "Video", style: "Simple" };
  await store.insert(subject);
  return subject;
}

export const sharedMediaCases = [
  ["AC-2", "importMedia resolves to the example asset with a generated UUID", async (store) => {
    const subject = await topic(store);
    const asset = await store.importMedia(subject.id, example());
    assert.match(asset.id, UUID);
    assert.deepEqual(asset, expected(asset.id));
    assert.deepEqual(Object.keys(asset).sort(), ["id", "mime", "name", "rights", "size"]);
  }],
  ["AC-4", "importMedia for a missing topic resolves to null", async (store) => {
    assert.equal(await store.importMedia(randomUUID(), example()), null);
  }],
  ["AC-5", "two concurrent identical imports produce distinct ids", async (store) => {
    const subject = await topic(store);
    const [a, b] = await Promise.all([
      store.importMedia(subject.id, example()),
      store.importMedia(subject.id, example()),
    ]);
    assert.notEqual(a.id, b.id);
    assert.deepEqual((await store.listMedia(subject.id)).map((x) => x.id).sort(), [a.id, b.id].sort());
  }],
  ["AC-6", "listMedia returns only the topic's metadata in insertion order, archived included", async (store) => {
    const subject = await topic(store);
    const other = await topic(store, "Other");
    const first = await store.importMedia(subject.id, example());
    await store.importMedia(other.id, example());
    const second = await store.importMedia(subject.id, { ...example(), name: "b.png", rights: "Licensed" });
    const third = await store.importMedia(subject.id, example());
    await store.patchTopic(subject.id, { archived: true });
    const listed = await store.listMedia(subject.id);
    assert.deepEqual(listed, [first, second, third]);
    assert.equal(listed[1].name, "b.png");
    for (const asset of listed) {
      assert.equal("bytes" in asset, false);
      assert.equal("base64" in asset, false);
    }
  }],
  ["AC-7", "listMedia for an unknown topic resolves to null", async (store) => {
    assert.equal(await store.listMedia(randomUUID()), null);
  }],
  ["AC-8", "mutating a returned asset leaves listMedia unchanged", async (store) => {
    const subject = await topic(store);
    const asset = await store.importMedia(subject.id, example());
    const expectedList = [structuredClone(asset)];
    asset.name = "mutated";
    asset.size = 1;
    const listed = await store.listMedia(subject.id);
    assert.deepEqual(listed, expectedList);
    listed[0].rights = "mutated";
    listed.push({ ...listed[0] });
    assert.deepEqual(await store.listMedia(subject.id), expectedList);
  }],
];

const SLOTS = ["Hook", "Setup", "Change", "Result", "Takeaway", "Audio"];
const empty = () => Object.fromEntries(SLOTS.map((slot) => [slot, null]));
const wav = () => ({ ...example(), name: "tone.wav", mime: "audio/wav" });

/** A Both topic with one saved Video head R, one Post revision and asset A. */
async function videoSeed(store) {
  const { subject, brief } = await cleanBrief(store, "Both", "Slots");
  const video = await saveHead(store, subject, "Video", brief, "Video text");
  const post = await saveHead(store, subject, "Post", brief, "Post text");
  const asset = await store.importMedia(subject.id, example());
  return { subject, brief, asset, revisionId: video.history[0].revision.id, postId: post.history[0].revision.id };
}

const view = (revisionId, assets, slots = {}) => ({ revisionId, assets, slots: { ...empty(), ...slots } });

export const sharedSlotCases = [
  ["AC-1", "readMedia returns the example view with six null slots", async (store) => {
    const { subject, asset, revisionId } = await videoSeed(store);
    assert.deepEqual(await store.readMedia(subject.id, revisionId), view(revisionId, [asset]));
  }],
  ["AC-2", "readMedia is null for absent, foreign-topic and Post revisions", async (store) => {
    const { subject, revisionId, postId } = await videoSeed(store);
    const other = await videoSeed(store);
    assert.equal(await store.readMedia(subject.id, randomUUID()), null);
    assert.equal(await store.readMedia(subject.id, other.revisionId), null);
    assert.equal(await store.readMedia(subject.id, postId), null);
    assert.equal(await store.readMedia(randomUUID(), revisionId), null);
  }],
  ["AC-3", "setMedia is null for absent, foreign-topic and Post revisions", async (store) => {
    const { subject, asset, postId } = await videoSeed(store);
    const other = await videoSeed(store);
    const sel = { slot: "Hook", assetId: asset.id };
    assert.equal(await store.setMedia(subject.id, randomUUID(), sel), null);
    assert.equal(await store.setMedia(subject.id, other.revisionId, sel), null);
    assert.equal(await store.setMedia(subject.id, postId, sel), null);
    assert.deepEqual(await store.readMedia(other.subject.id, other.revisionId), view(other.revisionId, [other.asset]));
  }],
  ["AC-4", "setMedia returns the example view and leaves revisions unchanged", async (store) => {
    const { subject, asset, revisionId } = await videoSeed(store);
    const before = await store.readRevisions(subject.id, "Video");
    const result = await store.setMedia(subject.id, revisionId, { slot: "Hook", assetId: asset.id });
    assert.deepEqual(result, view(revisionId, [asset], { Hook: asset.id }));
    assert.deepEqual(await store.readRevisions(subject.id, "Video"), before);
  }],
  ["AC-5", "the same visual may fill all five visual slots", async (store) => {
    const { subject, asset, revisionId } = await videoSeed(store);
    const clip = await store.importMedia(subject.id, { ...example(), name: "c.mp4", mime: "video/mp4" });
    let last;
    for (const slot of SLOTS.slice(0, 5)) last = await store.setMedia(subject.id, revisionId, { slot, assetId: asset.id });
    const all = Object.fromEntries(SLOTS.slice(0, 5).map((s) => [s, asset.id]));
    assert.deepEqual(last, view(revisionId, [asset, clip], all));
    assert.deepEqual((await store.setMedia(subject.id, revisionId, { slot: "Hook", assetId: clip.id })).slots.Hook, clip.id);
  }],
  ["AC-6", "an audio/wav asset is assigned to Audio", async (store) => {
    const { subject, revisionId } = await videoSeed(store);
    const audio = await store.importMedia(subject.id, wav());
    const result = await store.setMedia(subject.id, revisionId, { slot: "Audio", assetId: audio.id });
    assert.equal(result.slots.Audio, audio.id);
  }],
  ["AC-7 AC-9", "an absent or foreign asset is a conflict and changes nothing", async (store) => {
    const { subject, asset, revisionId } = await videoSeed(store);
    const other = await videoSeed(store);
    const seeded = await store.setMedia(subject.id, revisionId, { slot: "Setup", assetId: asset.id });
    for (const assetId of [randomUUID(), other.asset.id]) {
      assert.deepEqual(await store.setMedia(subject.id, revisionId, { slot: "Hook", assetId }), { conflict: true });
      assert.deepEqual(await store.readMedia(subject.id, revisionId), seeded);
      assert.deepEqual(await store.setMedia(subject.id, revisionId, { slot: "Setup", assetId }), { conflict: true });
      assert.deepEqual(await store.readMedia(subject.id, revisionId), seeded);
    }
  }],
  ["AC-8 AC-9", "MIME-incompatible selections conflict and change nothing", async (store) => {
    const { subject, asset, revisionId } = await videoSeed(store);
    const audio = await store.importMedia(subject.id, wav());
    const good = await store.setMedia(subject.id, revisionId, { slot: "Setup", assetId: asset.id });
    assert.deepEqual(await store.setMedia(subject.id, revisionId, { slot: "Hook", assetId: audio.id }), { conflict: true });
    assert.deepEqual(await store.setMedia(subject.id, revisionId, { slot: "Audio", assetId: asset.id }), { conflict: true });
    assert.deepEqual(await store.setMedia(subject.id, revisionId, { slot: "Setup", assetId: audio.id }), { conflict: true });
    assert.deepEqual(await store.readMedia(subject.id, revisionId), view(revisionId, [asset, audio], { Setup: asset.id }));
    assert.deepEqual(good.slots.Setup, asset.id);
  }],
  ["AC-10", "clearing Hook keeps the other slots", async (store) => {
    const { subject, asset, revisionId } = await videoSeed(store);
    const audio = await store.importMedia(subject.id, wav());
    for (const slot of SLOTS.slice(0, 5)) await store.setMedia(subject.id, revisionId, { slot, assetId: asset.id });
    await store.setMedia(subject.id, revisionId, { slot: "Audio", assetId: audio.id });
    const cleared = await store.setMedia(subject.id, revisionId, { slot: "Hook", assetId: null });
    assert.deepEqual(cleared.slots, { Hook: null, Setup: asset.id, Change: asset.id, Result: asset.id, Takeaway: asset.id, Audio: audio.id });
    assert.deepEqual(await store.readMedia(subject.id, revisionId), cleared);
  }],
  ["AC-11", "concurrent writes to different slots persist both", async (store) => {
    const { subject, asset, revisionId } = await videoSeed(store);
    await Promise.all([
      store.setMedia(subject.id, revisionId, { slot: "Hook", assetId: asset.id }),
      store.setMedia(subject.id, revisionId, { slot: "Setup", assetId: asset.id }),
    ]);
    const { slots } = await store.readMedia(subject.id, revisionId);
    assert.equal(slots.Hook, asset.id);
    assert.equal(slots.Setup, asset.id);
  }],
  ["AC-12", "concurrent Hook replacements leave the last committed choice", async (store) => {
    const { subject, asset, revisionId } = await videoSeed(store);
    const b = await store.importMedia(subject.id, example());
    for (let round = 0; round < 8; round++) {
      const order = [];
      const run = (assetId) => store.setMedia(subject.id, revisionId, { slot: "Hook", assetId })
        .then((result) => { order.push(assetId); return result; });
      const ids = round % 2 ? [asset.id, b.id] : [b.id, asset.id];
      const results = await Promise.all(ids.map(run));
      assert.ok(results.every((r) => r.revisionId === revisionId));
      // A call resolves only after its write committed, so the last to
      // resolve is the last committed replacement.
      assert.equal((await store.readMedia(subject.id, revisionId)).slots.Hook, order[1]);
    }
  }],
  ["AC-14", "a second Video revision's Hook leaves the first unchanged", async (store) => {
    const { subject, brief, asset, revisionId } = await videoSeed(store);
    const first = await store.setMedia(subject.id, revisionId, { slot: "Setup", assetId: asset.id });
    const second = await saveHead(store, subject, "Video", brief, "Second");
    const secondId = second.history[0].revision.id;
    const result = await store.setMedia(subject.id, secondId, { slot: "Hook", assetId: asset.id });
    assert.deepEqual(result.slots, { ...empty(), Hook: asset.id });
    assert.deepEqual(await store.readMedia(subject.id, revisionId), first);
  }],
  ["seam", "readMedia obtains the library through the same store's listMedia", async (store) => {
    const { subject, asset, revisionId } = await videoSeed(store);
    const calls = [];
    const original = store.listMedia;
    store.listMedia = (...args) => { calls.push(args); return original.apply(store, args); };
    try {
      assert.deepEqual((await store.readMedia(subject.id, revisionId)).assets, [asset]);
    } finally {
      store.listMedia = original;
    }
    assert.deepEqual(calls, [[subject.id]]);
  }],
  ["detached", "returned views are detached from stored state", async (store) => {
    const { subject, asset, revisionId } = await videoSeed(store);
    const got = await store.setMedia(subject.id, revisionId, { slot: "Hook", assetId: asset.id });
    got.slots.Hook = null;
    got.assets.length = 0;
    assert.equal((await store.readMedia(subject.id, revisionId)).slots.Hook, asset.id);
  }],
];
