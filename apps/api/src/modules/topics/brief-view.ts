import { createHash } from "node:crypto";
import type {
  BriefEvidence,
  BriefHistoryEntry,
  BriefSnapshot,
  BriefView,
  DecisionInput,
  EditorialState,
  Format,
  OutputKind,
  OutputRevision,
  RevisionEntry,
  RevisionView,
  SaveRevisionInput,
} from "@veyra/contracts";
import type { RevisionConflict } from "./topic-store";

/**
 * A verified claim together with its private verification counter. Both stores
 * keep the counter beside the claim and copy it into a snapshot's frozen
 * evidence, so a later loss of verification can be told apart from the state
 * a snapshot captured.
 */
export interface StoredEvidence extends BriefEvidence {
  verificationLosses: number;
}

/** A stored snapshot row: frozen evidence keeps the counters it was saved with. */
export interface StoredSnapshot {
  id: string;
  topicId: string;
  version: number;
  direction: string;
  evidence: StoredEvidence[];
}

/** Everything both stores read to answer one brief view. */
export interface BriefProjection {
  topicId: string;
  /** Verified claims in claim insertion order, each with its live counter. */
  verified: StoredEvidence[];
  openCount: number;
  disputedCount: number;
  snapshots: StoredSnapshot[];
  /** Live counters of every claim in the topic, keyed by claim id. */
  liveLosses: ReadonlyMap<string, number>;
}

/**
 * The opaque preview token: a lowercase SHA-256 digest of one stable
 * serialization of the topic id, the latest snapshot id (or null) and the
 * ordered verified evidence with its counters. Both stores serialize the same
 * three inputs, so an unchanged preview always hashes to the same token, and a
 * claim that lost and regained verification hashes to a new one even when its
 * visible text and status are back to what they were.
 */
export function previewToken(
  topicId: string,
  latestSnapshotId: string | null,
  verified: readonly StoredEvidence[],
): string {
  const serialized = JSON.stringify([
    topicId,
    latestSnapshotId,
    verified.map((evidence) => [
      evidence.claimId,
      evidence.text,
      evidence.sourceId,
      evidence.kind,
      evidence.value,
      evidence.verificationLosses,
    ]),
  ]);
  return createHash("sha256").update(serialized, "utf8").digest("hex");
}

/** The copied citation fields only: counters and storage fields stay private. */
function publicEvidence(evidence: StoredEvidence): BriefEvidence {
  return {
    claimId: evidence.claimId,
    text: evidence.text,
    sourceId: evidence.sourceId,
    kind: evidence.kind,
    value: evidence.value,
  };
}

function publicSnapshot(snapshot: StoredSnapshot): BriefSnapshot {
  return {
    id: snapshot.id,
    topicId: snapshot.topicId,
    version: snapshot.version,
    direction: snapshot.direction,
    evidence: snapshot.evidence.map(publicEvidence),
  };
}

/**
 * The review rule both views share: frozen evidence needs review when any
 * captured claim's saved counter differs from its live counter, including a
 * claim that is no longer stored at all.
 */
export function evidenceNeedsReview(
  evidence: readonly StoredEvidence[],
  liveLosses: ReadonlyMap<string, number>,
): boolean {
  return evidence.some(
    (entry) => liveLosses.get(entry.claimId.toLowerCase()) !== entry.verificationLosses,
  );
}

/** The same rule over a whole frozen snapshot. */
function snapshotNeedsReview(
  snapshot: StoredSnapshot,
  liveLosses: ReadonlyMap<string, number>,
): boolean {
  return evidenceNeedsReview(snapshot.evidence, liveLosses);
}

/**
 * Projects the stored state of one topic into its public brief view. History
 * is newest version first, and each entry is flagged for review when any
 * captured claim's saved counter differs from its live counter, or when the
 * captured claim is no longer stored at all.
 */
export function projectBriefView(projection: BriefProjection): BriefView {
  const newestFirst = [...projection.snapshots].sort((a, b) => b.version - a.version);
  const history: BriefHistoryEntry[] = newestFirst.map((snapshot) => ({
    snapshot: publicSnapshot(snapshot),
    needsReview: snapshotNeedsReview(snapshot, projection.liveLosses),
  }));
  return {
    previewToken: previewToken(
      projection.topicId,
      newestFirst[0]?.id ?? null,
      projection.verified,
    ),
    verified: projection.verified.map(publicEvidence),
    openCount: projection.openCount,
    disputedCount: projection.disputedCount,
    history,
  };
}

