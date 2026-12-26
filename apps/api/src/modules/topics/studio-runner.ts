import { Logger, NotFoundException, type OnModuleDestroy, type OnModuleInit } from "@nestjs/common";
import { randomUUID } from "node:crypto";
import type {
  MediaAsset, RunView, StudioJob, StudioJobFinish, StudioJobInput, StudioJobLease,
  StudioJobStep, StudioNextAction, StudioStageKey, StudioWorkerHeartbeat,
} from "@veyra/contracts";
import { writeStage, type StudioCompletion, type StudioWritingInput, type StudioWritingResult, type WritingStage } from "../ai/studio-writing";
import { decodeNarrationBoard, NARRATION_BEATS, STORYBOARD_PREFIX } from "./narration-view";
import { studioActiveSteps, studioCanonical, studioCompletions, studioDigest, studioLatestCandidate, type StudioJson, type StudioRun, type StudioStep, type StudioStore } from "./studio-store";

/** Trusted local failure known NOT to have dispatched billable work. Never infer safety from SDK diagnostics. */
export class StudioSafeTransientError extends Error {}
export interface StudioRunnerOptions {
  now?: () => number;
  complete?: StudioCompletion;
  writeStage?: (input: StudioWritingInput) => Promise<StudioWritingResult>;
}
/** The runner needs the library bytes to freeze approved media into a claimed job. */
export interface StudioRunnerStore extends StudioStore {
  listMedia(topicId: string): Promise<MediaAsset[] | null>;
  readMediaBytes(topicId: string, assetId: string): Promise<Buffer | null>;
}
const json = (value: unknown): StudioJson => JSON.parse(JSON.stringify(value)) as StudioJson;
const completions = studioCompletions;
const latest = studioLatestCandidate;
const writingStages = (run: StudioRun): WritingStage[] => ["evidence", "brief", ...(run.topic.format === "Video" ? [] : ["post" as const]), ...(run.topic.format === "Post" ? [] : ["storyboard" as const])];
const done = (run: StudioRun, stage: StudioStageKey, scene: string | null = null) => studioActiveSteps(run).find(s => s.stage === stage && s.scene === scene && s.state === "done");
const workerSteps: StudioJobStep[] = ["narration", "visuals", "alignment", "render"];
const ILLUSTRATION = "Illustration";
const FOOTAGE = "Approved footage";
const styleChangeAction: StudioNextAction = { kind: "change-style", label: "Prepare a style change or add approved footage" };
/** Poster text policy: the opening of the shared short copy, bounded to 240 code points. */
export const studioCoverSubtitle = (short: string): string => {
  const points = Array.from(short.trim());
  if (points.length <= 240) return points.join("");
  const clipped = points.slice(0, 240).join("");
  // Never cut a word in half; fall back to the hard bound when there is no boundary.
  const boundary = Math.max(clipped.lastIndexOf(". "), clipped.lastIndexOf(" "));
  return boundary > 120 ? clipped.slice(0, boundary).trimEnd() : clipped.trimEnd();
};
type StudioJobPlan = Omit<Extract<StudioJob, { step: "narration" }>, "version" | "jobId" | "leaseId" | "inputDigest"> |
  Omit<Extract<StudioJob, { step: "visuals" }>, "version" | "jobId" | "leaseId" | "inputDigest"> |
  Omit<Extract<StudioJob, { step: "alignment" }>, "version" | "jobId" | "leaseId" | "inputDigest"> |
  Omit<Extract<StudioJob, { step: "render" }>, "version" | "jobId" | "leaseId" | "inputDigest">;
/** A plan that cannot be dispatched yet, with the one action it offers. */
interface StudioPlanBlocked { blocked: string; nextAction?: StudioNextAction }

