/**
 * The promotion and restore protocol of one ready motion clip: which choice
 * may move which saved slot, and what one derived MP4 asset reports about
 * where it came from. Both stores run these same plans, so the memory and
 * PostgreSQL implementations agree on every eligibility rule.
 *
 * Nothing here trusts a filename or a rights string as provenance: whether an
 * asset is derived is decided by the motion job that names it, and the
 * provenance a metadata read exposes is rebuilt from that same job relation.
 */
import type {
  MediaAsset,
  MotionBeat,
  MotionChoice,
  MotionProvenance,
  MotionWorkflow,
} from "@veyra/contracts";
import { isMotionImageMime, type MotionAdmission, type StoredMotionJob } from "./motion-view";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** One choice body as storage compares it, or null when it names no action. */
export interface MotionChoiceInput {
  /** Whether the creator takes the clip or goes back to the still. */
  action: "use" | "restore";
  /** The saved slot value the creator was looking at, canonical lowercase. */
  expectedAssetId: string;
}

/**
 * Reads one choice body. Only the two documented actions are readable and the
 * expected slot must be a UUID: anything else can never match a stored slot,
 * so a store refuses it as a conflict before it reads a row.
 */
export function motionChoiceInput(choice: MotionChoice): MotionChoiceInput | null {
  if (typeof choice !== "object" || choice === null) return null;
  const { action, expectedAssetId } = choice as {
    action?: unknown;
    expectedAssetId?: unknown;
  };
  if (action !== "use" && action !== "restore") return null;
  if (typeof expectedAssetId !== "string" || !UUID_PATTERN.test(expectedAssetId)) return null;
  return { action, expectedAssetId: expectedAssetId.toLowerCase() };
}

/** What one accepted choice does to the saved slot. */
export type MotionChoicePlan =
  | { readonly conflict: true }
  | { readonly outcome: "promote" }
  | { readonly outcome: "adopt"; readonly assetId: string }
  | { readonly outcome: "restore"; readonly sourceAssetId: string };

/** Whether two ids name the same stored row, matching as PostgreSQL does. */
function sameId(left: string, right: string): boolean {
  return left.toLowerCase() === right.toLowerCase();
}

/**
 * Plans one choice against the stored job and the revision as it is now. The
 * whole admission is rechecked — the active topic, the current head of a
 * decodable Color or Simple board, an unflagged brief and a ready job — while
 * the source assignment is replaced by the action's own compare: a use takes
 * a beat still holding the frozen still, and a restore takes a beat holding
 * the clip the job already promoted. A stale expected slot conflicts whichever
 * action was asked for, so a choice displayed before a reassignment can never
 * move a slot it no longer describes.
 */
export function planMotionChoice(
  admission: MotionAdmission,
  job: StoredMotionJob,
  choice: MotionChoice,
): MotionChoicePlan {
  const input = motionChoiceInput(choice);
  if (input === null) return { conflict: true };
  if (admission.archived) return { conflict: true };
  if (admission.headRevisionId === null || !sameId(admission.headRevisionId, admission.revisionId)) {
    return { conflict: true };
  }
  if (admission.board === null) return { conflict: true };
  if (admission.board.style === "Documentary") return { conflict: true };
  if (admission.needsReview) return { conflict: true };
  // Only a finished attempt holds a clip: a queued, running, interrupted or
  // failed job can neither promote nor restore anything.
  if (job.state !== "ready") return { conflict: true };
  const slot = admission.savedSlots[job.beat];
  if (slot === null || !sameId(slot, input.expectedAssetId)) return { conflict: true };
  const promotedId = job.assetId;
  if (input.action === "use") {
    // A use replaces the very still the job animated, and nothing else.
    if (!sameId(slot, job.sourceAssetId)) return { conflict: true };
    if (!isMotionImageMime(admission.assetMimes.get(slot.toLowerCase()) ?? null)) {
      return { conflict: true };
    }
    if (promotedId === null) return { outcome: "promote" };
    if (!promotedClip(admission, promotedId)) return { conflict: true };
    // A second use reuses the asset the first one promoted.
    return { outcome: "adopt", assetId: promotedId };
  }
  // A restore needs the clip the job promoted, still saved in its beat.
  if (promotedId === null) return { conflict: true };
  if (!sameId(slot, promotedId)) return { conflict: true };
  if (!promotedClip(admission, promotedId)) return { conflict: true };
  return { outcome: "restore", sourceAssetId: job.sourceAssetId };
}

/** Whether the promoted asset of one job is still a stored MP4 of its topic. */
function promotedClip(admission: MotionAdmission, assetId: string): boolean {
  return admission.assetMimes.get(assetId.toLowerCase()) === "video/mp4";
}

/**
 * The name of the generated MP4 promoted from one imported still: the source
 * file's own stem with a `-motion.mp4` suffix, so a creator can tell the clip
 * from the photo it animated. Only the name is read here; provenance is never
 * derived from it.
 */
export function generatedMotionName(sourceName: string): string {
  const stem = sourceName.trim().replace(/\.(png|jpe?g)$/i, "").trim();
  return `${stem === "" ? "still" : stem}-motion.mp4`;
}

/** The job fields one promoted clip's provenance is derived from. */
export interface PromotedMotionRow {
  id: string;
  sourceAssetId: string;
  revisionId: string;
  beat: MotionBeat;
  workflow: MotionWorkflow;
}

/**
 * The provenance of one promoted clip, rebuilt from the motion job that owns
 * it: the job, the still it animated, the one revision and beat it belongs to
 * and the pinned workflow.
 */
export function motionProvenance(job: PromotedMotionRow): MotionProvenance {
  return {
    jobId: job.id,
    sourceAssetId: job.sourceAssetId,
    revisionId: job.revisionId,
    beat: job.beat,
    workflow: job.workflow,
  };
}

/**
 * One asset's public metadata as every metadata read reports it: imports keep
 * exactly the fields they were stored with, and a derived MP4 carries the
 * provenance of the job whose promoted asset it is.
 */
export function projectMediaAsset(
  asset: MediaAsset,
  provenance: MotionProvenance | null,
): MediaAsset {
  const base = {
    id: asset.id,
    name: asset.name,
    mime: asset.mime,
    size: asset.size,
    rights: asset.rights,
  };
  if (asset.mime !== "video/mp4" || provenance === null) return base as MediaAsset;
  return { ...base, mime: "video/mp4", generated: { ...provenance } };
}