/** One stored revision row: the six immutable record fields, as persisted. */
export interface StoredRevision {
  id: string;
  topicId: string;
  snapshotId: string;
  kind: OutputKind;
  version: number;
  text: string;
}

/**
 * One stored editorial decision row: the status and the nullable note it was
 * saved with. A revision without a row is Draft.
 */
export interface StoredDecision {
  revisionId: string;
  status: EditorialState["status"];
  note: string | null;
}

/** Everything both stores read to answer one revision view. */
export interface RevisionProjection {
  topicId: string;
  format: Format;
  kind: OutputKind;
  snapshots: readonly StoredSnapshot[];
  /**
   * Stored revisions handed to the projection. The projection selects the
   * requested topic and kind, so a store may hand over a whole topic's history
   * in any order.
   */
  revisions: readonly StoredRevision[];
  /**
   * Stored editorial decisions. A revision with no decision row is Draft and
   * projects no editorial field at all.
   */
  decisions?: readonly StoredDecision[];
  /** Live counters of every claim in the topic, keyed by claim id. */
  liveLosses: ReadonlyMap<string, number>;
}

/** The output kinds a topic format offers; Both offers either separately. */
export function supportsOutputKind(format: Format, kind: OutputKind): boolean {
  return format === "Both" || format === kind;
}

/**
 * The revision one save would append, or the domain conflict that stops it.
 * Both stores run this same plan: the topic's format first, then the selected
 * snapshot's eligibility, then this kind's own current head. The version is
 * allocated last, from the requested kind's history only, so a conflict never
 * consumes one. UUIDs compare case-insensitively, as PostgreSQL does.
 */
export function planRevisionAppend(
  projection: RevisionProjection,
  input: SaveRevisionInput,
  id: string,
): StoredRevision | RevisionConflict {
  if (!supportsOutputKind(projection.format, projection.kind)) {
    return { conflict: true };
  }
  const wanted = input.snapshotId.toLowerCase();
  // Only this topic's snapshots are handed over, so an absent or foreign id
  // simply finds nothing; a flagged snapshot is never eligible, even after the
  // claim it captured has regained verification.
  const snapshot = projection.snapshots.find((row) => row.id.toLowerCase() === wanted);
  if (snapshot === undefined || snapshotNeedsReview(snapshot, projection.liveLosses)) {
    return { conflict: true };
  }
  // Post and Video are independent sequences: another kind's head is not a
  // head here, and an empty history accepts a null expectation only.
  const history = projection.revisions.filter(
    (revision) => revision.topicId === projection.topicId && revision.kind === projection.kind,
  );
  const head = history.reduce<StoredRevision | undefined>(
    (current, revision) =>
      current === undefined || revision.version > current.version ? revision : current,
    undefined,
  );
  const expected = input.expectedHeadId === null ? null : input.expectedHeadId.toLowerCase();
  if ((head?.id.toLowerCase() ?? null) !== expected) {
    return { conflict: true };
  }
  return {
    id,
    topicId: projection.topicId,
    snapshotId: snapshot.id,
    kind: projection.kind,
    version: (head?.version ?? 0) + 1,
    text: input.text,
  };
}

/** A planned decision write: the stored row and whether it is a new insert. */
export interface PlannedDecision {
  decision: StoredDecision;
  insert: boolean;
}

/**
 * The decision one transition would store, or the conflict that stops it.
 * Both stores run this same plan: the kind's format, this kind's exact current
 * head, the head's linked evidence, then the state machine (Draft to In review
 * to either final state). Finals never reopen.
 */
