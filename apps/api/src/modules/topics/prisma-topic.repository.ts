/// <reference lib="es2024.string" />
import { randomUUID } from "node:crypto";
import type { StudioProduction } from "./studio-review";
import { Inject, Injectable, Optional, type OnModuleInit } from "@nestjs/common";
import {
  TRANSACTION_MANAGER,
  type ITransactionManager,
} from "@nathapp/nestjs-data";
import {
  AbstractPrismaRepository,
  PrismaService,
  type PrismaClientLike,
} from "@nathapp/nestjs-prisma";
import type {
  BriefView,
  Claim,
  CutDecision,
  DecisionInput,
  EditorialState,
  FinishTake,
  Format,
  FreezeBriefInput,
  MediaAsset,
  MediaImport,
  MediaSelection,
  MediaView,
  MotionBeat,
  MotionChoice,
  MotionClaim,
  MotionClaimImage,
  MotionFinish,
  MotionProvenance,
  MotionState,
  MotionView,
  NarrationBeat,
  NarrationTake,
  NarrationView,
  NarrationVoice,
  OutputKind,
  OutputProgress,
  PreviewBoard,
  PreviewClaim,
  PreviewErrorCode,
  PreviewFinish,
  PreviewInputDescriptor,
  PreviewJob,
  PreviewNarrationTakeIds,
  PreviewSoundtrack,
  PreviewView,
  QueueMotion,
  QueuePreview,
  QueueTake,
  RenderClaim,
  RenderReport,
  RenderSlots,
  Research,
  ResearchSource,
  SaveRevisionInput,
  SelectTake,
  Style,
  TakeClaim,
  Topic,
} from "@veyra/contracts";
import {
  Prisma,
  PrismaClient,
  type Topic as TopicRow,
} from "../../generated/prisma/client.js";
import { TOPIC_DATABASE_UNAVAILABLE_MESSAGE } from "../../config/topics";
import {
  evidenceNeedsReview,
  planDecision,
  planRevisionAppend,
  projectBriefView,
  projectRevisionView,
  type BriefProjection,
  type RevisionProjection,
  type StoredDecision,
  type StoredEvidence,
  type StoredRevision,
  type StoredSnapshot,
} from "./brief-view";
import {
  NARRATION_LEASE_MS,
  claimableNarrationTake,
  decodeNarrationBoard,
  inheritedChoices,
  narrationLinesFrom,
  planNarrationFinish,
  isNarrationVoice,
  planNarrationQueue,
  planNarrationSelection,
  projectNarrationTake,
  projectNarrationView,
  projectTakeClaim,
  sameNarrationRequest,
  selectedTakeId,
  storableNarrationTake,
  takeVisibleIn,
  type NarrationScope,
  type StoredNarrationSelection,
  type StoredNarrationTake,
  type StoredNarrationState,
} from "./narration-view";
import {
  PREVIEW_RENDERER_VERSION,
  planPreviewQueue,
  previewKey,
  previewSelected,
  previewSelectionsFrom,
  previewVisualMimes,
  projectPreviewJob,
  projectPreviewView,
  storedPreviewBoard,
  type PreviewAdmission,
  type StoredPreviewJob,
  type StoredPreviewState,
} from "./preview-view";
import {
  ABANDONED_PREVIEW,
  PREVIEW_LEASE_MS,
  planPreviewFinish,
  previewAttemptsSpent,
  previewClaimEligible,
  previewFinishPayload,
  previewInputManifest,
  previewInputRefs,
  previewLeaseLive,
  projectPreviewClaim,
  samePreviewId,
  type PreviewInputRef,
} from "./preview-lease";
import {
  cutCaptionsEndMs,
  firstCutBlocker,
  planCutDecision,
  planCutReview,
  storedCutDecision,
  type CutReviewScope,
  type StoredCutArtifacts,
} from "./cut-review-view";
import { decodeNarrationAudio } from "./narration-audio";
import {
  MOTION_LEASE_MS,
  motionRequestInput,
  isMotionWorkflow,
  planMotionQueue,
  projectMotionJob,
  projectMotionView,
  sameMotionRequest,
  type MotionAdmission,
  type StoredMotionJob,
} from "./motion-view";
import {
  claimableMotionJob,
  motionClaimImage,
  motionFinishPayload,
  motionJobAdmissible,
  planMotionFinish,
  projectMotionClaim,
} from "./motion-lease";
import {
  generatedMotionName,
  motionProvenance,
  planMotionChoice,
  projectMediaAsset,
} from "./motion-choice";
import {
  RENDER_LEASE_MS,
  claimEligible,
  planRenderAdmission,
  planRenderReport,
  projectRenderClaim,
  projectRenderJob,
  renderKey,
  savedSlotsFrom,
  type RenderAdmission,
  type StoredRenderJob,
  type StoredRenderState,
} from "./render-view";
import type { BrandInput, BrandUpdate } from "@veyra/contracts";
import type { AutomationStore } from "../automation/standing";
import type { NoticeStore } from "../notices/notice-rules";
import { PrismaNotices } from "../notices/prisma-notices";
import { PrismaAutomation } from "../automation/prisma-automation";
import { UnknownBrandError } from "../brands/brand-profile";
import { PrismaBrands } from "../brands/prisma-brands";
import type { BackupRecord } from "../backup/backup-records";
import { exportPrismaBackup, restorePrismaBackup } from "../backup/prisma-backup";
import type { BackupStore, RestoreResult } from "../backup/backup-store";
import {
  TopicConflictError,
  TOPIC_CLOCK,
  projectMediaView,
  slotAcceptsMime,
  type DecideCutResult,
  type ExportCutResult,
  type FreezeBriefResult,
  type FinishPreviewResult,
  type FinishTakeResult,
  type MediaConflict,
  type NarrationConflict,
  type NarrationResult,
  type PreviewArtifactKind,
  type PreviewArtifactSeed,
  type FinishMotionResult,
  type MotionBytesKind,
  type MotionChoiceResult,
  type QueueMotionResult,
  type QueuePreviewResult,
  type QueueRenderResult,
  type ReadCutReviewResult,
  type ReadPreviewInputResult,
  type ReadRenderResult,
  type ReadRevisionsResult,
  type ReadyTakeSeed,
  type ReportRenderResult,
  type SaveRevisionResult,
  type TopicChange,
  type TopicClock,
  type TopicStore,
} from "./topic-store";

import {
  archiveStudioRun,
  createStudioStore,
  studioActiveStepBodies,
  studioHydrateRun,
  studioLiftRun,
  studioNeedsLift,
  studioPickBodies,
  studioRunProgress,
  studioScope,
  studioStepMeta,
  type StudioJobOwner,
  type StudioJson,
  type StudioRun,
  type StudioRunOutline,
  type StudioStepBody,
  type StudioTransact,
  type StudioTransaction,
} from "./studio-store";

/**
 * The configured schema raw statements must address: generated queries are
 * qualified by Prisma, raw ones would fall back to the session search path.
 */
export const TOPIC_SCHEMA = Symbol("TOPIC_SCHEMA");

/**
 * Optional test seam invoked inside readCutScope immediately after the one
 * ordered preview-job query that fixes a cut's eligibility instant. Tests use
 * it to pause a transaction there and publish a competing finish on a second
 * database session; production never supplies it.
 */
export const CUT_ELIGIBILITY_QUERY_HOOK = Symbol("CUT_ELIGIBILITY_QUERY_HOOK");

// A stored duplicate keeps the record accepted first, in both stores.
export { TopicConflictError };

