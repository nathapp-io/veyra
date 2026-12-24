/**
 * Motion admission and view in the memory store. The shared cases are the same
 * ones the PostgreSQL suite runs; the cases below add the projections only a
 * store with injectable stored rows can assert here.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { sharedMotionCases } from "./motion-queue-cases.mjs";
import { createClock } from "./render-store-cases.mjs";
import { openStorage } from "./storage-context.mjs";

const memoryStore = async (t) => {
  const clock = createClock();
  const store = await openStorage(null, { defer: (fn) => t.after(fn) }, { now: clock.now });
  return { store, clock };
};

for (const [acceptance, name, scenario] of sharedMotionCases) {
  test(`${acceptance} ${name} in the memory store`, async (t) => {
    const { store, clock } = await memoryStore(t);
    await scenario(store, clock);
  });
}

test("a new memory store forgets motion jobs", async (t) => {
  const first = (await memoryStore(t)).store;
  const seed = await motionSeedOf(first);
  assert.equal(seed.job.state, "queued");
  // A second store knows the topic only once it is inserted again, and holds
  // no job, slot or request of the first store's state.
  const second = (await memoryStore(t)).store;
  assert.equal(await second.readMotion(seed.subject.id, seed.revisionId), null);
  await second.insert(seed.subject);
  // The topic is known again, but it stores no revision, job or request.
  assert.equal(await second.readMotion(seed.subject.id, seed.revisionId), null);
  assert.equal(await second.queueMotion(seed.subject.id, seed.revisionId, seed.body), null);
});

/** One queued motion job in a fresh memory store. */
async function motionSeedOf(store) {
  const { motionSeed, motionBody } = await import("./motion-queue-cases.mjs");
  const seed = await motionSeed(store, { title: "Forgotten motion" });
  const body = motionBody(seed, "Hook");
  const job = await store.queueMotion(seed.subject.id, seed.revisionId, body);
  return { ...seed, body, job };
}

test("projectMotionJob reports a stale running lease as interrupted", async () => {
  const { projectMotionJob } = await import("../dist/modules/topics/motion-view.js");
  const job = {
    id: "00000000-0000-4000-8000-000000000001",
    topicId: "00000000-0000-4000-8000-000000000002",
    revisionId: "00000000-0000-4000-8000-000000000003",
    beat: "Hook",
    sourceAssetId: "00000000-0000-4000-8000-000000000004",
    direction: "Push in slowly.",
    seed: 42,
    workflow: "wan22-i2v-v1",
    state: "queued",
    assetId: null,
    lease: null,
    leaseExpiresAt: null,
    requestId: "00000000-0000-4000-8000-000000000005",
    requestKey: "motion:Hook:42",
    seq: 1,
    createdAt: new Date(0),
  };
  const now = new Date(Date.UTC(2024, 5, 1, 12));
  const queued = projectMotionJob({ ...job }, now);
  assert.deepEqual(queued, {
    id: job.id,
    revisionId: job.revisionId,
    beat: "Hook",
    sourceAssetId: job.sourceAssetId,
    direction: "Push in slowly.",
    seed: 42,
    workflow: "wan22-i2v-v1",
    state: "queued",
    assetId: null,
  });
  const running = {
    ...job,
    state: "running",
    lease: job.id,
    leaseExpiresAt: new Date(now.getTime() + 1000),
  };
  assert.equal(projectMotionJob(running, now).state, "running");
  // The deadline is reached, not passed: now >= leaseExpiresAt.
  assert.equal(projectMotionJob(running, new Date(now.getTime() + 1000)).state, "interrupted");
  // A stored interrupted row reads as interrupted at any time.
  assert.equal(projectMotionJob({ ...job, state: "interrupted" }, now).state, "interrupted");
  assert.equal(projectMotionJob({ ...job, state: "ready" }, now).state, "ready");
  assert.equal(projectMotionJob({ ...job, state: "failed" }, now).state, "failed");
  // A used clip keeps its promoted asset id in every state.
  assert.equal(projectMotionJob({ ...job, state: "ready", assetId: job.sourceAssetId }, now).assetId, job.sourceAssetId);
  // The lease, the request identity and the stored rows never leave storage.
  for (const hidden of ["lease", "leaseExpiresAt", "requestId", "requestKey", "seq", "topicId", "createdAt"]) {
    assert.equal(hidden in queued, false, `${hidden} must stay private`);
  }
});
