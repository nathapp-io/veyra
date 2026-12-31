import { BadRequestException, Body, ConflictException, Controller, Get, Header, HttpCode, Inject, NotFoundException, Param, Post, Query, Res, UseFilters } from "@nestjs/common";
import type { FastifyReply } from "fastify";
import { StudioReview, object, promotionDigest, reviewedRender } from "./studio-review";
import { StudioPackageService, STUDIO_FILE_TYPES } from "./studio-package";
import type { RunView, StudioEligibility, StudioEligibleOutput } from "@veyra/contracts";
import { studioCanonical, studioDigest, studioLatestCandidate, studioUuid, type StudioRun } from "./studio-store";
import { JsonResponse } from "@nathapp/nestjs-common";
import type { StudioStart } from "@veyra/contracts";
import { StudioPrepareService, type StudioPrepareInput } from "./studio-prepare";
import { StudioRunner } from "./studio-runner";
import { StudioChanges } from "./studio-changes";
import { TOPIC_STORE, type TopicStore } from "./topic-store";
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
    const topicId = pathId(id);
    const startKey = studioStartKey(body, topicId);
    // The durable receipt answers identical retries first, so a lost response
    // replays after a restart or after that consent stops authorizing dispatch.
    if (startKey !== null) {
      const replay = await this.store.readStudioStart((body as StudioStart).requestId, startKey);
      if (replay !== null) {
        if ("conflict" in replay) throw new ConflictException();
        return JsonResponse.Ok(this.runner.receipt(replay));
      }
    }
    const consent = await this.prepare.consumeConsent(body as StudioStart, { topicId });
    const run = await this.store.startRun({ ...consent.start, ...(startKey === null ? {} : { startKey }), preparation: consent.preparation });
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

  @Get("topics/:id/studio/runs/:runId/evidence")
  @Header("Cache-Control", "no-store")
  async evidence(@Param("id") id: string, @Param("runId") runId: string) {
    return JsonResponse.Ok(await this.review.evidence(pathId(id)!, pathId(runId)!));
  }

  @Get("topics/:id/studio/runs/:runId/files/:file")
  async file(@Param("id") id: string, @Param("runId") runId: string, @Param("file") file: string,
    @Query("render") render: unknown, @Res({ passthrough: true }) reply: FastifyReply) {
    const bytes = await this.packages.file(pathId(id)!, pathId(runId)!, file, typeof render === "string" ? render : null);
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
    const topicId = pathId(id)!;
    for (let attempt = 0; ; attempt++) {
      // One immutable run snapshot supplies the progress, candidates, links and
      // eligibility; the version is revalidated after the separate live reads.
      const run = await this.store.readRun(topicId);
      if (!run) throw new NotFoundException();
      const view = await this.enrich(run, await this.runner.current(topicId, run));
      // The topic's current run — its id and its version — must be the one that
      // was projected, or this view would describe a superseded state.
      const after = await this.store.readRunMeta(topicId);
      if (after !== null && after.runId === run.runId && after.version === run.version) return JsonResponse.Ok(view);
      // Never answer an unvalidated projection: a bounded retry, then a conflict the browser can re-read.
      if (attempt >= 2) throw new ConflictException();
    }
  }
  private async enrich(run: StudioRun, view: RunView, live = true): Promise<RunView> {
    if (live) view.eligibility = await this.packages.eligibility(run);
    // An action returns its durable receipt, not a projection of later edits:
    // its eligibility is recomputed from the active candidate and render
    // bindings, so a superseded promotion can never read as approved.
    else view.eligibility = receiptEligibility(run);
    const all = run.topic.format === "Post" ? view.eligibility.post : run.topic.format === "Video" ? view.eligibility.video : view.eligibility.both;
    // Historical approval never overrides an active generation state.
    if (all.eligible && view.status === "review") { view.status = "approved"; view.reason = null; view.nextAction = null; }
    const base = `/api/topics/${run.topicId}/studio/runs/${run.runId}/files/`;
    const post = studioLatestCandidate(run, "Post"); const video = studioLatestCandidate(run, "Video");
    if (post?.output === "Post") view.files.push({ name: "post.txt", href: base + "post.txt", mime: "text/plain", bytes: Buffer.byteLength(post.blocks.map(b => b.text).join("\n\n")) });
    const short = post?.output === "Post" ? post.short : video?.output === "Video" ? video.short : null;
    if (short !== null) view.files.push({ name: "short.txt", href: base + "short.txt", mime: "text/plain", bytes: Buffer.byteLength(short) });
    if (run.steps.some(s => !s.invalidated && s.stage === "render" && s.state === "done")) {
      const render = reviewedRender(run);
      view.renderJobId = render.step.jobId;
      // Each rendered artifact URL names its immutable render job, so a pace
      // revision never replays a previous render under the same URL.
      const job = `${base}`;
      for (const [name, mime, bytes] of [["video.mp4", "video/mp4", render.video], ["captions.vtt", "text/vtt", render.captions], ["captions.srt", "application/x-subrip", render.srt], ["cover.png", "image/png", render.cover]] as const) {
        view.files.push({ name, href: `${job}${name}?render=${encodeURIComponent(render.step.jobId)}`, mime, bytes: bytes.length });
      }
    }
    return view;
  }
}
/** Receipt eligibility from the run's own promotion, candidate and render bindings. */
function receiptEligibility(run: StudioRun): StudioEligibility {
  const check = (kind: "Post" | "Video"): StudioEligibleOutput => {
    const p = run.promoted?.[kind];
    if (!p || !p.approvedDigest || p.approvedDigest !== promotionDigest(p) || studioDigest(p.short) !== p.shortDigest) return { eligible: false, blockedBy: "approval" };
    const candidate = studioLatestCandidate(run, kind);
    if (!candidate || studioDigest(candidate) !== p.candidateDigest) return { eligible: false, blockedBy: "superseded" };
    if (kind === "Video") {
      if (!p.jobId) return { eligible: false, blockedBy: "approval" };
      let render: ReturnType<typeof reviewedRender>;
      try { render = reviewedRender(run); } catch { return { eligible: false, blockedBy: "artifacts" }; }
      if (render.step.jobId !== p.jobId || studioDigest(render.cover.toString("base64")) !== p.coverDigest) return { eligible: false, blockedBy: "superseded" };
      // Only a job named by the approval action records cut approval on the receipt.
      if (!p.cutApproved) return { eligible: false, blockedBy: "approval" };
    }
    return { eligible: true, blockedBy: null };
  };
  const post = check("Post"), video = check("Video");
  return { post, video, both: !post.eligible ? post : video };
}
/** Canonical browser wire submission of a start, or null for a malformed body. */
function studioStartKey(body: unknown, topicId: string | null): string | null {
  if (!record(body) || body.consent !== true || typeof body.token !== "string" || body.token.length === 0 ||
      typeof body.requestId !== "string" || !studioUuid(body.requestId)) return null;
  if (Object.keys(body).some(key => !["consent", "requestId", "token"].includes(key))) return null;
  return studioCanonical({ route: topicId, requestId: body.requestId.toLowerCase(), token: body.token, consent: true });
}
function record(value: unknown): value is Record<string, unknown> { return value !== null && typeof value === "object" && !Array.isArray(value); }
function pathId(value: string | undefined) {
  if (value === undefined) return null;
  if (!studioUuid(value)) throw new BadRequestException();
  return value.toLowerCase();
}
