import type {
  CutBlocker,
  CutDecision,
  CutReview,
  EditorialState,
  PreviewNarrationTakeIds,
  PreviewSelectedTakeIds,
  PreviewSoundtrack,
} from "@veyra/contracts";
import { previewCaptionsEndMs } from "./preview-artifacts";
import { samePreviewId } from "./preview-lease";
import { previewKey, savedVisuals, type StoredPreviewJob } from "./preview-view";
import type { SavedSlots } from "./render-view";

/** The signed 32-bit maximum a stored position column can hold. */
const MAX_POSITION_MS = 2_147_483_647;

/** One stored cut decision row: approval carries no payload, feedback both. */
export type StoredCutDecision =
  | { status: "Approved"; note: null; positionMs: null }
  | { status: "Changes requested"; note: string; positionMs: number };

/** The stored artifacts of one ready cut, as a review reads them. */
export interface StoredCutArtifacts {
  /** Whether a non-empty video artifact is stored for the job. */
  video: boolean;
  /** The stored WebVTT bytes, or null when no caption artifact exists. */
  captions: Buffer | null;
}

/** Everything both stores read to project one cut's review. */
export interface CutReviewScope {
  /** The stored topic and owned Video revision ids, canonical as persisted. */
  topicId: string;
  revisionId: string;
  /** The candidate ready job being reviewed. */
  job: StoredPreviewJob;
  /** The topic's current Video head, or null when it has none. */
  headRevisionId: string | null;
  /** Whether the topic is archived; an archived topic allows nothing. */
  archived: boolean;
  /** Whether the brief snapshot of the reviewed revision needs review. */
  needsReview: boolean;
  /** The saved script decision status of the revision; null means Draft. */
  scriptStatus: EditorialState["status"] | null;
  /** The six saved media slot values of the reviewed revision. */
  savedSlots: SavedSlots;
  /** The saved narration take choice of each beat, in beat order. */
  selectedTakes: PreviewSelectedTakeIds;
  /** The newest ready job id of the revision in insertion order, or null. */
  lastReadyJobId: string | null;
  /** The decision already stored for the candidate job, if any. */
  decision: StoredCutDecision | null;
  /** Whether the candidate's video and usable captions exist. */
  artifacts: StoredCutArtifacts;
}

/** The stored decision row, validated as a contract CutDecision. */
export function storedCutDecision(row: {
  status: string;
  note: string | null;
  positionMs: number | null;
}): StoredCutDecision {
  if (row.status === "Approved") {
    if (row.note !== null || row.positionMs !== null) {
      throw new TypeError("An approved cut decision carries no note or position");
    }
    return { status: "Approved", note: null, positionMs: null };
  }
  if (row.status === "Changes requested") {
    if (typeof row.note !== "string") {
      throw new TypeError("Changes requested must carry a stored note");
    }
    if (
      typeof row.positionMs !== "number" ||
      !Number.isInteger(row.positionMs) ||
      row.positionMs < 0
    ) {
      throw new TypeError("Changes requested must carry an integer positionMs");
    }
    return { status: "Changes requested", note: row.note, positionMs: row.positionMs };
  }
  throw new TypeError(`Stored cut decision status is unknown: ${row.status}`);
}

/** The public contract shape of one validated stored decision. */
function publicCutDecision(stored: StoredCutDecision): CutDecision {
  const checked = storedCutDecision(stored);
  return checked.status === "Approved"
    ? { status: "Approved" }
    : { status: "Changes requested", note: checked.note, positionMs: checked.positionMs };
}

/**
 * The maximum playable millisecond of one cut: its stored WebVTT cues decide
 * it, and a missing video, absent captions or unusable captions block the cut.
 */
export function cutCaptionsEndMs(artifacts: StoredCutArtifacts): number | null {
  if (!artifacts.video || artifacts.captions === null) return null;
  return previewCaptionsEndMs(artifacts.captions);
}

/**
 * Recomputes the effective V17 inputs of one saved revision in the frozen
 * job's soundtrack mode, using the job's own renderer version, and compares
 * them with the frozen inputs. Audio changes in silent mode and narration
 * changes for an uploaded WAV never enter the comparison, while visual slots
 * and the mode's own saved selection always do.
 */
