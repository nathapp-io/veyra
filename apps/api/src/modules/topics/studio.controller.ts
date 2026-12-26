import { BadRequestException, Body, ConflictException, Controller, Get, Header, HttpCode, Inject, NotFoundException, Param, Post, Query, Res, UseFilters } from "@nestjs/common";
import type { FastifyReply } from "fastify";
import { StudioReview, object, reviewedRender } from "./studio-review";
import { StudioPackageService, STUDIO_FILE_TYPES } from "./studio-package";
import type { RunView } from "@veyra/contracts";
import { studioLatestCandidate, type StudioRun } from "./studio-store";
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
    private readonly review: StudioReview, private readonly packages: StudioPackageService,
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
    const review = object(body) && (body.kind === "save" || body.kind === "approve");
    const run = await (review ? this.review : this.changes).action(pathId(id)!, pathId(runId)!, body);
    return JsonResponse.Ok(await this.enrich(run, this.runner.receipt(run), false));
  }

  @Get("topics/:id/studio/runs/:runId/files/:file")
  async file(@Param("id") id: string, @Param("runId") runId: string, @Param("file") file: string,
    @Res({ passthrough: true }) reply: FastifyReply) {
    const bytes = await this.packages.file(pathId(id)!, pathId(runId)!, file);
    reply.header("Content-Type", STUDIO_FILE_TYPES[file]!);
    reply.header("Cache-Control", "no-store");
    reply.header("Content-Disposition", `inline; filename="${file}"`);
    return bytes;
  }

  @Get("topics/:id/studio/runs/:runId/package")
  async package(@Param("id") id: string, @Param("runId") runId: string, @Query() query: unknown,
    @Res({ passthrough: true }) reply: FastifyReply) {
    if (!object(query) || typeof query.expectedVersion !== "string" || !/^[1-9]\d*$/.test(query.expectedVersion)) throw new BadRequestException();
    const bytes = await this.packages.download(pathId(id)!, pathId(runId)!, { ...query, expectedVersion: Number(query.expectedVersion) });
    reply.header("Content-Type", "application/zip");
    reply.header("Content-Disposition", 'attachment; filename="veyra-reviewed.zip"');
    reply.header("Cache-Control", "no-store");
    return bytes;
  }

  @Get("topics/:id/studio/current")
  @Header("Cache-Control", "no-store")
  async current(@Param("id") id: string) {
    const topicId = pathId(id)!; const run = await this.store.readRun(topicId);
    if (!run) throw new NotFoundException();
    return JsonResponse.Ok(await this.enrich(run, await this.runner.current(topicId)));
  }
  private async enrich(run: StudioRun, view: RunView, live = true): Promise<RunView> {
    if (live) view.eligibility = await this.packages.eligibility(run);
    else {
      // An action returns its durable receipt, not a projection of later edits.
      // GET current and every download still recompute live eligibility.
      const post = { eligible: !!run.promoted?.Post?.approvedDigest, blockedBy: run.promoted?.Post?.approvedDigest ? null : "approval" as const };
      const video = { eligible: !!run.promoted?.Video?.approvedDigest && !!run.promoted.Video.cutApproved,
        blockedBy: run.promoted?.Video?.approvedDigest && run.promoted.Video.cutApproved ? null : "approval" as const };
      view.eligibility = { post, video, both: !post.eligible ? post : video };
    }
    const all = run.topic.format === "Post" ? view.eligibility.post : run.topic.format === "Video" ? view.eligibility.video : view.eligibility.both;
    if (all.eligible) { view.status = "approved"; view.reason = null; view.nextAction = null; }
    const base = `/api/topics/${run.topicId}/studio/runs/${run.runId}/files/`;
    const post = studioLatestCandidate(run, "Post"); const video = studioLatestCandidate(run, "Video");
    if (post?.output === "Post") view.files.push({ name: "post.txt", href: base + "post.txt", mime: "text/plain", bytes: Buffer.byteLength(post.blocks.map(b => b.text).join("\n\n")) });
    const short = post?.output === "Post" ? post.short : video?.output === "Video" ? video.short : null;
    if (short !== null) view.files.push({ name: "short.txt", href: base + "short.txt", mime: "text/plain", bytes: Buffer.byteLength(short) });
    if (run.steps.some(s => !s.invalidated && s.stage === "render" && s.state === "done")) {
      const render = reviewedRender(run);
      view.renderJobId = render.step.jobId;
      for (const [name, mime, bytes] of [["video.mp4", "video/mp4", render.video], ["captions.vtt", "text/vtt", render.captions], ["captions.srt", "application/x-subrip", render.srt], ["cover.png", "image/png", render.cover]] as const) view.files.push({ name, href: base + name, mime, bytes: bytes.length });
    }
    return view;
  }
}
function record(value: unknown): value is Record<string, unknown> { return value !== null && typeof value === "object" && !Array.isArray(value); }
function pathId(value: string | undefined) {
  if (value === undefined) return null;
  if (!studioUuid(value)) throw new BadRequestException();
  return value.toLowerCase();
}
