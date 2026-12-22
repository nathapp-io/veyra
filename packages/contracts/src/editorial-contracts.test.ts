import type { DecisionInput, EditorialState, OutputKind, OutputRevision, RevisionEntry } from "./index";

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
type Expect<T extends true> = T;

// AC-1 — EditorialState carries exactly the three case-sensitive statuses.
const inReview: EditorialState = { status: "In review" };
const approved: EditorialState = { status: "Approved" };
const changesRequested: EditorialState = { status: "Changes requested", note: "Explain the sample size." };
const editorialStatuses: Expect<Equal<EditorialState["status"], "In review" | "Approved" | "Changes requested">> = true;

// AC-1 — note is forbidden where no explanation may be recorded.
// @ts-expect-error In review must not accept a note.
const inReviewWithNote: EditorialState = { status: "In review", note: "Explain the sample size." };
// @ts-expect-error Approved must not accept a note.
const approvedWithNote: EditorialState = { status: "Approved", note: "Explain the sample size." };
// @ts-expect-error Changes requested requires a note.
const changesRequestedWithoutNote: EditorialState = { status: "Changes requested" };
// @ts-expect-error Statuses are case sensitive.
const lowercaseStatus: EditorialState = { status: "in review" };

// AC-2 — DecisionInput combines revisionId with the EditorialState branches.
const decisionInReview: DecisionInput = { revisionId: "R", status: "In review" };
const decisionApproved: DecisionInput = { revisionId: "R", status: "Approved" };
const decisionChangesRequested: DecisionInput = {
  revisionId: "R",
  status: "Changes requested",
  note: "Explain the sample size.",
};
// @ts-expect-error DecisionInput requires the reviewed revision id.
const decisionWithoutRevisionId: DecisionInput = { status: "Approved" };
// @ts-expect-error DecisionInput requires a string revision id.
const decisionWithNumericRevisionId: DecisionInput = { revisionId: 7, status: "Approved" };
// @ts-expect-error DecisionInput forbids a note on Approved.
const decisionApprovedWithNote: DecisionInput = {
  revisionId: "R",
  status: "Approved",
  note: "Explain the sample size.",
};
// @ts-expect-error DecisionInput requires a note for Changes requested.
const decisionChangesRequestedWithoutNote: DecisionInput = { revisionId: "R", status: "Changes requested" };

// AC-4 — OutputRevision keeps exactly its six existing fields.
const revision: OutputRevision = {
  id: "revision-id",
  topicId: "topic-id",
  snapshotId: "snapshot-id",
  kind: "Post",
  version: 1,
  text: "Body",
};
const outputRevisionKeys: Expect<
  Equal<keyof OutputRevision, "id" | "topicId" | "snapshotId" | "kind" | "version" | "text">
> = true;
const revisionWithEditorial: OutputRevision = {
  id: "revision-id",
  topicId: "topic-id",
  snapshotId: "snapshot-id",
  kind: "Post",
  version: 1,
  text: "Body",
  // @ts-expect-error OutputRevision must not carry editorial state.
  editorial: inReview,
};
const outputKinds: Expect<Equal<OutputKind, "Post" | "Video">> = true;

// AC-3 — RevisionEntry.editorial is optional and carries the EditorialState branches.
const draftEntry: RevisionEntry = { revision, briefVersion: 1, needsReview: false };
const inReviewEntry: RevisionEntry = { revision, briefVersion: 1, needsReview: false, editorial: inReview };
const approvedEntry: RevisionEntry = { revision, briefVersion: 1, needsReview: false, editorial: approved };
const changesRequestedEntry: RevisionEntry = {
  revision,
  briefVersion: 1,
  needsReview: false,
  editorial: changesRequested,
};
const draftStatusEntry: RevisionEntry = {
  revision,
  briefVersion: 1,
  needsReview: false,
  // @ts-expect-error RevisionEntry.editorial rejects a status outside EditorialState.
  editorial: { status: "Draft" },
};
const approvedEntryWithNote: RevisionEntry = {
  revision,
  briefVersion: 1,
  needsReview: false,
  // @ts-expect-error RevisionEntry.editorial forbids a note on Approved.
  editorial: { status: "Approved", note: "Explain the sample size." },
};

void [
  inReview,
  approved,
  changesRequested,
  editorialStatuses,
  inReviewWithNote,
  approvedWithNote,
  changesRequestedWithoutNote,
  lowercaseStatus,
  decisionInReview,
  decisionApproved,
  decisionChangesRequested,
  decisionWithoutRevisionId,
  decisionWithNumericRevisionId,
  decisionApprovedWithNote,
  decisionChangesRequestedWithoutNote,
  revision,
  outputRevisionKeys,
  revisionWithEditorial,
  outputKinds,
  draftEntry,
  inReviewEntry,
  approvedEntry,
  changesRequestedEntry,
  draftStatusEntry,
  approvedEntryWithNote,
];