/** Lifecycle polling only discovers durable work. Claims, attempts and results are store-fenced. */
export class StudioRunner implements OnModuleInit, OnModuleDestroy {
  private timer?: ReturnType<typeof setInterval>;
  private ticking = false;
  private lastHeartbeat: number | null = null;
  private capabilities: StudioWorkerHeartbeat["capabilities"] = {};
  private readonly now: () => number;
  private readonly writer: (input: StudioWritingInput) => Promise<StudioWritingResult>;
  private readonly logger = new Logger(StudioRunner.name);

  constructor(private readonly store: StudioRunnerStore, options: StudioRunnerOptions = {}) {
    this.now = options.now ?? Date.now;
    this.writer = options.writeStage ?? (input => writeStage(input, options.complete ?? (async () => { throw new Error("AI unavailable"); })));
  }
  onModuleInit() {
    this.timer = setInterval(() => { void this.tick().catch(() => this.logger.error("Studio polling unavailable; retrying on next poll")); }, 1000);
    this.timer.unref();
  }
  onModuleDestroy() { if (this.timer) clearInterval(this.timer); this.timer = undefined; }
  workerHeartbeatAt = () => this.lastHeartbeat;
  heartbeat(input: StudioWorkerHeartbeat) { this.lastHeartbeat = this.now(); this.capabilities = structuredClone(input.capabilities); }
  private online() { return this.lastHeartbeat !== null && this.now() - this.lastHeartbeat < 45_000; }
  private consentExpired(run: StudioRun) { return run.consent.expiresAt <= this.now(); }

  /** Inputs changed or the topic archived; consent expiry is a dispatch fence only. */
  private async inputFence(run: StudioRun): Promise<string | null> {
    const scope = await this.store.readStudioScope(run.topicId);
    if (!scope || scope.archived || scope.digest !== run.scopeDigest || studioCanonical(scope.heads) !== studioCanonical(run.heads)) return "Inputs changed; prepare a new preview";
    return null;
  }
  private async fenceReason(run: StudioRun): Promise<string | null> {
    if (this.consentExpired(run)) return "Consent expired; prepare a new preview";
    return this.inputFence(run);
  }
  private async block(run: StudioRun, reason: string, blocker?: StudioRun["blocker"]) {
    return this.store.setStudioState(run.topicId, run.runId, run.version, "blocked", reason, blocker);
  }
  private async blockWriting(run: StudioRun, step: StudioStep, reason: string, blocker?: StudioRun["blocker"]) {
    const current = await this.store.readRun(run.topicId, run.runId);
    if (!current || current.generation !== step.generation ||
        !await this.store.renewStep(run.topicId, run.runId, step.key, step.leaseId)) return;
    await this.block(current, reason, blocker);
  }
  private workerBlocker(stage: StudioJobStep): string | null {
    if (!this.online()) return "Waiting for local worker";
    const required = stage === "narration" ? "voice" : stage === "visuals" ? "graphics" : stage === "alignment" ? "aligner" : "ffmpeg";
    return this.capabilities[required] ? null : `Waiting for local worker ${required} readiness`;
  }

  async tick(): Promise<void> {
    if (this.ticking) return;
    this.ticking = true;
    try {
      // The store enumerates only runs that can still schedule work.
      for (const ref of await this.store.listStudioRuns()) {
        const run = await this.store.readRun(ref.topicId, ref.runId);
        if (!run || !["queued", "running"].includes(run.status)) continue;
        const reason = await this.fenceReason(run);
        if (reason) { await this.block(run, reason); continue; }
        const stage = writingStages(run).find(stage => !done(run, stage));
        if (stage) { await this.write(run, stage); continue; }
        if (run.topic.format === "Post" || done(run, "render")) {
          await this.store.setStudioState(run.topicId, run.runId, run.version, "review", null);
        }
      }
    } finally { this.ticking = false; }
  }