@Injectable()
export class PrismaTopicRepository
  extends AbstractPrismaRepository<Topic, TopicRow>
  implements TopicStore, BackupStore, OnModuleInit
{
  constructor(
    @Inject(TRANSACTION_MANAGER) tx: ITransactionManager,
    private readonly prisma: PrismaService<PrismaClient>,
    @Optional() @Inject(TOPIC_SCHEMA) private readonly schema?: string,
    @Optional() @Inject(TOPIC_CLOCK) private readonly clock?: TopicClock,
    @Optional()
    @Inject(CUT_ELIGIBILITY_QUERY_HOOK)
    private readonly afterCutEligibilityQuery?: () => Promise<void> | void,
  ) {
    super(tx);
  }

  private readonly brands = new PrismaBrands(this.tx, name => this.table(name));
  private readonly automation = new PrismaAutomation(this.tx, name => this.table(name), input => this.startRun(input));
  readonly listStanding: AutomationStore["listStanding"] = () => this.automation.listStanding();
  readonly changeStanding: AutomationStore["changeStanding"] = (id, change) => this.automation.changeStanding(id, change);
  readonly listTopicPosts: AutomationStore["listTopicPosts"] = () => this.automation.listTopicPosts();
  readonly changeTopicPosts: AutomationStore["changeTopicPosts"] = (id, change) => this.automation.changeTopicPosts(id, change);
  readonly listPicks: AutomationStore["listPicks"] = () => this.automation.listPicks();
  readonly setPick: AutomationStore["setPick"] = (id, brandId) => this.automation.setPick(id, brandId);
  readonly listAutomaticRuns: AutomationStore["listAutomaticRuns"] = since => this.automation.listAutomaticRuns(since);
  readonly startAutomatic: AutomationStore["startAutomatic"] = (input, since, allowed) => this.automation.startAutomatic(input, since, allowed);
  private readonly notices = new PrismaNotices(this.tx);
  readonly readNotices: NoticeStore["readNotices"] = () => this.notices.readNotices();
  readonly changeNotices: NoticeStore["changeNotices"] = change => this.notices.changeNotices(change);
  readonly listBrands = () => this.brands.listBrands();
  readonly readBrand = (id: string) => this.brands.readBrand(id);
  readonly createBrand = (input: BrandInput) => this.brands.createBrand(input);
  readonly saveBrand = (id: string, update: BrandUpdate) => this.brands.saveBrand(id, update);
  readonly deleteBrand = (id: string) => this.brands.deleteBrand(id);

  /** The server clock, sampled at the serialized transition that reads it. */
  private now(): Date {
    return this.clock === undefined ? new Date() : this.clock();
  }

  /** Step bodies by step key for one run; never loaded by a scheduling transition. */
  private async studioBodies(db: PrismaClient, runId: string, keys?: readonly string[]): Promise<Map<string, StudioStepBody>> {
    const rows = await db.studioStepBlob.findMany({ where: { runId, ...(keys === undefined ? {} : { stepKey: { in: [...keys] } }) } });
    return new Map(rows.map(row => [row.stepKey, {
      inputs: row.inputs === null ? null : JSON.parse(row.inputs) as StudioJson,
      result: row.result === null ? null : JSON.parse(row.result) as StudioJson,
    }]));
  }
  /**
   * Reads one stored run inside the caller's transaction. A run written before
   * step bodies moved to their own rows, or before steps carried an inputs
   * digest, is lifted and persisted here: its bodies are stored and its
   * metadata rewritten atomically, so a later metadata write can never strip
   * completed media or results. Only live steps attach their bodies.
   */
  private async studioRunRow(db: PrismaClient, row: { id: string; data: Prisma.JsonValue }, full: boolean,
    persist: (body: { runId: string; stepKey: string; inputs: StudioJson; result: StudioJson }) => void,
    touch: (run: StudioRun) => void): Promise<StudioRun> {
    const meta = row.data as unknown as StudioRun;
    const legacy = studioNeedsLift(meta);
    if (!legacy && !full) return meta;
    const stored = await this.studioBodies(db, row.id, legacy ? undefined : studioActiveStepBodies(meta));
    if (!legacy) return studioHydrateRun(meta, studioPickBodies(stored, studioActiveStepBodies(meta)));
    const lifted = studioLiftRun(meta, stored);
    for (const [stepKey, body] of lifted.bodies) {
      if (!stored.has(stepKey)) persist({ runId: row.id, stepKey, inputs: body.inputs, result: body.result });
    }
    touch(lifted.run);
    return full ? studioHydrateRun(lifted.run, studioPickBodies(lifted.bodies, studioActiveStepBodies(lifted.run))) : lifted.run;
  }
  private async studioReceiptRun(db: PrismaClient, receipt: StudioRun): Promise<StudioRun> {
    const bodies = await this.studioBodies(db, receipt.runId, studioNeedsLift(receipt) ? undefined : studioActiveStepBodies(receipt));
    return studioHydrateRun(receipt, studioPickBodies(bodies, studioActiveStepBodies(receipt)));
  }

  private readonly studioTransact: StudioTransact = (topicId, requestId, load, apply) => this.tx.run(async () => {
    const db = this.tx.getClient<PrismaClient>();
    // Global request keys also serialize new-topic starts before a topic row exists.
    // Lock order is always request -> topic, never the reverse.
    if (requestId !== null) await db.$queryRawUnsafe(
      "SELECT true AS locked FROM (SELECT pg_advisory_xact_lock(hashtext($1))) AS submission", `${this.schema ?? "public"}:studio:${requestId}`,
    );
    if (topicId !== null) await this.lockTopic(db, topicId);
    const topic = topicId === null ? null : await db.topic.findUnique({
      where: { id: topicId }, include: { sources: { include: { claims: true } }, briefSnapshots: true },
    });
    const revisions = topicId === null ? [] : await db.outputRevision.findMany({ where: { topicId }, select: { id: true, kind: true, version: true } });
    // Scheduling metadata of every generation is cheap; step bodies never travel with it.
    const summaries = topicId === null ? [] : (await db.studioRun.findMany({
      where: { topicId }, orderBy: { generation: "asc" }, select: { id: true, generation: true, status: true },
    })).map(row => ({ runId: row.id, generation: row.generation, status: row.status as StudioRun["status"] }));
    const request = requestId === null ? null : await db.studioRequest.findUnique({ where: { requestId } });
    const dirty = new Set<string>();
    const bodies = new Map<string, { runId: string; stepKey: string; inputs?: StudioJson; result?: StudioJson }>();
    const persist = (body: { runId: string; stepKey: string; inputs: StudioJson; result: StudioJson }) => {
      const key = `${body.runId.toLowerCase()}:${body.stepKey}`;
      bodies.set(key, { ...(bodies.get(key) ?? { runId: body.runId.toLowerCase(), stepKey: body.stepKey }), ...body });
    };
    const touch = (run: StudioRun) => { dirty.add(run.runId); };
    const runs: StudioRun[] = [];
    if (load.runs === "meta" || load.runs === "full") {
      const wanted = load.runId?.toLowerCase() ?? summaries.at(-1)?.runId;
      const row = wanted === undefined ? null : await db.studioRun.findUnique({ where: { id: wanted }, select: { id: true, topicId: true, data: true } });
      if (row && row.topicId === topicId) runs.push(await this.studioRunRow(db, row, load.runs === "full", persist, touch));
    }
    // Only the step bodies this operation named are read with the transaction.
    const stepBodies = new Map<string, StudioStepBody>();
    if (load.runs === "meta" && load.bodies !== undefined && load.bodies.length > 0 && runs[0] !== undefined) {
      for (const [key, body] of await this.studioBodies(db, runs[0].runId, load.bodies)) stepBodies.set(key, body);
    }
    // One indexed row names the run and step that own a worker job, never a scan.
    let job: StudioJobOwner | null = null;
    if (load.runs === "none" && load.jobId !== undefined) {
      const owner = await db.studioJob.findUnique({ where: { jobId: load.jobId } });
      const ownerRun = owner ? await db.studioRun.findUnique({ where: { id: owner.runId }, select: { topicId: true } }) : null;
      if (owner && ownerRun) job = { topicId: ownerRun.topicId, runId: owner.runId, stepKey: owner.stepKey };
    }
    const jobs: { jobId: string; runId: string; stepKey: string }[] = [];
    // These JSON aggregates are private, written only by the typed transitions below.
    const state: StudioTransaction = {
      scope: topic ? studioScope(this.toDomain(topic), topic.archived,
        topic.sources.map(s => ({ id: s.id, kind: s.kind as ResearchSource["kind"], value: s.value })),
        topic.sources.flatMap(s => s.claims.map(c => ({ id: c.id, sourceId: c.sourceId, text: c.text, status: c.status as Claim["status"], verificationLosses: c.verificationLosses }))),
        topic.briefSnapshots.map(s => ({ ...s, evidence: storedEvidence(s.evidence) })),
        revisions.map(r => ({ ...r, kind: r.kind as OutputKind }))) : null,
      runs,
      summaries,
      request: request ? { requestId: request.requestId, payload: request.payload,
        receipt: await this.studioReceiptRun(db, request.receipt as unknown as StudioRun) } : null,
      newTopic: null, now: this.now().getTime(),
      stepBodies, job,
      touch,
      writeBody: (runId, stepKey, patch) => {
        const key = `${runId.toLowerCase()}:${stepKey}`;
        bodies.set(key, { ...(bodies.get(key) ?? { runId: runId.toLowerCase(), stepKey }), ...patch });
      },
      indexJob: (runId, stepKey, jobId) => { jobs.push({ jobId, runId: runId.toLowerCase(), stepKey }); },
    };
    const result = apply(state);
    if (state.newTopic) {
      // The run keeps its consented copy even when the brand was deleted meanwhile.
      const { brandId, ...rest } = state.newTopic;
      await db.topic.create({ data: this.toPersistenceCreate(
        brandId !== undefined && await this.brands.hold(brandId) ? state.newTopic : rest) });
    }
    for (const runId of dirty) {
      const run = state.runs.find(row => row.runId === runId);
      if (!run) continue;
      // Only the scheduling aggregate is written; step bytes stay in their own rows.
      const meta = studioStepMeta(run);
      const data = { topicId: meta.topicId, generation: meta.generation, active: meta.status !== "stopped",
        status: meta.status, data: JSON.parse(JSON.stringify(meta)) as Prisma.InputJsonObject };
      await db.studioRun.upsert({ where: { id: meta.runId }, create: { id: meta.runId, ...data }, update: data });
    }
    for (const body of bodies.values()) {
      const inputs = body.inputs === undefined ? undefined : JSON.stringify(body.inputs);
      const stepResult = body.result === undefined ? undefined : JSON.stringify(body.result);
      await db.studioStepBlob.upsert({
        where: { runId_stepKey: { runId: body.runId, stepKey: body.stepKey } },
        create: { runId: body.runId, stepKey: body.stepKey, inputs: inputs ?? null, result: stepResult ?? null },
        update: { ...(inputs === undefined ? {} : { inputs }), ...(stepResult === undefined ? {} : { result: stepResult }) },
      });
    }
    for (const item of jobs) await db.studioJob.upsert({ where: { jobId: item.jobId }, create: item, update: { runId: item.runId, stepKey: item.stepKey } });
    if (!request && state.request) await db.studioRequest.create({ data: {
      requestId: state.request.requestId, runId: state.request.receipt.runId,
      payload: state.request.payload, receipt: JSON.parse(JSON.stringify(state.request.receipt)) as Prisma.InputJsonObject,
    } });
    return result;
  });
  private readonly studio = createStudioStore(this.studioTransact);
  readonly commitStudioReview = this.studio.commitStudioReview;
  readonly readStudioScope = this.studio.readStudioScope;
  readonly startRun = this.studio.startRun;
  readonly readRun = this.studio.readRun;
  readonly readRunMeta = this.studio.readRunMeta;
  readonly readStudioBodies = this.studio.readStudioBodies;
  readonly readStudioJob = this.studio.readStudioJob;
  readonly selectStudioVisuals = this.studio.selectStudioVisuals;
  readonly rejectStudioVisual = this.studio.rejectStudioVisual;
  readonly retakeStudioScene = this.studio.retakeStudioScene;
  readonly claimStep = this.studio.claimStep;
  readonly renewStep = this.studio.renewStep;
  readonly finishStep = this.studio.finishStep;
  readonly stopRun = this.studio.stopRun;
  readonly readStudioAction = this.studio.readStudioAction;
  readonly readStudioStart = this.studio.readStudioStart;
  readonly applyStudioAction = this.studio.applyStudioAction;
  readonly setStudioState = this.studio.setStudioState;
  readonly retryStudioStep = this.studio.retryStudioStep;
  /** Only runs that can still schedule local or model work are enumerated. */
  async listStudioRuns() {
    return this.tx.run(async () => {
      const rows = await this.tx.getClient<PrismaClient>().studioRun.findMany({
        where: { status: { in: ["queued", "running"] } }, select: { topicId: true, id: true },
      });
      return rows.map(({ topicId, id }) => ({ topicId, runId: id }));
    });
  }

  async studioReviewTransaction<T>(topicId: string, requestId: string | null, apply: (store: TopicStore) => Promise<T>): Promise<T> {
    return this.tx.run(async () => {
      const db = this.tx.getClient<PrismaClient>();
      if (requestId !== null) await db.$queryRawUnsafe(
        "SELECT true AS locked FROM (SELECT pg_advisory_xact_lock(hashtext($1))) AS submission", `${this.schema ?? "public"}:studio:${requestId}`);
      await this.lockTopic(db, topicId);
      // Nested store calls join this transaction; an exception rolls back all
      // revisions, media, decisions and the durable replay receipt together.
      return apply(this);
    });
  }

  async attachStudioProduction(topicId: string, revisionId: string, p: StudioProduction): Promise<void> {
    const db = this.tx.getClient<PrismaClient>();
    for (const s of p.scenes) {
      await db.mediaAsset.create({ data: { id: s.assetId, topicId, name: s.name, mime: "video/mp4", size: s.clip.length, rights: s.rights, bytes: new Uint8Array(s.clip) } });
      await db.mediaSlot.upsert({ where: { topicId_revisionId_slot: { topicId, revisionId, slot: s.beat } },
        create: { topicId, revisionId, slot: s.beat, assetId: s.assetId }, update: { assetId: s.assetId } });
      await db.narrationTake.create({ data: { id: s.takeId, topicId, revisionId, beat: s.beat, line: s.line, voice: s.voice, seed: s.seed, speed: s.speed, audio: new Uint8Array(s.audio), state: "ready" } });
      await db.narrationSelection.upsert({ where: { topicId_revisionId_beat: { topicId, revisionId, beat: s.beat } },
        create: { topicId, revisionId, beat: s.beat, takeId: s.takeId }, update: { takeId: s.takeId } });
    }
    const soundtrack = { kind: "narration" as const, takeIds: p.takeIds };
    await db.previewJob.create({ data: { id: p.jobId, topicId, revisionId,
      rendererVersion: PREVIEW_RENDERER_VERSION, board: JSON.parse(JSON.stringify(p.board)) as Prisma.InputJsonObject,
      dedupeKey: previewKey(topicId, revisionId, PREVIEW_RENDERER_VERSION, p.visuals, soundtrack),
      hookVisualId: p.visuals[0], setupVisualId: p.visuals[1], changeVisualId: p.visuals[2], resultVisualId: p.visuals[3], takeawayVisualId: p.visuals[4],
      soundtrackKind: "narration", hookTakeId: p.takeIds[0], setupTakeId: p.takeIds[1], changeTakeId: p.takeIds[2], resultTakeId: p.takeIds[3], takeawayTakeId: p.takeIds[4], state: "ready", attempts: 1 } });
    await db.previewArtifact.createMany({ data: [{ topicId, jobId: p.jobId, kind: "video", bytes: new Uint8Array(p.video) }, { topicId, jobId: p.jobId, kind: "captions", bytes: new Uint8Array(p.captions) }] });
  }

  async onModuleInit() {
    try {
      await this.ready();
    } catch {
      await this.prisma.onModuleDestroy();
      throw new Error(TOPIC_DATABASE_UNAVAILABLE_MESSAGE);
    }
  }

  async ready() {
    await this.prisma.client.topic.findFirst({ select: { id: true } });
  }

  protected modelDelegate(client: PrismaClientLike) {
    return (client as PrismaClient).topic;
  }

  protected toDomain(row: TopicRow): Topic {
    return {
      id: row.id,
      title: row.title,
      format: row.format as Format,
      ...(row.style === null ? {} : { style: row.style as Style }),
      ...(row.brandId === null ? {} : { brandId: row.brandId }),
    };
  }

  protected toPersistenceCreate(topic: Topic) {
    return {
      id: topic.id,
      title: topic.title,
      format: topic.format,
      style: topic.style ?? null,
      brandId: topic.brandId ?? null,
    };
  }

  protected toPersistenceUpdate(patch: Partial<Topic>) {
    return {
      title: patch.title,
      format: patch.format,
      style: patch.format === "Post" ? null : patch.style,
    };
  }

  /** Reject titles that cannot round-trip through UTF-8 PostgreSQL TEXT. */
  titleValidationError(title: string): string | undefined {
    if (title.includes("\u0000")) {
      return "title must not contain NUL characters";
    }
    if (!title.isWellFormed()) {
      return "title must be well-formed Unicode";
    }
    return undefined;
  }

  /**
   * Inserts a new topic. The supplied id is used as-is and an existing id is
   * never updated: a duplicate raises {@link TopicConflictError} so the stored
   * record stays the one that was accepted first.
   */
  async insert(topic: Topic): Promise<Topic> {
    const errorMessage = this.titleValidationError(topic.title);
    if (errorMessage !== undefined) {
      throw new TypeError(errorMessage);
    }
    try {
      if (topic.brandId === undefined) return await this.create(topic);
      return await this.tx.run(async () => {
        if (!await this.brands.hold(topic.brandId!)) throw new UnknownBrandError();
        return this.create(topic);
      });
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new TopicConflictError(topic.id);
      }
      throw error;
    }
  }

  /** Returns stored topics, newest insert first, using the internal sequence. */
  async list(archived = false): Promise<Topic[]> {
    const rows = await this.tx.getClient<PrismaClient>().topic.findMany({
      where: { archived },
      orderBy: { seq: "desc" },
    });
    return rows.map((row) => this.toDomain(row));
  }

  /** One consistent projection without revision text, citations, notes or media.
   * Only fixed table names go through the configured schema helper. */
  async progress() {
    const db = this.tx.getClient<PrismaClient>();
    type Row = import("@veyra/contracts").TopicProgress & {
      videoText: string | null; cutId: string | null; cutStatus: NonNullable<OutputProgress["cut"]>["status"]; claimsOpen: number; postId: string | null; videoId: string | null; outline: StudioRunOutline | null;
    };
    const rows = await db.$queryRawUnsafe<Row[]>(`
      WITH briefs AS (
        SELECT s.id, s."topicId", s.version, EXISTS (
          SELECT 1 FROM jsonb_array_elements(s.evidence) e
          LEFT JOIN ${this.table("claims")} c
            ON c."topicId" = s."topicId" AND c.id = (e->>'claimId')::uuid
          WHERE c.id IS NULL OR to_jsonb(c."verificationLosses") IS DISTINCT FROM (e->'verificationLosses')
        ) AS flagged
        FROM ${this.table("brief_snapshots")} s
        JOIN ${this.table("topics")} t ON t.id = s."topicId" AND NOT t.archived
      ), heads AS (
        SELECT DISTINCT ON (r."topicId", r.kind) r."topicId", r.kind, r.version, r.id, r."snapshotId"
        FROM ${this.table("output_revisions")} r
        JOIN ${this.table("topics")} active ON active.id = r."topicId" AND NOT active.archived
        ORDER BY r."topicId", r.kind, r.version DESC
      ), outputs AS (
        SELECT h."topicId", jsonb_object_agg(h.kind, jsonb_build_object(
          'version', h.version, 'status', COALESCE(d.status, 'Draft'), 'needsReview', b.flagged
        )) AS kinds
        FROM heads h JOIN briefs b ON b.id = h."snapshotId" AND b."topicId" = h."topicId"
        LEFT JOIN ${this.table("editorial_decisions")} d ON d."revisionId" = h.id
        GROUP BY h."topicId"
      )
      SELECT t.id,
        EXISTS (SELECT 1 FROM ${this.table("research_sources")} s WHERE s."topicId" = t.id) AS "hasSource",
        EXISTS (SELECT 1 FROM ${this.table("claims")} c WHERE c."topicId" = t.id AND c.status = 'verified') AS verified,
        (SELECT count(*)::int FROM ${this.table("claims")} c WHERE c."topicId" = t.id AND c.status = 'open') AS "claimsOpen",
        v.text AS "videoText", cut.id AS "cutId", cut.status AS "cutStatus",
        b.version AS brief, o.kinds->'Post' AS "Post", o.kinds->'Video' AS "Video",
        hp.id AS "postId", hv.id AS "videoId", run.outline
      FROM ${this.table("topics")} t
      LEFT JOIN (SELECT "topicId", max(version) AS version FROM briefs WHERE NOT flagged GROUP BY "topicId") b
        ON b."topicId" = t.id
      LEFT JOIN outputs o ON o."topicId" = t.id
      LEFT JOIN LATERAL (
        SELECT jsonb_build_object(
          'generation', r.generation, 'version', r.data->'version', 'status', r.status, 'heads', r.data->'heads', 'consent', r.data->'consent', 'acceptedExample', r.data->'acceptedExample', 'auto', r.data->'auto',
          'candidates', (SELECT COALESCE(jsonb_agg(jsonb_build_object(
            'id', c->'id', 'output', c->'output', 'dependencies', c->'dependencies') ORDER BY n), '[]'::jsonb)
            FROM jsonb_array_elements(r.data->'candidates') WITH ORDINALITY AS x(c, n)),
          'steps', (SELECT COALESCE(jsonb_agg(jsonb_build_object(
            'key', s->'key', 'stage', s->'stage', 'state', s->'state', 'invalidated', s->'invalidated') ORDER BY n), '[]'::jsonb)
            FROM jsonb_array_elements(r.data->'steps') WITH ORDINALITY AS y(s, n))
        ) AS outline
        FROM ${this.table("studio_runs")} r WHERE r."topicId" = t.id ORDER BY r.generation DESC LIMIT 1
      ) run ON true
      LEFT JOIN heads hp ON hp."topicId" = t.id AND hp.kind = 'Post'
      LEFT JOIN heads hv ON hv."topicId" = t.id AND hv.kind = 'Video'
      LEFT JOIN ${this.table("output_revisions")} v ON v.id = hv.id
      LEFT JOIN LATERAL (
        SELECT j.id, d.status FROM ${this.table("preview_jobs")} j
        LEFT JOIN ${this.table("preview_decisions")} d ON d."jobId" = j.id
        WHERE j."topicId" = t.id AND j."revisionId" = v.id AND j.state = 'ready' ORDER BY j.seq DESC LIMIT 1
      ) cut ON true
      WHERE NOT t.archived ORDER BY t.seq DESC
    `);
    // Decode only the current video. Never return private script text to the library.
    const now = this.now().getTime();
    return rows.map(({ videoText, cutId, cutStatus, claimsOpen, postId, videoId, outline, ...row }) => {
      if (claimsOpen) row.openClaims = claimsOpen;
      if (row.Video && videoText && decodeNarrationBoard(videoText)) {
        row.Video.storyboard = true;
        row.Video.previewReady = cutId !== null;
        if (cutId !== null) row.Video.cut = { id: cutId, status: cutStatus };
      }
      if (outline) row.run = studioRunProgress(outline, { Post: postId, Video: videoId }, now);
      return row;
    });
  }

  async research(topicId: string) {
    // Join in one schema-aware statement for a consistent snapshot.
    const topic = await this.tx.getClient<PrismaClient>().topic.findUnique({
      relationLoadStrategy: "join",
      where: { id: topicId },
      select: { sources: {
        orderBy: { seq: "asc" },
        select: { id: true, kind: true, value: true, claims: true },
      } },
    });
    if (!topic) return null;
    const sources = topic.sources.map(({ id, kind, value }) => ({ id, kind, value }));
    const claims = topic.sources.flatMap(source => source.claims)
      .sort((a, b) => a.seq - b.seq)
      .map(({ id, sourceId, text, status }) => ({ id, sourceId, text, status }));
    return { sources, claims } as Research;
  }

  async addSource(topicId: string, source: ResearchSource) {
    const db = this.tx.getClient<PrismaClient>();
    if (!await db.topic.count({ where: { id: topicId } })) return null;
    await db.researchSource.create({ data: { topicId, ...source } });
    return { ...source };
  }

  async addClaim(topicId: string, claim: Claim) {
    return this.tx.run(async () => {
      const db = this.tx.getClient<PrismaClient>();
      // Evidence membership is part of a run's frozen input guard too.
      await this.lockTopic(db, topicId);
      if (!await db.researchSource.count({ where: { topicId, id: claim.sourceId } })) return null;
      await db.claim.create({ data: { topicId, ...claim } });
      return { ...claim };
    });
  }

  /**
   * Changes one claim's status and keeps its private verification counter:
   * the counter moves exactly once when the claim leaves `verified`, inside
   * the same transaction as the status write.
   */
  async setClaimStatus(topicId: string, claimId: string, status: Claim["status"]) {
    return this.tx.run(async () => {
      const db = this.tx.getClient<PrismaClient>();
      // The topic row serializes this transition with every snapshot freeze.
      await this.lockTopic(db, topicId);
      const current = await db.claim.findFirst({
        where: { topicId, id: claimId },
        select: { status: true },
      });
      if (!current) return null;
      const leavingVerified = current.status === "verified" && status !== "verified";
      const [row] = await db.claim.updateManyAndReturn({
        where: { topicId, id: claimId },
        data: {
          status,
          ...(leavingVerified ? { verificationLosses: { increment: 1 } } : {}),
        },
        select: { id: true, sourceId: true, text: true },
      });
      return row ? { ...row, status } : null;
    });
  }

  async patchTopic(id: string, change: TopicChange): Promise<Topic | null> {
    return this.tx.run(async () => {
      const db = this.tx.getClient<PrismaClient>();
      // Brand before topic, the order a brand's deletion locks them in.
      if ("brandId" in change && change.brandId !== null && !await this.brands.hold(change.brandId)) {
        if (await db.topic.findUnique({ where: { id }, select: { id: true } }) === null) return null;
        throw new UnknownBrandError();
      }
      await this.lockTopic(db, id);
      const rows = await db.topic.updateManyAndReturn({ where: { id }, data: change });
      // A pick belongs to one brand and does not come back with it.
      if ("brandId" in change) await db.topicPick.deleteMany({ where: { topicId: id, ...(change.brandId === null ? {} : { NOT: { brandId: change.brandId } }) } });
      if (rows.length && "archived" in change && change.archived) {
        for (const row of await db.studioRun.findMany({ where: { topicId: id, active: true } })) {
          const run = row.data as unknown as StudioRun;
          archiveStudioRun(run);
          await db.studioRun.update({ where: { id: row.id }, data: {
            active: false, status: run.status, data: JSON.parse(JSON.stringify(run)) as Prisma.InputJsonObject,
          } });
        }
      }
      return rows.length ? this.toDomain(rows[0]) : null;
    });
  }

  async readBrief(topicId: string): Promise<BriefView | null> {
    const projection = await this.readBriefProjection(this.tx.getClient<PrismaClient>(), topicId);
    return projection === null ? null : projectBriefView(projection);
  }

  async readRevisions(topicId: string, kind: OutputKind): Promise<ReadRevisionsResult> {
    const projection = await this.readRevisionProjection(this.tx.getClient<PrismaClient>(), topicId, kind);
    return projection === null ? null : projectRevisionView(projection);
  }

  async saveRevision(
    topicId: string,
    kind: OutputKind,
    input: SaveRevisionInput,
  ): Promise<SaveRevisionResult> {
    return this.tx.run(async (): Promise<SaveRevisionResult> => {
      // Join the active Nathapp transaction (including an outer rollback).
      const db = this.tx.getClient<PrismaClient>();
      // The topic row serializes this append with every brief write and with
      // competing saves of either kind, so the checks and the insert below see
      // one stable history.
      await this.lockTopic(db, topicId);
      const projection = await this.readRevisionProjection(db, topicId, kind);
      if (projection === null) return null;
      const append = planRevisionAppend(projection, input, randomUUID());
      if ("conflict" in append) return append;
      // Allocate from visible revision rows, not a sequence: rollbacks must
      // restore availability. The topic lock serializes allocation; the unique
      // (topicId, kind, version) constraint is the final storage backstop.
      const row = await db.outputRevision.create({
        data: {
          id: append.id,
          topicId: append.topicId,
          snapshotId: append.snapshotId,
          kind: append.kind,
          version: append.version,
          text: append.text,
        },
        select: {
          id: true,
          topicId: true,
          snapshotId: true,
          kind: true,
          version: true,
          text: true,
        },
      });
      if (kind === "Video" && input.expectedHeadId !== null) {
        await this.inheritVideoInputs(db, row.topicId, input.expectedHeadId, row.id, row.text);
      }
      // The consistent state read under the lock plus our own appended row; no
      // second live read can mix later evidence into the returned view.
      return projectRevisionView({
        ...projection,
        revisions: [...projection.revisions, { ...row, kind: row.kind as OutputKind }],
      });
    });
  }

  /** Copy references inside the same topic lock and transaction as the new head. */
  private async inheritVideoInputs(
    db: PrismaClient, topicId: string, previousId: string, revisionId: string, text: string,
  ): Promise<void> {
    const slots = await db.mediaSlot.findMany({
      where: { topicId, revisionId: previousId },
      select: { slot: true, assetId: true },
    });
    if (slots.length) {
      const promoted = await this.promotedProvenance(db, topicId, slots.map((row) => row.assetId));
      await db.mediaSlot.createMany({
        data: slots.map(({ slot, assetId }) => ({
          topicId, revisionId, slot,
          assetId: promoted.get(assetId.toLowerCase())?.sourceAssetId ?? assetId,
        })),
      });
    }
    const lines = narrationLinesFrom(text);
    if (!lines) return;
    const choices = await this.readNarrationSelections(db, topicId, previousId);
    if (!choices.length) return;
    const takes = await db.narrationTake.findMany({
      where: { topicId, id: { in: choices.map((choice) => choice.takeId) } },
      select: { id: true, line: true, beat: true, state: true },
    });
    const data = inheritedChoices(revisionId, lines, choices, takes.map((take) => ({
      ...take, beat: storedNarrationBeat(take.beat), state: storedNarrationState(take.state),
    })));
    if (data.length) await db.narrationSelection.createMany({ data });
  }

  async recordDecision(
    topicId: string,
    kind: OutputKind,
    input: DecisionInput,
  ): Promise<ReadRevisionsResult> {
    return this.tx.run(async (): Promise<ReadRevisionsResult> => {
      const db = this.tx.getClient<PrismaClient>();
      // Shares the topic lock with saves and verification loss, so the head
      // and its evidence cannot change between the check and the write.
      await this.lockTopic(db, topicId);
      const projection = await this.readRevisionProjection(db, topicId, kind);
      if (projection === null) return null;
      const plan = planDecision(projection, input);
      if ("conflict" in plan) return plan;
      const { decision } = plan;
      if (plan.insert) {
        await db.editorialDecision.create({
          data: { revisionId: decision.revisionId, status: decision.status, note: decision.note },
        });
      } else {
        // Finalize only an existing In review row, once.
        const { count } = await db.editorialDecision.updateMany({
          where: { revisionId: decision.revisionId, status: "In review" },
          data: { status: decision.status, note: decision.note },
        });
        if (count !== 1) return { conflict: true };
      }
      if (kind === "Post" && decision.status === "Approved") await this.automation.approved(topicId, decision.revisionId, (this.clock?.() ?? new Date()).getTime());
      const others = (projection.decisions ?? []).filter(
        (row) => row.revisionId.toLowerCase() !== decision.revisionId.toLowerCase(),
      );
      return projectRevisionView({ ...projection, decisions: [...others, decision] });
    });
  }

  async importMedia(topicId: string, input: MediaImport): Promise<MediaAsset | null> {
    return this.tx.run(async () => {
      // Join the active Nathapp transaction (including an outer rollback).
      const db = this.tx.getClient<PrismaClient>();
      if (!await db.topic.count({ where: { id: topicId } })) return null;
      const bytes = Buffer.from(input.base64, "base64");
      const row = await db.mediaAsset.create({
        data: {
          topicId,
          name: input.name.trim(),
          mime: input.mime,
          size: bytes.length,
          rights: input.rights.trim(),
          bytes,
        },
        select: { id: true, name: true, mime: true, size: true, rights: true },
      });
      return { ...row, mime: row.mime as MediaAsset["mime"] };
    });
  }

  /**
   * The recorded bytes of one asset of this topic's library, or null for an
   * absent or foreign asset. Frozen into a claimed studio job, never aliased.
   */
  async readMediaBytes(topicId: string, assetId: string): Promise<Buffer | null> {
    const row = await this.tx.getClient<PrismaClient>().mediaAsset.findUnique({
      where: { id: assetId },
      select: { topicId: true, bytes: true },
    });
    if (!row || row.topicId.toLowerCase() !== topicId.toLowerCase()) return null;
    return Buffer.from(row.bytes);
  }

  async listMedia(topicId: string): Promise<MediaAsset[] | null> {
    const db = this.tx.getClient<PrismaClient>();
    const topic = await db.topic.findUnique({
      relationLoadStrategy: "join",
      where: { id: topicId },
      select: {
        mediaAssets: {
          orderBy: { seq: "asc" },
          select: { id: true, name: true, mime: true, size: true, rights: true },
        },
      },
    });
    if (!topic) return null;
    // Only a video/mp4 can be a derived clip, so the motion relation is read
    // for the assets that could be one and for nothing else: reading an
    // imported still, WAV or footage never touches the motion tables.
    const clips = topic.mediaAssets.filter((row) => row.mime === "video/mp4");
    const promoted =
      clips.length === 0
        ? new Map<string, MotionProvenance>()
        : await this.promotedProvenance(db, topicId, clips.map((row) => row.id));
    return topic.mediaAssets.map((row) =>
      projectMediaAsset(
        { ...row, mime: row.mime as MediaAsset["mime"] },
        promoted.get(row.id.toLowerCase()) ?? null,
      ),
    );
  }

  /**
   * The derived provenance of the promoted clips among these asset ids. It is
   * rebuilt from the motion job that owns each one, so no column on an asset
   * ever stores a provenance of its own.
   */
  private async promotedProvenance(
    db: PrismaClient,
    topicId: string,
    assetIds: readonly string[],
  ): Promise<Map<string, MotionProvenance>> {
    const jobs = await db.motionJob.findMany({
      where: { topicId, assetId: { in: [...assetIds] } },
      select: {
        id: true,
        assetId: true,
        sourceAssetId: true,
        revisionId: true,
        beat: true,
        workflow: true,
      },
    });
    const promoted = new Map<string, MotionProvenance>();
    for (const job of jobs) {
      if (job.assetId === null) continue;
      promoted.set(job.assetId.toLowerCase(), storedMotionProvenance(job));
    }
    return promoted;
  }

  async readMedia(topicId: string, revisionId: string): Promise<MediaView | null> {
    if (!UUID_PATTERN.test(topicId) || !UUID_PATTERN.test(revisionId)) return null;
    const db = this.tx.getClient<PrismaClient>();
    const revision = await db.outputRevision.findFirst({
      where: { topicId, id: revisionId, kind: "Video" },
      select: { id: true },
    });
    if (!revision) return null;
    // Slots first: imports are append-only, so every selected asset is
    // present in the later asset listing.
    const rows = await db.mediaSlot.findMany({
      where: { topicId, revisionId: revision.id },
      select: { slot: true, assetId: true },
    });
    const assets = await this.listMedia(topicId);
    if (assets === null) return null;
    return projectMediaView(revision.id, assets, new Map(rows.map((r) => [r.slot, r.assetId])));
  }

  async setMedia(
    topicId: string,
    revisionId: string,
    input: MediaSelection,
  ): Promise<MediaView | MediaConflict | null> {
    if (!UUID_PATTERN.test(topicId) || !UUID_PATTERN.test(revisionId)) return null;
    return this.tx.run(async (): Promise<MediaView | MediaConflict | null> => {
      const db = this.tx.getClient<PrismaClient>();
      // The topic row serializes slot writes; the composite keys and the slot
      // primary key remain the storage backstops.
      await this.lockTopic(db, topicId);
      const revision = await db.outputRevision.findFirst({
        where: { topicId, id: revisionId, kind: "Video" },
        select: { id: true },
      });
      if (!revision) return null;
      if (input.assetId === null) {
        await db.mediaSlot.deleteMany({
          where: { topicId, revisionId: revision.id, slot: input.slot },
        });
      } else {
        if (!UUID_PATTERN.test(input.assetId)) return { conflict: true };
        const asset = await db.mediaAsset.findFirst({
          where: { topicId, id: input.assetId },
          select: { id: true, mime: true },
        });
        if (!asset || !slotAcceptsMime(input.slot, asset.mime)) return { conflict: true };
        // A derived clip belongs to the one revision and beat that chose it,
        // so no generic assignment may select it, whatever the revision, slot
        // or style is asking for. Only an MP4 is ever derived.
        if (
          asset.mime === "video/mp4" &&
          (await this.promotedMotionClip(db, topicId, asset.id))
        ) {
          return { conflict: true };
        }
        await this.writeMediaSlot(db, topicId, revision.id, input.slot, asset.id);
      }
      const assets = await this.listMedia(topicId);
      const rows = await db.mediaSlot.findMany({
        where: { topicId, revisionId: revision.id },
        select: { slot: true, assetId: true },
      });
      return projectMediaView(revision.id, assets ?? [], new Map(rows.map((r) => [r.slot, r.assetId])));
    });
  }

  async queueRender(
    topicId: string,
    revisionId: string,
    slots: RenderSlots,
  ): Promise<QueueRenderResult> {
    if (!UUID_PATTERN.test(topicId) || !UUID_PATTERN.test(revisionId)) return null;
    return this.tx.run(async (): Promise<QueueRenderResult> => {
      // Join the active Nathapp transaction (including an outer rollback).
      const db = this.tx.getClient<PrismaClient>();
      // The topic row serializes this admission with slot writes, revision
      // saves, editorial decisions and verification changes.
      await this.lockTopic(db, topicId);
      const admission = await this.readRenderAdmission(db, topicId, revisionId);
      if (admission === null) return null;
      const plan = planRenderAdmission(admission, slots);
      if ("conflict" in plan) return plan;
      const dedupeKey = renderKey(admission.topicId, admission.revisionId, plan);
      const existing = await db.renderJob.findUnique({
        where: { dedupeKey },
        select: RENDER_JOB_SELECT,
      });
      const now = this.now();
      if (existing !== null) return projectRenderJob(toStoredRenderJob(existing), now);
      const row = await db.renderJob.create({
        data: {
          id: randomUUID(),
          topicId: admission.topicId,
          revisionId: admission.revisionId,
          dedupeKey,
          hookAssetId: plan.Hook,
          setupAssetId: plan.Setup,
          changeAssetId: plan.Change,
          resultAssetId: plan.Result,
          takeawayAssetId: plan.Takeaway,
          audioAssetId: plan.Audio,
          createdAt: now,
        },
        select: RENDER_JOB_SELECT,
      });
      return projectRenderJob(toStoredRenderJob(row), now);
    });
  }

  async readRender(topicId: string, revisionId: string): Promise<ReadRenderResult> {
    if (!UUID_PATTERN.test(topicId) || !UUID_PATTERN.test(revisionId)) return null;
    return this.tx.run(async (): Promise<ReadRenderResult> => {
      const db = this.tx.getClient<PrismaClient>();
      // The topic row is the lock every slot write takes: holding it across
      // both reads makes the saved selection and the job matching it one
      // state, so the prepared job of a superseded selection is never returned
      // for the selection the revision holds now.
      await this.lockTopic(db, topicId);
      const revision = await db.outputRevision.findFirst({
        where: { topicId, id: revisionId, kind: "Video" },
        select: {
          id: true,
          topicId: true,
          mediaSlots: { select: { slot: true, assetId: true } },
        },
      });
      if (revision === null) return null;
      // The current saved selection decides which job, if any, this revision has.
      const savedSlots = savedSlotsFrom(slotRows(revision.mediaSlots));
      const row = await db.renderJob.findUnique({
        where: { dedupeKey: renderKey(revision.topicId, revision.id, savedSlots) },
        select: RENDER_JOB_SELECT,
      });
      // The projection is sampled after the read: an attempt may expire while
      // the lookup runs, and the deadline decides what the caller sees.
      return { job: row === null ? null : projectRenderJob(toStoredRenderJob(row), this.now()) };
    });
  }

  /**
   * Claims the oldest eligible job with the row lock held across the check and
   * the lease replacement, so independent connections claim one job once. The
   * eligibility decision and the deadline both come from the server clock
   * sampled after any lock wait, never before it: a candidate that is locked
   * is reconsidered at a fresh sample, so an older lease that expired during
   * the wait is claimed instead of a later row. A claim that finds nothing
   * eligible yet still waits for the next candidate row's lock, so a lease
   * that reaches its deadline while this claim is already selecting is taken
   * at the fresh sample that follows the wait.
   */
  async claimRender(): Promise<RenderClaim | null> {
    return this.tx.run(async (): Promise<RenderClaim | null> => {
      // Join the active Nathapp transaction (including an outer rollback).
      const db = this.tx.getClient<PrismaClient>();
      // One claim selects its candidates at a time. A claim keeps the rows it
      // has locked while it waits for the next one, so two claims walking the
      // same rows in opposite orders would wait on each other; the selection
      // lock is transaction scoped and released with this transaction,
      // including on a rollback.
      await this.lockClaimSelection(db);
      // The rows this attempt holds a lock on: no row is locked twice, and
      // only a row that is eligible at the fresh sample is claimed.
      const held = new Set<string>();
      for (;;) {
        // Sampled after every earlier lock wait: the rows below are decided
        // on at the instant this claim serializes.
        const now = this.now();
        const rows = await this.readClaimCandidates(db);
        const eligible = rows.find((row) => claimEligible(toStoredRenderJob(row), now));
        if (eligible !== undefined) {
          const job = toStoredRenderJob(eligible);
          if (!held.has(job.id)) {
            await this.lockJobRow(db, job.id);
            held.add(job.id);
            // The lock may have waited for a report on this row, so the clock
            // is sampled again before this attempt decides anything.
            continue;
          }
          const lease = randomUUID();
          await db.renderJob.update({
            where: { id: job.id },
            data: {
              state: "running",
              progress: 0,
              lease,
              leaseExpiresAt: new Date(now.getTime() + RENDER_LEASE_MS),
              receiptVersion: null,
            },
          });
          return projectRenderClaim(job, lease);
        }
        // Nothing is claimable yet: waiting for the next candidate row is what
        // serializes this attempt with the reports and admissions of that row.
        const next = rows.find((row) => !held.has(row.id));
        if (next === undefined) return null;
        await this.lockJobRow(db, next.id);
        held.add(next.id);
      }
    });
  }

  /**
   * Serializes claim selection across connections for the life of this
   * transaction: one claim chooses and locks its candidate rows at a time, so
   * no two claims can hold each other's rows. An advisory lock is independent
   * of the row locks, and taking it first orders every claim the same way.
   */
  private async lockClaimSelection(db: PrismaClient): Promise<void> {
    await this.advisoryLock(db, RENDER_CLAIM_SELECTION_KEY);
  }

  /** The same serialization for narration claim selection. */
  private async lockNarrationClaimSelection(db: PrismaClient): Promise<void> {
    await this.advisoryLock(db, NARRATION_CLAIM_SELECTION_KEY);
  }

  /** One transaction-scoped advisory lock, released with the transaction. */
  private async advisoryLock(db: PrismaClient, key: number): Promise<void> {
    await db.$queryRawUnsafe(
      "SELECT true AS locked FROM (SELECT pg_advisory_xact_lock($1::bigint)) AS selection",
      key,
    );
  }

  /**
   * Reports one step of an attempt. The job row is locked before the lease,
   * deadline and progress checks, so a competing report or claim of the same
   * job serializes here and the deadline is sampled after any lock wait.
   */
  async reportRender(
    jobId: string,
    lease: string,
    progress: RenderReport["progress"],
  ): Promise<ReportRenderResult> {
    if (!UUID_PATTERN.test(jobId)) return null;
    return this.tx.run(async (): Promise<ReportRenderResult> => {
      const db = this.tx.getClient<PrismaClient>();
      const locked = await db.$queryRawUnsafe<{ id: string }[]>(
        `SELECT "id" FROM ${this.table("render_jobs")} WHERE "id" = $1::uuid FOR UPDATE`,
        jobId,
      );
      if (locked.length === 0) return null;
      const row = await db.renderJob.findUnique({
        where: { id: jobId },
        select: RENDER_JOB_SELECT,
      });
      if (row === null) return null;
      const now = this.now();
      const plan = planRenderReport(toStoredRenderJob(row), lease, progress, now);
      if ("conflict" in plan) return plan;
      const updated = await db.renderJob.update({
        where: { id: jobId },
        data: plan.progress === 100
          ? {
              state: "prepared",
              progress: 100,
              receiptVersion: 1,
              // Prepared is terminal, so the finished attempt holds no lease.
              lease: null,
              leaseExpiresAt: null,
            }
          : { progress: 50 },
        select: RENDER_JOB_SELECT,
      });
      return projectRenderJob(toStoredRenderJob(updated), now);
    });
  }

  /**
   * Every job a claim may take now or once its lease deadline is reached: the
   * queued rows and the running ones, in claim order. Rows are read without
   * locks, so the scan itself holds no row against a report; eligibility comes
   * from the same projection the memory store uses.
   */
  private async readClaimCandidates(db: PrismaClient): Promise<RenderJobRow[]> {
    return db.$queryRawUnsafe<RenderJobRow[]>(
      `SELECT ${RENDER_JOB_COLUMNS} FROM ${this.table("render_jobs")}
        WHERE "state" IN ('queued', 'running')
        ORDER BY "createdAt", "id"`,
    );
  }

  /**
   * Locks one job row until this transaction ends, waiting for any report or
   * competing claim that holds it.
   */
  private async lockJobRow(db: PrismaClient, jobId: string): Promise<void> {
    await db.$queryRawUnsafe(
      `SELECT "id" FROM ${this.table("render_jobs")} WHERE "id" = $1::uuid FOR UPDATE`,
      jobId,
    );
  }

  /**
   * Claims the oldest queued take. One claim selects at a time: the advisory
   * lock is taken before the candidate row is locked, so a claim never holds a
   * row that another claim waits for. The candidate row is locked and read
   * again under that lock, and the lease is issued from the server time
   * sampled after the wait, so a claim that waited still starts a full twenty
   * minutes. Only queued rows are candidates: an attempt whose lease deadline
   * was reached stays interrupted and is never resubmitted.
   */
  async claimTake(): Promise<TakeClaim | null> {
    return this.tx.run(async (): Promise<TakeClaim | null> => {
      // Join the active Nathapp transaction (including an outer rollback).
      const db = this.tx.getClient<PrismaClient>();
      await this.lockNarrationClaimSelection(db);
      const candidate = await this.oldestQueuedTake(db);
      if (candidate === null) return null;
      await this.lockNarrationTake(db, candidate);
      const row = await db.narrationTake.findUnique({
        where: { id: candidate },
        select: NARRATION_TAKE_SELECT,
      });
      if (row === null) return null;
      const take = toStoredNarrationTake(row);
      // Nothing is claimed that is no longer queued: an attempt is started
      // exactly once, and its frozen input is never rewritten.
      if (!claimableNarrationTake(take)) return null;
      const now = this.now();
      const lease = randomUUID();
      await db.narrationTake.update({
        where: { id: take.id },
        data: {
          state: "running",
          lease,
          leaseExpiresAt: new Date(now.getTime() + NARRATION_LEASE_MS),
        },
      });
      return projectTakeClaim(take, lease);
    });
  }

  /** The id of the oldest queued take: queue time first, then id. */
  private async oldestQueuedTake(db: PrismaClient): Promise<string | null> {
    const rows = await db.$queryRawUnsafe<{ id: string }[]>(
      `SELECT "id" FROM ${this.table("narration_takes")}
        WHERE "state" = 'queued'
        ORDER BY "queuedAt", "id"
        LIMIT 1`,
    );
    return rows.length === 0 ? null : rows[0].id;
  }

  /** Locks one take row until this transaction ends, waiting for its holder. */
  private async lockNarrationTake(db: PrismaClient, takeId: string): Promise<void> {
    await db.$queryRawUnsafe(
      `SELECT "id" FROM ${this.table("narration_takes")} WHERE "id" = $1::uuid FOR UPDATE`,
      takeId,
    );
  }

  /**
   * Records the terminal outcome of one running attempt. The payload is
   * checked before the take is located, so a recording no take may store is
   * refused without touching an attempt. The row is then locked, read again
   * and only finished if it is still the running attempt of this exact live
   * lease; the state and the bytes of the recording change in one statement,
   * inside the caller's transaction.
   */
  async finishTake(takeId: string, finish: FinishTake): Promise<FinishTakeResult> {
    if (!UUID_PATTERN.test(takeId)) return null;
    const id = takeId.toLowerCase();
    const audio = finish.audio === null ? null : decodeNarrationAudio(finish.audio);
    if (finish.audio !== null && audio === null) return { invalid: true };
    return this.tx.run(async (): Promise<FinishTakeResult> => {
      // Join the active Nathapp transaction (including an outer rollback).
      const db = this.tx.getClient<PrismaClient>();
      const locked = await db.$queryRawUnsafe<{ id: string }[]>(
        `SELECT "id" FROM ${this.table("narration_takes")} WHERE "id" = $1::uuid FOR UPDATE`,
        id,
      );
      if (locked.length === 0) return null;
      const row = await db.narrationTake.findUnique({
        where: { id },
        select: NARRATION_TAKE_SELECT,
      });
      if (row === null) return null;
      // Sampled after the lock wait: a lease that reached its deadline while
      // this finish waited is no longer live and cannot store anything.
      const now = this.now();
      const plan = planNarrationFinish(toStoredNarrationTake(row), finish.lease, audio, now);
      if ("conflict" in plan) return plan;
      const updated = await db.narrationTake.update({
        where: { id },
        data: {
          state: plan.state,
          audio: plan.state === "ready" ? plan.audio : null,
          lease: null,
          leaseExpiresAt: null,
        },
        select: NARRATION_TAKE_SELECT,
      });
      return projectNarrationTake(toStoredNarrationTake(updated), now);
    });
  }

  /**
   * The recording of one ready take this revision's view shows. The topic row
   * every narration write takes is held across the reads, so the saved board,
   * the take and the bytes played are one state of the database. Visibility
   * uses the same projection as the view: the revision's own takes of every
   * state, plus ready takes of the same topic with the same beat and the
   * identical saved line.
   */
  async readTakeAudio(
    topicId: string,
    revisionId: string,
    takeId: string,
  ): Promise<Buffer | null> {
    if (!UUID_PATTERN.test(topicId) || !UUID_PATTERN.test(revisionId) || !UUID_PATTERN.test(takeId)) {
      return null;
    }
    const wanted = takeId.toLowerCase();
    return this.tx.run(async (): Promise<Buffer | null> => {
      const db = this.tx.getClient<PrismaClient>();
      await this.lockTopic(db, topicId);
      const revision = await this.narrationRevision(db, topicId, revisionId);
      if (revision === null) return null;
      const scope = await this.readNarrationScope(db, revision);
      const takes = await this.readNarrationTakes(db, revision.topicId);
      const take = takes.find((row) => row.id.toLowerCase() === wanted);
      if (take === undefined) return null;
      // Only a finished take this view shows is playable: a queued, running or
      // failed attempt has no bytes, and a take of words this revision no
      // longer holds is not part of its view.
      if (take.state !== "ready" || !takeVisibleIn(scope, take)) return null;
      const row = await db.narrationTake.findUnique({
        where: { id: take.id },
        select: { audio: true },
      });
      if (row === null || row.audio === null) return null;
      // A detached copy: the caller's bytes and the stored row never share
      // memory.
      return Buffer.from(row.audio);
    });
  }

  /**
   * The narration view of one saved Video revision. The topic row every
   * narration write takes is held across the reads, so the saved board, the
   * takes and the choices of one view are one state of the database, and plain
   * reads keep the stored queue times exact.
   */
  async readNarration(topicId: string, revisionId: string): Promise<NarrationView | null> {
    if (!UUID_PATTERN.test(topicId) || !UUID_PATTERN.test(revisionId)) return null;
    return this.tx.run(async (): Promise<NarrationView | null> => {
      const db = this.tx.getClient<PrismaClient>();
      await this.lockTopic(db, topicId);
      const revision = await this.narrationRevision(db, topicId, revisionId);
      if (revision === null) return null;
      const scope = await this.readNarrationScope(db, revision);
      return projectNarrationView({
        scope,
        takes: await this.readNarrationTakes(db, revision.topicId),
        selections: await this.readNarrationSelections(db, revision.topicId, revision.id),
        now: this.now(),
      });
    });
  }

  /**
   * Admits one narration take. The topic row serializes this admission with
   * script saves, media writes and competing narration writes, so the head and
   * the saved lines checked here cannot change before the insert commits. The
   * take id is unique across topics, so the duplicate lookup is by id alone
   * and a concurrent insert of the same id from another topic conflicts.
   */
  async queueTake(
    topicId: string,
    revisionId: string,
    request: QueueTake,
  ): Promise<NarrationResult> {
    if (!UUID_PATTERN.test(topicId) || !UUID_PATTERN.test(revisionId)) return null;
    const takeId = request.id.toLowerCase();
    if (!UUID_PATTERN.test(takeId)) return null;
    try {
      return await this.tx.run(async (): Promise<NarrationResult> => {
        // Join the active Nathapp transaction (including an outer rollback).
        const db = this.tx.getClient<PrismaClient>();
        await this.lockTopic(db, topicId);
        const revision = await this.narrationRevision(db, topicId, revisionId);
        if (revision === null) return null;
        const scope = await this.readNarrationScope(db, revision);
        const plan = planNarrationQueue(scope, request);
        if (plan.outcome === "conflict") return { conflict: true };
        const existing = await db.narrationTake.findUnique({
          where: { id: takeId },
          select: NARRATION_TAKE_SELECT,
        });
        if (
          existing !== null &&
          !sameNarrationRequest(toStoredNarrationTake(existing), scope, plan.input)
        ) {
          return { conflict: true };
        }
        const takes = await this.readNarrationTakes(db, revision.topicId);
        if (existing === null) {
          const row = await db.narrationTake.create({
            data: {
              id: takeId,
              topicId: revision.topicId,
              revisionId: revision.id,
              beat: plan.input.beat,
              line: plan.input.line,
              voice: plan.input.voice,
              seed: plan.input.seed,
              speed: plan.input.speed ?? 100,
              state: "queued",
              queuedAt: this.now(),
            },
            select: NARRATION_TAKE_SELECT,
          });
          takes.push(toStoredNarrationTake(row));
        }
        // The consistent state read under the lock plus our own inserted row;
        // no second live write can mix later choices into the returned view.
        return projectNarrationView({
          scope,
          takes,
          selections: await this.readNarrationSelections(db, revision.topicId, revision.id),
          now: this.now(),
        });
      });
    } catch (error) {
      // Another topic inserted this take id while this transaction ran: the
      // unique key rejects it and rolls the transaction back, so the id stays
      // taken by that other request and this one conflicts.
      if (isUniqueViolation(error)) return { conflict: true };
      throw error;
    }
  }

  /**
   * Chooses one take for one beat. The topic row serializes the expected
   * choice comparison with the switch, so two selections of one beat cannot
   * both observe the same expected choice, and the primary key keeps one row
   * per revision and beat. The supplied Audio slot is never read or written.
   */
  async selectTake(
    topicId: string,
    revisionId: string,
    request: SelectTake,
  ): Promise<NarrationResult> {
    if (!UUID_PATTERN.test(topicId) || !UUID_PATTERN.test(revisionId)) return null;
    return this.tx.run(async (): Promise<NarrationResult> => {
      const db = this.tx.getClient<PrismaClient>();
      await this.lockTopic(db, topicId);
      const revision = await this.narrationRevision(db, topicId, revisionId);
      if (revision === null) return null;
      const scope = await this.readNarrationScope(db, revision);
      const takes = await this.readNarrationTakes(db, revision.topicId);
      const selections = await this.readNarrationSelections(db, revision.topicId, revision.id);
      const current = selectedTakeId(selections, scope, request.beat);
      const plan = planNarrationSelection({ scope, takes, current }, request);
      if (plan.outcome === "missing") return null;
      if (plan.outcome === "conflict") return { conflict: true };
      if (plan.outcome === "unchanged") {
        return projectNarrationView({ scope, takes, selections, now: this.now() });
      }
      await db.narrationSelection.upsert({
        where: {
          topicId_revisionId_beat: {
            topicId: revision.topicId,
            revisionId: revision.id,
            beat: request.beat,
          },
        },
        create: {
          topicId: revision.topicId,
          revisionId: revision.id,
          beat: request.beat,
          takeId: plan.takeId,
        },
        update: { takeId: plan.takeId },
      });
      const chosen: StoredNarrationSelection = {
        topicId: revision.topicId,
        revisionId: revision.id,
        beat: request.beat,
        takeId: plan.takeId,
      };
      const others = selections.filter(
        (row) => row.beat !== request.beat || row.revisionId.toLowerCase() !== revision.id.toLowerCase(),
      );
      return projectNarrationView({
        scope,
        takes,
        selections: [...others, chosen],
        now: this.now(),
      });
    });
  }

  /**
   * Test-fixture seam: stores one already-ready take and its synthetic
   * recording, so selection cases have rows the claim and finish of US-003
   * will produce. The take id stays unique across every topic.
   */
  async seedReadyTake(
    topicId: string,
    revisionId: string,
    seed: ReadyTakeSeed,
  ): Promise<NarrationTake | NarrationConflict | null> {
    if (!UUID_PATTERN.test(topicId) || !UUID_PATTERN.test(revisionId)) return null;
    const takeId = seed.id.toLowerCase();
    if (!UUID_PATTERN.test(takeId)) return null;
    if (!storableNarrationTake(seed)) return { conflict: true };
    try {
      return await this.tx.run(async (): Promise<NarrationTake | NarrationConflict | null> => {
        const db = this.tx.getClient<PrismaClient>();
        // The topic row serializes this write with the takes and choices of
        // the same topic, exactly as every other narration write does.
        await this.lockTopic(db, topicId);
        const revision = await this.narrationRevision(db, topicId, revisionId);
        if (revision === null) return null;
        // One take id holds one take, across every topic of the store.
        const existing = await db.narrationTake.findUnique({
          where: { id: takeId },
          select: { id: true },
        });
        if (existing !== null) return { conflict: true };
        const now = this.now();
        const row = await db.narrationTake.create({
          data: {
            id: takeId,
            topicId: revision.topicId,
            revisionId: revision.id,
            beat: seed.beat,
            line: seed.line,
            voice: seed.voice,
            seed: seed.seed,
            state: "ready",
            audio: Buffer.from(seed.audio, "base64"),
            queuedAt: now,
          },
          select: NARRATION_TAKE_SELECT,
        });
        return projectNarrationTake(toStoredNarrationTake(row), now);
      });
    } catch (error) {
      // The take id is already stored somewhere: the unique key rolls the
      // insert back, so the stored take stays the one that was admitted first.
      if (isUniqueViolation(error)) return { conflict: true };
      throw error;
    }
  }

  /**
   * Admits one private preview job for a saved Video revision. The topic row
   * serializes this admission with slot writes, selections, revision saves,
   * decisions and verification changes, so the replay mapping, the saved
   * inputs, the active equivalent job and the insert of one admission all
   * describe one state of the database.
   */
  async queuePreview(
    topicId: string,
    revisionId: string,
    request: QueuePreview,
  ): Promise<QueuePreviewResult> {
    if (!UUID_PATTERN.test(topicId) || !UUID_PATTERN.test(revisionId)) return null;
    return this.tx.run(async (): Promise<QueuePreviewResult> => {
      // Join the active Nathapp transaction (including an outer rollback).
      const db = this.tx.getClient<PrismaClient>();
      await this.lockTopic(db, topicId);
      const topic = await db.topic.findUnique({
        where: { id: topicId },
        select: { id: true, archived: true },
      });
      if (topic === null) return null;
      const revision = await db.outputRevision.findFirst({
        where: { topicId: topic.id, id: revisionId, kind: "Video" },
        select: { id: true, topicId: true, text: true },
      });
      if (revision === null) return null;
      const now = this.now();
      const requestId = request.requestId.toLowerCase();
      const submittedKey = previewKey(
        topic.id,
        revision.id,
        PREVIEW_RENDERER_VERSION,
        request.visuals,
        request.soundtrack,
      );
      // Replay is checked before any current selection: the identical body is
      // answered with its original job even after the assignment changed.
      const mapping = await db.previewRequest.findUnique({
        where: {
          topicId_revisionId_requestId: {
            topicId: topic.id,
            revisionId: revision.id,
            requestId,
          },
        },
        select: { payloadKey: true, jobId: true },
      });
      if (mapping !== null) {
        if (mapping.payloadKey !== submittedKey) return { conflict: true };
        const mapped = await db.previewJob.findUnique({
          where: { id: mapping.jobId },
          select: PREVIEW_JOB_SELECT,
        });
        if (mapped === null) return { conflict: true };
        return projectPreviewJob(toStoredPreviewJob(mapped), now);
      }
      const admission = await this.readPreviewAdmission(db, topic, revision);
      const plan = planPreviewQueue(admission, request);
      if (plan.conflict) return { conflict: true };
      const frozen = plan.frozen;
      const active = await db.previewJob.findFirst({
        where: { dedupeKey: frozen.key, state: { in: ["queued", "running"] } },
        orderBy: { seq: "asc" },
        select: PREVIEW_JOB_SELECT,
      });
      const row = active ?? await db.previewJob.create({
        data: {
          id: randomUUID(),
          topicId: admission.topicId,
          revisionId: admission.revisionId,
          dedupeKey: frozen.key,
          rendererVersion: frozen.rendererVersion,
          board: storedBoardValue(frozen.board),
          hookVisualId: frozen.visuals[0],
          setupVisualId: frozen.visuals[1],
          changeVisualId: frozen.visuals[2],
          resultVisualId: frozen.visuals[3],
          takeawayVisualId: frozen.visuals[4],
          soundtrackKind: frozen.soundtrack.kind,
          audioAssetId: frozenSoundtrackAsset(frozen.soundtrack),
          hookTakeId: frozenSoundtrackTake(frozen.soundtrack, 0),
          setupTakeId: frozenSoundtrackTake(frozen.soundtrack, 1),
          changeTakeId: frozenSoundtrackTake(frozen.soundtrack, 2),
          resultTakeId: frozenSoundtrackTake(frozen.soundtrack, 3),
          takeawayTakeId: frozenSoundtrackTake(frozen.soundtrack, 4),
          state: "queued",
          createdAt: now,
        },
        select: PREVIEW_JOB_SELECT,
      });
      // Every accepted request keeps its own mapping to the job it answered.
      await db.previewRequest.create({
        data: {
          topicId: admission.topicId,
          revisionId: admission.revisionId,
          requestId,
          payloadKey: frozen.key,
          jobId: row.id,
          createdAt: now,
        },
      });
      return projectPreviewJob(toStoredPreviewJob(row), now);
    });
  }

  async readPreview(topicId: string, revisionId: string): Promise<PreviewView | null> {
    if (!UUID_PATTERN.test(topicId) || !UUID_PATTERN.test(revisionId)) return null;
    return this.tx.run(async (): Promise<PreviewView | null> => {
      const db = this.tx.getClient<PrismaClient>();
      // Holding the topic row makes the saved assignment, the choices and the
      // jobs that name them one state, so a view never mixes two revisions.
      await this.lockTopic(db, topicId);
      const revision = await db.outputRevision.findFirst({
        where: { topicId, id: revisionId, kind: "Video" },
        select: { id: true, topicId: true },
      });
      if (revision === null) return null;
      const slots = await db.mediaSlot.findMany({
        where: { topicId, revisionId: revision.id },
        select: { slot: true, assetId: true },
      });
      // Imports are append-only and this read never selects asset bytes.
      const assets = await db.mediaAsset.findMany({
        where: { topicId },
        select: { id: true, mime: true },
      });
      const selections = await this.readNarrationSelections(db, topicId, revision.id);
      const jobs = await db.previewJob.findMany({
        where: { topicId, revisionId: revision.id },
        orderBy: { seq: "asc" },
        select: PREVIEW_JOB_SELECT,
      });
      const savedSlots = savedSlotsFrom(slotRows(slots));
      return projectPreviewView({
        savedSlots,
        visualMimes: previewVisualMimes(
          savedSlots,
          new Map(assets.map((asset) => [asset.id.toLowerCase(), asset.mime])),
        ),
        selections,
        jobs: jobs.map(toStoredPreviewJob),
        now: this.now(),
      });
    });
  }

  /**
   * The motion attempts of one saved Video revision, oldest first by insertion
   * sequence. One statement reads them, and it never selects the candidate
   * bytes, so no metadata read can carry them. Null for an absent, foreign or
   * Post revision; a superseded revision still reads its own attempts.
   */
  async readMotion(topicId: string, revisionId: string): Promise<MotionView | null> {
    if (!UUID_PATTERN.test(topicId) || !UUID_PATTERN.test(revisionId)) return null;
    const db = this.tx.getClient<PrismaClient>();
    const revision = await db.outputRevision.findFirst({
      where: { topicId, id: revisionId, kind: "Video" },
      select: { id: true },
    });
    if (revision === null) return null;
    const jobs = await db.motionJob.findMany({
      where: { topicId, revisionId: revision.id },
      orderBy: { seq: "asc" },
      select: MOTION_JOB_SELECT,
    });
    return projectMotionView(revision.id, jobs.map(toStoredMotionJob), this.now());
  }

  /**
   * Admits one deliberate motion attempt for a confirmed still. The topic row
   * serializes this admission with slot writes, revision saves and verification
   * changes, so the replay lookup, the saved board, the still, the live attempt
   * of the beat and the insert of one admission all describe one state of the
   * database.
   */
  async queueMotion(
    topicId: string,
    revisionId: string,
    request: QueueMotion,
  ): Promise<QueueMotionResult> {
    // A request the storage representation cannot hold is refused whatever the
    // revision is doing; the wire rejects the rest before it reaches a store.
    const input = motionRequestInput(request);
    if (input === null) return { conflict: true };
    if (!UUID_PATTERN.test(topicId) || !UUID_PATTERN.test(revisionId)) return null;
    return this.tx.run(async (): Promise<QueueMotionResult> => {
      // Join the active Nathapp transaction (including an outer rollback).
      const db = this.tx.getClient<PrismaClient>();
      await this.lockTopic(db, topicId);
      const topic = await db.topic.findUnique({
        where: { id: topicId },
        select: { id: true, archived: true },
      });
      if (topic === null) return null;
      const revision = await db.outputRevision.findFirst({
        where: { topicId: topic.id, id: revisionId, kind: "Video" },
        select: { id: true, topicId: true, text: true, snapshotId: true },
      });
      if (revision === null) return null;
      const now = this.now();
      // Replay is answered before any current selection: the identical request
      // returns its original job even after the assignment changed, and a
      // changed body under that id conflicts.
      const replay = await db.motionJob.findUnique({
        where: {
          topicId_revisionId_requestId: {
            topicId: topic.id,
            revisionId: revision.id,
            requestId: input.requestId,
          },
        },
        select: MOTION_JOB_SELECT,
      });
      if (replay !== null) {
        const stored = toStoredMotionJob(replay);
        if (!sameMotionRequest(stored, input)) return { conflict: true };
        return projectMotionJob(stored, now);
      }
      const admission = await this.readMotionAdmission(db, topic, revision);
      const plan = planMotionQueue(admission, input);
      if (plan.conflict) return { conflict: true };
      // A running attempt whose lease deadline has been reached is interrupted
      // before the beat is admitted again, so expired work never holds a beat
      // and is never treated as still running.
      await db.motionJob.updateMany({
        where: {
          topicId: topic.id,
          revisionId: revision.id,
          beat: plan.frozen.beat,
          state: "running",
          leaseExpiresAt: { lte: now },
        },
        data: { state: "interrupted", lease: null, leaseExpiresAt: null },
      });
      const live = await db.motionJob.findFirst({
        where: {
          topicId: topic.id,
          revisionId: revision.id,
          beat: plan.frozen.beat,
          state: { in: ["queued", "running"] },
        },
        select: { id: true },
      });
      if (live !== null) return { conflict: true };
      try {
        const row = await db.motionJob.create({
          data: {
            id: randomUUID(),
            topicId: topic.id,
            revisionId: revision.id,
            beat: plan.frozen.beat,
            sourceAssetId: plan.frozen.sourceAssetId,
            direction: plan.frozen.direction,
            seed: plan.frozen.seed,
            workflow: plan.frozen.workflow,
            allowTransfer: plan.frozen.allowTransfer,
            requestId: input.requestId,
            requestKey: input.key,
            state: "queued",
            createdAt: now,
          },
          select: MOTION_JOB_SELECT,
        });
        return projectMotionJob(toStoredMotionJob(row), now);
      } catch (error) {
        // The unique revision/request and live-beat constraints remain the
        // storage backstop, so a racing admission leaves the stored job first.
        if (isUniqueViolation(error)) return { conflict: true };
        throw error;
      }
    });
  }

  /**
   * Claims the oldest queued motion job with the topic row and the job row
   * locked across the stale check and the lease replacement, so independent
   * connections lease one job once. One claim selects at a time under its own
   * advisory lock, which is taken before any row; when both a topic and a job
   * are locked the topic comes first, as every writer that needs both does.
   * Every running attempt whose lease deadline was reached is stored as
   * interrupted first, and a queued job whose frozen still no longer describes
   * the saved board is failed before its bytes are ever exposed. The clock is
   * sampled after each lock wait, so a claim that waited still issues a full
   * twenty-minute lease.
   */
  async claimMotion(): Promise<MotionClaim | null> {
    return this.tx.run(async (): Promise<MotionClaim | null> => {
      // Join the active Nathapp transaction (including an outer rollback).
      const db = this.tx.getClient<PrismaClient>();
      // One claim selects at a time: the advisory lock is taken before any
      // row and is released with this transaction, rollback included.
      await this.advisoryLock(db, MOTION_CLAIM_SELECTION_KEY);
      const start = this.now();
      // Expired work is reconciled before anything is selected, without any
      // metadata read having to happen first. Each expired row is reached
      // through its topic row, taken before any of its jobs in ascending
      // topic order: every writer that needs both locks takes the topic
      // first, so reconciliation cannot hold a job an admission is waiting
      // for while waiting on the topic that admission holds.
      const expired = await db.motionJob.findMany({
        where: { state: "running", leaseExpiresAt: { lte: start } },
        select: { topicId: true },
        orderBy: { topicId: "asc" },
      });
      const reconciled = new Set<string>();
      for (const row of expired) {
        const key = row.topicId.toLowerCase();
        if (reconciled.has(key)) continue;
        reconciled.add(key);
        await this.lockTopic(db, row.topicId);
        await db.motionJob.updateMany({
          where: { topicId: row.topicId, state: "running", leaseExpiresAt: { lte: start } },
          data: { state: "interrupted", lease: null, leaseExpiresAt: null },
        });
      }
      for (;;) {
        const candidate = await db.motionJob.findFirst({
          where: { state: "queued" },
          orderBy: { seq: "asc" },
          select: { id: true, topicId: true },
        });
        if (candidate === null) return null;
        await this.lockTopic(db, candidate.topicId);
        const job = await this.lockedMotionJob(db, candidate.id);
        // The row may have left the queue while this claim waited: only the
        // work still queued under the lock is considered at all.
        if (job === null || !claimableMotionJob(job)) continue;
        // Sampled after the lock waits: this is the instant the claim issues.
        const now = this.now();
        const image = await this.motionClaimStill(db, job);
        if (image === null) {
          // Stale queued work is failed before its bytes are exposed, and the
          // beat is released to a fresh deliberate request.
          await db.motionJob.update({
            where: { id: job.id },
            data: { state: "failed", lease: null, leaseExpiresAt: null },
            select: { id: true },
          });
          continue;
        }
        const lease = randomUUID();
        await db.motionJob.update({
          where: { id: job.id },
          data: {
            state: "running",
            lease,
            leaseExpiresAt: new Date(now.getTime() + MOTION_LEASE_MS),
          },
          select: { id: true },
        });
        return projectMotionClaim(job, lease, image);
      }
    });
  }

  /** One motion job row locked until this transaction ends, or null when absent. */
  private async lockedMotionJob(
    db: PrismaClient,
    jobId: string,
  ): Promise<StoredMotionJob | null> {
    const id = jobId.toLowerCase();
    const locked = await db.$queryRawUnsafe<{ id: string }[]>(
      `SELECT "id" FROM ${this.table("motion_jobs")} WHERE "id" = $1::uuid FOR UPDATE`,
      id,
    );
    if (locked.length === 0) return null;
    const row = await db.motionJob.findUnique({ where: { id }, select: MOTION_JOB_SELECT });
    return row === null ? null : toStoredMotionJob(row);
  }

  /**
   * The frozen still of one queued job, or null when the job is stale: its
   * revision, archived topic, saved board, flagged brief, beat assignment or
   * still type no longer match the admission the job was given. The topic row
   * is held by the caller, so this reads one state of the saved board.
   */
  private async motionClaimStill(
    db: PrismaClient,
    job: StoredMotionJob,
  ): Promise<MotionClaimImage | null> {
    const topic = await db.topic.findUnique({
      where: { id: job.topicId },
      select: { id: true, archived: true },
    });
    if (topic === null) return null;
    const revision = await db.outputRevision.findFirst({
      where: { topicId: job.topicId, id: job.revisionId, kind: "Video" },
      select: { id: true, topicId: true, text: true, snapshotId: true },
    });
    if (revision === null) return null;
    const admission = await this.readMotionAdmission(db, topic, revision);
    if (!motionJobAdmissible(admission, job)) return null;
    const asset = await db.mediaAsset.findFirst({
      where: { topicId: job.topicId, id: job.sourceAssetId },
      select: { mime: true, bytes: true },
    });
    if (asset === null) return null;
    return motionClaimImage(asset.mime, Buffer.from(asset.bytes));
  }

  /**
   * Records the terminal outcome of one running motion attempt. The payload is
   * checked before the row is located, so a clip no job may store is refused
   * without touching an attempt. The job row is then locked and read again:
   * only the running attempt of this exact live lease may finish, and the
   * ready state and the private candidate bytes commit together. No saved
   * slot, asset or preview is written by a finish.
   */
  async finishMotion(jobId: string, finish: MotionFinish): Promise<FinishMotionResult> {
    const payload = motionFinishPayload(finish);
    if (payload.kind === "invalid") return { invalid: true };
    if (payload.kind === "tooLarge") return { tooLarge: true };
    if (!UUID_PATTERN.test(jobId)) return null;
    const id = jobId.toLowerCase();
    return this.tx.run(async (): Promise<FinishMotionResult> => {
      // Join the active Nathapp transaction (including an outer rollback).
      const db = this.tx.getClient<PrismaClient>();
      const job = await this.lockedMotionJob(db, id);
      if (job === null) return null;
      // Sampled after the lock wait: a lease that reached its deadline while
      // this finish waited is no longer live and stores nothing.
      const now = this.now();
      const plan = planMotionFinish(job, finish.lease, payload, now);
      if ("conflict" in plan) return plan;
      if (plan.state === "ready") {
        // The clip is stored apart from the status row, in this attempt's own
        // transaction: a commit makes the state and the bytes visible together.
        await db.motionCandidate.create({
          data: { topicId: job.topicId, jobId: job.id, bytes: plan.clip, createdAt: now },
        });
      }
      const updated = await db.motionJob.update({
        where: { id: job.id },
        data: { state: plan.state, lease: null, leaseExpiresAt: null },
        select: MOTION_JOB_SELECT,
      });
      return projectMotionJob(toStoredMotionJob(updated), now);
    });
  }

  /**
   * The stored bytes of one private kind of a motion job of this topic and
   * revision. The job row is read without ever selecting its candidate bytes,
   * and the bytes are then fetched by their own key: a metadata read carries
   * nothing private and a candidate clip never leaves the tables otherwise.
   */
  async readMotionBytes(
    topicId: string,
    revisionId: string,
    jobId: string,
    kind: MotionBytesKind,
  ): Promise<Buffer | null> {
    if (
      !UUID_PATTERN.test(topicId) ||
      !UUID_PATTERN.test(revisionId) ||
      !UUID_PATTERN.test(jobId)
    ) {
      return null;
    }
    return this.tx.run(async (): Promise<Buffer | null> => {
      const db = this.tx.getClient<PrismaClient>();
      const job = await db.motionJob.findFirst({
        where: { topicId, revisionId, id: jobId.toLowerCase() },
        select: { id: true, topicId: true, sourceAssetId: true, assetId: true, state: true },
      });
      if (job === null) return null;
      if (kind === "source") {
        // The still the job froze stays readable in every state, so a creator
        // can compare it with a clip that has not arrived yet.
        const asset = await db.mediaAsset.findFirst({
          where: { topicId: job.topicId, id: job.sourceAssetId },
          select: { bytes: true },
        });
        // A detached copy: the caller's bytes and the stored row never share memory.
        return asset === null ? null : Buffer.from(asset.bytes);
      }
      // A queued, running, interrupted or failed attempt holds no clip at all.
      if (job.state !== "ready") return null;
      const candidate = await db.motionCandidate.findUnique({
        where: { jobId: job.id },
        select: { bytes: true },
      });
      if (candidate !== null) return Buffer.from(candidate.bytes);
      // A miss can be the promotion committing between this read and the job
      // read above: promotion deletes the candidate and points the job at the
      // promoted asset in one commit. Re-read that reference before concluding
      // nothing is stored, so playback never transiently answers 404.
      let promotedId = job.assetId;
      const latest = await db.motionJob.findUnique({
        where: { id: job.id },
        select: { assetId: true },
      });
      if (latest !== null) promotedId = latest.assetId;
      // Once the creator uses the clip the bytes live in the promoted asset,
      // and the job keeps serving its own clip from there.
      if (promotedId === null) return null;
      const promoted = await db.mediaAsset.findFirst({
        where: { topicId: job.topicId, id: promotedId },
        select: { bytes: true },
      });
      return promoted === null ? null : Buffer.from(promoted.bytes);
    });
  }

  /**
   * Moves one saved slot to a ready clip or back to the still it animated. The
   * topic row is locked across the reloaded head, job and slot, the eligibility
   * recheck and the write, so two racing choices serialize: one promotes and
   * the other conflicts on the slot its expected value no longer matches. No
   * other slot, asset, preview, cut or revision is written.
   */
  async chooseMotion(
    topicId: string,
    revisionId: string,
    jobId: string,
    choice: MotionChoice,
  ): Promise<MotionChoiceResult> {
    if (
      !UUID_PATTERN.test(topicId) ||
      !UUID_PATTERN.test(revisionId) ||
      !UUID_PATTERN.test(jobId)
    ) {
      return null;
    }
    return this.tx.run(async (): Promise<MotionChoiceResult> => {
      // Join the active Nathapp transaction (including an outer rollback).
      const db = this.tx.getClient<PrismaClient>();
      await this.lockTopic(db, topicId);
      const topic = await db.topic.findUnique({
        where: { id: topicId },
        select: { id: true, archived: true },
      });
      if (topic === null) return null;
      const revision = await db.outputRevision.findFirst({
        where: { topicId: topic.id, id: revisionId, kind: "Video" },
        select: { id: true, topicId: true, text: true, snapshotId: true },
      });
      if (revision === null) return null;
      const row = await db.motionJob.findFirst({
        where: { topicId: topic.id, revisionId: revision.id, id: jobId.toLowerCase() },
        select: MOTION_JOB_SELECT,
      });
      // A job of another topic, another revision or no job at all is not here.
      if (row === null) return null;
      const job = toStoredMotionJob(row);
      const plan = planMotionChoice(
        await this.readMotionAdmission(db, topic, revision),
        job,
        choice,
      );
      if ("conflict" in plan) return plan;
      if (plan.outcome === "promote") {
        // Everything the promotion reads is resolved before anything is
        // written, so a damaged row leaves the slot and the library untouched.
        const source = await db.mediaAsset.findFirst({
          where: { topicId: topic.id, id: job.sourceAssetId },
          select: { name: true, rights: true },
        });
        const candidate = await db.motionCandidate.findUnique({
          where: { jobId: job.id },
          select: { bytes: true },
        });
        if (source === null || candidate === null) return { conflict: true };
        const bytes = Buffer.from(candidate.bytes);
        const promoted = await db.mediaAsset.create({
          data: {
            topicId: topic.id,
            name: generatedMotionName(source.name),
            mime: "video/mp4",
            size: bytes.length,
            // The still's own rights record is carried over, never inferred.
            rights: source.rights,
            bytes,
          },
          select: { id: true },
        });
        await db.motionJob.update({
          where: { id: job.id },
          data: { assetId: promoted.id },
          select: { id: true },
        });
        // The clip moves: one copy of the bytes remains, on the promoted asset.
        await db.motionCandidate.delete({ where: { jobId: job.id } });
        await this.writeMediaSlot(db, topic.id, revision.id, job.beat, promoted.id);
      } else if (plan.outcome === "adopt") {
        await this.writeMediaSlot(db, topic.id, revision.id, job.beat, plan.assetId);
      } else {
        await this.writeMediaSlot(db, topic.id, revision.id, job.beat, plan.sourceAssetId);
      }
      // The saved view is read back under the same lock, so the creator sees
      // exactly the slot and library this choice committed.
      return this.readMedia(topic.id, revision.id);
    });
  }

  /** Whether one stored asset of this topic is the clip a motion job promoted. */
  private async promotedMotionClip(
    db: PrismaClient,
    topicId: string,
    assetId: string,
  ): Promise<boolean> {
    const job = await db.motionJob.findUnique({
      where: { topicId_assetId: { topicId, assetId } },
      select: { id: true },
    });
    return job !== null;
  }

  /** Writes or replaces the one slot row of a revision. */
  private async writeMediaSlot(
    db: PrismaClient,
    topicId: string,
    revisionId: string,
    slot: string,
    assetId: string,
  ): Promise<void> {
    await db.mediaSlot.upsert({
      where: { topicId_revisionId_slot: { topicId, revisionId, slot } },
      create: { topicId, revisionId, slot, assetId },
      update: { assetId },
    });
  }

  /**
   * The current Video head, the saved board, the saved slots with their asset
   * MIME types and whether the brief behind the revision is flagged, read under
   * the same topic lock as the admission that checks them.
   */
  private async readMotionAdmission(
    db: PrismaClient,
    topic: { id: string; archived: boolean },
    revision: { id: string; topicId: string; text: string; snapshotId: string },
  ): Promise<MotionAdmission> {
    const head = await db.outputRevision.findFirst({
      where: { topicId: revision.topicId, kind: "Video" },
      orderBy: { version: "desc" },
      select: { id: true },
    });
    const slots = await db.mediaSlot.findMany({
      where: { topicId: revision.topicId, revisionId: revision.id },
      select: { slot: true, assetId: true },
    });
    const assets = await db.mediaAsset.findMany({
      where: { topicId: revision.topicId },
      select: { id: true, mime: true },
    });
    const snapshot = await db.briefSnapshot.findUnique({
      where: { topicId_id: { topicId: revision.topicId, id: revision.snapshotId } },
      select: { evidence: true },
    });
    const claims = await db.claim.findMany({
      where: { topicId: revision.topicId },
      select: { id: true, verificationLosses: true },
    });
    return {
      topicId: revision.topicId,
      revisionId: revision.id,
      headRevisionId: head === null ? null : head.id,
      archived: topic.archived,
      board: decodeNarrationBoard(revision.text),
      needsReview:
        snapshot === null ||
        evidenceNeedsReview(
          storedEvidence(snapshot.evidence),
          new Map(claims.map((claim) => [claim.id, claim.verificationLosses])),
        ),
      savedSlots: savedSlotsFrom(slotRows(slots)),
      assetMimes: new Map(assets.map((asset) => [asset.id.toLowerCase(), asset.mime])),
    };
  }

  /**
   * Test-fixture seam: ends one active preview job the way a finish report
   * will. The topic row serializes it with the admission that may be racing
   * it, so a retry never sees a half-ended job; when `artifacts` is supplied
   * the named bytes are stored with the ready state, and absent/null kinds
   * stay unstored.
   */
  async seedFinishedPreview(
    jobId: string,
    error: PreviewErrorCode | null,
    artifacts?: PreviewArtifactSeed,
  ): Promise<PreviewJob | null> {
    if (!UUID_PATTERN.test(jobId)) return null;
    return this.tx.run(async (): Promise<PreviewJob | null> => {
      const db = this.tx.getClient<PrismaClient>();
      const owner = await db.previewJob.findUnique({
        where: { id: jobId },
        select: { topicId: true },
      });
      if (owner === null) return null;
      await this.lockTopic(db, owner.topicId);
      const active = await db.previewJob.findFirst({
        where: { id: jobId, state: { in: ["queued", "running"] } },
        select: { id: true },
      });
      if (active === null) return null;
      const now = this.now();
      const row = await db.previewJob.update({
        where: { id: jobId },
        data: {
          state: error === null ? "ready" : "failed",
          error,
          lease: null,
          leaseExpiresAt: null,
        },
        select: PREVIEW_JOB_SELECT,
      });
      if (error === null && artifacts !== undefined) {
        const rows: Prisma.PreviewArtifactCreateManyInput[] = [];
        if (artifacts.video !== undefined && artifacts.video !== null) {
          rows.push({
            topicId: owner.topicId,
            jobId: row.id,
            kind: "video",
            bytes: new Uint8Array(artifacts.video),
            createdAt: now,
          });
        }
        if (artifacts.captions !== undefined && artifacts.captions !== null) {
          rows.push({
            topicId: owner.topicId,
            jobId: row.id,
            kind: "captions",
            bytes: new Uint8Array(artifacts.captions),
            createdAt: now,
          });
        }
        if (rows.length > 0) await db.previewArtifact.createMany({ data: rows });
      }
      return projectPreviewJob(toStoredPreviewJob(row), now);
    });
  }

  /**
   * Claims the oldest claimable preview job with the row lock held across the
   * check and the lease replacement, so independent connections claim one job
   * once. One claim selects its candidates at a time under its own advisory
   * lock, which is taken before any row, so two claims never hold each other's
   * rows. The clock is sampled after every lock wait, so a claim that waited
   * still issues a full lease term and a row whose lease expired while this
   * claim was waiting is taken at the fresh sample.
   */
  async claimPreview(): Promise<PreviewClaim | null> {
    return this.tx.run(async (): Promise<PreviewClaim | null> => {
      // Join the active Nathapp transaction (including an outer rollback).
      const db = this.tx.getClient<PrismaClient>();
      await this.advisoryLock(db, PREVIEW_CLAIM_SELECTION_KEY);
      // The rows this attempt holds a lock on: no row is locked twice.
      const held = new Set<string>();
      for (;;) {
        // Sampled after every earlier lock wait: the rows below are decided
        // on at the instant this claim serializes.
        const now = this.now();
        const rows = await db.previewJob.findMany({
          where: { state: { in: ["queued", "running"] } },
          orderBy: { seq: "asc" },
          select: PREVIEW_JOB_SELECT,
        });
        const eligible = rows.find((row) => previewClaimEligible(toStoredPreviewJob(row), now));
        if (eligible !== undefined) {
          if (!held.has(eligible.id)) {
            await this.lockPreviewJobRow(db, eligible.id);
            held.add(eligible.id);
            // The lock may have waited for a finish or a competing claim, so
            // the clock is sampled again before this attempt decides anything.
            continue;
          }
          const job = toStoredPreviewJob(eligible);
          if (previewAttemptsSpent(job)) {
            // Terminal from here on, so the next pass reads past this row.
            await db.previewJob.update({
              where: { id: job.id },
              data: ABANDONED_PREVIEW,
              select: { id: true },
            });
            continue;
          }
          // The manifest is resolved before the claim is published, so a
          // damaged reference fails the whole claim instead of half of it.
          const inputs = await this.readPreviewInputManifest(db, job);
          const lease = randomUUID();
          await db.previewJob.update({
            where: { id: job.id },
            data: {
              state: "running",
              error: null,
              lease,
              leaseExpiresAt: new Date(now.getTime() + PREVIEW_LEASE_MS),
              attempts: { increment: 1 },
            },
            select: { id: true },
          });
          return projectPreviewClaim(job, lease, inputs);
        }
        // Nothing is claimable yet: waiting for the next candidate row is what
        // serializes this attempt with the finishes and admissions of that row.
        const next = rows.find((row) => !held.has(row.id));
        if (next === undefined) return null;
        await this.lockPreviewJobRow(db, next.id);
        held.add(next.id);
      }
    });
  }

  /**
   * The ordered input manifest of one frozen job, resolved from the stored
   * rows. The length of each input is the octet length of its stored bytes and
   * the bytes themselves never leave the database for a manifest.
   */
  private async readPreviewInputManifest(
    db: PrismaClient,
    job: StoredPreviewJob,
  ): Promise<PreviewInputDescriptor[]> {
    const media = new Map(
      (await db.$queryRawUnsafe<{ id: string; mime: string; bytes: number }[]>(
        `SELECT "id"::text AS "id", "mime" AS "mime", octet_length("bytes")::int AS "bytes"
           FROM ${this.table("media_assets")} WHERE "topicId" = $1::uuid`,
        job.topicId,
      )).map((row) => [row.id.toLowerCase(), { mime: row.mime, bytes: row.bytes }]),
    );
    // Only a finished recording holds bytes, so a take that is not ready
    // resolves to nothing.
    const takes = new Map(
      (await db.$queryRawUnsafe<{ id: string; bytes: number | null }[]>(
        `SELECT "id"::text AS "id", octet_length("audio")::int AS "bytes"
           FROM ${this.table("narration_takes")}
          WHERE "topicId" = $1::uuid AND "state" = 'ready'`,
        job.topicId,
      )).map((row) => [row.id.toLowerCase(), row.bytes]),
    );
    return previewInputManifest(previewInputRefs(job), (ref) => {
      const wanted = ref.id.toLowerCase();
      if (ref.source === "media") return media.get(wanted) ?? null;
      const bytes = takes.get(wanted);
      return typeof bytes === "number" ? { mime: "audio/flac", bytes } : null;
    });
  }

  /**
   * The bytes of one input of the claimed job's frozen manifest. The row is
   * locked first, so the lease that unlocks bytes and the state that decides
   * it are one state of the attempt, and the clock is sampled after the wait.
   */
  async readPreviewInput(
    jobId: string,
    lease: string,
    index: number,
  ): Promise<ReadPreviewInputResult> {
    if (!UUID_PATTERN.test(jobId)) return null;
    return this.tx.run(async (): Promise<ReadPreviewInputResult> => {
      const db = this.tx.getClient<PrismaClient>();
      const job = await this.lockedPreviewJob(db, jobId.toLowerCase());
      if (job === null) return null;
      // Sampled after the lock wait: a lease that reached its deadline while
      // this read waited serves nothing.
      if (!previewLeaseLive(job, lease, this.now())) return { conflict: true };
      if (!Number.isInteger(index) || index < 0) return null;
      const ref = previewInputRefs(job)[index];
      if (ref === undefined) return null;
      return this.readPreviewInputBytes(db, job, ref);
    });
  }

  /** The stored bytes behind one frozen reference, detached from storage. */
  private async readPreviewInputBytes(
    db: PrismaClient,
    job: StoredPreviewJob,
    ref: PreviewInputRef,
  ): Promise<Buffer | null> {
    // A frozen reference is a stored id; anything else names no row at all.
    if (!UUID_PATTERN.test(ref.id)) return null;
    if (ref.source === "media") {
      const asset = await db.mediaAsset.findFirst({
        where: { topicId: job.topicId, id: ref.id.toLowerCase() },
        select: { bytes: true },
      });
      return asset === null ? null : Buffer.from(asset.bytes);
    }
    const take = await db.narrationTake.findFirst({
      where: { topicId: job.topicId, id: ref.id.toLowerCase(), state: "ready" },
      select: { audio: true },
    });
    if (take === null || take.audio === null) return null;
    return Buffer.from(take.audio);
  }

  /**
   * Extends the running attempt's live lease to sixty seconds from this
   * renewal. The row is locked and the clock sampled after the wait, so a
   * renewal that waited on a finish or a reclaim sees the state that holder
   * left and changes nothing when the lease is no longer the attempt's own.
   */
  async renewPreview(jobId: string, lease: string): Promise<boolean> {
    if (!UUID_PATTERN.test(jobId)) return false;
    const id = jobId.toLowerCase();
    return this.tx.run(async (): Promise<boolean> => {
      const db = this.tx.getClient<PrismaClient>();
      const job = await this.lockedPreviewJob(db, id);
      if (job === null) return false;
      const now = this.now();
      if (!previewLeaseLive(job, lease, now)) return false;
      await db.previewJob.update({
        where: { id },
        data: { leaseExpiresAt: new Date(now.getTime() + PREVIEW_LEASE_MS) },
        select: { id: true },
      });
      return true;
    });
  }

  /**
   * Records the terminal outcome of one running preview attempt. The payload
   * is checked before the row is located, so a pair no preview may store is
   * refused without touching an attempt. The row is then locked and read
   * again: only the running attempt of this exact live lease may finish, and
   * the ready state and both artifacts are written inside the caller's
   * transaction, so they commit together or not at all.
   */
  async finishPreview(jobId: string, finish: PreviewFinish): Promise<FinishPreviewResult> {
    if (!UUID_PATTERN.test(jobId)) return null;
    const id = jobId.toLowerCase();
    const payload = previewFinishPayload(finish);
    if (payload.kind === "invalid") return { invalid: true };
    if (payload.kind === "tooLarge") return { tooLarge: true };
    return this.tx.run(async (): Promise<FinishPreviewResult> => {
      // Join the active Nathapp transaction (including an outer rollback).
      const db = this.tx.getClient<PrismaClient>();
      const job = await this.lockedPreviewJob(db, id);
      if (job === null) return null;
      // Sampled after the lock wait: a lease that reached its deadline while
      // this finish waited is no longer live and stores nothing.
      const now = this.now();
      const plan = planPreviewFinish(job, finish.lease, payload, now);
      if ("conflict" in plan) return plan;
      const updated = await db.previewJob.update({
        where: { id },
        data: plan.state === "ready"
          ? { state: "ready", error: null, lease: null, leaseExpiresAt: null }
          : { state: "failed", error: plan.error, lease: null, leaseExpiresAt: null },
        select: PREVIEW_JOB_SELECT,
      });
      if (plan.state === "ready") {
        // Both artifacts are stored apart from the status row, in this
        // attempt's own transaction: a commit makes them visible together and
        // a rollback stores neither.
        await db.previewArtifact.createMany({
          data: [
            { topicId: job.topicId, jobId: id, kind: "video", bytes: plan.mp4, createdAt: now },
            { topicId: job.topicId, jobId: id, kind: "captions", bytes: plan.vtt, createdAt: now },
          ],
        });
      }
      return projectPreviewJob(toStoredPreviewJob(updated), now);
    });
  }

  /**
   * The stored bytes of one artifact of a ready job of this topic and
   * revision. The job row is locked for the read, so the status and the
   * artifacts are read from one state of the attempt: a finish that is still
   * in flight is either wholly visible or not at all.
   */
  async readPreviewMedia(
    topicId: string,
    revisionId: string,
    jobId: string,
    kind: PreviewArtifactKind,
  ): Promise<Buffer | null> {
    if (!UUID_PATTERN.test(topicId) || !UUID_PATTERN.test(revisionId) || !UUID_PATTERN.test(jobId)) {
      return null;
    }
    return this.tx.run(async (): Promise<Buffer | null> => {
      const db = this.tx.getClient<PrismaClient>();
      const job = await this.lockedPreviewJob(db, jobId.toLowerCase());
      if (job === null) return null;
      // Only the job of this topic and revision serves its artifacts.
      if (!samePreviewId(job.topicId, topicId) || !samePreviewId(job.revisionId, revisionId)) {
        return null;
      }
      // A queued, running or failed attempt holds no artifact at all.
      if (job.state !== "ready") return null;
      const artifact = await db.previewArtifact.findUnique({
        where: { jobId_kind: { jobId: job.id, kind } },
        select: { bytes: true },
      });
      // A detached copy: the caller's bytes and the stored row never share
      // memory.
      return artifact === null ? null : Buffer.from(artifact.bytes);
    });
  }

  /**
   * Reads one ready cut's review under the caller's topic lock. The ordered
   * preview-job query inside the scope is the eligibility instant: a finish
   * committed before it counts, while one committing later cannot change the
   * state this projection reflects. Null for an absent or mismatched topic,
   * revision or job; a conflict for an existing nonready job.
   */
  async readCutReview(
    topicId: string,
    revisionId: string,
    jobId: string,
  ): Promise<ReadCutReviewResult> {
    if (
      !UUID_PATTERN.test(topicId) ||
      !UUID_PATTERN.test(revisionId) ||
      !UUID_PATTERN.test(jobId)
    ) {
      return null;
    }
    return this.tx.run(async (): Promise<ReadCutReviewResult> => {
      const db = this.tx.getClient<PrismaClient>();
      await this.lockTopic(db, topicId);
      const scope = await this.readCutScope(db, topicId, revisionId, jobId);
      if (scope === null) return null;
      if ("conflict" in scope) return scope;
      return planCutReview(scope);
    });
  }

  /**
   * Records one decision for one ready cut under the topic lock. The topic
   * row serializes two decisions of the same job, so exactly one inserts and
   * the other reads the stored decision and conflicts. Nothing here changes a
   * saved script decision, a revision view or a preview job state.
   */
  async decideCut(
    topicId: string,
    revisionId: string,
    jobId: string,
    decision: CutDecision,
  ): Promise<DecideCutResult> {
    if (
      !UUID_PATTERN.test(topicId) ||
      !UUID_PATTERN.test(revisionId) ||
      !UUID_PATTERN.test(jobId)
    ) {
      return null;
    }
    return this.tx.run(async (): Promise<DecideCutResult> => {
      const db = this.tx.getClient<PrismaClient>();
      await this.lockTopic(db, topicId);
      const scope = await this.readCutScope(db, topicId, revisionId, jobId);
      if (scope === null) return null;
      if ("conflict" in scope) return scope;
      if (firstCutBlocker(scope) !== null) return { conflict: true };
      if (scope.decision !== null) return { conflict: true };
      const captionsEndMs = cutCaptionsEndMs(scope.artifacts);
      if (captionsEndMs === null) return { conflict: true };
      const plan = planCutDecision(decision, captionsEndMs);
      if (!plan.ok) return { invalidPosition: true };
      const row = await db.previewDecision.create({
        data: {
          jobId: scope.job.id,
          status: plan.decision.status,
          note: plan.decision.note,
          positionMs: plan.decision.positionMs,
        },
        select: { status: true, note: true, positionMs: true },
      });
      return planCutReview({ ...scope, decision: storedCutDecision(row) });
    });
  }

  /**
   * Exports one artifact of an approved ready cut under the caller's topic
   * lock. The eligibility read is the same scope a review projects and the
   * same ordered preview-job query decides the instant: a finish committed
   * before it supersedes this cut, while one committing later cannot cancel
   * this export. The bytes are copied from this job's own artifact row and
   * nothing here writes.
   */
  async exportCut(
    topicId: string,
    revisionId: string,
    jobId: string,
    kind: PreviewArtifactKind,
  ): Promise<ExportCutResult> {
    if (
      !UUID_PATTERN.test(topicId) ||
      !UUID_PATTERN.test(revisionId) ||
      !UUID_PATTERN.test(jobId)
    ) {
      return null;
    }
    return this.tx.run(async (): Promise<ExportCutResult> => {
      const db = this.tx.getClient<PrismaClient>();
      await this.lockTopic(db, topicId);
      const scope = await this.readCutScope(db, topicId, revisionId, jobId);
      if (scope === null) return null;
      if ("conflict" in scope) return scope;
      // An undecided cut, a feedback cut and every blocker export nothing.
      if (!planCutReview(scope).canExport) return { conflict: true };
      const artifact = await db.previewArtifact.findUnique({
        where: { jobId_kind: { jobId: scope.job.id, kind } },
        select: { topicId: true, bytes: true },
      });
      // A damaged or foreign row serves no file, whatever the cut decided.
      if (artifact === null || !samePreviewId(artifact.topicId, topicId)) {
        return { conflict: true };
      }
      if (artifact.bytes.length === 0) return { conflict: true };
      // A detached copy: the caller's bytes and the stored row never share
      // memory.
      return Buffer.from(artifact.bytes);
    });
  }

  /**
   * Everything one cut review reads, under the caller's topic lock. The single
   * ordered preview-job query determines the candidate's state and the
   * revision's lastReady job together; every other fact is read under the
   * same topic lock that blocks script, slot, selection, evidence and archive
   * writes, and finishPreview changes no topic-locked state.
   */
  private async readCutScope(
    db: PrismaClient,
    topicId: string,
    revisionId: string,
    jobId: string,
  ): Promise<CutReviewScope | { conflict: true } | null> {
    const topic = await db.topic.findUnique({
      where: { id: topicId },
      select: { id: true, archived: true },
    });
    if (topic === null) return null;
    const admission = await this.readRenderAdmission(db, topic.id, revisionId);
    if (admission === null) return null;
    const jobs = await db.previewJob.findMany({
      where: { topicId: topic.id, revisionId: admission.revisionId },
      orderBy: { seq: "asc" },
      select: {
        ...PREVIEW_JOB_SELECT,
        decision: { select: { status: true, note: true, positionMs: true } },
      },
    });
    // The ordered query above is the eligibility instant. A test-only barrier
    // can pause here while a second session publishes a competing ready cut;
    // production leaves the hook unset.
    if (typeof this.afterCutEligibilityQuery === "function") {
      await this.afterCutEligibilityQuery();
    }
    const wanted = jobId.toLowerCase();
    const candidate = jobs.find((row) => row.id.toLowerCase() === wanted);
    if (candidate === undefined) return null;
    if (candidate.state !== "ready") return { conflict: true };
    const lastReady = [...jobs].reverse().find((row) => row.state === "ready");
    const selections = await this.readNarrationSelections(
      db,
      topic.id,
      admission.revisionId,
    );
    const artifacts = await this.readCutArtifacts(db, topic.id, candidate.id);
    return {
      topicId: topic.id,
      revisionId: admission.revisionId,
      job: toStoredPreviewJob(candidate),
      headRevisionId: admission.headRevisionId,
      archived: topic.archived,
      needsReview: admission.needsReview,
      scriptStatus: admission.status,
      savedSlots: admission.savedSlots,
      selectedTakes: previewSelected(selections),
      lastReadyJobId: lastReady?.id ?? null,
      decision:
        candidate.decision === null ? null : storedCutDecision(candidate.decision),
      artifacts,
    };
  }

  /**
   * The candidate's stored artifacts: whether its non-empty video exists and
   * the caption bytes, read without selecting the video bytes.
   */
  private async readCutArtifacts(
    db: PrismaClient,
    topicId: string,
    jobId: string,
  ): Promise<StoredCutArtifacts> {
    const video = await db.previewArtifact.findUnique({
      where: { jobId_kind: { jobId, kind: "video" } },
      select: { topicId: true },
    });
    const captions = await db.previewArtifact.findUnique({
      where: { jobId_kind: { jobId, kind: "captions" } },
      select: { topicId: true, bytes: true },
    });
    // Artifacts are topic-scoped rows of the job: a mismatched topic row
    // cannot belong to this candidate.
    return {
      video: video !== null && samePreviewId(video.topicId, topicId),
      captions:
        captions !== null && samePreviewId(captions.topicId, topicId)
          ? Buffer.from(captions.bytes)
          : null,
    };
  }

  /** Locks one preview job row until this transaction ends. */
  private async lockPreviewJobRow(db: PrismaClient, jobId: string): Promise<void> {
    await db.$queryRawUnsafe(
      `SELECT "id" FROM ${this.table("preview_jobs")} WHERE "id" = $1::uuid FOR UPDATE`,
      jobId,
    );
  }

  /**
   * Locks one preview job row until this transaction ends and reads it again
   * under the lock, so an operation that waited sees the state its holder
   * left. Null when the id is not stored.
   */
  private async lockedPreviewJob(
    db: PrismaClient,
    jobId: string,
  ): Promise<StoredPreviewJob | null> {
    await this.lockPreviewJobRow(db, jobId);
    const row = await db.previewJob.findUnique({
      where: { id: jobId },
      select: PREVIEW_JOB_SELECT,
    });
    return row === null ? null : toStoredPreviewJob(row);
  }

  /** The owned Video revision a narration request names, or null. */
  private async narrationRevision(
    db: PrismaClient,
    topicId: string,
    revisionId: string,
  ): Promise<NarrationRevisionRow | null> {
    return db.outputRevision.findFirst({
      where: { topicId, id: revisionId, kind: "Video" },
      select: { id: true, topicId: true, text: true },
    });
  }

  /**
   * The current Video head and the saved beat lines of one owned revision, read
   * under the same topic lock as the operation that checks them.
   */
  private async readNarrationScope(
    db: PrismaClient,
    revision: NarrationRevisionRow,
  ): Promise<NarrationScope> {
    const head = await db.outputRevision.findFirst({
      where: { topicId: revision.topicId, kind: "Video" },
      orderBy: { version: "desc" },
      select: { id: true },
    });
    return {
      topicId: revision.topicId,
      revisionId: revision.id,
      headRevisionId: head === null ? null : head.id,
      lines: narrationLinesFrom(revision.text),
    };
  }

  /**
   * Every take of one topic without its recording: the bytes never join a
   * metadata read, so no view or choice can leak a performance.
   */
  private async readNarrationTakes(
    db: PrismaClient,
    topicId: string,
  ): Promise<StoredNarrationTake[]> {
    const rows = await db.narrationTake.findMany({
      where: { topicId },
      select: NARRATION_TAKE_SELECT,
    });
    return rows.map(toStoredNarrationTake);
  }

  /** The stored choices of one revision, at most one per beat. */
  private async readNarrationSelections(
    db: PrismaClient,
    topicId: string,
    revisionId: string,
  ): Promise<StoredNarrationSelection[]> {
    const rows = await db.narrationSelection.findMany({
      where: { topicId, revisionId },
      select: { topicId: true, revisionId: true, beat: true, takeId: true },
    });
    return rows.map((row) => ({
      topicId: row.topicId,
      revisionId: row.revisionId,
      beat: storedNarrationBeat(row.beat),
      takeId: row.takeId,
    }));
  }

  /**
   * The current Video head, the saved board, the saved slots with their asset
   * MIME types and the revision's narration choices with their take states,
   * read under the same topic lock as the admission that checks them.
   */
  private async readPreviewAdmission(
    db: PrismaClient,
    topic: { id: string; archived: boolean },
    revision: NarrationRevisionRow,
  ): Promise<PreviewAdmission> {
    const head = await db.outputRevision.findFirst({
      where: { topicId: revision.topicId, kind: "Video" },
      orderBy: { version: "desc" },
      select: { id: true },
    });
    const slots = await db.mediaSlot.findMany({
      where: { topicId: revision.topicId, revisionId: revision.id },
      select: { slot: true, assetId: true },
    });
    const assets = await db.mediaAsset.findMany({
      where: { topicId: revision.topicId },
      select: { id: true, mime: true },
    });
    const selections = await db.narrationSelection.findMany({
      where: { topicId: revision.topicId, revisionId: revision.id },
      select: { beat: true, takeId: true, take: { select: { state: true } } },
    });
    const savedSlots = savedSlotsFrom(slotRows(slots));
    return {
      topicId: revision.topicId,
      revisionId: revision.id,
      headRevisionId: head === null ? null : head.id,
      archived: topic.archived,
      board: decodeNarrationBoard(revision.text),
      savedSlots,
      visualMimes: previewVisualMimes(
        savedSlots,
        new Map(assets.map((asset) => [asset.id.toLowerCase(), asset.mime])),
      ),
      selections: previewSelectionsFrom(
        selections.map((row) => ({
          beat: storedNarrationBeat(row.beat),
          takeId: row.takeId,
          ready: row.take.state === "ready",
        })),
      ),
    };
  }

  /**
   * One statement reads the Video head, the revision's decision, the frozen
   * evidence with its live counters and the saved slots, so every eligibility
   * check of one admission sees the same state of the database. Null when the
   * topic holds no Video revision with that id.
   */
  private async readRenderAdmission(
    db: PrismaClient,
    topicId: string,
    revisionId: string,
  ): Promise<RenderAdmission | null> {
    const topic = await db.topic.findUnique({
      relationLoadStrategy: "join",
      where: { id: topicId },
      select: {
        id: true,
        sources: { select: { claims: { select: { id: true, verificationLosses: true } } } },
        briefSnapshots: {
          select: {
            id: true,
            evidence: true,
            revisions: {
              where: { kind: "Video" },
              select: {
                id: true,
                snapshotId: true,
                version: true,
                decision: { select: { status: true } },
                mediaSlots: { select: { slot: true, assetId: true } },
              },
            },
          },
        },
      },
    });
    if (topic === null) return null;
    const revisions = topic.briefSnapshots.flatMap((snapshot) =>
      snapshot.revisions.map((revision) => ({ snapshot, revision })),
    );
    const wanted = revisionId.toLowerCase();
    const owned = revisions.find(({ revision }) => revision.id.toLowerCase() === wanted);
    if (owned === undefined) return null;
    const liveLosses = new Map(
      topic.sources
        .flatMap((source) => source.claims)
        .map((claim) => [claim.id, claim.verificationLosses]),
    );
    const head = revisions.reduce<{ id: string; version: number } | undefined>(
      (current, { revision }) =>
        current === undefined || revision.version > current.version ? revision : current,
      undefined,
    );
    return {
      topicId: topic.id,
      revisionId: owned.revision.id,
      headRevisionId: head?.id ?? null,
      status:
        owned.revision.decision === null
          ? null
          : storedEditorialStatus(owned.revision.decision.status),
      needsReview: evidenceNeedsReview(storedEvidence(owned.snapshot.evidence), liveLosses),
      savedSlots: savedSlotsFrom(slotRows(owned.revision.mediaSlots)),
    };
  }

  /**
   * One statement reads the format, the frozen briefs, their live claim
   * counters and the requested history, so flags, choices and history of a
   * single view always describe the same state of the database. The kind
   * filter narrows the rows here; the shared projection selects the kind too.
   */
  private async readRevisionProjection(
    db: PrismaClient,
    topicId: string,
    kind: OutputKind,
  ): Promise<RevisionProjection | null> {
    const topic = await db.topic.findUnique({
      relationLoadStrategy: "join",
      where: { id: topicId },
      select: {
        id: true,
        format: true,
        sources: {
          select: { claims: { select: { id: true, verificationLosses: true } } },
        },
        briefSnapshots: {
          select: {
            id: true,
            topicId: true,
            version: true,
            direction: true,
            evidence: true,
            revisions: {
              where: { kind },
              select: {
                id: true,
                topicId: true,
                snapshotId: true,
                kind: true,
                version: true,
                text: true,
                // The optional one-to-one decision joins in the same statement.
                decision: { select: { revisionId: true, status: true, note: true } },
              },
            },
          },
        },
      },
    });
    if (!topic) return null;
    const snapshots: StoredSnapshot[] = topic.briefSnapshots.map(row => ({
      id: row.id,
      topicId: row.topicId,
      version: row.version,
      direction: row.direction,
      evidence: storedEvidence(row.evidence),
    }));
    const decisions: StoredDecision[] = [];
    const revisions: StoredRevision[] = topic.briefSnapshots
      .flatMap(row => row.revisions)
      .map(row => {
        if (row.decision !== null) {
          decisions.push({
            revisionId: row.decision.revisionId,
            status: storedEditorialStatus(row.decision.status),
            note: row.decision.note,
          });
        }
        return {
          id: row.id,
          topicId: row.topicId,
          snapshotId: row.snapshotId,
          kind: row.kind as OutputKind,
          version: row.version,
          text: row.text,
        };
      });
    return {
      topicId: topic.id,
      format: topic.format as Format,
      kind,
      snapshots,
      revisions,
      decisions,
      liveLosses: new Map(
        topic.sources
          .flatMap(source => source.claims)
          .map(claim => [claim.id, claim.verificationLosses]),
      ),
    };
  }

  async freezeBrief(topicId: string, input: FreezeBriefInput): Promise<FreezeBriefResult> {
    return this.tx.run(async () => {
      // Join the active Nathapp transaction (including an outer rollback).
      const db = this.tx.getClient<PrismaClient>();
      await this.lockTopic(db, topicId);
      const projection = await this.readBriefProjection(db, topicId);
      if (projection === null) return null;
      const view = projectBriefView(projection);
      if (input.previewToken !== view.previewToken || projection.verified.length === 0) {
        return { conflict: true };
      }
      // Allocate from visible snapshot rows, not a sequence: rollbacks must
      // restore availability. The topic lock serializes allocation; the unique
      // (topicId, version) constraint is the final storage backstop.
      const row = await db.briefSnapshot.create({
        data: {
          topicId: projection.topicId,
          version: projection.snapshots.reduce((max, snapshot) => Math.max(max, snapshot.version), 0) + 1,
          direction: input.direction.trim(),
          evidence: projection.verified.map(evidence => ({ ...evidence })),
        },
      });
      const snapshot: StoredSnapshot = {
        id: row.id,
        topicId: row.topicId,
        version: row.version,
        direction: row.direction,
        evidence: storedEvidence(row.evidence),
      };
      // The consistent state read under the lock plus our own appended row;
      // no second live read can mix later evidence into the returned view.
      return projectBriefView({ ...projection, snapshots: [...projection.snapshots, snapshot] });
    });
  }

  /**
   * Yields the records of one consistent view of the installation, grouped by
   * type in table order and in insertion order inside one type. The snapshot
   * is read when iteration starts; a storage failure rejects the iteration.
   */
  exportBackup(): AsyncIterable<BackupRecord> {
    return exportPrismaBackup(this.tx, (name) => this.table(name));
  }

  /**
   * Applies one archive in one transaction: every record or none. Resolves to
   * the count of applied records of every type, or to a conflict without
   * pulling a record when the installation holds any topic or another restore
   * already runs.
   */
  async restoreBackup(records: AsyncIterable<BackupRecord>): Promise<RestoreResult> {
    return restorePrismaBackup(records, this.tx);
  }

  private async readBriefProjection(db: PrismaClient, topicId: string): Promise<BriefProjection | null> {
    // Join in one statement: the claims and the snapshots of one topic are
    // then read from the same consistent view of the database.
    const topic = await db.topic.findUnique({
      relationLoadStrategy: "join",
      where: { id: topicId },
      select: {
        id: true,
        sources: {
          select: {
            id: true,
            kind: true,
            value: true,
            claims: {
              select: {
                id: true,
                sourceId: true,
                text: true,
                status: true,
                verificationLosses: true,
                seq: true,
              },
            },
          },
        },
        briefSnapshots: {
          select: { id: true, topicId: true, version: true, direction: true, evidence: true },
        },
      },
    });
    if (!topic) return null;
    const claims = topic.sources
      .flatMap(source => source.claims.map(claim => ({ ...claim, source })))
      .sort((a, b) => a.seq - b.seq);
    const verified: StoredEvidence[] = claims
      .filter(claim => claim.status === "verified")
      .map(claim => ({
        claimId: claim.id,
        text: claim.text,
        sourceId: claim.sourceId,
        kind: claim.source.kind as ResearchSource["kind"],
        value: claim.source.value,
        verificationLosses: claim.verificationLosses,
      }));
    const snapshots: StoredSnapshot[] = topic.briefSnapshots.map(row => ({
      id: row.id,
      topicId: row.topicId,
      version: row.version,
      direction: row.direction,
      evidence: storedEvidence(row.evidence),
    }));
    return {
      topicId: topic.id,
      verified,
      openCount: claims.filter(claim => claim.status === "open").length,
      disputedCount: claims.filter(claim => claim.status === "disputed").length,
      snapshots,
      liveLosses: new Map(claims.map(claim => [claim.id, claim.verificationLosses])),
    };
  }

  /**
   * Locks the topic row every brief write shares: a competing status
   * transition or snapshot freeze on the same topic waits for this
   * transaction to finish. Nothing is locked for a topic that is not stored.
   */
  private async lockTopic(db: PrismaClient, topicId: string): Promise<void> {
    await db.$queryRawUnsafe(
      `SELECT "id" FROM ${this.table("topics")} WHERE "id" = $1::uuid FOR UPDATE`,
      topicId,
    );
  }

  /**
   * A raw statement's table name. Raw SQL is not schema-qualified by Prisma,
   * so name the configured schema here.
   */
  private table(name: string): string {
    return this.schema === undefined
      ? quoteIdentifier(name)
      : `${quoteIdentifier(this.schema)}.${quoteIdentifier(name)}`;
  }
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** One stored JSONB evidence value as the private shape it was frozen with. */
function storedEvidence(value: Prisma.JsonValue): StoredEvidence[] {
  if (!Array.isArray(value)) {
    throw new TypeError("Stored brief evidence must be an array");
  }
  return value.map((entry) => {
    const fields = entry !== null && typeof entry === "object" && !Array.isArray(entry)
      ? (entry as Record<string, Prisma.JsonValue>)
      : {};
    const { claimId, text, sourceId, kind, value: citation, verificationLosses } = fields;
    if (
      typeof claimId !== "string" ||
      typeof text !== "string" ||
      typeof sourceId !== "string" ||
      (kind !== "url" && kind !== "citation") ||
      typeof citation !== "string" ||
      typeof verificationLosses !== "number" ||
      !Number.isInteger(verificationLosses) ||
      verificationLosses < 0
    ) {
      throw new TypeError("Stored brief evidence entry is malformed");
    }
    return {
      claimId,
      text,
      sourceId,
      kind,
      value: citation,
      verificationLosses,
    };
  });
}

