import { BadRequestException, Body, Controller, Get, HttpCode, Param, Patch, Post, Query, UseFilters } from "@nestjs/common";
import { JsonResponse } from "@nathapp/nestjs-common";
import { length } from "class-validator";
import type { DecisionInput, OutputKind, SaveRevisionInput } from "@veyra/contracts";
import { TopicsService } from "./topics.service";
import { CreateTopicDto } from "./create-topic.dto";
import { TopicStorageUnavailableFilter } from "./topic-storage-unavailable.filter";

@Controller("topics")
@UseFilters(TopicStorageUnavailableFilter)
export class TopicsController {
  constructor(private readonly topics: TopicsService) {}

  @Get()
  async list(@Query("archived") archived?: string | string[]) {
    if (archived === undefined) {
      return JsonResponse.Ok(await this.topics.list());
    }
    if (typeof archived !== "string" || (archived !== "true" && archived !== "false")) {
      throw new BadRequestException();
    }
    return JsonResponse.Ok(await this.topics.list(archived === "true"));
  }

  @Get(":id/research")
  async research(@Param("id") id: string) {
    return JsonResponse.Ok(await this.topics.research(uuid(id)));
  }

  @Get(":id/brief")
  async readBrief(@Param("id") id: string) {
    return JsonResponse.Ok(await this.topics.readBrief(uuid(id)));
  }

  @Get(":id/outputs/:kind/revisions")
  async readRevisions(@Param("id") id: string, @Param("kind") rawKind: string) {
    const topicId = uuid(id);
    const kind = outputKind(rawKind);
    return JsonResponse.Ok(await this.topics.readRevisions(topicId, kind));
  }

  @Post(":id/outputs/:kind/revisions")
  @HttpCode(201)
  async saveRevision(@Param("id") id: string, @Param("kind") rawKind: string, @Body() body: unknown) {
    const topicId = uuid(id);
    const kind = outputKind(rawKind);
    const input = fields(body, ["snapshotId", "expectedHeadId", "text"]);
    if (typeof input.snapshotId !== "string" || !isUuid(input.snapshotId) ||
        (input.expectedHeadId !== null && (typeof input.expectedHeadId !== "string" || !isUuid(input.expectedHeadId)))) {
      throw new BadRequestException();
    }
    const text = revisionText(input.text);
    const save: SaveRevisionInput = {
      snapshotId: input.snapshotId.toLowerCase(),
      expectedHeadId: input.expectedHeadId === null ? null : (input.expectedHeadId as string).toLowerCase(),
      text,
    };
    return JsonResponse.Ok(await this.topics.saveRevision(topicId, kind, save));
  }

  @Post(":id/outputs/:kind/decisions")
  @HttpCode(201)
  async recordDecision(@Param("id") id: string, @Param("kind") rawKind: string, @Body() body: unknown) {
    const topicId = uuid(id);
    const kind = outputKind(rawKind);
    const input = decisionInput(body);
    return JsonResponse.Ok(await this.topics.recordDecision(topicId, kind, input));
  }

  @Post(":id/brief")
  @HttpCode(201)
  async freezeBrief(@Param("id") id: string, @Body() body: unknown) {
    const topicId = uuid(id);
    const { direction, previewToken } = fields(body, ["direction", "previewToken"]);
    if (typeof direction !== "string" || typeof previewToken !== "string" ||
        !/^[0-9a-f]{64}$/.test(previewToken) || !validDirection(direction)) {
      throw new BadRequestException();
    }
    return JsonResponse.Ok(await this.topics.freezeBrief(topicId, {
      direction: direction.trim(), previewToken,
    }));
  }

  @Post(":id/sources")
  async addSource(@Param("id") id: string, @Body() body: unknown) {
    const { kind, value } = fields(body, ["kind", "value"]);
    if (kind !== "url" && kind !== "citation") throw new BadRequestException();
    const trimmed = evidenceText(value, kind === "url" ? 2048 : 1000);
    if (kind === "url" && !validUrl(trimmed)) throw new BadRequestException();
    return JsonResponse.Ok(await this.topics.addSource(uuid(id), { kind, value: trimmed }));
  }

  @Post(":id/claims")
  async addClaim(@Param("id") id: string, @Body() body: unknown) {
    const { sourceId, text } = fields(body, ["sourceId", "text"]);
    return JsonResponse.Ok(await this.topics.addClaim(uuid(id), {
      sourceId: uuid(sourceId), text: evidenceText(text, 1000),
    }));
  }

  @Patch(":id/claims/:claimId")
  async setClaimStatus(@Param("id") id: string, @Param("claimId") claimId: string, @Body() body: unknown) {
    const { status } = fields(body, ["status"]);
    if (status !== "open" && status !== "verified" && status !== "disputed") throw new BadRequestException();
    return JsonResponse.Ok(await this.topics.setClaimStatus(uuid(id), uuid(claimId), status));
  }

