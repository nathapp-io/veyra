import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Post,
  Res,
  UseFilters,
} from "@nestjs/common";
import { JsonResponse } from "@nathapp/nestjs-common";
import type { FinishTake, QueueTake, SelectTake } from "@veyra/contracts";
import { TopicsService } from "./topics.service";
import { TopicStorageUnavailableFilter } from "./topic-storage-unavailable.filter";
import { decodeNarrationAudio } from "./narration-audio";
import { isNarrationBeat, isNarrationSeed, isNarrationSpeed, isNarrationTarget, isNarrationVoice } from "./narration-view";

/** The one narration route prefix of a saved Video revision; P in the spec. */
const NARRATION = ":id/outputs/Video/revisions/:revisionId/narration";

/** The response headers of one private recording: never cached, never sniffed. */
interface AudioReply {
  header(name: string, value: string): unknown;
}

/**
 * Private audition drafting of one saved Video revision. Reads allow a
 * historical board; every mutation is checked by the store against the
 * current head, so these routes only validate the wire shape and map the
 * storage outcome: a missing resource is 404, a domain conflict 409, a
 * recording no take may store 400 and a failed storage call the sanitized 503
 * of the shared filter.
 */
@Controller("topics")
@UseFilters(TopicStorageUnavailableFilter)
export class NarrationController {
  constructor(private readonly topics: TopicsService) {}

  @Get(NARRATION)
  async readNarration(@Param("id") id: string, @Param("revisionId") revisionId: string) {
    return JsonResponse.Ok(
      await this.topics.readNarration(canonicalUuid(id), canonicalUuid(revisionId)),
    );
  }

  @Post(NARRATION)
  @HttpCode(200)
  async queueTake(
    @Param("id") id: string,
    @Param("revisionId") revisionId: string,
    @Body() body: unknown,
  ) {
    // The body is validated before the path, and both before the store sees
    // anything: an unusable request never reaches a storage call.
    const request = queueTakeRequest(body);
    return JsonResponse.Ok(
      await this.topics.queueTake(canonicalUuid(id), canonicalUuid(revisionId), request),
    );
  }

  @Post(`${NARRATION}/selection`)
  @HttpCode(200)
  async selectTake(
    @Param("id") id: string,
    @Param("revisionId") revisionId: string,
    @Body() body: unknown,
  ) {
    const request = selectTakeRequest(body);
    return JsonResponse.Ok(
      await this.topics.selectTake(canonicalUuid(id), canonicalUuid(revisionId), request),
    );
  }

  /**
   * The recorded bytes of one ready take this revision's view shows. Only a
   * finished recording is answered here, and it is answered as raw
   * `audio/flac` that no cache may keep.
   */
  @Get(`${NARRATION}/takes/:takeId/audio`)
  async readTakeAudio(
    @Param("id") id: string,
    @Param("revisionId") revisionId: string,
    @Param("takeId") takeId: string,
    @Res({ passthrough: true }) reply: AudioReply,
  ): Promise<Buffer> {
    const bytes = await this.topics.readTakeAudio(
      canonicalUuid(id),
      canonicalUuid(revisionId),
      canonicalUuid(takeId),
    );
    // The headers are set here, after the lookup succeeded, so a 404 keeps the
    // error body of the application rather than a recording's content type.
    reply.header("Content-Type", "audio/flac");
    reply.header("Cache-Control", "no-store");
    return bytes;
  }
}

/**
 * The narration job routes the local worker calls. They hold no proxy: the
 * worker claims one queued take and reports its own terminal outcome.
 */
@Controller("narration-jobs")
@UseFilters(TopicStorageUnavailableFilter)
export class NarrationJobsController {
  constructor(private readonly topics: TopicsService) {}

  @Post("claim")
  @HttpCode(200)
  async claim(@Body() body: unknown) {
    exactKeys(body, []);
    return JsonResponse.Ok(await this.topics.claimTake());
  }

  @Post(":takeId/finish")
  @HttpCode(200)
  async finish(@Param("takeId") takeId: string, @Body() body: unknown) {
    const id = canonicalUuid(takeId);
    return JsonResponse.Ok(await this.topics.finishTake(id, finishTakeRequest(body)));
  }
}

/**
 * The exact queue body of one audition request, with every key present and
 * nothing else. The line travels as sent — whitespace included — so the store
 * compares it with the saved board's own line.
 */
function queueTakeRequest(body: unknown): QueueTake {
  const keys = ["id", "beat", "line", "voice", "seed"];
  if (body && typeof body === "object" && Object.hasOwn(body, "speed")) keys.push("speed");
  const input = exactKeys(body, keys);
  if ("speed" in input && !isNarrationSpeed(input.speed)) throw new BadRequestException();
  if (typeof input.id !== "string" || !isCanonicalUuid(input.id)) throw new BadRequestException();
  if (!isNarrationTarget(input.beat)) throw new BadRequestException();
  if (typeof input.line !== "string") throw new BadRequestException();
  if (!isNarrationVoice(input.voice)) throw new BadRequestException();
  if (!isNarrationSeed(input.seed)) throw new BadRequestException();
  return {
    id: input.id,
    beat: input.beat,
    line: input.line,
    voice: input.voice,
    seed: input.seed,
    ...(isNarrationSpeed(input.speed) ? { speed: input.speed } : {}),
  };
}

/** The exact selection body: one beat, one take id and the choice it replaces. */
function selectTakeRequest(body: unknown): SelectTake {
  const input = exactKeys(body, ["beat", "takeId", "expected"]);
  if (!isNarrationBeat(input.beat)) throw new BadRequestException();
  if (typeof input.takeId !== "string" || !isCanonicalUuid(input.takeId)) {
    throw new BadRequestException();
  }
  if (
    input.expected !== null &&
    (typeof input.expected !== "string" || !isCanonicalUuid(input.expected))
  ) {
    throw new BadRequestException();
  }
  return { beat: input.beat, takeId: input.takeId, expected: input.expected };
}

/**
 * The exact finish body: one lease and either one complete recording as
 * canonical padded base64 or the failure report's null. The recording is
 * decoded here, before any store dispatch, so a payload no take may store
 * never reaches the store at all.
 */
function finishTakeRequest(body: unknown): FinishTake {
  const input = exactKeys(body, ["lease", "audio"]);
  if (typeof input.lease !== "string" || !isCanonicalUuid(input.lease)) {
    throw new BadRequestException();
  }
  if (input.audio !== null) {
    if (typeof input.audio !== "string" || decodeNarrationAudio(input.audio) === null) {
      throw new BadRequestException();
    }
  }
  return { lease: input.lease, audio: input.audio };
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