export function effectiveInputsUnchanged(scope: CutReviewScope): boolean {
  const { job } = scope;
  const savedSoundtrack = modeSoundtrack(
    job.soundtrack.kind,
    scope.savedSlots,
    scope.selectedTakes,
  );
  if (savedSoundtrack === null) return false;
  const frozen = previewKey(
    scope.topicId,
    scope.revisionId,
    job.rendererVersion,
    job.visuals,
    job.soundtrack,
  );
  const current = previewKey(
    scope.topicId,
    scope.revisionId,
    job.rendererVersion,
    savedVisuals(scope.savedSlots),
    savedSoundtrack,
  );
  return frozen === current;
}

/**
 * The soundtrack the saved revision would freeze in the mode of the reviewed
 * job, or null when the saved selection cannot supply that mode at all.
 */
function modeSoundtrack(
  kind: PreviewSoundtrack["kind"],
  savedSlots: SavedSlots,
  selectedTakes: PreviewSelectedTakeIds,
): PreviewSoundtrack | null {
  if (kind === "silent") return { kind: "silent" };
  if (kind === "wav") {
    return savedSlots.Audio === null
      ? null
      : { kind: "wav", assetId: savedSlots.Audio };
  }
  const takeIds: string[] = [];
  for (let index = 0; index < selectedTakes.length; index += 1) {
    const takeId = selectedTakes[index];
    if (takeId === null || takeId === undefined) return null;
    takeIds.push(takeId);
  }
  return { kind: "narration", takeIds: takeIds as PreviewNarrationTakeIds };
}

/**
 * The first applicable blocker in the documented priority order. Any blocker
 * disables both capabilities, however the stored decision reads.
 */
export function firstCutBlocker(scope: CutReviewScope): CutBlocker | null {
  if (scope.archived) return "archived";
  if (!samePreviewId(scope.headRevisionId, scope.revisionId)) return "superseded";
  if (!samePreviewId(scope.lastReadyJobId, scope.job.id)) return "superseded";
  if (scope.needsReview) return "evidence";
  if (scope.scriptStatus !== "Approved") return "script";
  if (!effectiveInputsUnchanged(scope)) return "inputs";
  if (cutCaptionsEndMs(scope.artifacts) === null) return "artifacts";
  return null;
}

/**
 * Projects one ready cut's exact review: its stored decision, the derived
 * blockers and the two capability flags. A decision is only allowed while no
 * decision is stored, and export only while the stored decision is Approved
 * and the cut is unblocked.
 */
export function planCutReview(scope: CutReviewScope): CutReview {
  const decision = scope.decision === null ? null : publicCutDecision(scope.decision);
  const blockedBy = firstCutBlocker(scope);
  return {
    topicId: scope.topicId,
    revisionId: scope.revisionId,
    jobId: scope.job.id,
    decision,
    canDecide: blockedBy === null && decision === null,
    canExport: blockedBy === null && decision !== null && decision.status === "Approved",
    blockedBy,
  };
}

/** The stored row one valid decision would write, or an invalid position. */
export type CutDecisionPlan =
  | { readonly ok: true; readonly decision: StoredCutDecision }
  | { readonly ok: false; readonly invalidPosition: true };

/**
 * Plans the decision write for one otherwise eligible, undecided cut. Approval
 * stores no note or position; feedback trims its note and requires an integer
 * position from zero through the maximum caption cue end inclusive, within the
 * signed 32-bit range. Any other position is the distinct invalidPosition
 * outcome the HTTP layer maps to 400.
 */
export function planCutDecision(
  decision: CutDecision,
  captionsEndMs: number,
): CutDecisionPlan {
  const raw = decision as { status?: unknown; note?: unknown; positionMs?: unknown };
  if (raw.status === "Approved") {
    return { ok: true, decision: { status: "Approved", note: null, positionMs: null } };
  }
  if (raw.status === "Changes requested") {
    const positionMs = raw.positionMs;
    if (
      typeof positionMs !== "number" ||
      !Number.isInteger(positionMs) ||
      positionMs < 0 ||
      positionMs > MAX_POSITION_MS ||
      positionMs > captionsEndMs
    ) {
      return { ok: false, invalidPosition: true };
    }
    const note = typeof raw.note === "string" ? raw.note.trim() : "";
    return {
      ok: true,
      decision: { status: "Changes requested", note, positionMs },
    };
  }
  throw new TypeError("Cut decision status is invalid");
}