/** One stored decision status as the public union it must belong to. */
function storedEditorialStatus(value: string): EditorialState["status"] {
  if (value === "In review" || value === "Approved" || value === "Changes requested") {
    return value;
  }
  throw new TypeError(`Stored editorial decision status is unknown: ${value}`);
}

/**
 * The advisory lock key every PostgreSQL claim takes for its selection. Any
 * fixed value works as long as nothing else in the database uses it; the key
 * is exported so a multi-connection case can hold it.
 */
export const RENDER_CLAIM_SELECTION_KEY = 0x76657972;

/**
 * The advisory lock key every narration claim takes for its selection. It is
 * a different key from the render one, so a narration claim never waits for a
 * render claim's selection, and it is exported so tests can hold it.
 */
export const NARRATION_CLAIM_SELECTION_KEY = 0x76657973;

/**
 * The advisory lock key every preview claim takes for its selection. It is a
 * different key from the render and narration ones, so a preview claim never
 * waits for their selections, and it is exported so tests can hold it.
 */
export const PREVIEW_CLAIM_SELECTION_KEY = 0x76657974;

/**
 * The advisory lock key every motion claim takes for its selection. It is a
 * different key from the render, narration and preview ones, so a motion claim
 * never waits for their selections, and it is exported so tests can hold it.
 */
