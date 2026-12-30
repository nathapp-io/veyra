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
import type { MotionChoice, MotionFinish, QueueMotion } from "@veyra/contracts";
import { TopicsService } from "./topics.service";
import { TopicStorageUnavailableFilter } from "./topic-storage-unavailable.filter";
import { motionFinishPayload } from "./motion-lease";
import {
  isMotionBeat,
  isMotionSeed,
  isMotionWorkflow,
  motionDirection,
} from "./motion-view";
import { planVideoRange } from "./byte-range";

/** The one motion route prefix of a saved Video revision; P in the spec. */
const MOTION = ":id/outputs/Video/revisions/:revisionId/motion";

/**
 * The response headers of one private motion response. Headers are set after
 * the lookup succeeded, so a 404 keeps the application's JSON error body.
 */
interface BinaryReply {
  header(name: string, value: string): unknown;
  status(code: number): unknown;
}

/**
 * Private motion attempts of one saved Video revision. Reads allow a
 * historical board; every mutation is checked by the store against the current
 * head, so these routes only validate the wire shape and map the storage
 * outcome: a missing or foreign resource is 404, a domain conflict 409 and the
 * failed storage call the sanitized 503 of the shared filter.
 */
@Controller("topics")
@UseFilters(TopicStorageUnavailableFilter)
export class MotionController {
  constructor(private readonly topics: TopicsService) {}

  @Get(MOTION)
  async readMotion(
    @Param("id") id: string,
    @Param("revisionId") revisionId: string,
    @Res({ passthrough: true }) reply: BinaryReply,
  ) {
    const view = await this.topics.readMotion(canonicalUuid(id), canonicalUuid(revisionId));
    reply.header("Cache-Control", "no-store");
    return JsonResponse.Ok(view);
  }

  @Get(`${MOTION}/still/:assetId`)
  async previewStill(
    @Param("id") id: string,
    @Param("revisionId") revisionId: string,
    @Param("assetId") assetId: string,
    @Res({ passthrough: true }) reply: BinaryReply,
  ) {
    const bytes = await this.topics.motionStill(canonicalUuid(id), canonicalUuid(revisionId), canonicalUuid(assetId));
    reply.header("Cache-Control", "private, no-store");
    reply.header("X-Content-Type-Options", "nosniff");
    reply.header("Content-Type", stillMime(bytes));
    return bytes;
  }

  @Post(MOTION)
  @HttpCode(200)
  async queueMotion(
    @Param("id") id: string,
    @Param("revisionId") revisionId: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) reply: BinaryReply,
  ) {
    // The body is validated before the path, and both before the store sees
    // anything: an unusable request never reaches a storage call.
    const request = queueMotionRequest(body);
    const job = await this.topics.queueMotion(
      canonicalUuid(id),
      canonicalUuid(revisionId),
      request,
    );
    reply.header("Cache-Control", "no-store");
    return JsonResponse.Ok(job);
  }

  /**
   * The original still one motion job froze, served as private bytes of its
   * own image MIME that no cache may keep. It is readable as soon as the job
   * exists, so the creator can compare it with the clip before choosing.
   */
  @Get(`${MOTION}/:jobId/source`)
  async readSource(
    @Param("id") id: string,
    @Param("revisionId") revisionId: string,
    @Param("jobId") jobId: string,
    @Res({ passthrough: true }) reply: BinaryReply,
  ): Promise<Buffer> {
    const bytes = await this.topics.readMotionBytes(
      canonicalUuid(id),
      canonicalUuid(revisionId),
      canonicalUuid(jobId),
      "source",
    );
    reply.header("Content-Type", stillMime(bytes));
    reply.header("Cache-Control", "no-store");
    return bytes;
  }

  /**
   * One ready candidate — or the promoted bytes the job moved to a generated
   * asset — answered as private `video/mp4` with single byte range support.
   */
  @Get(`${MOTION}/:jobId/clip`)
  async readClip(
    @Param("id") id: string,
    @Param("revisionId") revisionId: string,
    @Param("jobId") jobId: string,
    @Headers("range") range: string | undefined,
    @Res({ passthrough: true }) reply: BinaryReply,
  ) {
    const bytes = await this.topics.readMotionBytes(
      canonicalUuid(id),
      canonicalUuid(revisionId),
      canonicalUuid(jobId),
      "clip",
    );
    reply.header("Accept-Ranges", "bytes");
    const plan =
      range === undefined ? { kind: "full" as const } : planVideoRange(range, bytes.length);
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

  /**
   * Selects or restores the clip of one ready motion job, answering the
   * updated view of the saved revision. The store rechecks identity,
   * eligibility and the expected slot atomically.
   */
  @Post(`${MOTION}/:jobId/choice`)
  @HttpCode(200)
  async chooseMotion(
    @Param("id") id: string,
    @Param("revisionId") revisionId: string,
    @Param("jobId") jobId: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) reply: BinaryReply,
  ) {
    const choice = choiceRequest(body);
    const view = await this.topics.chooseMotion(
      canonicalUuid(id),
      canonicalUuid(revisionId),
      canonicalUuid(jobId),
      choice,
    );
    reply.header("Cache-Control", "no-store");
    return JsonResponse.Ok(view);
  }
}

