import { Logger, NotFoundException, type OnModuleDestroy, type OnModuleInit } from "@nestjs/common";
import { randomUUID } from "node:crypto";
import type {
  MediaAsset, PreviewBoard, RunView, StudioJob, StudioJobFinish, StudioJobInput, StudioJobLease,
  NarrationBeat, StudioJobStep, StudioNextAction, StudioStageKey, StudioWorkerHeartbeat, Style,
} from "@veyra/contracts";
import { writeStage, type StudioCompletion, type StudioWritingInput, type StudioWritingReason, type StudioWritingResult, type WritingStage } from "../ai/studio-writing";
import { decodeNarrationBoard, NARRATION_BEATS, STORYBOARD_PREFIX } from "./narration-view";
import { studioExampleCheck, studioWordCheck } from "./studio-example";
import { studioSpokenLine } from "./studio-spoken";
import { studioActiveSteps, studioCandidateView, studioCanonical, studioCompletions, studioDigest, studioFootageScenes, studioHydrateRun, studioLatestCandidate, studioPendingExample, studioSameVisuals, studioVisualSceneDigest, type StudioJson, type StudioRun, type StudioStep, type StudioStore, type StudioVisualSelection } from "./studio-store";

/** Trusted local failure known NOT to have dispatched billable work. Never infer safety from SDK diagnostics. */
export class StudioSafeTransientError extends Error {}
export interface StudioRunnerOptions {
  now?: () => number;
  complete?: StudioCompletion;
  writeStage?: (input: StudioWritingInput) => Promise<StudioWritingResult>;
  /** Whether a run Veyra started may send its next AI request. */
  standing?: (run: StudioRun) => Promise<"on" | "held" | "ended">;
}
/** The runner needs the library bytes to freeze approved media into a claimed job. */
export interface StudioRunnerStore extends StudioStore {
  listMedia(topicId: string): Promise<MediaAsset[] | null>;
  readMediaBytes(topicId: string, assetId: string): Promise<Buffer | null>;
}
const json = (value: unknown): StudioJson => JSON.parse(JSON.stringify(value)) as StudioJson;
const completions = studioCompletions;
/** Another attempt cannot settle these: the outcome is unknown, or a person must decide. */
const NEEDS_CREATOR: ReadonlySet<StudioWritingReason> = new Set(["invalid-input", "completion-unavailable", "tool-request", "source-decision"]);
const latest = studioLatestCandidate;
const writingStages = (run: StudioRun): WritingStage[] => ["evidence", "brief", ...(run.topic.format === "Video" ? [] : ["post" as const]), ...(run.topic.format === "Post" ? [] : ["storyboard" as const])];
const done = (run: StudioRun, stage: StudioStageKey, scene: string | null = null) => studioActiveSteps(run).find(s => s.stage === stage && s.scene === scene && s.state === "done");
const workerSteps: StudioJobStep[] = ["narration", "visuals", "alignment", "render"];
const ILLUSTRATION = "Illustration";
const FOOTAGE = "Approved footage";
const styleChangeAction: StudioNextAction = { kind: "change-style", label: "Prepare a style change or add approved footage" };
/** Documentary needs five qualifying clips; nothing switches style silently. */
const footageBlocked: StudioPlanBlocked = { blocked: "Documentary needs five approved clips with recorded rights; prepare a style change or add footage", nextAction: styleChangeAction };
/** Poster text policy: the opening of the shared short copy, bounded to 240 code points. */
export const studioCoverSubtitle = (short: string): string => {
  const points = Array.from(short.trim());
  if (points.length <= 240) return points.join("");
  const clipped = points.slice(0, 240).join("");
  // Never cut a word in half; fall back to the hard bound when there is no boundary.
  const boundary = Math.max(clipped.lastIndexOf(". "), clipped.lastIndexOf(" "));
  return boundary > 120 ? clipped.slice(0, boundary).trimEnd() : clipped.trimEnd();
};
/** Which local step a run can dispatch next, before its inputs are built. */
interface StudioJobStepPlan { stage: StudioJobStep; scene: NarrationBeat | null }
type StudioJobPlan = Omit<Extract<StudioJob, { step: "narration" }>, "version" | "jobId" | "leaseId" | "inputDigest"> |
  Omit<Extract<StudioJob, { step: "visuals" }>, "version" | "jobId" | "leaseId" | "inputDigest"> |
  Omit<Extract<StudioJob, { step: "alignment" }>, "version" | "jobId" | "leaseId" | "inputDigest"> |
  Omit<Extract<StudioJob, { step: "render" }>, "version" | "jobId" | "leaseId" | "inputDigest">;
