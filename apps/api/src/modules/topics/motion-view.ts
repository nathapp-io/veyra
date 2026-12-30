import type {
  MotionBeat,
  MotionJob,
  MotionState,
  MotionView,
  MotionWorkflow,
} from "@veyra/contracts";
import type { NarrationBoard } from "./narration-view";
import type { SavedSlots } from "./render-view";

/** The five visual beats a generated clip can replace, in scene order. */
export const MOTION_BEATS = ["Hook", "Setup", "Change", "Result", "Takeaway"] as const;

/** Default profile for existing jobs. */
export const MOTION_WORKFLOW: MotionWorkflow = "wan22-i2v-v1";

/** The longest direction a job may store, in code points after trimming. */
export const MAX_MOTION_DIRECTION_CODE_POINTS = 500;

/** The largest seed the 32-bit generator accepts. */
export const MAX_MOTION_SEED = 2147483647;

/** How long one running attempt's lease stays live without renewal. */
export const MOTION_LEASE_MS = 20 * 60_000;

/** The still formats a motion job can animate; footage and audio never are. */
export const MOTION_IMAGE_MIMES = ["image/png", "image/jpeg"] as const;

/**
 * One stored motion job as both stores hold it: the frozen inputs, the
 * lifecycle, and the request identity every replay compares. The lease and the
 * candidate bytes never leave storage.
 */
export interface StoredMotionJob {
  id: string;
  topicId: string;
  revisionId: string;
  beat: MotionBeat;
  sourceAssetId: string;
  /** The exact trimmed direction the creator confirmed. */
  direction: string;
  seed: number;
  workflow: MotionWorkflow;
  state: MotionState;
  /** The promoted generated asset; null until the creator first uses the clip. */
  assetId: string | null;
  /** The private lease of the running attempt; null unless running. */
  lease: string | null;
  /** When the running attempt's lease stops being live; null unless running. */
  leaseExpiresAt: Date | null;
  /** The request id this job answered, unique within its revision. */
  requestId: string;
  /** The canonical key of the normalized request, so a changed body conflicts. */
  requestKey: string;
  /** Insertion sequence: a revision's jobs read oldest first. */
  seq: number;
}

/**
 * The fields one queue request carries, as untrusted input. The wire rejects
 * anything else before a store sees it; checking here too keeps both stores
 * from ever admitting what the columns refuse.
 */
export interface MotionRequestFields {
  requestId: unknown;
  beat: unknown;
  sourceAssetId: unknown;
  direction: unknown;
  seed: unknown;
  workflow: unknown;
  allowTransfer: unknown;
}

/** One request both stores persist: validated, normalized and keyed. */
export interface MotionRequestInput {
  /** The canonical lowercase request id. */
  requestId: string;
  beat: MotionBeat;
  /** The canonical asset id, lowercased as PostgreSQL compares UUIDs. */
  sourceAssetId: string;
  /** The exact trimmed direction. */
  direction: string;
  seed: number;
  workflow: MotionWorkflow;
  /** The literal consent every job stores with its inputs. */
  allowTransfer: true;
  /** The canonical key of the normalized input every replay compares. */
  key: string;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Whether one beat name is one of the five a saved storyboard has. */
export function isMotionBeat(value: unknown): value is MotionBeat {
  return typeof value === "string" && (MOTION_BEATS as readonly string[]).includes(value);
}

/** Whether one seed is a whole number from 0 through 2147483647. */
export function isMotionSeed(value: unknown): value is number {
  return (
    typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= MAX_MOTION_SEED
  );
}

/** Whether one workflow name is the pinned version this build renders. */
export function isMotionWorkflow(value: unknown): value is MotionWorkflow {
  return value === MOTION_WORKFLOW || value === "wan22-5b-shift5-v1" || value === "wan22-a14b-v1";
}

/** Whether one MIME type is a still a motion job can animate. */
export function isMotionImageMime(mime: string | null): boolean {
  return mime !== null && (MOTION_IMAGE_MIMES as readonly string[]).includes(mime);
}

/**
 * Whether one string is storeable text: kept whitespace and all, but never a
 * NUL and never an unpaired surrogate, which no JSON document or database
 * column round-trips unchanged.
 */
function wellFormed(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(index + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return false;
      index += 1;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return false;
    }
  }
  return true;
}

/**
 * The exact trimmed direction one job stores, or null when the value is not
 * one it may hold: a non-string, a NUL or unpaired surrogate anywhere, or fewer
 * than one or more than 500 code points once trimmed.
 */
export function motionDirection(value: unknown): string | null {
  if (typeof value !== "string") return null;
  if (value.includes("\0") || !wellFormed(value)) return null;
  const trimmed = value.trim();
  const length = Array.from(trimmed).length;
  if (length < 1 || length > MAX_MOTION_DIRECTION_CODE_POINTS) return null;
  return trimmed;
}

/** One id as it compares, or null when it is not a UUID at all. */
function canonicalUuid(value: unknown): string | null {
  if (typeof value !== "string" || !UUID_PATTERN.test(value)) return null;
  return value.toLowerCase();
}

/**
 * Validates and normalizes one queue request, or null when the storage
 * representation cannot hold it. Two requests that differ only in UUID case or
 * direction padding are the identical normalized input, so both key alike.
 */
