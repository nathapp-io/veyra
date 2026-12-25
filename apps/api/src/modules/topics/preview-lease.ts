/**
 * The private lease protocol of one preview job: which attempts a claim may
 * take, what the version 1 manifest of a claimed job names, and which terminal
 * transition a finish may store. Both stores run these same plans, so the
 * memory and PostgreSQL implementations agree on every eligibility rule.
 *
 * Nothing here reads mutable selections: a claim describes the inputs the job
 * froze at admission, so a later edit, reassignment or narration choice never
 * reaches a running attempt.
 */
import type {
  PreviewBoard,
  PreviewClaim,
  PreviewErrorCode,
  PreviewFinish,
  PreviewInputDescriptor,
  PreviewNarrationTakeIds,
  PreviewSoundtrack,
  PreviewVisualIds,
} from "@veyra/contracts";
import { NARRATION_BEATS } from "./narration-view";
import { decodePreviewArtifacts } from "./preview-artifacts";
import { previewLeaseExpired, type StoredPreviewJob } from "./preview-view";

/** How long one claimed preview attempt holds its lease without renewal. */
export const PREVIEW_LEASE_MS = 60_000;

/**
 * How many claims one job may use up. A worker that dies or loses its
 * connection leaves its job running until the lease ends, and the next claim
 * takes it over; a job that keeps ending that way is failed instead, so it
 * cannot keep every job behind it waiting.
 */
export const MAX_PREVIEW_ATTEMPTS = 3;

/** One frozen input reference: its namespace and its stored id. */
export interface PreviewInputRef {
  source: "media" | "take";
  id: string;
}

/**
 * The distinct frozen references of one job in first-use order: the five
 * visual slots Hook through Takeaway, then the soundtrack. An empty slot names
 * nothing, and one (source, id) pair appears once however often the job refers
 * to it. A media asset and a take that share a UUID are two references, since
 * each resolves in its own namespace.
 */
export function previewInputRefs(
  job: Pick<StoredPreviewJob, "visuals" | "soundtrack">,
): PreviewInputRef[] {
  const refs: PreviewInputRef[] = [];
  const seen = new Set<string>();
  const add = (source: PreviewInputRef["source"], id: string | null): void => {
    if (id === null) return;
    const key = `${source}:${id.toLowerCase()}`;
    if (seen.has(key)) return;
    seen.add(key);
    refs.push({ source, id });
  };
  for (let index = 0; index < NARRATION_BEATS.length; index += 1) {
    add("media", job.visuals[index]);
  }
  if (job.soundtrack.kind === "wav") add("media", job.soundtrack.assetId);
  if (job.soundtrack.kind === "narration") {
    for (const id of job.soundtrack.takeIds) add("take", id);
  }
  return refs;
}

/** One resolved frozen reference: the stored MIME type and byte length. */
export interface PreviewInputSource {
  mime: string;
  bytes: number;
}

/**
 * The ordered descriptors of one claim, resolved from the frozen references.
 * A reference that no longer resolves to stored bytes is a damaged row, so
 * this throws instead of building a manifest the worker could not download:
 * media imports and finished recordings are immutable, so a job a store
 * admitted always resolves.
 */
export function previewInputManifest(
  refs: readonly PreviewInputRef[],
  resolve: (ref: PreviewInputRef) => PreviewInputSource | null,
): PreviewInputDescriptor[] {
  return refs.map((ref) => descriptorOf(ref, resolve(ref)));
}

/** One descriptor of the exact shape its namespace carries. */
function descriptorOf(
  ref: PreviewInputRef,
  source: PreviewInputSource | null,
): PreviewInputDescriptor {
  if (source === null || !Number.isInteger(source.bytes) || source.bytes < 0) {
    throw new TypeError(`Frozen preview ${ref.source} ${ref.id} has no stored bytes`);
  }
  if (ref.source === "take") {
    if (source.mime !== "audio/flac") {
      throw new TypeError(`Frozen preview take ${ref.id} is ${source.mime}`);
    }
    return { source: "take", id: ref.id, mime: "audio/flac", bytes: source.bytes };
  }
  if (
    source.mime !== "image/png" &&
    source.mime !== "image/jpeg" &&
    source.mime !== "video/mp4" &&
    source.mime !== "audio/wav"
  ) {
    throw new TypeError(`Frozen preview media ${ref.id} is ${source.mime}`);
  }
  return { source: "media", id: ref.id, mime: source.mime, bytes: source.bytes };
}

/**
 * One stored job as the exact version 1 claim a worker receives: its frozen
 * board, visuals and soundtrack beside the lease and the ordered inputs. Every
 * value is detached from stored state.
 */
export function projectPreviewClaim(
  job: StoredPreviewJob,
  lease: string,
  inputs: readonly PreviewInputDescriptor[],
): PreviewClaim {
  return {
    version: 1,
    id: job.id,
    topicId: job.topicId,
    revisionId: job.revisionId,
    lease,
    board: copyBoard(job.board),
    visuals: [...job.visuals] as PreviewVisualIds,
    soundtrack: copySoundtrack(job.soundtrack),
    inputs: inputs.map((descriptor) => ({ ...descriptor })),
  };
}

