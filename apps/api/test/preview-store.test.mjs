/**
 * Preview admission and view in the memory store. The shared cases are the
 * same ones the PostgreSQL suite runs; the cases below add the projections only
 * a store with injectable stored rows can assert here.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { previewSeed, queueBody, sharedPreviewCases } from "./preview-store-cases.mjs";
import { createClock } from "./render-store-cases.mjs";
import { openStorage } from "./storage-context.mjs";

const memoryStore = async (t) => {
  const clock = createClock();
  const store = await openStorage(null, { defer: (fn) => t.after(fn) }, { now: clock.now });
  return { store, clock };
};

for (const [acceptance, name, scenario] of sharedPreviewCases) {
  test(`${acceptance} ${name} in the memory store`, async (t) => {
    const { store, clock } = await memoryStore(t);
    await scenario(store, clock);
  });
}

test("a new memory store forgets preview jobs and request mappings", async (t) => {
  const first = (await memoryStore(t)).store;
  const seed = await previewSeed(first, { title: "Forgotten preview" });
  const body = queueBody(seed, { kind: "silent" });
  const job = await first.queuePreview(seed.subject.id, seed.revisionId, body);
  assert.equal(job.state, "queued");
  assert.deepEqual((await first.readPreview(seed.subject.id, seed.revisionId)).latest, job);
  // A second store knows the topic only once it is inserted again, and stores
  // no revision, job or request mapping of the first store's state.
  const second = (await memoryStore(t)).store;
  assert.equal(await second.readPreview(seed.subject.id, seed.revisionId), null);
  await second.insert(seed.subject);
  assert.equal(await second.readPreview(seed.subject.id, seed.revisionId), null);
});

test("projectPreviewJob reports a stale running lease as interrupted", async () => {
  const { projectPreviewJob } = await import("../dist/modules/topics/preview-view.js");
  const job = {
    id: "00000000-0000-4000-8000-000000000001",
    topicId: "00000000-0000-4000-8000-000000000002",
    revisionId: "00000000-0000-4000-8000-000000000003",
    rendererVersion: 1,
    board: { style: "Simple", scenes: [] },
    visuals: [null, null, null, null, null],
    soundtrack: { kind: "silent" },
    state: "queued",
    error: null,
    lease: null,
    leaseExpiresAt: null,
  };
  const now = new Date(Date.UTC(2024, 5, 1, 12));
  assert.deepEqual(projectPreviewJob({ ...job }, now), {
    id: job.id,
    topicId: job.topicId,
    revisionId: job.revisionId,
    visuals: [null, null, null, null, null],
    soundtrack: { kind: "silent" },
    state: "queued",
    error: null,
  });
  const running = { ...job, state: "running", lease: job.id, leaseExpiresAt: new Date(now.getTime() + 1000) };
  assert.equal(projectPreviewJob(running, now).state, "running");
  // The deadline is reached, not passed: now >= leaseExpiresAt.
  assert.equal(projectPreviewJob(running, new Date(now.getTime() + 1000)).state, "interrupted");
  const ready = { ...job, state: "ready", lease: null, leaseExpiresAt: null };
  assert.deepEqual(projectPreviewJob(ready, now).state, "ready");
  const failed = { ...job, state: "failed", error: "worker" };
  assert.deepEqual(projectPreviewJob(failed, now), {
    id: job.id,
    topicId: job.topicId,
    revisionId: job.revisionId,
    visuals: [null, null, null, null, null],
    soundtrack: { kind: "silent" },
    state: "failed",
    error: "worker",
  });
  // A failed row without a code is not a job any projection may report.
  assert.throws(() => projectPreviewJob({ ...job, state: "failed", error: null }, now), TypeError);
  // The lease and the frozen board never leave storage.
  const projected = projectPreviewJob(running, now);
  assert.equal("lease" in projected, false);
  assert.equal("board" in projected, false);
  assert.equal("rendererVersion" in projected, false);
});