/** A plan that cannot be dispatched yet, with the one action it offers. */
interface StudioPlanBlocked { blocked: string; nextAction?: StudioNextAction }

/** Lifecycle polling only discovers durable work. Claims, attempts and results are store-fenced. */
export class StudioRunner implements OnModuleInit, OnModuleDestroy {
  private timer?: ReturnType<typeof setInterval>;
  private stopping = false;
  private activePoll?: Promise<void>;
  private lastHeartbeat: number | null = null;
  private capabilities: StudioWorkerHeartbeat["capabilities"] = {};
  private readonly now: () => number;
  private readonly writer: (input: StudioWritingInput) => Promise<StudioWritingResult>;
  private readonly standing: NonNullable<StudioRunnerOptions["standing"]>;
  private readonly logger = new Logger(StudioRunner.name);

  constructor(private readonly store: StudioRunnerStore, options: StudioRunnerOptions = {}) {
    this.now = options.now ?? Date.now;
    this.standing = options.standing ?? (async () => "on");
    this.writer = options.writeStage ?? (input => writeStage(input, options.complete ?? (async () => { throw new Error("AI unavailable"); })));
  }
  onModuleInit() {
    if (this.timer || this.stopping) return;
    this.timer = setInterval(() => {
      void this.tick().catch(() => {
        if (!this.stopping) this.logger.error("Studio polling unavailable; retrying on next poll");
      });
    }, 1000);
    this.timer.unref();
  }
  async onModuleDestroy() {
    this.stopping = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    // Nest can close the store and logger concurrently with this hook.
    await this.activePoll?.catch(() => undefined);
  }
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
    if (await this.standing(run) === "ended") return "Automatic work ended; prepare a new preview";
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

  /**
   * Usable copy that does not tell the approved example, kept while one more
   * answer is asked for. Whatever comes back, the run never ends with less. A
   * restart forgets it, which costs one more request at most.
   */
  private readonly kept = new Map<string, Extract<StudioWritingResult, { state: "done" }>>();
  /** Another answer is asked for once, and only while it and the script still fit the consent. */
  private mayAskAgain(run: StudioRun, step: StudioStep) {
    return !this.kept.has(step.key) && step.attempts < 3 && studioCompletions(run) + (run.topic.format === "Both" ? 3 : 2) <= 8;
  }

  async tick(): Promise<void> {
    if (this.stopping || this.activePoll) return;
    this.activePoll = this.poll();
    try { await this.activePoll; }
    finally { this.activePoll = undefined; }
  }
  private async poll(): Promise<void> {
    // The store enumerates only runs that can still schedule work, and a poll
    // reads scheduling metadata only: one writing stage loads one step body.
    for (const ref of await this.store.listStudioRuns()) {
      if (this.stopping) return;
      const run = await this.store.readRunMeta(ref.topicId, ref.runId);
      if (this.stopping) return;
      if (!run || !["queued", "running"].includes(run.status)) continue;
      const reason = await this.fenceReason(run);
      if (this.stopping) return;
      if (reason) { await this.block(run, reason); continue; }
      const stage = writingStages(run).find(stage => !done(run, stage));
      if (stage) {
        // The copy and the video are built on the example, so the creator sees it first.
        if ((stage === "post" || stage === "storyboard") && studioPendingExample(run)) continue;
        if (await this.standing(run) !== "on") continue;
        await this.write(run, stage);
        continue;
      }
      if (run.topic.format === "Post" || done(run, "render")) {
        await this.store.setStudioState(run.topicId, run.runId, run.version, "review", null);
      }
    }
  }

