import { createHash } from "node:crypto";
import type {
  BriefEvidence,
  BriefHistoryEntry,
  BriefSnapshot,
  BriefView,
} from "@veyra/contracts";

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
 * Projects the stored state of one topic into its public brief view. History
 * is newest version first, and each entry is flagged for review when any
 * captured claim's saved counter differs from its live counter, or when the
 * captured claim is no longer stored at all.
 */
export function projectBriefView(projection: BriefProjection): BriefView {
  const newestFirst = [...projection.snapshots].sort((a, b) => b.version - a.version);
  const history: BriefHistoryEntry[] = newestFirst.map((snapshot) => ({
    snapshot: publicSnapshot(snapshot),
    needsReview: snapshot.evidence.some(
      (evidence) =>
        projection.liveLosses.get(evidence.claimId) !== evidence.verificationLosses,
    ),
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