export const MOTION_CLAIM_SELECTION_KEY = 0x76657975;

/** The columns every render job projection reads; the lease never leaves storage. */
const RENDER_JOB_SELECT = {
  id: true,
  topicId: true,
  revisionId: true,
  state: true,
  progress: true,
  receiptVersion: true,
  lease: true,
  leaseExpiresAt: true,
  hookAssetId: true,
  setupAssetId: true,
  changeAssetId: true,
  resultAssetId: true,
  takeawayAssetId: true,
  audioAssetId: true,
} as const;

/** The same columns as one raw select list, for the claim's candidate read. */
const RENDER_JOB_COLUMNS = Object.keys(RENDER_JOB_SELECT)
  .map(column => quoteIdentifier(column))
  .join(", ");

/**
 * The columns every narration take projection reads; the private recording is
 * never selected, so no metadata read can carry its bytes.
 */
const NARRATION_TAKE_SELECT = {
  id: true,
  topicId: true,
  revisionId: true,
  beat: true,
  line: true,
  voice: true,
  seed: true,
  speed: true,
  state: true,
  lease: true,
  leaseExpiresAt: true,
  queuedAt: true,
} as const;

/** One selected narration take row as the projection takes it. */
interface NarrationTakeRow {
  id: string;
  topicId: string;
  revisionId: string;
  beat: string;
  line: string;
  voice: string;
  seed: number;
  speed: number;
  state: string;
  lease: string | null;
  leaseExpiresAt: Date | null;
  queuedAt: Date;
}