export function planDecision(
  projection: RevisionProjection,
  input: DecisionInput,
): PlannedDecision | RevisionConflict {
  if (!supportsOutputKind(projection.format, projection.kind)) {
    return { conflict: true };
  }
  const history = projection.revisions.filter(
    (revision) => revision.topicId === projection.topicId && revision.kind === projection.kind,
  );
  const head = history.reduce<StoredRevision | undefined>(
    (current, revision) =>
      current === undefined || revision.version > current.version ? revision : current,
    undefined,
  );
  if (head === undefined || head.id.toLowerCase() !== String(input.revisionId).toLowerCase()) {
    return { conflict: true };
  }
  const snapshot = projection.snapshots.find((row) => row.id === head.snapshotId);
  if (snapshot === undefined || snapshotNeedsReview(snapshot, projection.liveLosses)) {
    return { conflict: true };
  }
  const current = (projection.decisions ?? []).find(
    (row) => row.revisionId.toLowerCase() === head.id.toLowerCase(),
  );
  const from = current?.status ?? "Draft";
  const to = input.status;
  const allowed =
    (from === "Draft" && to === "In review") ||
    (from === "In review" && (to === "Approved" || to === "Changes requested"));
  if (!allowed) return { conflict: true };
  if (to === "Changes requested") {
    if (typeof input.note !== "string") return { conflict: true };
    return {
      decision: { revisionId: head.id, status: to, note: input.note },
      insert: current === undefined,
    };
  }
  return {
    decision: { revisionId: head.id, status: to, note: null },
    insert: current === undefined,
  };
}

/** The public record of one stored revision: exactly its six stored fields. */
function publicRevision(revision: StoredRevision): OutputRevision {
  return {
    id: revision.id,
    topicId: revision.topicId,
    snapshotId: revision.snapshotId,
    kind: revision.kind,
    version: revision.version,
    text: revision.text,
  };
}

/**
 * The exact public editorial shape: a note is carried only for Changes
 * requested, never for In review or Approved, and the revision id stays
 * private. Every call returns a detached copy.
 */
function publicEditorial(decision: StoredDecision): EditorialState {
  if (decision.status === "Changes requested") {
    if (typeof decision.note !== "string") {
      throw new TypeError(
        `Decision for revision ${decision.revisionId} requests changes without a note`,
      );
    }
    return { status: "Changes requested", note: decision.note };
  }
  return { status: decision.status };
}

/**
 * Projects the stored state of one topic into one output kind's revision
 * view. History holds that kind's revisions newest version first and each
 * entry carries the brief version and review flag of its linked snapshot
 * plus the editorial decision when one was recorded; choices offer the
 * snapshots that same projection leaves unflagged, newest brief first. A
 * format that does not offer the requested kind is a conflict, not an error.
 */
export function projectRevisionView(
  projection: RevisionProjection,
): RevisionView | RevisionConflict {
  if (!supportsOutputKind(projection.format, projection.kind)) {
    return { conflict: true };
  }
  const newestBriefFirst = [...projection.snapshots].sort((a, b) => b.version - a.version);
  const flagged = new Map(
    newestBriefFirst.map((snapshot) => [
      snapshot.id,
      snapshotNeedsReview(snapshot, projection.liveLosses),
    ]),
  );
  // UUIDs compare case-insensitively, as PostgreSQL does.
  const decisionsByRevision = new Map(
    (projection.decisions ?? []).map((decision) => [
      decision.revisionId.toLowerCase(),
      decision,
    ]),
  );
  const choices = newestBriefFirst
    .filter((snapshot) => flagged.get(snapshot.id) === false)
    .map((snapshot) => ({ snapshotId: snapshot.id, briefVersion: snapshot.version }));
  // Only the requested topic and kind: Post and Video are independent
  // sequences, and a revision always belongs to the topic of its snapshot.
  const history = projection.revisions
    .filter(
      (revision) =>
        revision.topicId === projection.topicId && revision.kind === projection.kind,
    )
    .sort((a, b) => b.version - a.version)
    .map((revision): RevisionEntry => {
      const snapshot = newestBriefFirst.find((row) => row.id === revision.snapshotId);
      if (snapshot === undefined) {
        throw new Error(
          `Revision ${revision.id} references missing snapshot ${revision.snapshotId}`,
        );
      }
      const decision = decisionsByRevision.get(revision.id.toLowerCase());
      return {
        revision: publicRevision(revision),
        briefVersion: snapshot.version,
        needsReview: flagged.get(snapshot.id) === true,
        // Draft entries have no editorial key at all, not an undefined one.
        ...(decision === undefined ? {} : { editorial: publicEditorial(decision) }),
      };
    });
  return { topicId: projection.topicId, kind: projection.kind, history, choices };
}
