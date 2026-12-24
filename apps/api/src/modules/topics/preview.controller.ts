import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Param,
  PayloadTooLargeException,
  Post,
  Res,
  UseFilters,
} from "@nestjs/common";
import { JsonResponse } from "@nathapp/nestjs-common";
import type {
  CutDecision,
  PreviewFinish,
  PreviewNarrationTakeIds,
  PreviewSoundtrack,
  PreviewVisualIds,
  QueuePreview,
} from "@veyra/contracts";
import { TopicsService } from "./topics.service";
import { TopicStorageUnavailableFilter } from "./topic-storage-unavailable.filter";
import { previewFinishPayload } from "./preview-lease";
import type { PreviewArtifactKind } from "./topic-store";

/** The one preview route prefix of a saved Video revision; P in the spec. */
const PREVIEWS = ":id/outputs/Video/revisions/:revisionId/previews";

/**
 * The response headers of one private preview response. Headers are set after
 * the lookup succeeded, so a 404 keeps the application's JSON error body.
 */
interface BinaryReply {
  header(name: string, value: string): unknown;
  status(code: number): unknown;
}

/**
 * Private composition previews of one saved Video revision. Reads allow a
 * historical board; every mutation is checked by the store against the current
 * head, so these routes only validate the wire shape and map the storage
 * outcome: a missing resource is 404, a domain conflict 409, a malformed or
 * oversized payload 400 or 413, and a failed storage call the sanitized 503 of
 * the shared filter.
 */
@Controller("topics")
@UseFilters(TopicStorageUnavailableFilter)
export class PreviewController {
  constructor(private readonly topics: TopicsService) {}

  @Get(PREVIEWS)
  async readPreview(@Param("id") id: string, @Param("revisionId") revisionId: string) {
    return JsonResponse.Ok(
      await this.topics.readPreview(canonicalUuid(id), canonicalUuid(revisionId)),
    );
  }

  @Post(PREVIEWS)
  @HttpCode(200)
  async queuePreview(
    @Param("id") id: string,
    @Param("revisionId") revisionId: string,
    @Body() body: unknown,
  ) {
    // The body is validated before the path, and both before the store sees
    // anything: an unusable request never reaches a storage call.
    const request = queuePreviewRequest(body);
    return JsonResponse.Ok(
      await this.topics.queuePreview(canonicalUuid(id), canonicalUuid(revisionId), request),
    );
  }

  /**
   * The stored MP4 of one ready preview, answered as private `video/mp4` that
   * no cache may keep. A single byte range is served for seeking, and a range
   * that cannot be satisfied is refused with its own Content-Range.
   */
  @Get(`${PREVIEWS}/:jobId/video`)
  async readVideo(
    @Param("id") id: string,
    @Param("revisionId") revisionId: string,
    @Param("jobId") jobId: string,
    @Headers("range") range: string | undefined,
    @Res({ passthrough: true }) reply: BinaryReply,
  ) {
    return this.readMedia(id, revisionId, jobId, "video", range, reply);
  }

  /** The stored WebVTT of one ready preview, answered as private bytes. */
  @Get(`${PREVIEWS}/:jobId/captions`)
  async readCaptions(
    @Param("id") id: string,
    @Param("revisionId") revisionId: string,
    @Param("jobId") jobId: string,
    @Res({ passthrough: true }) reply: BinaryReply,
  ) {
    return this.readMedia(id, revisionId, jobId, "captions", undefined, reply);
  }

  /**
   * The review of one ready cut: its stored decision, the first applicable
   * blocker and both capability flags. A blocked or historical cut still
   * reads its own projection; a job that has not finished is a conflict.
   */
  @Get(`${PREVIEWS}/:jobId/review`)
  async readReview(
    @Param("id") id: string,
    @Param("revisionId") revisionId: string,
    @Param("jobId") jobId: string,
    @Res({ passthrough: true }) reply: BinaryReply,
  ) {
    const review = await this.topics.readCutReview(
      canonicalUuid(id),
      canonicalUuid(revisionId),
      canonicalUuid(jobId),
    );
    reply.header("Cache-Control", "no-store");
    return JsonResponse.Ok(review);
  }

