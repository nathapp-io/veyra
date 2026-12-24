import { BadRequestException, Body, Controller, HttpCode, Param, Post, UseFilters } from "@nestjs/common";
import { JsonResponse } from "@nathapp/nestjs-common";
import { TopicsService } from "./topics.service";
import { TopicStorageUnavailableFilter } from "./topic-storage-unavailable.filter";

@Controller("render-jobs")
@UseFilters(TopicStorageUnavailableFilter)
export class RenderWorkerController {
  constructor(private readonly topics: TopicsService) {}

  @Post("claim")
  @HttpCode(200)
  async claim(@Body() body: unknown) {
    exactObject(body, []);
    return JsonResponse.Ok(await this.topics.claimRender());
  }

  @Post(":jobId/report")
  @HttpCode(200)
  async report(@Param("jobId") jobId: string, @Body() body: unknown) {
    const id = canonicalUuid(jobId);
    exactObject(body, ["lease", "progress"]);
    const value = body as Record<string, unknown>;
    if (typeof value.lease !== "string" || !isCanonicalUuid(value.lease) ||
        (value.progress !== 50 && value.progress !== 100)) throw new BadRequestException();
    return JsonResponse.Ok(await this.topics.reportRender(id, value.lease, value.progress));
  }
}

function exactObject(value: unknown, keys: string[]): asserts value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) throw new BadRequestException();
  const actual = Object.keys(value);
  if (actual.length !== keys.length || keys.some((key) => !Object.hasOwn(value, key))) throw new BadRequestException();
}

function isCanonicalUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);
}

function canonicalUuid(value: string): string {
  if (!isCanonicalUuid(value)) throw new BadRequestException();
  return value;
}
