import { BadRequestException, Body, Controller, Get, Param, Patch, Post, Query, UseFilters } from "@nestjs/common";
import { JsonResponse } from "@nathapp/nestjs-common";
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
  if (title.includes("\0")) return false;
  // Count Unicode characters, not UTF-16 code units, so supplementary
  // characters follow the creation DTO's 160-character @Length contract.
  let characters = 0;
  for (let i = 0; i < title.length; i += 1) {
    const code = title.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = title.charCodeAt(i + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return false;
      i += 1;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return false;
    }
    characters += 1;
  }
  return characters >= 1 && characters <= 160 && title.trim().length > 0;
}