  private async write(run: StudioRun, stage: WritingStage) {
    if (!run.preparation) { await this.block(run, "Frozen preparation missing; prepare a new preview"); return; }
    const evidenceStep = done(run, "evidence");
    const brief = latest(run, "Brief"); const post = latest(run, "Post");
    const intermediate: StudioWritingInput["intermediate"] = {
      ...(evidenceStep ? { evidence: (evidenceStep.result as unknown as Extract<StudioWritingResult, { state: "done" }>).evidence } : {}),
      ...(brief?.output === "Brief" ? { brief } : {}), ...(post?.output === "Post" ? { post } : {}),
    };
    const inputs = json({ preparation: run.preparation, intermediate, generation: run.generation });
    const inputDigest = studioDigest(inputs);
    const dependencies = studioActiveSteps(run).filter(s => s.state === "done" && s.billable && s.scene === null).map(s => s.key);
    // The claim names the generation and consent this plan was built from.
    const step = await this.store.claimStep(run.topicId, run.runId, { stage, scene: null, inputDigest, dependencies, inputs, billable: true,
      generation: run.generation, consentDigest: run.consent.inputDigest });
    if (!step || !await this.store.renewStep(run.topicId, run.runId, step.key, step.leaseId)) return;
    // Recheck the durable lease after claim resolves: stop may have won during storage I/O.
    // Heartbeat even while a provider is slow. An expired or fenced lease never commits.
    const renewal = setInterval(() => { void this.store.renewStep(run.topicId, run.runId, step.key, step.leaseId)
      .catch(() => this.logger.error("Studio lease renewal unavailable")); }, 10_000);
    renewal.unref();
    try {
      const result = await this.writer({ preparation: run.preparation, stage, intermediate,
        claimExcerptIds: run.preparation.claimExcerptIds,
        metadata: { id: randomUUID(), runId: run.runId, version: Math.max(0, ...run.candidates.map(c => c.version)) + 1,
          inputDigest, dependencies: [...dependencies, step.key] } });
      if (result.state === "blocked") {
        await this.blockWriting(run, step, result.reason === "completion-unavailable" ? "Uncertain billable result; renew consent" : result.reason,
          { nextAction: result.nextAction, citations: result.citations });
        return;
      }
      await this.store.finishStep(run.topicId, run.runId, step.key, { leaseId: step.leaseId, generation: step.generation,
        inputDigest, outputDigest: studioDigest(result), result: json(result), ...(result.candidate ? { candidate: result.candidate } : {}) });
    } catch (error) {
      if (error instanceof StudioSafeTransientError) await this.store.retryStudioStep(run.topicId, run.runId, step.key, step.leaseId);
      else await this.blockWriting(run, step, "Uncertain billable result; renew consent");
    } finally { clearInterval(renewal); }
  }

  /** A claim is the only operation that starts local work; clicks and elapsed time never do. */
  async claimJob(): Promise<StudioJob | null> {
    if (!this.online()) return null;
    for (const ref of await this.store.listStudioRuns()) {
      const run = await this.store.readRun(ref.topicId, ref.runId);
      if (!run || run.topic.format === "Post" || !["queued", "running"].includes(run.status) || await this.fenceReason(run)) continue;
      const plan = await this.workerPlan(run, true);
      if (!plan || "blocked" in plan) continue;
      const { step: stage, scene } = plan;
      if (this.workerBlocker(stage)) continue;
      const inputs = json({ ...plan, generation: run.generation });
      const inputDigest = studioDigest(inputs);
      const dependencies = studioActiveSteps(run).filter(s => s.state === "done" && (
        stage === "render" ? ["storyboard", "narration", "visuals", "alignment"].includes(s.stage) :
          stage === "alignment" ? s.stage === "narration" && s.scene === scene : s.stage === "storyboard"
      )).map(s => s.key);
      const step = await this.store.claimStep(run.topicId, run.runId, { stage, scene, inputDigest, inputs, dependencies, billable: false,
        generation: run.generation, consentDigest: run.consent.inputDigest });
      if (!step || !await this.store.renewStep(run.topicId, run.runId, step.key, step.leaseId)) continue;
      const job: StudioJob = { ...plan, version: 1, jobId: step.jobId, leaseId: step.leaseId, inputDigest };
      if (Buffer.byteLength(JSON.stringify(job)) > 128 * 1024 * 1024) {
        const current = await this.store.readRun(run.topicId, run.runId);
        if (current) await this.block(current, "Worker input response limit reached");
        return null;
      }
      return job;
    }
    return null;
  }