export function motionRequestInput(request: MotionRequestFields): MotionRequestInput | null {
  if (typeof request !== "object" || request === null) return null;
  const { beat, seed, workflow } = request;
  if (!isMotionBeat(beat) || !isMotionSeed(seed)) return null;
  if (!isMotionWorkflow(workflow) || request.allowTransfer !== true) return null;
  const requestId = canonicalUuid(request.requestId);
  const sourceAssetId = canonicalUuid(request.sourceAssetId);
  const direction = motionDirection(request.direction);
  if (requestId === null || sourceAssetId === null || direction === null) return null;
  return {
    requestId,
    beat,
    sourceAssetId,
    direction,
    seed,
    workflow,
    allowTransfer: true,
    key: motionRequestKey(beat, sourceAssetId, seed, workflow, direction),
  };
}

/**
 * The canonical key of one normalized request: beat, seed, workflow, source
 * and the trimmed direction in a fixed order. The direction comes last, so a
 * colon inside it can never be mistaken for a field boundary.
 */
function motionRequestKey(
  beat: MotionBeat,
  sourceAssetId: string,
  seed: number,
  workflow: MotionWorkflow,
  direction: string,
): string {
  return ["motion", beat, String(seed), workflow, sourceAssetId, direction].join(":");
}

/** Whether two ids name the same stored row, matching as PostgreSQL does. */
function sameId(left: string, right: string): boolean {
  return left.toLowerCase() === right.toLowerCase();
}

/** Everything one motion admission reads of the topic and its Video revision. */
export interface MotionAdmission {
  /** The stored topic and owned Video revision ids, canonical as persisted. */
  topicId: string;
  revisionId: string;
  /** The topic's current Video head, or null when it has none. */
  headRevisionId: string | null;
  /** Whether the topic is archived; an archived topic admits nothing. */
  archived: boolean;
  /** The saved board decoded from the revision text, or null when it does not. */
  board: NarrationBoard | null;
  /** Whether the brief behind the saved revision is flagged for review. */
  needsReview: boolean;
  /** The six saved slot values of the owned Video revision. */
  savedSlots: SavedSlots;
  /** The MIME type of every asset of the topic, keyed by canonical asset id. */
  assetMimes: ReadonlyMap<string, string>;
}

/** The inputs one admission freezes into its job. */
export interface FrozenMotion {
  beat: MotionBeat;
  /** The canonical saved asset id of the beat, never the submitted casing. */
  sourceAssetId: string;
  direction: string;
  seed: number;
  workflow: MotionWorkflow;
  /** The literal consent the creator gave, stored with the frozen inputs. */
  allowTransfer: true;
}

/** The outcome of checking one queue request against the revision it names. */
export type MotionQueuePlan =
  | { readonly conflict: true }
  | { readonly conflict: false; readonly frozen: FrozenMotion };

/**
 * Plans one admission, in the documented order: the active topic and the
 * current head of the saved board, the decoded board, the style's own rule
 * (only Color and Simple animate a still), an unflagged brief, then the still
 * the requested beat holds: it must exist, be the requested same-topic asset
 * and be a PNG or JPEG. Footage, an empty slot and a changed selection all
 * conflict, and nothing mutable is re-resolved after admission.
 */
export function planMotionQueue(
  admission: MotionAdmission,
  input: MotionRequestInput,
): MotionQueuePlan {
  if (admission.archived) return { conflict: true };
  if (admission.headRevisionId === null || !sameId(admission.headRevisionId, admission.revisionId)) {
    return { conflict: true };
  }
  if (admission.board === null) return { conflict: true };
  if (admission.board.style === "Documentary") return { conflict: true };
  if (admission.needsReview) return { conflict: true };
  const assigned = admission.savedSlots[input.beat];
  if (assigned === null || !sameId(assigned, input.sourceAssetId)) return { conflict: true };
  const mime = admission.assetMimes.get(assigned.toLowerCase()) ?? null;
  if (!isMotionImageMime(mime)) return { conflict: true };
  return {
    conflict: false,
    frozen: {
      beat: input.beat,
      sourceAssetId: assigned,
      direction: input.direction,
      seed: input.seed,
      workflow: input.workflow,
      allowTransfer: true,
    },
  };
}

/** Whether the stored job is the identical request under its used id. */
export function sameMotionRequest(job: StoredMotionJob, input: MotionRequestInput): boolean {
  return job.requestKey === input.key;
}

/**
 * Whether a running attempt's lease has stopped being live at `now`. The
 * deadline is reached, not passed: `now >= claim time + 20 minutes`. A running
 * row without a recorded deadline holds no live lease either.
 */
export function motionLeaseExpired(leaseExpiresAt: Date | null, now: Date): boolean {
  return leaseExpiresAt === null || now.getTime() >= leaseExpiresAt.getTime();
}

/**
 * The public state of one stored job at `now`: a running attempt whose lease
 * deadline has been reached reads as interrupted, every other state as stored.
 */
function motionStateAt(job: StoredMotionJob, now: Date): MotionState {
  if (job.state !== "running") return job.state;
  return motionLeaseExpired(job.leaseExpiresAt, now) ? "interrupted" : "running";
}

/** One stored job as the exact public shape at `now`, detached from storage. */
export function projectMotionJob(job: StoredMotionJob, now: Date): MotionJob {
  return {
    id: job.id,
    revisionId: job.revisionId,
    beat: job.beat,
    sourceAssetId: job.sourceAssetId,
    direction: job.direction,
    seed: job.seed,
    workflow: job.workflow,
    state: motionStateAt(job, now),
    assetId: job.assetId,
  };
}

/**
 * Projects one revision's view: its jobs oldest first by insertion sequence.
 * Every call returns detached copies of stored state.
 */
export function projectMotionView(
  revisionId: string,
  jobs: readonly StoredMotionJob[],
  now: Date,
): MotionView {
  return {
    revisionId,
    jobs: [...jobs]
      .sort((left, right) => left.seq - right.seq)
      .map((job) => projectMotionJob(job, now)),
  };
}