  @Patch(":id")
  async patch(@Param("id") id: string, @Body() body: unknown) {
    if (!isUuid(id) || !isPatchChange(body)) {
      throw new BadRequestException();
    }
    const change = "title" in body ? { title: body.title.trim() } : { archived: body.archived };
    // PostgreSQL stores UUIDs canonically, so lowercase before either store
    // performs the lookup; the memory store compares canonically as well.
    return JsonResponse.Ok(await this.topics.patchTopic(id.toLowerCase(), change));
  }

  @Post()
  async create(@Body() input: CreateTopicDto) {
    return JsonResponse.Ok(await this.topics.create(input));
  }
}

function outputKind(value: string): OutputKind {
  if (value !== "Post" && value !== "Video") throw new BadRequestException();
  return value;
}

function revisionText(value: unknown): string {
  if (typeof value !== "string" || value.includes("\0") || !isWellFormedUnicode(value)) {
    throw new BadRequestException();
  }
  const points = Array.from(value).length;
  if (points < 1 || points > 4000 || value.trim().length === 0) throw new BadRequestException();
  return value.trim();
}

/**
 * One of the three accepted decision bodies: a submission, an approval or a
 * change request. The key set is exact, so a note is refused on a submission
 * or approval even when it is empty or null, and required for a change request.
 */
function decisionInput(body: unknown): DecisionInput {
  if (body === null || typeof body !== "object" || Array.isArray(body)) {
    throw new BadRequestException();
  }
  const { status } = body as { status?: unknown };
  // A change request is the only body that carries a note; every other status
  // (including an unknown one) must have exactly the two shared keys.
  const input = fields(body, status === "Changes requested"
    ? ["revisionId", "status", "note"]
    : ["revisionId", "status"]);
  if (typeof input.revisionId !== "string" || !isUuid(input.revisionId)) {
    throw new BadRequestException();
  }
  // PostgreSQL stores UUIDs canonically, so lowercase before the store looks
  // the revision up; the memory store compares the same way.
  const revisionId = input.revisionId.toLowerCase();
  if (input.status === "In review") return { revisionId, status: input.status };
  if (input.status === "Approved") return { revisionId, status: input.status };
  if (input.status !== "Changes requested") throw new BadRequestException();
  return { revisionId, status: input.status, note: decisionNote(input.note) };
}

/**
 * A change reason: 1-500 code points of the raw text before trimming, nonblank
 * after it, with no NUL and no unpaired surrogate. The stored note is trimmed.
 */
function decisionNote(value: unknown): string {
  if (typeof value !== "string" || value.includes("\0") || !isWellFormedUnicode(value)) {
    throw new BadRequestException();
  }
  const points = Array.from(value).length;
  if (points < 1 || points > 500 || value.trim().length === 0) throw new BadRequestException();
  return value.trim();
}

function isUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

function isPatchChange(value: unknown): value is { title: string } | { archived: boolean } {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const keys = Object.keys(value);
  if (keys.length !== 1) return false;
  if (keys[0] === "archived") return typeof (value as { archived?: unknown }).archived === "boolean";
  if (keys[0] !== "title") return false;
  const title = (value as { title?: unknown }).title;
  return typeof title === "string" && validTitle(title);
}

function validTitle(title: string): boolean {
  if (title.includes("\0") || !isWellFormedUnicode(title)) return false;
  // Reuse the creation @Length predicate so supplementary characters and
  // presentation sequences (for example U+FE0F) count the same way.
  return length(title, 1, 160) && title.trim().length > 0;
}

function validDirection(value: string): boolean {
  if (value.includes("\0") || !isWellFormedUnicode(value)) return false;
  const points = Array.from(value).length;
  return points >= 1 && points <= 4000 && value.trim().length > 0;
}

function isWellFormedUnicode(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(i + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return false;
      i += 1;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return false;
    }
  }
  return true;
}

function uuid(value: unknown): string {
  if (typeof value !== "string" || !isUuid(value)) throw new BadRequestException();
  return value.toLowerCase();
}

function fields(body: unknown, names: string[]): Record<string, unknown> {
  if (!body || typeof body !== "object" || Array.isArray(body) ||
      Object.keys(body).length !== names.length || names.some(name => !Object.hasOwn(body, name))) {
    throw new BadRequestException();
  }
  return body as Record<string, unknown>;
}

function evidenceText(value: unknown, max: number): string {
  if (typeof value !== "string" || !value.trim() || value.includes("\0") ||
      !isWellFormedUnicode(value) || Array.from(value).length > max) throw new BadRequestException();
  return value.trim();
}

function validUrl(value: string): boolean {
  if (!/^https?:\/\/[^/?#@\\]+(?:[/?#]|$)/i.test(value) || /\s|\\/u.test(value)) return false;
  try {
    const url = new URL(value);
    return !!url.hostname && !url.username && !url.password;
  } catch {
    return false;
  }
}
