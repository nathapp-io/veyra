import type { CutBlocker, CutDecision, CutReview, Result } from "./index";

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
type Expect<T extends true> = T;

// AC-1 — CutDecision accepts Approved alone.
const approved: CutDecision = { status: "Approved" };
/** Approval names the forbidden fields as optional never rather than omitting them. */
const approvedKeys: Expect<
  Equal<keyof Extract<CutDecision, { status: "Approved" }>, "status" | "note" | "positionMs">
> = true;

// AC-2 — CutDecision accepts Changes requested with a note and numeric positionMs.
const changesRequested: CutDecision = {
  status: "Changes requested",
  positionMs: 12340,
  note: "Hold the result longer",
};
const changesRequestedKeys: Expect<
  Equal<
    keyof Extract<CutDecision, { status: "Changes requested" }>,
    "status" | "positionMs" | "note"
  >
> = true;
// Zero is a real playback time: the first frame of the cut.
const changesRequestedAtZero: CutDecision = {
  status: "Changes requested",
  positionMs: 0,
  note: "Start again from the hook",
};
const decisionStatuses: Expect<
  Equal<CutDecision["status"], "Approved" | "Changes requested">
> = true;
const decisionPostBodies: Result<CutDecision>[] = [
  { ret: 0, data: approved },
  { ret: 0, data: changesRequested },
];

// AC-3 — CutDecision rejects an approval carrying a note.
// @ts-expect-error An approval states the cut is accepted and nothing else.
const approvedWithNote: CutDecision = { status: "Approved", note: "Hold the result longer" };

// AC-4 — CutDecision rejects an approval carrying positionMs.
// @ts-expect-error An approval is not tied to a playback time.
const approvedWithPosition: CutDecision = { status: "Approved", positionMs: 12340 };

// AC-5 — CutDecision rejects feedback missing positionMs.
// @ts-expect-error Changes requested names the playback time the note refers to.
const changesRequestedWithoutPosition: CutDecision = {
  status: "Changes requested",
  note: "Hold the result longer",
};

// AC-6 — CutDecision rejects feedback missing note.
// @ts-expect-error Changes requested explains what the creator should change.
const changesRequestedWithoutNote: CutDecision = {
  status: "Changes requested",
  positionMs: 12340,
};

// AC-7 — CutDecision rejects In review.
// @ts-expect-error A saved script may be In review; a finished cut is decided or undecided.
const inReview: CutDecision = { status: "In review" };

/** The scope every review projection carries, one field per keyed resource. */
const scope = { topicId: "T", revisionId: "R", jobId: "J" };

// AC-8 — CutReview accepts an undecided cut with null blocker and both capability flags present.
const undecided: CutReview = {
  ...scope,
  decision: null,
  canDecide: true,
  canExport: false,
  blockedBy: null,
};
const decided: CutReview = {
  ...scope,
  decision: approved,
  canDecide: false,
  canExport: true,
  blockedBy: null,
};
const undecidedResult: Result<CutReview> = { ret: 0, data: undecided };
const reviewKeys: Expect<
  Equal<
    keyof CutReview,
    "topicId" | "revisionId" | "jobId" | "decision" | "canDecide" | "canExport" | "blockedBy"
  >
> = true;
const reviewBlocker: Expect<Equal<CutReview["blockedBy"], CutBlocker | null>> = true;
const reviewDecision: Expect<Equal<CutReview["decision"], CutDecision | null>> = true;

// AC-9 — CutReview requires topicId, revisionId and jobId in separate omission fixtures.
// @ts-expect-error A review projection names the topic whose cut was reviewed.
const missingTopicId: CutReview = {
  revisionId: "R",
  jobId: "J",
  decision: null,
  canDecide: true,
  canExport: false,
  blockedBy: null,
};
// @ts-expect-error A review projection names the saved Video revision it scopes to.
const missingRevisionId: CutReview = {
  topicId: "T",
  jobId: "J",
  decision: null,
  canDecide: true,
  canExport: false,
  blockedBy: null,
};
// @ts-expect-error A review projection names the exact preview job it describes.
const missingJobId: CutReview = {
  topicId: "T",
  revisionId: "R",
  decision: null,
  canDecide: true,
  canExport: false,
  blockedBy: null,
};

// AC-10 — CutReview accepts each of the six documented blockers.
const blockerNames: Expect<
  Equal<CutBlocker, "archived" | "superseded" | "evidence" | "script" | "inputs" | "artifacts">
> = true;
/** A blocked cut disables both decisions and exports. */
const blockedBase = { ...scope, decision: null, canDecide: false, canExport: false };
const archived: CutReview = { ...blockedBase, blockedBy: "archived" };
const superseded: CutReview = { ...blockedBase, blockedBy: "superseded" };
const evidenceBlocked: CutReview = { ...blockedBase, blockedBy: "evidence" };
const scriptBlocked: CutReview = { ...blockedBase, blockedBy: "script" };
const inputsBlocked: CutReview = { ...blockedBase, blockedBy: "inputs" };
const artifactsBlocked: CutReview = { ...blockedBase, blockedBy: "artifacts" };

// AC-11 — CutReview rejects an unknown blocker.
const unknownBlocker: CutReview = {
  ...blockedBase,
  // @ts-expect-error Only the six documented blocker codes exist.
  blockedBy: "exported",
};

// AC-12 — CutReview rejects each missing capability flag.
// @ts-expect-error Every projection states whether a decision may be recorded.
const missingCanDecide: CutReview = {
  ...scope,
  decision: null,
  canExport: false,
  blockedBy: null,
};
// @ts-expect-error Every projection states whether the approved pair may be downloaded.
const missingCanExport: CutReview = {
  ...scope,
  decision: null,
  canDecide: true,
  blockedBy: null,
};

void [
  approved,
  approvedKeys,
  changesRequested,
  changesRequestedKeys,
  changesRequestedAtZero,
  decisionStatuses,
  decisionPostBodies,
  approvedWithNote,
  approvedWithPosition,
  changesRequestedWithoutPosition,
  changesRequestedWithoutNote,
  inReview,
  scope,
  undecided,
  decided,
  undecidedResult,
  reviewKeys,
  reviewBlocker,
  reviewDecision,
  missingTopicId,
  missingRevisionId,
  missingJobId,
  blockerNames,
  blockedBase,
  archived,
  superseded,
  evidenceBlocked,
  scriptBlocked,
  inputsBlocked,
  artifactsBlocked,
  unknownBlocker,
  missingCanDecide,
  missingCanExport,
];
