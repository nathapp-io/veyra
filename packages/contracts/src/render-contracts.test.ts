import type { QueueRender, RenderClaim, RenderJob, RenderReport, RenderSlots, Result } from "./index";

const slots: RenderSlots = {
  Hook: "A",
  Setup: "A",
  Change: "A",
  Result: "A",
  Takeaway: "A",
  Audio: null,
};
const slotsWithAudio: RenderSlots = { ...slots, Audio: "A" };
// AC-2: visual slots cannot be cleared.
// @ts-expect-error Hook must be a string.
const nullHook: RenderSlots = { ...slots, Hook: null };

// AC-3: queue request has exactly the slots payload.
const queueBody: QueueRender = { slots };

const queuedJob: RenderJob = {
  id: "J", topicId: "T", revisionId: "R", slots,
  state: "queued", progress: 0, receipt: null,
};
// AC-5: running and interrupted jobs retain null receipt at supported progress.
const runningAtZero: RenderJob = { ...queuedJob, state: "running", progress: 0 };
const runningAtFifty: RenderJob = { ...queuedJob, state: "running", progress: 50 };
const interruptedAtZero: RenderJob = { ...queuedJob, state: "interrupted", progress: 0 };
const interruptedAtFifty: RenderJob = { ...queuedJob, state: "interrupted", progress: 50 };
// AC-6: prepared jobs carry the versioned receipt at 100.
const preparedJob: RenderJob = {
  ...queuedJob, state: "prepared", progress: 100,
  receipt: { version: 1, jobId: "J" },
};
// AC-7: prepared requires a receipt.
// @ts-expect-error Prepared jobs must include their receipt.
const preparedWithoutReceipt: RenderJob = { ...queuedJob, state: "prepared", progress: 100, receipt: null };
// AC-8: public jobs must not expose the worker lease.
// @ts-expect-error Lease is private to RenderClaim.
const publicJobWithLease: RenderJob = { ...queuedJob, lease: "L" };

const queuedResult: Result<RenderJob> = { ret: 0, data: queuedJob };

const claim: RenderClaim = {
  version: 1, id: "J", topicId: "T", revisionId: "R", slots, lease: "L",
};
const claimResult: Result<RenderClaim | null> = { ret: 0, data: claim };
const idleClaimResult: Result<RenderClaim | null> = { ret: 0, data: null };
// AC-10: only version 1 claims are supported.
// @ts-expect-error RenderClaim version is fixed at 1.
const unsupportedClaim: RenderClaim = { ...claim, version: 2 };

const progressReport: RenderReport = { lease: "L", progress: 50 };
const finishReport: RenderReport = { lease: "L", progress: 100 };
// AC-12: report progress is strictly one of the two transitions.
// @ts-expect-error 75 is not a valid report transition.
const invalidProgress: RenderReport = { lease: "L", progress: 75 };

void [slotsWithAudio, nullHook, queueBody, queuedJob, runningAtZero, runningAtFifty,
  interruptedAtZero, interruptedAtFifty, preparedJob, preparedWithoutReceipt,
  publicJobWithLease, queuedResult, claimResult, idleClaimResult, unsupportedClaim,
  progressReport, finishReport, invalidProgress];