  /**
   * Records one approval or feedback on one ready cut and answers the updated
   * projection. The body is validated before the path, and both before the
   * store sees anything, so an unusable decision never reaches a storage call.
   */
  @Post(`${PREVIEWS}/:jobId/review`)
  @HttpCode(201)
  async decideCut(
    @Param("id") id: string,
    @Param("revisionId") revisionId: string,
    @Param("jobId") jobId: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) reply: BinaryReply,
  ) {
    const decision = cutDecisionRequest(body);
    const review = await this.topics.decideCut(
      canonicalUuid(id),
      canonicalUuid(revisionId),
      canonicalUuid(jobId),
      decision,
    );
    reply.header("Cache-Control", "no-store");
    return JsonResponse.Ok(review);
  }

  /** The complete MP4 of one approved ready cut, as an attachment. */
  @Get(`${PREVIEWS}/:jobId/export/video`)
  async exportVideo(
    @Param("id") id: string,
    @Param("revisionId") revisionId: string,
    @Param("jobId") jobId: string,
    @Res({ passthrough: true }) reply: BinaryReply,
  ): Promise<Buffer> {
    return this.exportCut(id, revisionId, jobId, "video", reply);
  }

  /** The complete WebVTT of one approved ready cut, as an attachment. */
  @Get(`${PREVIEWS}/:jobId/export/captions`)
  async exportCaptions(
    @Param("id") id: string,
    @Param("revisionId") revisionId: string,
    @Param("jobId") jobId: string,
    @Res({ passthrough: true }) reply: BinaryReply,
  ): Promise<Buffer> {
    return this.exportCut(id, revisionId, jobId, "captions", reply);
  }

  /**
   * One approved artifact of a still eligible cut, served whole. A Range
   * header is ignored on purpose: an export is never a partial file, and the
   * approval that admitted it is rechecked by the store on every read.
   */
  private async exportCut(
    id: string,
    revisionId: string,
    jobId: string,
    kind: PreviewArtifactKind,
    reply: BinaryReply,
  ): Promise<Buffer> {
    const canonicalJobId = canonicalUuid(jobId);
    const bytes = await this.topics.exportCut(
      canonicalUuid(id),
      canonicalUuid(revisionId),
      canonicalJobId,
      kind,
    );
    reply.header("Content-Type", kind === "video" ? VIDEO_CONTENT_TYPE : WEBVTT_CONTENT_TYPE);
    reply.header("Content-Disposition", exportDisposition(canonicalJobId, kind));
    reply.header("Cache-Control", "no-store");
    return bytes;
  }

  private async readMedia(
    id: string,
    revisionId: string,
    jobId: string,
    kind: PreviewArtifactKind,
    range: string | undefined,
    reply: BinaryReply,
  ) {
    const bytes = await this.topics.readPreviewMedia(
      canonicalUuid(id),
      canonicalUuid(revisionId),
      canonicalUuid(jobId),
      kind,
    );
    if (kind === "captions") {
      reply.header("Content-Type", WEBVTT_CONTENT_TYPE);
      reply.header("Cache-Control", "no-store");
      return bytes;
    }
    reply.header("Accept-Ranges", "bytes");
    const plan = range === undefined ? { kind: "full" as const } : planVideoRange(range, bytes.length);
    if (plan.kind === "unsatisfiable") {
      reply.status(416);
      reply.header("Content-Range", `bytes */${bytes.length}`);
      reply.header("Cache-Control", "no-store");
      return JsonResponse.Error(-416, "Range Not Satisfiable");
    }
    reply.header("Content-Type", "video/mp4");
    reply.header("Cache-Control", "no-store");
    if (plan.kind === "full") return bytes;
    const slice = bytes.subarray(plan.start, plan.end + 1);
    reply.status(206);
    reply.header("Content-Range", `bytes ${plan.start}-${plan.end}/${bytes.length}`);
    return slice;
  }
}

/** The WebVTT content type, with its UTF-8 charset. */
const WEBVTT_CONTENT_TYPE = "text/vtt; charset=utf-8";

/** The MP4 content type of one exported video. */
const VIDEO_CONTENT_TYPE = "video/mp4";

/** The longest note a feedback decision may carry, in Unicode code points. */
const MAX_NOTE_CODE_POINTS = 500;

/** The largest position a stored signed 32-bit millisecond column holds. */
const MAX_POSITION_MS = 2_147_483_647;

