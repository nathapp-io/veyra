/**
 * The private lease protocol of one motion job: which stored attempts a claim
 * may take, which frozen work is too stale to render, what version 1 claim a
 * worker receives, and which terminal transition a finish may store. Both
 * stores run these same plans, so the memory and PostgreSQL implementations
 * agree on every eligibility rule.
 *
 * Nothing here reads a mutable selection into a claim: the image a claim
 * serves is the still the job froze at admission, and a job whose frozen still
 * is no longer the beat's selection is failed instead of rendered.
 */
import type {
  MotionClaim,
  MotionClaimImage,
  MotionFinish,
} from "@veyra/contracts";
import {
  motionLeaseExpired,
  motionRequestInput,
  planMotionQueue,
  type MotionAdmission,
  type StoredMotionJob,
} from "./motion-view";

/** The largest clip one motion job may store, decoded: 10 MiB. */
export const MAX_MOTION_CLIP_BYTES = 10 * 1024 * 1024;

/** Canonical padded base64: the whole alphabet, padding only at the end. */
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

/** The top-level boxes a fast-start clip must carry, in any order. */
const MOTION_REQUIRED_BOXES = ["ftyp", "moov"] as const;

/** One decoded candidate clip, or why the clip may not be stored. */
export type MotionClipOutcome =
  | { readonly kind: "ok"; readonly clip: Buffer<ArrayBuffer> }
  | { readonly kind: "invalid" }
  | { readonly kind: "tooLarge" };

/**
 * Decodes and checks one candidate clip a finish carried. A clip is refused as
 * `invalid` when the value is missing, empty, not canonical base64, or not a
 * structurally complete MP4, and as `tooLarge` when its decoded length is past
 * the documented limit. The decoded length is checked before any format rule,
 * so an oversized clip is reported as such however malformed it is.
 */
export function decodeMotionClip(value: unknown): MotionClipOutcome {
  const clip = decodeBase64(value);
  if (clip === null) return { kind: "invalid" };
  if (clip.length > MAX_MOTION_CLIP_BYTES) return { kind: "tooLarge" };
  if (!isCompleteMotionClip(clip)) return { kind: "invalid" };
  return { kind: "ok", clip };
}

/**
 * The bytes one field carries, or null for anything a finish must not store:
 * a missing value, an empty string, malformed or non-canonical base64. The
 * payload is exactly what re-encoding the decoded bytes produces, so an
 * unpadded or non-zero pad-bit copy is refused.
 */
function decodeBase64(value: unknown): Buffer<ArrayBuffer> | null {
  if (typeof value !== "string" || value.length === 0) return null;
  if (value.length % 4 !== 0 || !BASE64.test(value)) return null;
  const bytes = Buffer.from(value, "base64");
  if (bytes.toString("base64") !== value) return null;
  return bytes;
}

/**
 * Whether the bytes are one sequence of complete top-level MP4 boxes that
 * includes ftyp, moov and at least one mdat carrying payload beyond its own
 * header. Box bounds are checked, so a size that reaches past the file, a box
 * smaller than its own header and a header cut in half all refuse the file,
 * and either moov order is accepted: the worker decides where moov sits.
 */
function isCompleteMotionClip(bytes: Buffer): boolean {
  const types = new Set<string>();
  let mdatPayload = false;
  let offset = 0;
  while (offset < bytes.length) {
    if (offset + 8 > bytes.length) return false;
    const declared = bytes.readUInt32BE(offset);
    const type = bytes.subarray(offset + 4, offset + 8).toString("latin1");
    let size: number;
    let header = 8;
    if (declared === 1) {
      // A 64-bit largesize follows the type instead of the 32-bit size.
      if (offset + 16 > bytes.length) return false;
      const large = bytes.readBigUInt64BE(offset + 8);
      if (large < 16n || large > BigInt(bytes.length - offset)) return false;
      size = Number(large);
      header = 16;
    } else if (declared === 0) {
      // A zero size means the box extends to the end of the file.
      size = bytes.length - offset;
    } else {
      size = declared;
    }
    if (size < header) return false;
    if (offset + size > bytes.length) return false;
    types.add(type);
    if (type === "mdat" && size > header) mdatPayload = true;
    offset += size;
  }
  return MOTION_REQUIRED_BOXES.every((type) => types.has(type)) && mdatPayload;
}

