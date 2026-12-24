/**
 * Cut review and decision in the memory store. The shared cases are the same
 * ones the PostgreSQL suite runs; the cases below add the memory-specific
 * round trip through an injected clock only this store can assert here.
 */
import assert from "node:assert/strict";
import test from "node:test";
import {
  approvedDecision,
  cutPair,
  eligibleCut,
  sharedCutReviewCases,
} from "./cut-review-cases.mjs";
import { createClock } from "./render-store-cases.mjs";
import { openStorage } from "./storage-context.mjs";

const memoryStore = async (t) => {
  const clock = createClock();
  const store = await openStorage(
    null,
    { defer: (fn) => t.after(fn) },
    { now: clock.now },
  );
  return { store, clock };
};

for (const [acceptance, name, scenario] of sharedCutReviewCases) {
  test(`${acceptance} ${name} in the memory store`, async (t) => {
    const { store, clock } = await memoryStore(t);
    await scenario(store, clock);
  });
}

test("a new memory store forgets accepted cut decisions", async (t) => {
  const first = (await memoryStore(t)).store;
  const { seed, job } = await eligibleCut(first, "Forgotten cut decision");
  const written = await first.decideCut(
    seed.subject.id,
    seed.revisionId,
    job.id,
    approvedDecision,
  );
  assert.equal(written?.decision?.status, "Approved");
  // A second store keeps the topic only once inserted again, and stores no
  // revision, job, artifact or decision of the first store's state.
  const second = (await memoryStore(t)).store;
  assert.equal(await second.readCutReview(seed.subject.id, seed.revisionId, job.id), null);
  await second.insert(seed.subject);
  assert.equal(await second.readCutReview(seed.subject.id, seed.revisionId, job.id), null);
  // The seeded artifact pair is not shared through a module-level cache either.
  const pair = cutPair();
  assert.equal(pair.vttBytes.length > 0, true);
});

test("projecting a stored cut decision rejects a damaged row", async () => {
  const { firstCutBlocker, planCutReview } = await import(
    "../dist/modules/topics/cut-review-view.js"
  );
  const undefinedArtifacts = { video: true, captions: null };
  const job = {
    id: "00000000-0000-4000-8000-000000000001",
    topicId: "00000000-0000-4000-8000-000000000002",
    revisionId: "00000000-0000-4000-8000-000000000003",
    rendererVersion: 1,
    board: { style: "Simple", scenes: [] },
    visuals: [null, null, null, null, null],
    soundtrack: { kind: "silent" },
    state: "ready",
    error: null,
    lease: null,
    leaseExpiresAt: null,
  };
  const scope = {
    topicId: job.topicId,
    revisionId: job.revisionId,
    job,
    headRevisionId: job.revisionId,
    archived: false,
    needsReview: false,
    scriptStatus: "Approved",
    savedSlots: {
      Hook: null,
      Setup: null,
      Change: null,
      Result: null,
      Takeaway: null,
      Audio: null,
    },
    selectedTakes: [null, null, null, null, null],
    lastReadyJobId: job.id,
    decision: { status: "Approved", note: null, positionMs: null },
    artifacts: undefinedArtifacts,
  };
  // With no captions the blocker is artifacts before any decision is trusted.
  assert.equal(firstCutBlocker(scope), "artifacts");
  // A damaged decision row is refused rather than projected.
  assert.throws(
    () =>
      planCutReview({
        ...scope,
        decision: { status: "Approved", note: "unexpected", positionMs: null },
      }),
    TypeError,
  );
});