/** One owned Video revision's saved text, as narration reads it. */
interface NarrationRevisionRow {
  id: string;
  topicId: string;
  text: string;
}

/** A stored narration take row with every column validated and typed. */
function toStoredNarrationTake(row: NarrationTakeRow): StoredNarrationTake {
  return {
    id: row.id,
    topicId: row.topicId,
    revisionId: row.revisionId,
    beat: row.beat === "Continuous" ? row.beat : storedNarrationBeat(row.beat),
    line: row.line,
    voice: storedNarrationVoice(row.voice),
    seed: row.seed,
    ...(row.speed === 100 ? {} : { speed: row.speed }),
    state: storedNarrationState(row.state),
    lease: row.lease,
    leaseExpiresAt: row.leaseExpiresAt,
    queuedAt: row.queuedAt,
  };
}

/** One stored beat name as the union the schema allows. */
function storedNarrationBeat(value: string): NarrationBeat {
  if (value === "Hook" || value === "Setup" || value === "Change" || value === "Result" || value === "Takeaway") {
    return value;
  }
  throw new TypeError(`Stored narration beat is unknown: ${value}`);
}

/** One stored voice preset as the union the schema allows. */
function storedNarrationVoice(value: string): NarrationVoice {
  if (isNarrationVoice(value)) {
    return value;
  }
  throw new TypeError(`Stored narration voice is unknown: ${value}`);
}