/** A detached copy of one frozen board. */
function copyBoard(board: PreviewBoard): PreviewBoard {
  return {
    style: board.style,
    scenes: board.scenes.map((scene) => ({ ...scene })) as PreviewBoard["scenes"],
  };
}

/** A detached copy of one frozen soundtrack. */
function copySoundtrack(soundtrack: PreviewSoundtrack): PreviewSoundtrack {
  if (soundtrack.kind !== "narration") return { ...soundtrack };
  return { kind: "narration", takeIds: [...soundtrack.takeIds] as PreviewNarrationTakeIds };
}

/**
 * Whether one claim may take a stored job at `now`: a queued job, or a running
 * one whose attempt lease has expired. Ready and failed are terminal and are
 * never claimed, however long ago their lease deadline was.
 */
export function previewClaimEligible(job: StoredPreviewJob, now: Date): boolean {
  return (
    job.state === "queued" ||
    (job.state === "running" && previewLeaseExpired(job.leaseExpiresAt, now))
  );
}

/** What a claim stores for a job whose every attempt was abandoned. */
export const ABANDONED_PREVIEW = {
  state: "failed",
  error: "worker",
  lease: null,
  leaseExpiresAt: null,
} as const;

/**
 * Whether a claimable job has already used up its attempts. The claim that
 * finds it stores `ABANDONED_PREVIEW` and looks for the next job.
 */
export function previewAttemptsSpent(job: StoredPreviewJob): boolean {
  return job.state === "running" && job.attempts >= MAX_PREVIEW_ATTEMPTS;
}

/**
 * Whether the stored job is running under this exact live lease at `now`. A
 * queued, ready or failed job holds no live lease, a lease of a replaced
 * attempt is not the job's own, and a lease whose deadline has been reached is
 * no longer live.
 */
export function previewLeaseLive(job: StoredPreviewJob, lease: string, now: Date): boolean {
  if (job.state !== "running") return false;
  // A lease the worker sent is untrusted text: anything but the attempt's own
  // live lease value unlocks nothing.
  if (typeof lease !== "string" || job.lease === null) return false;
  if (job.lease.toLowerCase() !== lease.toLowerCase()) return false;
  return !previewLeaseExpired(job.leaseExpiresAt, now);
}

/** Whether two stored ids name the same row, matching as PostgreSQL does. */
export function samePreviewId(left: string | null, right: string | null): boolean {
  return (
    typeof left === "string" &&
    typeof right === "string" &&
    left.toLowerCase() === right.toLowerCase()
  );
}

/** The five sanitized failure codes a finish may report. */
const PREVIEW_ERROR_CODES: readonly string[] = ["media", "duration", "limit", "tooling", "worker"];

/** What one finish body carries, checked before any stored row is read. */
export type PreviewFinishPayload =
  | { readonly kind: "failed"; readonly error: PreviewErrorCode }
  | { readonly kind: "ready"; readonly mp4: Buffer<ArrayBuffer>; readonly vtt: Buffer<ArrayBuffer> }
  | { readonly kind: "invalid" }
  | { readonly kind: "tooLarge" };

/**
 * Reads the body of one finish. A failure report names exactly one of the five
 * sanitized codes and carries no artifact; a success carries the MP4 and
 * WebVTT pair as canonical base64, decoded and checked here. A body that mixes
 * the two, names an unknown code, or names anything else — a path or a URL
 * included — is invalid.
 */
export function previewFinishPayload(finish: PreviewFinish): PreviewFinishPayload {
  const raw = finish as { error?: unknown; mp4?: unknown; vtt?: unknown };
  if (raw.error !== undefined) {
    if (raw.mp4 !== undefined || raw.vtt !== undefined) return { kind: "invalid" };
    if (typeof raw.error !== "string" || !PREVIEW_ERROR_CODES.includes(raw.error)) {
      return { kind: "invalid" };
    }
    return { kind: "failed", error: raw.error as PreviewErrorCode };
  }
  const artifacts = decodePreviewArtifacts(raw.mp4, raw.vtt);
  if (artifacts.kind === "tooLarge") return { kind: "tooLarge" };
  if (artifacts.kind === "invalid") return { kind: "invalid" };
  return { kind: "ready", mp4: artifacts.mp4, vtt: artifacts.vtt };
}

/** The terminal transition one finish stores, or the conflict that stops it. */
export type PreviewFinishPlan =
  | { readonly conflict: true }
  | { readonly state: "ready"; readonly mp4: Buffer<ArrayBuffer>; readonly vtt: Buffer<ArrayBuffer> }
  | { readonly state: "failed"; readonly error: PreviewErrorCode };

/**
 * Plans one finish against the stored job the caller locked. Only the running
 * attempt of this exact live lease may finish, and only once: a queued, ready
 * or failed job and a lease of a replaced or expired attempt all conflict. A
 * failure report stores no artifact at all, so a failed attempt is never
 * playable, and a success stores its pair with the ready state.
 */
export function planPreviewFinish(
  job: StoredPreviewJob,
  lease: string,
  payload: Extract<PreviewFinishPayload, { kind: "ready" | "failed" }>,
  now: Date,
): PreviewFinishPlan {
  if (!previewLeaseLive(job, lease, now)) return { conflict: true };
  return payload.kind === "ready"
    ? { state: "ready", mp4: payload.mp4, vtt: payload.vtt }
    : { state: "failed", error: payload.error };
}