  /**
   * Approved library media with recorded rights, chosen deterministically per
   * scene: five distinct clips for Documentary, stills elsewhere. Original
   * illustrations are drawn only when the library has nothing suitable.
   */
  private async approvedAssets(run: StudioRun, style: string): Promise<{ assets: (MediaAsset | null)[] } | StudioPlanBlocked> {
    const library = await this.store.listMedia(run.topicId) ?? [];
    const eligible = library.filter(asset => asset.rights.trim().length > 0 && asset.size > 0)
      .sort((a, b) => a.id.localeCompare(b.id));
    if (style === "Documentary") {
      const clips = eligible.filter(asset => asset.mime === "video/mp4");
      if (clips.length < NARRATION_BEATS.length) {
        return { blocked: "Documentary needs five approved clips with recorded rights; prepare a style change or add footage", nextAction: styleChangeAction };
      }
      return { assets: NARRATION_BEATS.map((_, index) => clips[index]!) };
    }
    const stills = eligible.filter(asset => asset.mime === "image/png" || asset.mime === "image/jpeg");
    return { assets: NARRATION_BEATS.map((_, index) => stills.length ? stills[index % stills.length]! : null) };
  }

  private async workerPlan(run: StudioRun, materialize: boolean): Promise<StudioJobPlan | StudioPlanBlocked | null> {
    const candidate = latest(run, "Video");
    if (candidate?.output !== "Video") return null;
    const board = candidate.storyboard;
    const prefs = run.preparation?.preferences;
    const inputFor = (stage: "narration" | "visuals", beat: string): StudioJobInput => {
      const step = done(run, stage, beat);
      const result = step?.result as { audio?: string; clip?: string } | undefined;
      const base64 = (stage === "narration" ? result?.audio : result?.clip) ?? "";
      return { source: stage === "narration" ? "take" : "clip", id: step?.jobId ?? "", mime: stage === "narration" ? "audio/flac" : "video/mp4", bytes: Buffer.from(base64, "base64").length, base64 };
    };
    const visualsPending = NARRATION_BEATS.some(beat => !done(run, "visuals", beat));
    const assets = visualsPending ? await this.approvedAssets(run, board.style) : null;
    if (assets && "blocked" in assets) return assets;
    for (const stage of workerSteps) {
      if (stage === "render") {
        if (done(run, stage)) return null;
        const audio = NARRATION_BEATS.map(beat => inputFor("narration", beat));
        const visuals = NARRATION_BEATS.map(beat => inputFor("visuals", beat));
        const timed = { ...board, scenes: board.scenes.map((scene, i) => {
          const result = done(run, "alignment", NARRATION_BEATS[i]!)?.result as unknown as { seconds: number; cues: { start: number; text: string }[] };
          return { ...scene, seconds: Math.max(scene.seconds, result.seconds), caption: result.cues.map(c => `[${c.start.toFixed(2)}] ${c.text}`).join("\n") };
        }) };
        if (!decodeNarrationBoard(STORYBOARD_PREFIX + JSON.stringify(timed))) return { blocked: "Timed storyboard exceeds limits or has invalid cues; revise timing", nextAction: { kind: "revise", label: "Prepare a corrected timing revision" } };
        return { step: "render", scene: null, inputs: [...audio, ...visuals], payload: { board: { ...timed, scenes: timed.scenes as typeof board.scenes },
          audio: audio.map((item, i) => ({ inputId: item.id, beat: NARRATION_BEATS[i]!, mime: "audio/flac" as const, bytes: item.bytes })) as Extract<StudioJob, { step: "render" }>["payload"]["audio"],
          visuals: visuals.map(item => item.id) as Extract<StudioJob, { step: "render" }>["payload"]["visuals"],
          // The shared short copy stays unchanged; the poster text is its bounded opening.
          cover: { title: run.topic.title, subtitle: studioCoverSubtitle(candidate.short), style: board.style } } };
      }
      for (const [index, beat] of NARRATION_BEATS.entries()) {
        if (done(run, stage, beat)) continue;
        const scene = board.scenes[index]!;
        if (stage === "narration") return { step: stage, scene: beat, inputs: [], payload: { line: scene.line, voice: prefs?.voice ?? "Puck", ...((run.sceneSpeeds?.[beat] ?? prefs?.speed) === undefined ? {} : { speed: run.sceneSpeeds?.[beat] ?? prefs?.speed }), seed: index } };
        if (stage === "visuals") {
          const asset = assets?.assets[index] ?? null;
          if (!asset) return { step: stage, scene: beat, inputs: [], payload: { style: board.style, scene, asset: null, label: ILLUSTRATION } };
          const descriptor = { inputId: asset.id, mime: asset.mime as "image/png" | "image/jpeg" | "video/mp4", bytes: asset.size, rights: asset.rights };
          if (!materialize) return { step: stage, scene: beat, inputs: [], payload: { style: board.style, scene, asset: descriptor, label: FOOTAGE } };
          const bytes = await this.store.readMediaBytes(run.topicId, asset.id);
          if (!bytes || bytes.length !== asset.size) return { blocked: "Approved media is unavailable; prepare a new preview", nextAction: { kind: "recheck", label: "Recheck the media library" } };
          return { step: stage, scene: beat, inputs: [{ source: "media", id: asset.id, mime: descriptor.mime, bytes: asset.size, base64: bytes.toString("base64") }],
            payload: { style: board.style, scene, asset: descriptor, label: FOOTAGE } };
        }
        return { step: "alignment", scene: beat, inputs: [inputFor("narration", beat)], payload: { line: scene.line, aliases: [], maxCues: 12, fps: 30 } };
      }
    }
    return null;
  }