/** One stored narration state as the union the schema allows. */
function storedNarrationState(value: string): StoredNarrationState {
  if (value === "queued" || value === "running" || value === "ready" || value === "failed") {
    return value;
  }
  throw new TypeError(`Stored narration state is unknown: ${value}`);
}

/** The columns every preview job projection reads; the lease stays private. */
const PREVIEW_JOB_SELECT = {
  id: true,
  topicId: true,
  revisionId: true,
  rendererVersion: true,
  board: true,
  hookVisualId: true,
  setupVisualId: true,
  changeVisualId: true,
  resultVisualId: true,
  takeawayVisualId: true,
  soundtrackKind: true,
  audioAssetId: true,
  hookTakeId: true,
  setupTakeId: true,
  changeTakeId: true,
  resultTakeId: true,
  takeawayTakeId: true,
  state: true,
  error: true,
  lease: true,
  leaseExpiresAt: true,
  attempts: true,
} as const;

/**
 * The columns every motion job projection reads; the lease, the request key
 * and the candidate bytes stay private, so no metadata read can carry them.
 */
const MOTION_JOB_SELECT = {
  id: true,
  topicId: true,
  revisionId: true,
  beat: true,
  sourceAssetId: true,
  direction: true,
  seed: true,
  workflow: true,
  state: true,
  assetId: true,
  lease: true,
  leaseExpiresAt: true,
  requestId: true,
  requestKey: true,
  seq: true,
} as const;