/** Whether every UTF-16 code unit belongs to a well-formed code point pair. */
function isWellFormedUnicode(value: string): boolean {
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

/** The attachment disposition naming the job's own exported file. */
function exportDisposition(jobId: string, kind: PreviewArtifactKind): string {
  return `attachment; filename="veyra-${jobId}.${kind === "video" ? "mp4" : "vtt"}"`;
}

/**
 * The exact review body: approval with no other field, or feedback carrying a
 * trimmed note of one to five hundred Unicode code points and an integer
 * millisecond position inside the stored signed 32-bit range. Approval and
 * feedback are disjoint, so any other field, any other status and any value
 * outside those ranges is a 400 before the store is asked anything. Whether
 * the position lies inside the caption timeline is the store's decision, and
 * comes back as its own 400.
 */
function cutDecisionRequest(body: unknown): CutDecision {
  if (body === null || typeof body !== "object" || Array.isArray(body)) {
    throw new BadRequestException();
  }
  const status = (body as { status?: unknown }).status;
  if (status === "Approved") {
    exactKeys(body, ["status"]);
    return { status: "Approved" };
  }
  if (status === "Changes requested") {
    const input = exactKeys(body, ["status", "note", "positionMs"]);
    if (typeof input.note !== "string") throw new BadRequestException();
    const note = input.note.trim();
    // PostgreSQL TEXT cannot store NUL, and ill-formed UTF-16 cannot round-trip
    // through its UTF-8 text or the memory store consistently: refuse both
    // before any storage call sees the note.
    if (note.includes("\u0000") || !isWellFormedUnicode(note)) {
      throw new BadRequestException();
    }
    const length = [...note].length;
    if (length < 1 || length > MAX_NOTE_CODE_POINTS) throw new BadRequestException();
    const positionMs = input.positionMs;
    if (
      typeof positionMs !== "number" ||
      !Number.isInteger(positionMs) ||
      positionMs < 0 ||
      positionMs > MAX_POSITION_MS
    ) {
      throw new BadRequestException();
    }
    return { status: "Changes requested", note, positionMs };
  }
  throw new BadRequestException();
}

/** What one Range header asks of a video of a known length. */
type VideoRangePlan =
  | { readonly kind: "full" }
  | { readonly kind: "partial"; readonly start: number; readonly end: number }
  | { readonly kind: "unsatisfiable" };

/**
 * Plans one single byte range of a video. Only the `bytes` unit in its single
 * range form is understood: an unknown unit, a list of ranges or a malformed
 * specifier is ignored, so the whole video is served. A syntactically valid
 * range that starts past the end, or a zero suffix, can never be satisfied.
 */
function planVideoRange(header: string, length: number): VideoRangePlan {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (match === null) return { kind: "full" };
  const [, first, last] = match;
  if (first === "" && last === "") return { kind: "full" };
  if (first === "") {
    // A suffix range: the last N bytes, or the whole video when N exceeds it.
    const suffix = Number(last);
    if (!Number.isSafeInteger(suffix)) return { kind: "full" };
    if (suffix === 0 || length === 0) return { kind: "unsatisfiable" };
    return { kind: "partial", start: Math.max(0, length - suffix), end: length - 1 };
  }
  const start = Number(first);
  if (!Number.isSafeInteger(start)) return { kind: "unsatisfiable" };
  if (start >= length) return { kind: "unsatisfiable" };
  if (last === "") return { kind: "partial", start, end: length - 1 };
  const end = Number(last);
  if (!Number.isSafeInteger(end)) {
    // A decimal end past the safe-integer range is larger than any stored
    // video, so it clamps to the last byte like any oversized end.
    return { kind: "partial", start, end: length - 1 };
  }
  // A range whose last position precedes its first is not a range: ignore it.
  if (end < start) return { kind: "full" };
  return { kind: "partial", start, end: Math.min(end, length - 1) };
}

/**
 * The preview job routes the local worker calls. They hold no proxy: the
 * worker claims one queued job, downloads the inputs its frozen manifest
 * names, renews its lease and reports its own terminal outcome.
 */
@Controller("preview-jobs")
@UseFilters(TopicStorageUnavailableFilter)
export class PreviewJobsController {
  constructor(private readonly topics: TopicsService) {}

  @Post("claim")
  @HttpCode(200)
  async claim(@Body() body: unknown) {
    exactKeys(body, []);
    return JsonResponse.Ok(await this.topics.claimPreview());
  }

  @Post(":jobId/inputs/:index")
  @HttpCode(200)
  async readInput(
    @Param("jobId") jobId: string,
    @Param("index") index: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) reply: BinaryReply,
  ): Promise<Buffer> {
    const id = canonicalUuid(jobId);
    const at = inputIndex(index);
    const lease = leaseOf(body);
    const bytes = await this.topics.readPreviewInput(id, lease, at);
    // Only the claimed attempt's live lease reads these bytes: answer them as
    // raw private bytes no cache may keep.
    reply.header("Content-Type", "application/octet-stream");
    reply.header("Cache-Control", "no-store");
    return bytes;
  }

  @Post(":jobId/renew")
  @HttpCode(200)
  async renew(@Param("jobId") jobId: string, @Body() body: unknown) {
    const id = canonicalUuid(jobId);
    const lease = leaseOf(body);
    return JsonResponse.Ok(await this.topics.renewPreview(id, lease));
  }

  @Post(":jobId/finish")
  @HttpCode(200)
  async finish(@Param("jobId") jobId: string, @Body() body: unknown) {
    const id = canonicalUuid(jobId);
    return JsonResponse.Ok(await this.topics.finishPreview(id, finishRequest(body)));
  }
}

/** The five ordered visual beats every preview tuple carries. */
const FIVE = 5;