  private async write(run: StudioRun, stage: WritingStage) {
    if (!run.preparation) { await this.block(run, "Frozen preparation missing; prepare a new preview"); return; }
    const evidenceStep = done(run, "evidence");
    // A later stage carries the evidence assertions forward; only that body is read.
    const carried = evidenceStep && stage !== "evidence" ? await this.withBodies(run, [evidenceStep.key]) : run;
    const evidence = done(carried, "evidence");
    const brief = latest(run, "Brief"); const post = latest(run, "Post");
    const intermediate: StudioWritingInput["intermediate"] = {
      ...(evidenceStep && evidence ? { evidence: (evidence.result as unknown as Extract<StudioWritingResult, { state: "done" }>).evidence } : {}),
      ...(run.keptExample ?? run.wantedExample ? { wantedExample: run.keptExample ?? run.wantedExample } : {}),
      ...(run.wantedAnswer ? { wantedAnswer: run.wantedAnswer } : {}),
      ...(run.corrections?.length ? { corrections: run.corrections } : {}),
      ...(run.rejectedExamples?.length ? { rejectedExamples: run.rejectedExamples } : {}),
      ...(brief?.output === "Brief" ? { brief } : {}), ...(post?.output === "Post" ? { post } : {}),
    };
    const inputs = json({ preparation: run.preparation, intermediate, generation: run.generation });
    const inputDigest = studioDigest(inputs);
    const dependencies = studioActiveSteps(run).filter(s => s.state === "done" && s.billable && s.scene === null).map(s => s.key);
    // The claim names the generation and consent this plan was built from.
    if (this.stopping) return;
    const step = await this.store.claimStep(run.topicId, run.runId, { stage, scene: null, inputDigest, dependencies, inputs, billable: true,
      generation: run.generation, consentDigest: run.consent.inputDigest });
    if (!step) return;
    if (this.stopping) {
      await this.store.retryStudioStep(run.topicId, run.runId, step.key, step.leaseId);
      return;
    }
    if (!await this.store.renewStep(run.topicId, run.runId, step.key, step.leaseId)) return;
    if (this.stopping) {
      await this.store.retryStudioStep(run.topicId, run.runId, step.key, step.leaseId);
      return;
    }
    // Recheck the durable lease after claim resolves: stop may have won during storage I/O.
    // Heartbeat even while a provider is slow. An expired or fenced lease never commits.
    const renewal = setInterval(() => { void this.store.renewStep(run.topicId, run.runId, step.key, step.leaseId)
      .catch(() => { if (!this.stopping) this.logger.error("Studio lease renewal unavailable"); }); }, 10_000);
    renewal.unref();
    const finish = async (result: Extract<StudioWritingResult, { state: "done" }>) => {
      this.kept.delete(step.key);
      const { untold: _untold, ...stored } = result;
      await this.store.finishStep(run.topicId, run.runId, step.key, { leaseId: step.leaseId, generation: step.generation,
        inputDigest, outputDigest: studioDigest(stored), result: json(stored), ...(stored.candidate ? { candidate: stored.candidate } : {}) });
    };
    const earlier = this.kept.get(step.key);
    try {
      const result = await this.writer({ preparation: run.preparation, stage, intermediate: earlier ? { ...intermediate, exampleMissed: true } : intermediate,
        claimExcerptIds: run.preparation.claimExcerptIds,
        metadata: { id: randomUUID(), runId: run.runId, version: Math.max(0, ...run.candidates.map(c => c.version)) + 1,
          inputDigest, dependencies: [...dependencies, step.key] } });
      if (result.state === "blocked") {
        if (earlier) { await finish(earlier); return; }
        const reason = result.reason === "completion-unavailable" ? "Uncertain billable result; renew consent" :
          result.detail ? `${result.reason}: ${result.detail}` : result.reason;
        const blocker = { nextAction: result.nextAction, citations: result.citations };
        // Asking again often fixes a badly formed answer; the consent already allows it.
        if (!NEEDS_CREATOR.has(result.reason) && await this.store.retryStudioStep(run.topicId, run.runId, step.key, step.leaseId, { reason, blocker })) return;
        await this.blockWriting(run, step, reason, blocker);
        return;
      }
      if (result.untold && this.mayAskAgain(run, step) && await this.store.retryStudioStep(run.topicId, run.runId, step.key, step.leaseId)) {
        // A stopped run never comes back for its copy, so the oldest makes room.
        if (this.kept.size >= 20) this.kept.delete(this.kept.keys().next().value!);
        this.kept.set(step.key, result);
        return;
      }
      await finish(result);
    } catch (error) {
      if (error instanceof StudioSafeTransientError) await this.store.retryStudioStep(run.topicId, run.runId, step.key, step.leaseId);
      else if (earlier) await finish(earlier);
      else await this.blockWriting(run, step, "Uncertain billable result; renew consent");
    } finally { clearInterval(renewal); }
  }