  private async findJob(input: StudioJobLease): Promise<{ run: StudioRun; step: StudioStep } | null> {
    for (const ref of await this.store.listStudioRuns()) {
      const run = await this.store.readRun(ref.topicId, ref.runId);
      const step = run && studioActiveSteps(run).find(s => s.jobId === input.jobId && s.leaseId === input.leaseId && s.stage === input.step && s.inputDigest === input.inputDigest && !s.billable && s.state === "running");
      if (run && step) return { run, step };
    }
    return null;
  }
  async renewJob(input: StudioJobLease): Promise<boolean> {
    const found = await this.findJob(input);
    return found ? this.store.renewStep(found.run.topicId, found.run.runId, found.step.key, input.leaseId) : false;
  }
  async finishJob(input: StudioJobFinish): Promise<boolean> {
    const found = await this.findJob(input);
    if (!found) return false;
    const { run, step } = found;
    if (input.error) {
      if (!await this.store.renewStep(run.topicId, run.runId, step.key, input.leaseId)) return false;
      const needsMedia = input.error === "needs-media";
      const result = await this.block(run, `Local production: ${input.error}`, needsMedia ?
        { nextAction: styleChangeAction, citations: [] } : undefined);
      return result !== null && !("conflict" in result);
    }
    if (input.step === "alignment" && input.result && "cues" in input.result) {
      const plan = step.inputs as unknown as Extract<StudioJob, { step: "alignment" }>;
      const words = (text: string) => text.normalize("NFKC").toLowerCase().match(/[\p{L}\p{N}]+/gu)?.join(" ") ?? "";
      if (words(input.result.cues.map(c => c.text).join(" ")) !== words(plan.payload.line)) {
        if (!await this.store.renewStep(run.topicId, run.runId, step.key, input.leaseId)) return false;
        await this.block(run, "Alignment needs complete ordered speech including the ending");
        return false;
      }
    }
    const result = await this.store.finishStep(run.topicId, run.runId, step.key, { leaseId: input.leaseId,
      generation: step.generation, inputDigest: input.inputDigest, outputDigest: studioDigest(input.result), result: json(input.result) });
    return result !== null && !("conflict" in result);
  }