/**
 * The motion job routes the local worker calls. They hold no proxy: the
 * worker claims one queued job under a fresh lease and reports its own
 * terminal outcome.
 */
@Controller("motion-jobs")
@UseFilters(TopicStorageUnavailableFilter)
export class MotionJobsController {
  constructor(private readonly topics: TopicsService) {}

  @Post("claim")
  @HttpCode(200)
  async claim(
    @Body() body: unknown,
    @Res({ passthrough: true }) reply: BinaryReply,
  ) {
    exactKeys(body, []);
    const claim = await this.topics.claimMotion();
    // A claim carries the frozen still's private bytes, so no cache may keep it.
    reply.header("Cache-Control", "no-store");
    return JsonResponse.Ok(claim);
  }

  @Post(":jobId/finish")
  @HttpCode(200)
  async finish(
    @Param("jobId") jobId: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) reply: BinaryReply,
  ) {
    const id = canonicalUuid(jobId);
    const job = await this.topics.finishMotion(id, finishRequest(body));
    reply.header("Cache-Control", "no-store");
    return JsonResponse.Ok(job);
  }
}

/** The exact queue body of one deliberate motion request, nothing else. */
function queueMotionRequest(body: unknown): QueueMotion {
  const input = exactKeys(body, [
    "requestId",
    "beat",
    "sourceAssetId",
    "direction",
    "seed",
    "workflow",
    "allowTransfer",
  ]);
  const requestId = input.requestId;
  if (typeof requestId !== "string" || !isCanonicalUuid(requestId)) {
    throw new BadRequestException();
  }
  const beat = input.beat;
  if (!isMotionBeat(beat)) throw new BadRequestException();
  const sourceAssetId = input.sourceAssetId;
  if (typeof sourceAssetId !== "string" || !isCanonicalUuid(sourceAssetId)) {
    throw new BadRequestException();
  }
  const direction = motionDirection(input.direction);
  if (direction === null) throw new BadRequestException();
  const seed = input.seed;
  if (!isMotionSeed(seed)) throw new BadRequestException();
  const workflow = input.workflow;
  if (!isMotionWorkflow(workflow)) throw new BadRequestException();
  if (input.allowTransfer !== true) throw new BadRequestException();
  return { requestId, beat, sourceAssetId, direction, seed, workflow, allowTransfer: true };
}

/** The exact choice body: one documented action and the slot it replaces. */
function choiceRequest(body: unknown): MotionChoice {
  const input = exactKeys(body, ["action", "expectedAssetId"]);
  const action = input.action;
  if (action !== "use" && action !== "restore") throw new BadRequestException();
  const expectedAssetId = input.expectedAssetId;
  if (typeof expectedAssetId !== "string" || !isCanonicalUuid(expectedAssetId)) {
    throw new BadRequestException();
  }
  return { action, expectedAssetId };
}

/**
 * The exact finish body: one lease and either one complete clip as canonical
 * padded base64 of a structurally valid MP4 inside the decoded limit, or the
 * failure report's null. The clip is decoded here, before any store dispatch,
 * so a payload no job may store never reaches the store at all.
 */
function finishRequest(body: unknown): MotionFinish {
  const input = exactKeys(body, ["lease", "clipBase64"]);
  const lease = input.lease;
  if (typeof lease !== "string" || !isCanonicalUuid(lease)) {
    throw new BadRequestException();
  }
  const clipBase64 = input.clipBase64;
  if (clipBase64 !== null && typeof clipBase64 !== "string") {
    throw new BadRequestException();
  }
  const payload = motionFinishPayload({ lease, clipBase64 });
  if (payload.kind === "invalid") throw new BadRequestException();
  if (payload.kind === "tooLarge") throw new PayloadTooLargeException();
  return { lease, clipBase64 };
}

/** The image MIME of one stored still, read from its own signature. */
function stillMime(bytes: Buffer): string {
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return "image/png";
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg";
  }
  return "application/octet-stream";
}

/** An object with exactly these own keys, and nothing else. */
function exactKeys(value: unknown, keys: string[]): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new BadRequestException();
  }
  const actual = Object.keys(value);
  if (actual.length !== keys.length || keys.some((key) => !Object.hasOwn(value, key))) {
    throw new BadRequestException();
  }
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