/** What one finish body carries, checked before any stored row is read. */
export type MotionFinishPayload =
  | { readonly kind: "failed" }
  | { readonly kind: "ready"; readonly clip: Buffer<ArrayBuffer> }
  | { readonly kind: "invalid" }
  | { readonly kind: "tooLarge" };

/**
 * Reads the body of one finish. A null clip is the worker's known failure and
 * stores no bytes; anything else must be canonical base64 of one complete MP4
 * inside the decoded limit. A body that names anything else — a path or a URL
 * included — is invalid.
 */
export function motionFinishPayload(finish: MotionFinish): MotionFinishPayload {
  if (typeof finish !== "object" || finish === null) return { kind: "invalid" };
  const raw = finish as { clipBase64?: unknown };
  if (raw.clipBase64 === null) return { kind: "failed" };
  const clip = decodeMotionClip(raw.clipBase64);
  return clip.kind === "ok" ? { kind: "ready", clip: clip.clip } : clip;
}

/**
 * Whether a stored job is claimable: only queued work. A running attempt holds
 * the beat until its lease deadline is reached, and an interrupted, ready or
 * failed job is never submitted again automatically.
 */
export function claimableMotionJob(job: StoredMotionJob): boolean {
  return job.state === "queued";
}

/**
 * Whether the stored job may still be rendered for its frozen still: the same
 * admission rules a fresh request has to meet, rechecked on the stored inputs.
 * An archived topic, a superseded head, an undecodable board, Documentary, a
 * flagged brief, a beat that no longer holds the frozen still or a source that
 * is not a still all make a queued job stale, and stale work is failed before
 * its bytes are ever exposed.
 */
export function motionJobAdmissible(admission: MotionAdmission, job: StoredMotionJob): boolean {
  const input = motionRequestInput({
    requestId: job.requestId,
    beat: job.beat,
    sourceAssetId: job.sourceAssetId,
    direction: job.direction,
    seed: job.seed,
    workflow: job.workflow,
    allowTransfer: true,
  });
  if (input === null) return false;
  return !planMotionQueue(admission, input).conflict;
}

/** The version 1 image of one claimed still, or null if it is not a still. */
export function motionClaimImage(mime: string | null, bytes: Buffer): MotionClaimImage | null {
  if (mime !== "image/png" && mime !== "image/jpeg") return null;
  return { mime, base64: Buffer.from(bytes).toString("base64") };
}

/**
 * The stored job as the exact version 1 claim a worker receives: the lease,
 * the frozen direction, seed and workflow beside the one bounded still. Every
 * value is detached from stored state.
 */
export function projectMotionClaim(
  job: StoredMotionJob,
  lease: string,
  image: MotionClaimImage,
): MotionClaim {
  return {
    version: 1,
    id: job.id,
    lease,
    workflow: job.workflow,
    direction: job.direction,
    seed: job.seed,
    image: { mime: image.mime, base64: image.base64 },
  };
}

/**
 * Whether the stored job is running under this exact live lease at `now`. A
 * queued, interrupted, ready or failed job holds no live lease, a lease of a
 * replaced attempt is not the job's own, and a lease whose deadline has been
 * reached is no longer live.
 */
export function motionLeaseLive(job: StoredMotionJob, lease: string, now: Date): boolean {
  if (job.state !== "running") return false;
  // A lease the worker sent is untrusted text: anything but the attempt's own
  // live lease value unlocks nothing.
  if (typeof lease !== "string" || job.lease === null) return false;
  if (job.lease.toLowerCase() !== lease.toLowerCase()) return false;
  return !motionLeaseExpired(job.leaseExpiresAt, now);
}

/** The terminal transition one finish stores, or the conflict that stops it. */
export type MotionFinishPlan =
  | { readonly conflict: true }
  | { readonly state: "ready"; readonly clip: Buffer<ArrayBuffer> }
  | { readonly state: "failed" };

/**
 * Plans one finish against the stored job the caller locked. Only the running
 * attempt of this exact live lease may finish, and only once: a queued,
 * interrupted, ready or failed job and a lease of a replaced or expired attempt
 * all conflict. A failure report stores no clip at all, and a success stores
 * its clip with the ready state. Neither ever touches a saved slot.
 */
export function planMotionFinish(
  job: StoredMotionJob,
  lease: string,
  payload: Extract<MotionFinishPayload, { kind: "ready" | "failed" }>,
  now: Date,
): MotionFinishPlan {
  if (!motionLeaseLive(job, lease, now)) return { conflict: true };
  return payload.kind === "ready"
    ? { state: "ready", clip: payload.clip }
    : { state: "failed" };
}