  /** One immutable run snapshot supplies every projected field, link and eligibility. */
  async current(topicId: string, snapshot?: StudioRun): Promise<RunView> {
    const run = snapshot ?? await this.store.readRun(topicId);
    if (!run) throw new NotFoundException();
    let reason = run.reason;
    let status: RunView["status"] = run.status;
    let blocked: StudioNextAction | undefined;
    if (status !== "stopped" && status !== "blocked" && status !== "review") {
      reason = await this.fenceReason(run);
      if (reason) status = "blocked";
    } else if (status === "review") {
      // Consent gates new dispatches only: a completed review stays reviewable.
      reason = await this.inputFence(run);
      if (reason) status = "blocked";
    }
    const plan = run.topic.format === "Post" ? null : await this.workerPlan(run, false);
    if (status !== "stopped" && status !== "blocked" && plan) {
      if ("blocked" in plan) { reason = plan.blocked; blocked = plan.nextAction; status = "blocked"; }
      else {
        reason = this.workerBlocker(plan.step);
        if (reason) status = "blocked";
      }
    }
    return this.project(run, status, reason, false, blocked);
  }

  /** Stable response-loss receipt, independent of later polling and worker heartbeats. */
  receipt(run: StudioRun): RunView { return this.project(run, run.status, run.reason, true); }

  private project(run: StudioRun, status: RunView["status"], reason: string | null, receipt = false, blocked?: StudioNextAction): RunView {
    const topicId = run.topicId;
    const stages: StudioStageKey[] = [...writingStages(run), ...(run.topic.format === "Post" ? [] : workerSteps)];
    const blockedByApproval = { eligible: false, blockedBy: "approval" as const };
    const usage = completions(run);
    return { topicId, runId: run.runId, version: run.version, format: run.topic.format, status, reason,
      stages: stages.map(stage => {
        const steps = studioActiveSteps(run).filter(s => s.stage === stage);
        const running = steps.find(s => s.state === "running");
        const total = workerSteps.includes(stage as StudioJobStep) && stage !== "render" ? 5 : 1;
        const completed = steps.filter(s => s.state === "done" && (s.scene === null || NARRATION_BEATS.includes(s.scene as typeof NARRATION_BEATS[number]))).length;
        const scene = running?.scene ? NARRATION_BEATS.indexOf(running.scene as typeof NARRATION_BEATS[number]) + 1 : 0;
        return { stage, label: scene > 0 ? `${stage}: scene ${scene} of 5` : stage, completed, total,
          ...(completed >= total ? { state: "done" as const } : status === "blocked" && !done(run, stage) ? { state: "blocked" as const, reason: reason ?? "Renew consent" } : { state: running ? "running" as const : "pending" as const }) };
      }),
      nextAction: status === "stopped" ? { kind: "resume", label: "Resume with current consent or prepare a new preview" } : status === "blocked" ? blocked ?? run.blocker?.nextAction ?? { kind: reason?.startsWith("Waiting for local worker") ? "recheck" : "revise", label: reason?.startsWith("Waiting for local worker") ? "Recheck local worker" : "Prepare a new preview" } : status === "review" ? { kind: "save", label: "Review and save candidates" } : null,
      usage: { completions: usage, remaining: Math.max(0, 8 - usage) },
      candidates: { brief: latest(run, "Brief"), post: latest(run, "Post"), video: latest(run, "Video") },
      citations: [...run.candidates.flatMap(c => c.citations), ...(run.blocker?.citations ?? [])], files: [],
      eligibility: { post: blockedByApproval, video: blockedByApproval, both: blockedByApproval },
      worker: run.topic.format === "Post" ? null : { online: !receipt && this.online(), lastHeartbeatAt: receipt || this.lastHeartbeat === null ? null : new Date(this.lastHeartbeat).toISOString() },
    };
  }
}
