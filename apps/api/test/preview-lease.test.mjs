/**
 * Preview lease and artifact handling in the memory store. The shared cases
 * are the same ones the PostgreSQL suite runs; the case below adds the 64 MiB
 * MP4 decoded limit, which no suite should have to store.
 */
import assert from "node:assert/strict";
import test from "node:test";
import {
  artifactPair,
  paddedMp4,
  sharedPreviewLeaseCases,
  queuedPreview,
} from "./preview-lease-cases.mjs";
import { createClock } from "./render-store-cases.mjs";
import { openStorage } from "./storage-context.mjs";

const memoryStore = async (t) => {
  const clock = createClock();
  const store = await openStorage(null, { defer: (fn) => t.after(fn) }, { now: clock.now });
  return { store, clock };
};

for (const [acceptance, name, scenario] of sharedPreviewLeaseCases) {
  test(`${acceptance} ${name} in the memory store`, async (t) => {
    const { store, clock } = await memoryStore(t);
    await scenario(store, clock);
  });
}

test("finishPreview refuses an MP4 one byte over the 64 MiB decoded limit", async (t) => {
  const { store } = await memoryStore(t);
  const { MAX_PREVIEW_MP4_BYTES, decodePreviewArtifacts } = await import(
    "../dist/modules/topics/preview-artifacts.js"
  );
  assert.equal(MAX_PREVIEW_MP4_BYTES, 64 * 1024 * 1024);
  const { seed, job } = await queuedPreview(store, { title: "Oversized MP4" });
  const claim = await store.claimPreview();
  const { vtt } = artifactPair();
  const oversized = paddedMp4(MAX_PREVIEW_MP4_BYTES + 1).toString("base64");
  // The decoder refuses the payload on its decoded length, before any format check.
  assert.deepEqual(decodePreviewArtifacts(oversized, vtt), { kind: "tooLarge" });
  assert.deepEqual(await store.finishPreview(job.id, { lease: claim.lease, mp4: oversized, vtt }), {
    tooLarge: true,
  });
  // The refusal stored nothing: the attempt still runs under its live lease.
  const view = await store.readPreview(seed.subject.id, seed.revisionId);
  assert.equal(view.latest.state, "running");
  assert.equal(view.lastReady, null);
  assert.equal(await store.renewPreview(job.id, claim.lease), true);
});