/** One selected motion job row as the projection takes it. */
interface MotionJobRow {
  id: string;
  topicId: string;
  revisionId: string;
  beat: string;
  sourceAssetId: string;
  direction: string;
  seed: number;
  workflow: string;
  state: string;
  assetId: string | null;
  lease: string | null;
  leaseExpiresAt: Date | null;
  requestId: string;
  requestKey: string;
  seq: number;
}

/** The stored row with its frozen inputs, request identity and lease. */
function toStoredMotionJob(row: MotionJobRow): StoredMotionJob {
  return {
    id: row.id,
    topicId: row.topicId,
    revisionId: row.revisionId,
    beat: storedMotionBeat(row.beat),
    sourceAssetId: row.sourceAssetId,
    direction: row.direction,
    seed: row.seed,
    workflow: storedMotionWorkflow(row.workflow),
    state: storedMotionState(row.state),
    assetId: row.assetId,
    lease: row.lease,
    leaseExpiresAt: row.leaseExpiresAt,
    requestId: row.requestId,
    requestKey: row.requestKey,
    seq: row.seq,
  };
}

/** One stored beat name as the union the schema allows. */
function storedMotionBeat(value: string): MotionBeat {
  if (value === "Hook" || value === "Setup" || value === "Change" || value === "Result" || value === "Takeaway") {
    return value;
  }
  throw new TypeError(`Stored motion beat is unknown: ${value}`);
}