/** The exact queue body: one request id, five visual slots and a soundtrack. */
function queuePreviewRequest(body: unknown): QueuePreview {
  const input = exactKeys(body, ["requestId", "visuals", "soundtrack"]);
  if (typeof input.requestId !== "string" || !isCanonicalUuid(input.requestId)) {
    throw new BadRequestException();
  }
  return {
    requestId: input.requestId,
    visuals: visualIds(input.visuals),
    soundtrack: soundtrack(input.soundtrack),
  };
}

/** Five ordered visual slots: null leaves a slot empty for Simple. */
function visualIds(value: unknown): PreviewVisualIds {
  if (!Array.isArray(value) || value.length !== FIVE) throw new BadRequestException();
  return value.map((slot) => {
    if (slot === null) return null;
    if (typeof slot !== "string" || !isCanonicalUuid(slot)) throw new BadRequestException();
    return slot;
  }) as PreviewVisualIds;
}

/** The one soundtrack variant a request names, with no other keys. */
function soundtrack(value: unknown): PreviewSoundtrack {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new BadRequestException();
  }
  const { kind } = value as { kind: unknown };
  if (kind === "silent") {
    exactKeys(value, ["kind"]);
    return { kind: "silent" };
  }
  if (kind === "wav") {
    const input = exactKeys(value, ["kind", "assetId"]);
    if (typeof input.assetId !== "string" || !isCanonicalUuid(input.assetId)) {
      throw new BadRequestException();
    }
    return { kind: "wav", assetId: input.assetId };
  }
  if (kind === "narration") {
    const input = exactKeys(value, ["kind", "takeIds"]);
    const takeIds = input.takeIds;
    if (!Array.isArray(takeIds) || takeIds.length !== FIVE) throw new BadRequestException();
    const ids = takeIds.map((id) => {
      if (typeof id !== "string" || !isCanonicalUuid(id)) throw new BadRequestException();
      return id;
    });
    return { kind: "narration", takeIds: ids as PreviewNarrationTakeIds };
  }
  throw new BadRequestException();
}

/**
 * The exact finish body: one lease and either one sanitized failure code or
 * the complete artifact pair as canonical base64. The pair is decoded and
 * checked here, before any store call, so a malformed pair is 400 and an
 * oversized one is 413 without a storage attempt.
 */
function finishRequest(body: unknown): PreviewFinish {
  if (body === null || typeof body !== "object" || Array.isArray(body)) {
    throw new BadRequestException();
  }
  const failure = hasExactKeys(body, ["lease", "error"]);
  const artifacts = hasExactKeys(body, ["lease", "mp4", "vtt"]);
  if (!failure && !artifacts) throw new BadRequestException();
  const input = body as Record<string, unknown>;
  if (typeof input.lease !== "string" || !isCanonicalUuid(input.lease)) {
    throw new BadRequestException();
  }
  if (failure) {
    if (typeof input.error !== "string") throw new BadRequestException();
    const payload = previewFinishPayload({ lease: input.lease, error: input.error } as PreviewFinish);
    if (payload.kind !== "failed") throw new BadRequestException();
    return { lease: input.lease, error: payload.error };
  }
  if (typeof input.mp4 !== "string" || typeof input.vtt !== "string") {
    throw new BadRequestException();
  }
  const payload = previewFinishPayload({ lease: input.lease, mp4: input.mp4, vtt: input.vtt });
  if (payload.kind === "invalid") throw new BadRequestException();
  if (payload.kind === "tooLarge") throw new PayloadTooLargeException();
  if (payload.kind !== "ready") throw new BadRequestException();
  return {
    lease: input.lease,
    mp4: payload.mp4.toString("base64"),
    vtt: payload.vtt.toString("base64"),
  };
}

/** The exact lease body of an input read or renewal. */
function leaseOf(body: unknown): string {
  const input = exactKeys(body, ["lease"]);
  if (typeof input.lease !== "string" || !isCanonicalUuid(input.lease)) {
    throw new BadRequestException();
  }
  return input.lease;
}

/** The zero-based manifest index of an input, as a canonical decimal. */
function inputIndex(raw: string): number {
  if (!/^(?:0|[1-9][0-9]*)$/.test(raw)) throw new BadRequestException();
  const index = Number(raw);
  if (!Number.isSafeInteger(index)) throw new BadRequestException();
  return index;
}

/** An object with exactly these own keys, and nothing else. */
function hasExactKeys(value: unknown, keys: string[]): boolean {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const actual = Object.keys(value);
  return actual.length === keys.length && keys.every((key) => Object.hasOwn(value, key));
}

function exactKeys(value: unknown, keys: string[]): Record<string, unknown> {
  if (!hasExactKeys(value, keys)) throw new BadRequestException();
  return value as Record<string, unknown>;
}

/** The wire carries canonical lowercase UUIDs only. */
function isCanonicalUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);
}

function canonicalUuid(value: string): string {
  if (!isCanonicalUuid(value)) throw new BadRequestException();
  return value;
}
