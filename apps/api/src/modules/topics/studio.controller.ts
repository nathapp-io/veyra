import { BadRequestException, Body, ConflictException, Controller, Get, Header, HttpCode, Inject, NotFoundException, Param, Post, UseFilters } from "@nestjs/common";
import { JsonResponse } from "@nathapp/nestjs-common";
import type { StudioStart } from "@veyra/contracts";
import { StudioPrepareService, type StudioPrepareInput } from "./studio-prepare";
import { StudioRunner } from "./studio-runner";
import { StudioChanges } from "./studio-changes";
import { TOPIC_STORE, type TopicStore } from "./topic-store";
import { studioUuid } from "./studio-store";
import { TopicStorageUnavailableFilter } from "./topic-storage-unavailable.filter";

@Controller()
@UseFilters(TopicStorageUnavailableFilter)
export class StudioController {
  constructor(private readonly prepare: StudioPrepareService, private readonly runner: StudioRunner, private readonly changes: StudioChanges,
    @Inject(TOPIC_STORE) private readonly store: TopicStore) {}

  @Post(["studio/prepare", "topics/:id/studio/prepare"])
  @HttpCode(200)
  @Header("Cache-Control", "no-store")
  async prepareStudio(@Param("id") id: string | undefined, @Body() body: unknown) {
    if (!record(body) || Object.keys(body).some(k => !["topic", "preferences", "runId", "change"].includes(k))) throw new BadRequestException();
    const topicId = pathId(id);
    const topic = body.topic ?? (topicId === null ? undefined : (await this.store.readStudioScope(topicId))?.topic);
    if (!topic) { if (topicId !== null) throw new NotFoundException(); throw new BadRequestException(); }
    return JsonResponse.Ok(await this.prepare.prepareStudio({ ...body, topicId, topic } as unknown as StudioPrepareInput));
  }

  @Post(["studio/runs", "topics/:id/studio/runs"])
  @HttpCode(200)
  @Header("Cache-Control", "no-store")
  async start(@Param("id") id: string | undefined, @Body() body: unknown) {
    const consent = await this.prepare.consumeConsent(body as StudioStart, { topicId: pathId(id) });
    const run = await this.store.startRun({ ...consent.start, preparation: consent.preparation });
    if (!run) throw new NotFoundException();
    if ("conflict" in run) throw new ConflictException();
    // Return the durable submission receipt, not a later click-inferred running state.
    return JsonResponse.Ok(this.runner.receipt(run));
  }

  @Post("topics/:id/studio/runs/:runId/actions")
  @HttpCode(200)
  @Header("Cache-Control", "no-store")
  async action(@Param("id") id: string, @Param("runId") runId: string, @Body() body: unknown) {
    return JsonResponse.Ok(this.runner.receipt(await this.changes.action(pathId(id)!, pathId(runId)!, body)));
  }

  @Get("topics/:id/studio/current")
  @Header("Cache-Control", "no-store")
  async current(@Param("id") id: string) { return JsonResponse.Ok(await this.runner.current(pathId(id)!)); }
}
function record(value: unknown): value is Record<string, unknown> { return value !== null && typeof value === "object" && !Array.isArray(value); }
function pathId(value: string | undefined) {
  if (value === undefined) return null;
  if (!studioUuid(value)) throw new BadRequestException();
  return value.toLowerCase();
}