/** One stored workflow name as the pinned version the schema allows. */
function storedMotionWorkflow(value: string): StoredMotionJob["workflow"] {
  if (isMotionWorkflow(value)) return value;
  throw new TypeError(`Stored motion workflow is unknown: ${value}`);
}

/** One stored motion lifecycle state as the union the schema allows. */
function storedMotionState(value: string): MotionState {
  if (
    value === "queued" ||
    value === "running" ||
    value === "interrupted" ||
    value === "ready" ||
    value === "failed"
  ) {
    return value;
  }
  throw new TypeError(`Stored motion state is unknown: ${value}`);
}

/**
 * One promoted clip's provenance as the motion job owning it reports it. The
 * stored row is the only authority; no column of the asset itself is read.
 */
function storedMotionProvenance(row: {
  id: string;
  sourceAssetId: string;
  revisionId: string;
  beat: string;
  workflow: string;
}): MotionProvenance {
  return motionProvenance({
    id: row.id,
    sourceAssetId: row.sourceAssetId,
    revisionId: row.revisionId,
    beat: storedMotionBeat(row.beat),
    workflow: storedMotionWorkflow(row.workflow),
  });
}

/** One selected preview job row as the projection takes it. */
interface PreviewJobRow {
  id: string;
  topicId: string;
  revisionId: string;
  rendererVersion: number;
  board: Prisma.JsonValue;
  hookVisualId: string | null;
  setupVisualId: string | null;
  changeVisualId: string | null;
  resultVisualId: string | null;
  takeawayVisualId: string | null;
  soundtrackKind: string;
  audioAssetId: string | null;
  hookTakeId: string | null;
  setupTakeId: string | null;
  changeTakeId: string | null;
  resultTakeId: string | null;
  takeawayTakeId: string | null;
  state: string;
  error: string | null;
  lease: string | null;
  leaseExpiresAt: Date | null;
  attempts: number;
}

/** The stored row with its frozen board, visuals, soundtrack and lease. */
function toStoredPreviewJob(row: PreviewJobRow): StoredPreviewJob {
  return {
    id: row.id,
    topicId: row.topicId,
    revisionId: row.revisionId,
    rendererVersion: row.rendererVersion,
    board: storedPreviewBoard(row.board),
    visuals: [
      row.hookVisualId,
      row.setupVisualId,
      row.changeVisualId,
      row.resultVisualId,
      row.takeawayVisualId,
    ],
    soundtrack: storedPreviewSoundtrack(row),
    state: storedPreviewState(row.state),
    error: storedPreviewError(row.error),
    lease: row.lease,
    leaseExpiresAt: row.leaseExpiresAt,
    attempts: row.attempts,
  };
}

/** The frozen soundtrack the job columns hold: silent, one WAV or five takes. */
function storedPreviewSoundtrack(row: PreviewJobRow): PreviewSoundtrack {
  if (row.soundtrackKind === "silent") return { kind: "silent" };
  if (row.soundtrackKind === "wav") {
    if (row.audioAssetId === null) {
      throw new TypeError(`WAV preview job ${row.id} has no frozen asset id`);
    }
    return { kind: "wav", assetId: row.audioAssetId };
  }
  if (row.soundtrackKind === "narration") {
    const takeIds = [
      row.hookTakeId,
      row.setupTakeId,
      row.changeTakeId,
      row.resultTakeId,
      row.takeawayTakeId,
    ];
    if (takeIds.some((id) => id === null)) {
      throw new TypeError(`Narration preview job ${row.id} has an unfrozen take`);
    }
    return { kind: "narration", takeIds: takeIds as PreviewNarrationTakeIds };
  }
  throw new TypeError(`Stored preview soundtrack kind is unknown: ${row.soundtrackKind}`);
}

/** One stored preview lifecycle state as the union the schema allows. */
function storedPreviewState(value: string): StoredPreviewState {
  if (value === "queued" || value === "running" || value === "ready" || value === "failed") {
    return value;
  }
  throw new TypeError(`Stored preview state is unknown: ${value}`);
}

/** One stored preview failure code as the sanitized union the contract has. */
function storedPreviewError(value: string | null): PreviewErrorCode | null {
  if (value === null) return null;
  if (
    value === "media" ||
    value === "duration" ||
    value === "limit" ||
    value === "tooling" ||
    value === "worker"
  ) {
    return value;
  }
  throw new TypeError(`Stored preview error is unknown: ${value}`);
}

/** The frozen board as the JSON value the job row stores. */
function storedBoardValue(board: PreviewBoard): Prisma.InputJsonValue {
  return {
    style: board.style,
    scenes: board.scenes.map((scene) => ({
      seconds: scene.seconds,
      line: scene.line,
      caption: scene.caption,
      note: scene.note,
    })),
  };
}

/** The WAV asset id of a frozen soundtrack, or null for the other modes. */
function frozenSoundtrackAsset(soundtrack: PreviewSoundtrack): string | null {
  return soundtrack.kind === "wav" ? soundtrack.assetId : null;
}

/** One frozen narration take id, or null for the other soundtrack modes. */
function frozenSoundtrackTake(soundtrack: PreviewSoundtrack, index: number): string | null {
  return soundtrack.kind === "narration" ? soundtrack.takeIds[index] : null;
}

/** One selected render job row as the projection takes it. */
interface RenderJobRow {
  id: string;
  topicId: string;
  revisionId: string;
  state: string;
  progress: number;
  receiptVersion: number | null;
  lease: string | null;
  leaseExpiresAt: Date | null;
  hookAssetId: string;
  setupAssetId: string;
  changeAssetId: string;
  resultAssetId: string;
  takeawayAssetId: string;
  audioAssetId: string | null;
}

/** The (slot, assetId) rows of one revision as the map a projection reads. */
function slotRows(rows: readonly { slot: string; assetId: string }[]): Map<string, string> {
  return new Map(rows.map((row) => [row.slot, row.assetId]));
}

/** The stored row with its six frozen ids, its lease and its receipt unfolded. */
function toStoredRenderJob(row: RenderJobRow): StoredRenderJob {
  return {
    id: row.id,
    topicId: row.topicId,
    revisionId: row.revisionId,
    slots: {
      Hook: row.hookAssetId,
      Setup: row.setupAssetId,
      Change: row.changeAssetId,
      Result: row.resultAssetId,
      Takeaway: row.takeawayAssetId,
      Audio: row.audioAssetId,
    },
    state: storedRenderState(row.state),
    progress: storedRenderProgress(row.progress),
    receipt: row.receiptVersion === null
      ? null
      : { version: storedReceiptVersion(row.receiptVersion), jobId: row.id },
    lease: row.lease,
    leaseExpiresAt: row.leaseExpiresAt,
  };
}

/** One stored lifecycle state as the union the schema allows. */
function storedRenderState(value: string): StoredRenderState {
  if (value === "queued" || value === "running" || value === "prepared") {
    return value;
  }
  throw new TypeError(`Stored render state is unknown: ${value}`);
}

/** One stored progress value as the union the schema allows. */
function storedRenderProgress(value: number): 0 | 50 | 100 {
  if (value === 0 || value === 50 || value === 100) {
    return value;
  }
  throw new TypeError(`Stored render progress is unknown: ${value}`);
}

/** One stored receipt version as the only version the contract defines. */
function storedReceiptVersion(value: number): 1 {
  if (value === 1) {
    return value;
  }
  throw new TypeError(`Stored render receipt version is unknown: ${value}`);
}

/** A PostgreSQL quoted identifier: doubling embedded quotes keeps it exact. */
function quoteIdentifier(name: string): string {
  return `"${name.replaceAll('"', '""')}"`;
}

function isUniqueViolation(error: unknown): boolean {
  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    return error.code === "P2002";
  }
  // A raw driver unique violation reaches here if the client does not wrap it.
  return (
    error instanceof Error &&
    (error as Error & { code?: unknown }).code === "23505"
  );
}