  /** A claim is the only operation that starts local work; clicks and elapsed time never do. */
  async claimJob(): Promise<StudioJob | null> {
    if (!this.online()) return null;
    for (const ref of await this.store.listStudioRuns()) {
      // Scheduling metadata only: the bytes of one chosen job's inputs load at dispatch.
      const run = await this.store.readRunMeta(ref.topicId, ref.runId);
      if (!run || run.topic.format === "Post" || !["queued", "running"].includes(run.status) || await this.fenceReason(run)) continue;
      const next = await this.nextWorkerStep(run);
      if (!next || "blocked" in next) continue;
      if (this.workerBlocker(next.stage)) continue;
      const plan = await this.workerJob(run, next);
      if (!plan || "blocked" in plan) continue;
      const { step: stage, scene } = plan;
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
   * Library assets that may stand as footage for one style: recorded rights,
   * stored bytes, the medium the style needs and no generated motion provenance.
   * A generated motion clip belongs to the revision and beat that made it, never
   * to the imported-footage pool of an unrelated scene.
   */
  private qualifying(library: MediaAsset[], style: Style | undefined): MediaAsset[] {
    const mimes = style === "Documentary" ? ["video/mp4"] : ["image/png", "image/jpeg", "video/mp4"];
    return library.filter(asset => asset.rights.trim().length > 0 && asset.size > 0 &&
        asset.generated === undefined && mimes.includes(asset.mime) &&
        // Studio promotion writes these derived clips without motion provenance.
        !(asset.mime === "video/mp4" && (asset.rights === "Original programmatic illustration" ||
          asset.rights.startsWith("Approved library footage: "))))
      .sort((a, b) => a.id.localeCompare(b.id));
  }

  /**
   * The run's pinned, scene-specific footage binding. The first resolution is
   * persisted on the run, so a later library addition can never reshuffle the
   * five scenes, and a pinned asset that stops qualifying — or whose bytes
   * cannot be read — is replaced explicitly by the next qualifying alternative
   * instead of blocking the run forever. `deliver` reads the bytes of one beat
   * only, so no lease or poll path loads five large clips.
   */
  private async visualAssets(run: StudioRun, style: Style | undefined, deliver?: number):
    Promise<{ assets: (MediaAsset | null)[]; selection: StudioVisualSelection; bytes: Buffer | null } | StudioPlanBlocked> {
    const library = await this.store.listMedia(run.topicId) ?? [];
    const eligible = this.qualifying(library, style);
    const usable = new Set(eligible.map(asset => asset.id.toLowerCase()));
    const candidate = latest(run, "Video");
    if (candidate?.output !== "Video") return footageBlocked;
    const scenes = candidate.storyboard.scenes;
    const rejected = (index: number, id: string) => run.visualRejections?.some(item =>
      item.scene === NARRATION_BEATS[index] && item.sceneDigest === studioVisualSceneDigest(scenes[index]!) && item.assetId === id.toLowerCase()) ?? false;
    // Imported filenames are the library's content description. Rank those
    // against the actual scene (including its visual direction), not UUID order.
    // This is a relevance hint, not proof of observable action: worker validation
    // may still reject a readable clip and that decision is persisted per scene.
    const words = (text: string) => new Set(text.toLowerCase().match(/[\p{L}\p{N}]+/gu)?.filter(word => word.length > 2) ?? []);
    const relevance = (asset: MediaAsset, index: number) => {
      const scene = scenes[index]!;
      const target = words(`${NARRATION_BEATS[index]} ${scene.line} ${scene.caption} ${scene.note}`);
      return [...words(asset.name)].filter(word => target.has(word)).length;
    };
    const pinned = run.visualSelection && run.visualSelection.style === style && run.visualSelection.beats.length === NARRATION_BEATS.length ?
      run.visualSelection.beats : null;
    // A claimed null is an illustration input, not an empty library slot.
    // Preserve it just like a claimed asset; only unclaimed scenes may pick up
    // late imports. The store still fences concurrent selection/claim changes.
    const claimedScenes = new Set(studioActiveSteps(run).filter(step => step.stage === "visuals" &&
      (step.state === "done" || (step.state === "running" && step.leaseExpiresAt > this.now()))).map(step => step.scene));
    const beats: (string | null)[] = NARRATION_BEATS.map((_, index) => {
      const id = pinned?.[index] ?? null;
      return id !== null && usable.has(id.toLowerCase()) && !rejected(index, id) ? id.toLowerCase() : null;
    });
    const broken = new Set<string>();
    const live = () => eligible.filter(asset => !broken.has(asset.id.toLowerCase()));
    const fill = (index: number): string | null => {
      const pool = live().filter(asset => !rejected(index, asset.id))
        .sort((a, b) => relevance(b, index) - relevance(a, index) || a.id.localeCompare(b.id));
      if (style === "Documentary") {
        const taken = new Set(beats.filter((id): id is string => id !== null));
        return pool.find(asset => !taken.has(asset.id.toLowerCase()))?.id.toLowerCase() ?? null;
      }
      // A named insert belongs to one beat. Never repeat a single clip across
      // all five scenes or consume an unrelated upload from the same library.
      const insert = pool.find(asset => asset.mime === "video/mp4" &&
        asset.name.toLowerCase().split(/[^a-z0-9]+/)[0] === NARRATION_BEATS[index]!.toLowerCase());
      if (insert) return insert.id.toLowerCase();
      const stills = pool.filter(asset => asset.mime !== "video/mp4");
      return stills.length === 0 ? null : stills[index % stills.length]!.id.toLowerCase();
    };
    // The creator worded this drawing, so nothing from the library takes its place.
    const drawings = candidate.shape === 2 ? candidate.sceneGraphics : undefined;
    const own = (index: number) => { const digest = run.ownDrawings?.[NARRATION_BEATS[index]!]; return digest !== undefined && digest === studioDigest(drawings?.[index] ?? null); };
    let bytes: Buffer | null = null;
    for (;;) {
      for (const [index, id] of beats.entries()) {
        if (id !== null || own(index) || (pinned?.[index] === null && claimedScenes.has(NARRATION_BEATS[index]!))) continue;
        const next = fill(index);
        // Documentary needs five distinct clips; stills fall back to an illustration.
        if (next === null) { if (style === "Documentary") return footageBlocked; continue; }
        beats[index] = next;
      }
      if (deliver === undefined) break;
      const id = beats[deliver];
      if (id === null) break;
      const asset = live().find(item => item.id.toLowerCase() === id) ?? null;
      const data = asset ? await this.store.readMediaBytes(run.topicId, asset.id) : null;
      if (asset && data && data.length === asset.size) { bytes = data; break; }
      // The recorded bytes are unavailable, so this selection is unsuitable for
      // the beat and is replaced explicitly, never left to block the run.
      if (asset) broken.add(asset.id.toLowerCase());
      beats[deliver] = null;
    }
    const selection: StudioVisualSelection = { generation: run.generation, style: style ?? "Simple", beats };
    if (deliver !== undefined && !studioSameVisuals(run.visualSelection, selection)) {
      const pinnedRun = await this.store.selectStudioVisuals(run.topicId, run.runId, selection, run.visualSelection ?? null);
      if (pinnedRun === null || "conflict" in pinnedRun) {
        return { blocked: "The run changed while selecting footage; recheck", nextAction: { kind: "recheck", label: "Recheck progress" } };
      }
    }
    return { assets: beats.map(id => id === null ? null : live().find(asset => asset.id.toLowerCase() === id) ?? null), selection, bytes };
  }

  /** One frozen media input descriptor, built from a hydrated step result. */
  private workerInput(run: StudioRun, stage: "narration" | "visuals", beat: string): StudioJobInput {
    const step = done(run, stage, beat);
    const result = step?.result as { audio?: string; clip?: string } | undefined;
    const base64 = (stage === "narration" ? result?.audio : result?.clip) ?? "";
    return { source: stage === "narration" ? "take" : "clip", id: step?.jobId ?? "", mime: stage === "narration" ? "audio/flac" : "video/mp4", bytes: Buffer.from(base64, "base64").length, base64 };
  }

  /** Only the step bodies a particular operation names are read from storage. */
  private async withBodies(run: StudioRun, keys: readonly string[]): Promise<StudioRun> {
    if (keys.length === 0) return run;
    const bodies = await this.store.readStudioBodies(run.topicId, run.runId, keys);
    return studioHydrateRun(run, new Map(bodies.map(body => [body.key, { inputs: body.inputs ?? null, result: body.result ?? null }])));
  }

  /** The five-scene board with aligned seconds and caption cues from the given run. */
  private timedBoard(board: PreviewBoard, aligned: StudioRun) {
    return { ...board, scenes: board.scenes.map((scene, i) => {
      const result = done(aligned, "alignment", NARRATION_BEATS[i]!)?.result as unknown as { seconds: number; cues: { start: number; text: string }[] };
      return { ...scene, seconds: Math.max(scene.seconds, result.seconds), caption: result.cues.map(c => `[${c.start.toFixed(2)}] ${c.text}`).join("\n") };
    }) };
  }

  /**
   * The next local step this run can dispatch, and anything that blocks it. No
   * step body is read: footage comes from library metadata and the timed board
   * from the small alignment results.
   */
  private async nextWorkerStep(run: StudioRun): Promise<StudioJobStepPlan | StudioPlanBlocked | null> {
    const candidate = latest(run, "Video");
    if (candidate?.output !== "Video") return null;
    const board = candidate.storyboard;
    if (NARRATION_BEATS.some(beat => !done(run, "visuals", beat))) {
      const visuals = await this.visualAssets(run, board.style);
      if ("blocked" in visuals) return visuals;
    }
    if (done(run, "render")) return null;
    for (const stage of workerSteps) {
      if (stage === "render") {
        const aligned = await this.withBodies(run, NARRATION_BEATS
          .map(beat => done(run, "alignment", beat)).filter((step): step is StudioStep => step !== undefined).map(step => step.key));
        if (!decodeNarrationBoard(STORYBOARD_PREFIX + JSON.stringify(this.timedBoard(board, aligned)))) {
          return { blocked: "Timed storyboard exceeds limits or has invalid cues; revise timing", nextAction: { kind: "revise", label: "Prepare a corrected timing revision" } };
        }
        return { stage: "render", scene: null };
      }
      for (const beat of NARRATION_BEATS) if (!done(run, stage, beat)) return { stage, scene: beat };
    }
    return null;
  }

  /** The exact job for one planned step; only the bodies that job carries are read. */
  private async workerJob(run: StudioRun, next: StudioJobStepPlan): Promise<StudioJobPlan | StudioPlanBlocked | null> {
    const candidate = latest(run, "Video");
    if (candidate?.output !== "Video") return null;
    const board = candidate.storyboard;
    const prefs = run.preparation?.preferences;
    const { stage } = next;
    if (stage === "render") {
      const media = await this.withBodies(run, studioActiveSteps(run)
        .filter(step => step.state === "done" && ["narration", "visuals", "alignment"].includes(step.stage)).map(step => step.key));
      const audio = NARRATION_BEATS.map(beat => this.workerInput(media, "narration", beat));
      const visuals = NARRATION_BEATS.map(beat => this.workerInput(media, "visuals", beat));
      const timed = this.timedBoard(board, media);
      return { step: "render", scene: null, inputs: [...audio, ...visuals], payload: { board: { ...timed, scenes: timed.scenes as typeof board.scenes },
        audio: audio.map((item, i) => ({ inputId: item.id, beat: NARRATION_BEATS[i]!, mime: "audio/flac" as const, bytes: item.bytes })) as Extract<StudioJob, { step: "render" }>["payload"]["audio"],
        visuals: visuals.map(item => item.id) as Extract<StudioJob, { step: "render" }>["payload"]["visuals"],
        // The shared short copy stays unchanged; the poster text is its bounded opening.
        cover: { title: run.topic.title, subtitle: studioCoverSubtitle(candidate.short), style: board.style } } };
    }
    const scene = next.scene!;
    const index = NARRATION_BEATS.indexOf(scene);
    const line = board.scenes[index]!.line;
    if (stage === "narration") {
      const speed = run.sceneSpeeds?.[scene] ?? prefs?.speed;
      return { step: "narration", scene, inputs: [], payload: { line: studioSpokenLine(line, this.retaken(run, scene, line)), voice: prefs?.voice ?? "Puck", ...(speed === undefined ? {} : { speed }), seed: index } };
    }
    if (stage === "visuals") {
      const visuals = await this.visualAssets(run, board.style, index);
      if ("blocked" in visuals) return visuals;
      const asset = visuals.assets[index] ?? null;
      if (!asset) {
        const graphic = candidate.shape === 2 ? candidate.sceneGraphics?.[index] ?? null : null;
        return { step: stage, scene, inputs: [], payload: { style: board.style, scene: board.scenes[index]!, asset: null, label: ILLUSTRATION, ...(graphic ? { graphic } : {}) } };
      }
      const descriptor = { inputId: asset.id, mime: asset.mime as "image/png" | "image/jpeg" | "video/mp4", bytes: asset.size, rights: asset.rights };
      if (!visuals.bytes || visuals.bytes.length !== asset.size) {
        return { blocked: "Approved media is unavailable; prepare a new preview", nextAction: { kind: "recheck", label: "Recheck the media library" } };
      }
      return { step: stage, scene, inputs: [{ source: "media", id: asset.id, mime: descriptor.mime, bytes: asset.size, base64: visuals.bytes.toString("base64") }],
        payload: { style: board.style, scene: board.scenes[index]!, asset: descriptor, label: FOOTAGE } };
    }
    // Alignment reads only this scene's narration take.
    const narration = done(run, "narration", scene);
    const media = await this.withBodies(run, narration ? [narration.key] : []);
    return { step: "alignment", scene, inputs: [this.workerInput(media, "narration", scene)], payload: { line, aliases: [], maxCues: 12, fps: 30 } };
  }

  /**
   * Lease renewal and finish look the job up through its index row and read
   * one run's scheduling metadata: neither ever loads stored media.
   */
  private async findJob(input: StudioJobLease): Promise<{ run: StudioRun; step: StudioStep } | null> {
    const owner = await this.store.readStudioJob(input.jobId);
    if (!owner) return null;
    const run = await this.store.readRunMeta(owner.topicId, owner.runId);
    const step = run && studioActiveSteps(run).find(s => s.jobId === input.jobId && s.leaseId === input.leaseId && s.stage === input.step && s.inputDigest === input.inputDigest && !s.billable && s.state === "running");
    return run && step ? { run, step } : null;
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
      // A worker has positively rejected this scene's footage, not failed the
      // whole production. Fence and archive that attempt before trying another
      // asset. The normal planner offers a style change only after exhaustion.
      if (input.error === "needs-media" && step.stage === "visuals" &&
          await this.store.rejectStudioVisual(run.topicId, run.runId, step.key, input.leaseId)) return true;
      // The voice may have run two words together. Like a narrator, say the line
      // again with clearer pauses; the same strict check then decides.
      if (input.error === "speech" && step.stage === "alignment" && await this.retake(run, step, input.leaseId, input.misheard)) return true;
      if (!await this.store.renewStep(run.topicId, run.runId, step.key, input.leaseId)) return false;
      const needsMedia = input.error === "needs-media";
      const result = await this.block(run, `Local production: ${input.error}`, needsMedia ?
        { nextAction: styleChangeAction, citations: [] } : undefined);
      return result !== null && !("conflict" in result);
    }
    if (input.step === "alignment" && input.result && "cues" in input.result) {
      // Only this step's frozen inputs are read, and only to verify complete speech.
      const [frozen] = await this.store.readStudioBodies(run.topicId, run.runId, [step.key]);
      if (!frozen || frozen.inputs === null) return false;
      const plan = frozen.inputs as unknown as Extract<StudioJob, { step: "alignment" }>;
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

  /** How this scene's current take pauses: as written, before each "and", or before one misheard word. */
  private retaken(run: StudioRun, scene: string, line: string): boolean | number {
    const digest = studioDigest(line);
    const last = run.clearTakes?.findLast(take => take.scene === scene && take.lineDigest === digest);
    return last === undefined ? false : last.word ?? true;
  }
  /**
   * First a pause before each "and", then one only before the word the check
   * did not hear. False when neither would sound different or both were made.
   */
  private async retake(run: StudioRun, step: StudioStep, leaseId: string, misheard?: number): Promise<boolean> {
    const candidate = latest(run, "Video");
    const line = candidate?.output === "Video" ? candidate.storyboard.scenes[NARRATION_BEATS.findIndex(beat => beat === step.scene)]?.line : undefined;
    if (line === undefined || step.scene === null) return false;
    const digest = studioDigest(line), plain = studioSpokenLine(line), clear = studioSpokenLine(line, true);
    const taken = this.retaken(run, step.scene, line);
    if (taken === false && clear !== plain) return this.store.retakeStudioScene(run.topicId, run.runId, step.key, leaseId, digest);
    if (typeof taken === "number" || misheard === undefined) return false;
    const paused = studioSpokenLine(line, misheard);
    if (paused === plain || paused === clear) return false;
    return this.store.retakeStudioScene(run.topicId, run.runId, step.key, leaseId, digest, misheard);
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
    if (status === "queued" || status === "running") {
      const pending = studioPendingExample(run);
      if (pending) {
        const view = this.project(run, "blocked", "Check the example before the copy is written", false, { kind: "approve-example", label: "Check the example" });
        return { ...view, example: studioExampleCheck(pending, run) };
      }
      if (await this.standing(run) === "held")
        return this.project(run, "blocked", "Automatic work is paused for this brand", false, { kind: "recheck", label: "Continue it on the Brands page" });
    }
    const next = run.topic.format === "Post" ? null : await this.nextWorkerStep(run);
    if (status !== "stopped" && status !== "blocked" && next) {
      if ("blocked" in next) { reason = next.blocked; blocked = next.nextAction; status = "blocked"; }
      else {
        reason = this.workerBlocker(next.stage);
        if (reason) status = "blocked";
      }
    }
    return { ...this.project(run, status, reason, false, blocked), words: studioWordCheck(latest(run, "Post"), latest(run, "Video"), run) };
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
      candidates: { brief: studioCandidateView(latest(run, "Brief"), run.topic.format), post: studioCandidateView(latest(run, "Post"), run.topic.format),
        video: studioCandidateView(latest(run, "Video"), run.topic.format) },
      citations: [...run.candidates.flatMap(c => c.citations), ...(run.blocker?.citations ?? [])], files: [],
      eligibility: { post: blockedByApproval, video: blockedByApproval, both: blockedByApproval },
      footage: studioFootageScenes(run),
      ...(run.auto ? { automatic: { confirmedAt: new Date(run.auto.confirmedAt).toISOString() } } : {}),
      worker: run.topic.format === "Post" ? null : { online: !receipt && this.online(), lastHeartbeatAt: receipt || this.lastHeartbeat === null ? null : new Date(this.lastHeartbeat).toISOString() },
    };
  }
}
