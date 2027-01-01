import { randomUUID } from "node:crypto";
import { serialize, deserialize } from "node:v8";
import { isDeepStrictEqual } from "node:util";
import { ConflictException } from "@nestjs/common";
import type { StudioProduction } from "./studio-review";
import { Module, Optional, Inject, type DynamicModule } from "@nestjs/common";
import { PrismaModule } from "@nathapp/nestjs-prisma";
import type {
  BriefView,
  Claim,
  CutDecision,
  DecisionInput,
  FinishTake,
  FreezeBriefInput,
  MediaAsset,
  MediaImport,
  MediaSelection,
  MediaView,
  MotionClaim,
  MotionClaimImage,
  MotionChoice,
  MotionFinish,
  MotionProvenance,
  MotionView,
  NarrationTake,
  NarrationView,
  OutputKind,
  PreviewClaim,
  PreviewErrorCode,
  PreviewFinish,
  PreviewInputDescriptor,
  PreviewJob,
  PreviewView,
  PreviewVisualIds,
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
  TakeClaim,
  Topic,
} from "@veyra/contracts";
import { selectTopicStorage, topicSchemaFromUrl, type TopicsConfig } from "../../config/topics";
import { prismaOptions } from "../../config/prisma";
import type { BrandInput, BrandProfile, BrandUpdate } from "@veyra/contracts";
import type { AutomationStore } from "../automation/standing";
import type { NoticeStore } from "../notices/notice-rules";
import { MemoryNotices } from "../notices/memory-notices";
import { MemoryAutomation } from "../automation/memory-automation";
import { UnknownBrandError } from "../brands/brand-profile";
import { MemoryBrands } from "../brands/memory-brands";
import type { BackupRecord } from "../backup/backup-records";
import type { BackupStore, RestoreResult } from "../backup/backup-store";
import { exportMemoryBackup, restoreMemoryBackup } from "../backup/memory-backup";
import type { MemoryBackupState, MemorySequences } from "../backup/memory-backup-jobs";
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
  CUT_ELIGIBILITY_QUERY_HOOK,
  PrismaTopicRepository,
  TOPIC_SCHEMA,
} from "./prisma-topic.repository";
import {
  NARRATION_LEASE_MS,
  claimableNarrationTake,
  decodeNarrationBoard,
  inheritedChoices,
  narrationLinesFrom,
  planNarrationFinish,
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
} from "./narration-view";
import {
  PREVIEW_RENDERER_VERSION,
  planPreviewQueue,
  previewKey,
  previewSelectionsFrom,
  previewVisualMimes,
  previewSelected,
  projectPreviewJob,
  projectPreviewView,
  type PreviewAdmission,
  type StoredPreviewJob,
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
  type PreviewInputRef,
  type PreviewInputSource,
} from "./preview-lease";
import {
  cutCaptionsEndMs,
  firstCutBlocker,
  planCutDecision,
  planCutReview,
  type CutReviewScope,
  type StoredCutDecision,
} from "./cut-review-view";
import { decodeNarrationAudio } from "./narration-audio";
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
} from "./render-view";
import {
  MOTION_LEASE_MS,
  motionLeaseExpired,
  motionRequestInput,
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
  TOPIC_CLOCK,
  TOPIC_STORE,
  TopicConflictError,
  projectMediaView,
  slotAcceptsMime,
  type FreezeBriefResult,
  type FinishPreviewResult,
  type FinishTakeResult,
  type MediaConflict,
  type NarrationConflict,
  type NarrationResult,
  type DecideCutResult,
  type ExportCutResult,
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
  studioRunProgress,
  studioScope,
  studioStepMeta,
  type StudioJobOwner,
  type StudioLoad,
  type StudioRun,
  type StudioRequest,
  type StudioStepBody,
  type StudioTransact,
  type StudioTransaction,
} from "./studio-store";

/** A stored claim with the private counter its snapshot copies share. */
export interface MemoryClaim extends Claim {
  verificationLosses: number;
}

/** One narration take in memory: the stored row plus its private recording. */
export interface MemoryNarrationTake extends StoredNarrationTake {
  /** The recording bytes of a ready take; null in every other state. */
  audio: Buffer | null;
}

/** One admitted preview job in memory: the stored row plus its input key. */
export interface MemoryPreviewJob extends StoredPreviewJob {
  /** The canonical effective-inputs key the admission froze. */
  key: string;
  /** Insertion sequence, as PostgreSQL's serial column orders claims. */
  seq: number;
}

/** The private artifacts of one ready preview job, apart from its status. */
export interface MemoryPreviewArtifacts {
  video?: Buffer;
  captions?: Buffer;
}

/** One accepted preview request: the body it answered and the job it maps to. */
export interface MemoryPreviewRequest {
  topicId: string;
  revisionId: string;
  requestId: string;
  /** The canonical key of the accepted body, so a changed body conflicts. */
  payloadKey: string;
  jobId: string;
}

/** One admitted render job in memory: the stored row plus its dedupe key. */
export interface MemoryRenderJob extends StoredRenderJob {
  dedupeKey: string;
  /** Creation ordering, as PostgreSQL's transaction timestamp orders rows. */
  createdAt: string;
}

/** Creation order of two jobs: earlier creation time first, then smaller id. */
function jobPrecedes(job: MemoryRenderJob, other: MemoryRenderJob): boolean {
  if (job.createdAt !== other.createdAt) return job.createdAt < other.createdAt;
  return job.id < other.id;
}

/** Queue order of two takes: earlier queue time first, then smaller id. */
function takePrecedes(take: StoredNarrationTake, other: StoredNarrationTake): boolean {
  const byTime = take.queuedAt.getTime() - other.queuedAt.getTime();
  if (byTime !== 0) return byTime < 0;
  return take.id < other.id;
}

/** One stored topic with everything its public views are projected from. */
export interface MemoryTopic {
  topic: Topic;
  archived: boolean;
  sources: ResearchSource[];
  claims: MemoryClaim[];
  /** Append-only frozen copies, never rebuilt from the live research. */
  snapshots: StoredSnapshot[];
  /** Append-only output histories, one version sequence per output kind. */
  revisions: StoredRevision[];
  /**
   * Optional editorial decisions, one per revision; a revision with no entry
   * is Draft. Private to the store until recordDecision writes it (US-003).
   */
  decisions: StoredDecision[];
  /** Insertion-ordered imports; the bytes never leave the store. */
  media: Array<{ meta: MediaAsset; bytes: Buffer }>;
  /** Slot choices keyed by revision id, then slot. */
  slots: Map<string, Map<string, string>>;
  /** Admission-ordered render jobs of this topic, one per canonical key. */
  renderJobs: MemoryRenderJob[];
  /** Insertion-ordered preview jobs, one per admitted effective input. */
  previewJobs: MemoryPreviewJob[];
  /** One row per accepted preview request body, keyed by revision and id. */
  previewRequests: MemoryPreviewRequest[];
  /** One cut decision per preview job, keyed canonically by job id. */
  previewDecisions: Map<string, StoredCutDecision>;
  /** Queue-ordered narration takes of this topic, frozen at admission. */
  narrationTakes: MemoryNarrationTake[];
  /** One chosen take per revision and beat; a missing row means unselected. */
  narrationSelections: StoredNarrationSelection[];
  /** Admission-ordered motion jobs of this topic, one per request id. */
  motionJobs: StoredMotionJob[];
}

/** The public claim projection: the counter never leaves storage. */
function publicClaim({ id, sourceId, text, status }: MemoryClaim): Claim {
  return { id, sourceId, text, status };
}

/**
 * In-memory backlog for an installation without a database URL. One instance
 * belongs to one application, so two applications never share topics.
 */
class MemoryTopicStore implements TopicStore, BackupStore {
  private readonly topics: MemoryTopic[] = [];
  private readonly byId = new Map<string, MemoryTopic>();
  private readonly clock: TopicClock;
  /**
   * The insertion sequences the store handed out, as the serial columns count
   * rows. A restore raises them past every row it restored, so new rows sort
   * after restored ones.
   */
  private readonly sequences: MemorySequences = { preview: 0, motion: 0 };
  /** The private artifact pairs of ready preview jobs, keyed canonically. */
  private readonly previewArtifacts = new Map<string, MemoryPreviewArtifacts>();
  /** The private candidate clip of every ready motion job, keyed canonically. */
  private readonly motionCandidates = new Map<string, Buffer>();

  constructor(@Optional() @Inject(TOPIC_CLOCK) clock?: TopicClock) {
    this.clock = clock ?? (() => new Date());
  }

  private readonly brandRows: BrandProfile[] = [];
  private readonly brands = new MemoryBrands(this.brandRows, this.topics);
  private readonly automation = new MemoryAutomation({
    topic: id => { const record = this.find(id); return record && { topic: record.topic, archived: record.archived, saved: record.revisions.length > 0 }; },
    hasBrand: id => this.brands.has(id), runs: () => [...this.studioRuns.values()].flat(), start: input => this.startRun(input),
  });
  readonly listStanding: AutomationStore["listStanding"] = () => this.automation.listStanding();
  readonly changeStanding: AutomationStore["changeStanding"] = (id, change) => this.automation.changeStanding(id, change);
  readonly listTopicPosts: AutomationStore["listTopicPosts"] = () => this.automation.listTopicPosts();
  readonly changeTopicPosts: AutomationStore["changeTopicPosts"] = (id, change) => this.automation.changeTopicPosts(id, change);
  readonly listPicks: AutomationStore["listPicks"] = () => this.automation.listPicks();
  readonly setPick: AutomationStore["setPick"] = async (id, brandId) => this.automation.setPick(id, brandId);
  readonly listAutomaticRuns: AutomationStore["listAutomaticRuns"] = since => this.automation.listAutomaticRuns(since);
  readonly startAutomatic: AutomationStore["startAutomatic"] = (input, since, allowed) => this.automation.startAutomatic(input, since, allowed);
  private readonly notices = new MemoryNotices();
  readonly readNotices: NoticeStore["readNotices"] = () => this.notices.readNotices();
  readonly changeNotices: NoticeStore["changeNotices"] = change => this.notices.changeNotices(change);
  readonly listBrands = () => this.brands.listBrands();
  readonly readBrand = (id: string) => this.brands.readBrand(id);
  readonly createBrand = (input: BrandInput) => this.brands.createBrand(input);
  readonly saveBrand = (id: string, update: BrandUpdate) => this.brands.saveBrand(id, update);
  readonly deleteBrand = (id: string) => this.brands.deleteBrand(id);

  /** Scheduling metadata only; immutable step bodies live in studioBodies. */
  private readonly studioRuns = new Map<string, StudioRun[]>();
  private readonly studioBodies = new Map<string, StudioStepBody>();
  private readonly studioRequests = new Map<string, StudioRequest>();
  private readonly studioJobs = new Map<string, StudioJobOwner>();
  private studioBodiesOf(runId: string, keys: readonly string[]): Map<string, StudioStepBody> {
    return new Map(keys.flatMap(key => {
      const body = this.studioBodies.get(`${runId.toLowerCase()}:${key}`);
      return body === undefined ? [] : [[key, body] as const];
    }));
  }
  /** Only the run an operation asked for is cloned; the history is never copied. */
  private studioLoad(runs: StudioRun[], load: StudioLoad): StudioRun[] {
    const wanted = load.runs === "meta" ? [load.runId?.toLowerCase()] : load.runs === "full" ? [load.runId?.toLowerCase()] : [];
    if (load.runs !== "meta" && load.runs !== "full") return [];
    const selected = wanted[0] === undefined ?
      [runs.toSorted((a, b) => a.generation - b.generation).at(-1)].filter((run): run is StudioRun => run !== undefined) :
      runs.filter(run => run.runId === wanted[0]);
    // Only live steps keep their bodies; an invalidated generation stays archived.
    return selected.map(run => load.runs === "meta" ? structuredClone(run) :
      structuredClone(studioHydrateRun(run, this.studioBodiesOf(run.runId, studioActiveStepBodies(run)))));
  }
  private studioReceiptOf(requestId: string | null): StudioRequest | null {
    const request = requestId === null ? undefined : this.studioRequests.get(requestId);
    if (!request) return null;
    const runs = this.studioRuns.get(request.receipt.topicId.toLowerCase()) ?? [];
    const bodies = runs.some(run => run.runId === request.receipt.runId) ? this.studioBodiesOf(request.receipt.runId, studioActiveStepBodies(request.receipt)) : new Map<string, StudioStepBody>();
    return structuredClone({ ...request, receipt: studioHydrateRun(request.receipt, bodies) });
  }
  private studioStoreRun(owner: string, run: StudioRun) {
    const meta = studioStepMeta(structuredClone(run));
    const runs = this.studioRuns.get(owner) ?? [];
    const index = runs.findIndex(row => row.runId === meta.runId);
    if (index === -1) runs.push(meta); else runs[index] = meta;
    this.studioRuns.set(owner, runs);
  }
  // No await inside this transition: claims, admission and manual edits are serialized by JS.
  private readonly studioTransact: StudioTransact = async (topicId, requestId, load, apply) => {
    const record = topicId === null ? undefined : this.find(topicId);
    const runs = topicId === null ? [] : this.studioRuns.get(topicId) ?? [];
    const dirty = new Set<string>();
    const bodies = new Map<string, StudioStepBody>();
    const state: StudioTransaction = {
      scope: record ? studioScope(record.topic, record.archived, record.sources, record.claims, record.snapshots, record.revisions) : null,
      runs: this.studioLoad(runs, load),
      summaries: runs.map(({ runId, generation, status }) => ({ runId, generation, status })),
      request: this.studioReceiptOf(requestId),
      newTopic: null, now: this.clock().getTime(),
      stepBodies: load.runs === "meta" && load.bodies?.length ?
        this.studioBodiesOf(load.runId?.toLowerCase() ?? "", load.bodies) : new Map(),
      job: load.runs === "none" && load.jobId !== undefined ? structuredClone(this.studioJobs.get(load.jobId) ?? null) : null,
      touch: run => { dirty.add(run.runId); },
      writeBody: (runId, key, patch) => {
        const id = `${runId.toLowerCase()}:${key}`;
        const current = { ...(this.studioBodies.get(id) ?? { inputs: null, result: null }), ...bodies.get(id) };
        bodies.set(id, { ...current, ...patch });
      },
      indexJob: (runId, stepKey, jobId) => {
        if (topicId !== null) this.studioJobs.set(jobId.toLowerCase(), { topicId, runId, stepKey });
      },
    };
    const result = apply(state);
    if (state.newTopic) {
      // The run keeps its consented copy even when the brand was deleted meanwhile.
      const { brandId, ...rest } = state.newTopic;
      this.insertRecord(brandId !== undefined && this.brands.has(brandId) ? state.newTopic : rest);
    }
    const owner = state.newTopic?.id ?? topicId;
    if (owner !== null) for (const run of state.runs) if (dirty.has(run.runId)) this.studioStoreRun(owner, run);
    for (const [key, value] of bodies) this.studioBodies.set(key, value);
    if (state.request) this.studioRequests.set(state.request.requestId, structuredClone(state.request));
    return result;
  };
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
    return [...this.studioRuns.values()].flat().filter(run => run.status === "queued" || run.status === "running")
      .map(({ topicId, runId }) => ({ topicId, runId }));
  }

  private readonly pendingReviewRequests = new Map<string, Promise<void>>();
  async studioReviewTransaction<T>(topicId: string, requestId: string | null, apply: (store: TopicStore) => Promise<T>): Promise<T> {
    if (requestId === null) return this.applyStudioReview(topicId, null, apply);
    const previous = this.pendingReviewRequests.get(requestId) ?? Promise.resolve();
    let release!: () => void;
    const pending = new Promise<void>(resolve => { release = resolve; });
    this.pendingReviewRequests.set(requestId, pending);
    await previous;
    try { return await this.applyStudioReview(topicId, requestId, apply); }
    finally {
      release();
      if (this.pendingReviewRequests.get(requestId) === pending) this.pendingReviewRequests.delete(requestId);
    }
  }
  private async applyStudioReview<T>(topicId: string, requestId: string | null, apply: (store: TopicStore) => Promise<T>): Promise<T> {
    const record = this.find(topicId);
    const copy = <V>(v: V): V => deserialize(serialize(v)) as V;
    const before = copy(record);
    const baseline = requestId === null ? before : copy(record);
    const runs = copy(this.studioRuns.get(topicId));
    const request = copy(requestId === null ? undefined : this.studioRequests.get(requestId));
    const sequence = this.sequences.preview;
    if (requestId === null) {
      const result = await apply(this);
      if (!isDeepStrictEqual(record, before) || !isDeepStrictEqual(this.studioRuns.get(topicId), runs)) throw new ConflictException();
      return result;
    }
    // Copy-on-write keeps async shared orchestration invisible to manual edits.
    // A final synchronous compare-and-swap publishes every selected output together.
    const draft = new MemoryTopicStore(this.clock);
    if (before) { draft.topics.push(before); draft.byId.set(topicId, before); }
    // Only this topic's scheduling metadata is copied; other topics stay shared
    // because one review transaction can never write them.
    draft.studioRuns.set(topicId, copy(this.studioRuns.get(topicId) ?? []));
    for (const [key, value] of this.studioRuns) if (key !== topicId) draft.studioRuns.set(key, value);
    // Step bodies are immutable values: the draft only adds entries the commit publishes.
    for (const [key, value] of this.studioBodies) draft.studioBodies.set(key, value);
    for (const [key, value] of this.studioRequests) draft.studioRequests.set(key, value);
    for (const [key, value] of this.studioJobs) draft.studioJobs.set(key, value);
    for (const [key, value] of this.previewArtifacts) draft.previewArtifacts.set(key, copy(value));
    draft.sequences.preview = sequence;
    const result = await apply(draft);
    // Compare with a separate baseline, not the edited draft.
    if (!isDeepStrictEqual(this.find(topicId), baseline) ||
        !isDeepStrictEqual(this.studioRuns.get(topicId), runs) ||
        !isDeepStrictEqual(this.studioRequests.get(requestId), request)) throw new ConflictException();
    // Allocate installation-wide ordering only at publication, so an unrelated
    // topic's preview admission cannot invalidate this topic's transaction.
    const existingJobs = new Set(baseline?.previewJobs.map(job => job.id));
    for (const job of before?.previewJobs ?? []) if (!existingJobs.has(job.id)) job.seq = ++this.sequences.preview;
    if (record && before) Object.assign(record, before);
    this.studioRuns.set(topicId, draft.studioRuns.get(topicId) ?? []);
    for (const [key, value] of draft.studioBodies) this.studioBodies.set(key, value);
    for (const [key, value] of draft.studioJobs) if (value.topicId === topicId) this.studioJobs.set(key, value);
    const receipt = draft.studioRequests.get(requestId); if (receipt) this.studioRequests.set(requestId, receipt);
    for (const job of before?.previewJobs ?? []) {
      const bytes = draft.previewArtifacts.get(job.id.toLowerCase()); if (bytes) this.previewArtifacts.set(job.id.toLowerCase(), bytes);
    }
    return result;
  }

  async attachStudioProduction(topicId: string, revisionId: string, p: StudioProduction): Promise<void> {
    const record = this.find(topicId);
    if (!record || !this.videoRevision(record, revisionId) || this.findPreviewJob(p.jobId)) throw new ConflictException();
    const slots = new Map<string, string>();
    for (const s of p.scenes) {
      record.media.push({ meta: { id: s.assetId, name: s.name, mime: "video/mp4", size: s.clip.length, rights: s.rights }, bytes: Buffer.from(s.clip) });
      slots.set(s.beat, s.assetId);
      record.narrationTakes.push({ id: s.takeId, topicId, revisionId, beat: s.beat, line: s.line, voice: s.voice, seed: s.seed, speed: s.speed,
        state: "ready", lease: null, leaseExpiresAt: null, queuedAt: this.clock(), audio: Buffer.from(s.audio) });
      record.narrationSelections.push({ topicId, revisionId, beat: s.beat, takeId: s.takeId });
    }
    record.slots.set(revisionId, slots);
    const soundtrack = { kind: "narration" as const, takeIds: p.takeIds };
    record.previewJobs.push({ id: p.jobId, topicId, revisionId, board: p.board, visuals: p.visuals, soundtrack,
      rendererVersion: PREVIEW_RENDERER_VERSION, key: previewKey(topicId, revisionId, PREVIEW_RENDERER_VERSION, p.visuals, soundtrack),
      seq: ++this.sequences.preview, state: "ready", error: null, lease: null, leaseExpiresAt: null, attempts: 1 });
    this.previewArtifacts.set(p.jobId.toLowerCase(), { video: Buffer.from(p.video), captions: Buffer.from(p.captions) });
  }

  async insert(topic: Topic): Promise<Topic> {
    if (topic.brandId !== undefined && !this.brands.has(topic.brandId)) throw new UnknownBrandError();
    return this.insertRecord(topic);
  }

  private insertRecord(topic: Topic): Topic {
    // PostgreSQL rejects a duplicate primary key, so the memory backlog keeps
    // the record accepted first instead of replacing its lookup entry.
    if (this.find(topic.id) !== undefined) {
      throw new TopicConflictError(topic.id);
    }
    const record: MemoryTopic = {
      topic: { ...topic },
      archived: false,
      sources: [],
      claims: [],
      snapshots: [],
      revisions: [],
      decisions: [],
      media: [],
      slots: new Map(),
      renderJobs: [],
      previewJobs: [],
      previewRequests: [],
      previewDecisions: new Map(),
      narrationTakes: [],
      narrationSelections: [],
      motionJobs: [],
    };
    this.byId.set(topic.id, record);
    this.topics.unshift(record);
    return { ...topic };
  }

  async list(archived = false): Promise<Topic[]> {
    return this.topics
      .filter((record) => record.archived === archived)
      .map(({ topic }) => ({ ...topic }));
  }

  async progress(): Promise<import("@veyra/contracts").TopicProgress[]> {
    return this.topics.filter(row => !row.archived).map(record => {
      const losses = new Map(record.claims.map(c => [c.id.toLowerCase(), c.verificationLosses]));
      // A restore preserves archive order, which need not be version order.
      const usable = new Set<string>();
      let brief: number | null = null;
      for (const snapshot of record.snapshots) {
        if (evidenceNeedsReview(snapshot.evidence, losses)) continue;
        usable.add(snapshot.id);
        if (brief === null || snapshot.version > brief) brief = snapshot.version;
      }
      const head = (kind: OutputKind) => {
        const revision = this.head(record, kind);
        if (!revision) return null;
        const decision = record.decisions.find(d => d.revisionId.toLowerCase() === revision.id.toLowerCase());
        // Preview keeps the last ready cut while a replacement runs or fails.
        const cut = record.previewJobs.filter(job => job.revisionId === revision.id && job.state === "ready")
          .reduce<MemoryPreviewJob | null>((last, job) => last && last.seq > job.seq ? last : job, null);
        return {
          version: revision.version,
          status: decision?.status ?? "Draft" as const,
          needsReview: !usable.has(revision.snapshotId),
          ...(kind === "Video" && decodeNarrationBoard(revision.text) ? {
            storyboard: true,
            previewReady: cut !== null,
            ...(cut ? { cut: { id: cut.id, status: record.previewDecisions.get(cut.id.toLowerCase())?.status ?? null } } : {}),
          } : {}),
        };
      };
      const run = this.studioRuns.get(record.topic.id.toLowerCase())?.toSorted((a, b) => a.generation - b.generation).at(-1);
      const openClaims = record.claims.filter(c => c.status === "open").length;
      return {
        ...(openClaims ? { openClaims } : {}),
        id: record.topic.id, hasSource: record.sources.length > 0,
        verified: record.claims.some(c => c.status === "verified"),
        brief,
        Post: head("Post"), Video: head("Video"),
        ...(run ? { run: studioRunProgress(run, {
          Post: this.head(record, "Post")?.id ?? null, Video: this.head(record, "Video")?.id ?? null,
        }, this.clock().getTime()) } : {}),
      };
    });
  }

  async research(topicId: string): Promise<Research | null> {
    const record = this.byId.get(topicId);
    if (!record) return null;
    return {
      sources: record.sources.map((source) => ({ ...source })),
      claims: record.claims.map(publicClaim),
    };
  }

  async addSource(topicId: string, source: ResearchSource) {
    const record = this.byId.get(topicId);
    if (!record) return null;
    record.sources.push({ ...source });
    return { ...source };
  }

  async addClaim(topicId: string, claim: Claim) {
    const record = this.byId.get(topicId);
    if (!record?.sources.some((source) => source.id === claim.sourceId)) return null;
    record.claims.push({ ...claim, verificationLosses: 0 });
    return { ...claim };
  }

  async setClaimStatus(topicId: string, claimId: string, status: Claim["status"]) {
    const claim = this.byId.get(topicId)?.claims.find((row) => row.id === claimId);
    if (!claim) return null;
    // One increment on leaving verified; a repeated verified write keeps it.
    if (claim.status === "verified" && status !== "verified") {
      claim.verificationLosses += 1;
    }
    claim.status = status;
    return publicClaim(claim);
  }

  async patchTopic(id: string, change: TopicChange): Promise<Topic | null> {
    const record = this.find(id);
    if (!record) return null;
    if ("title" in change) record.topic = { ...record.topic, title: change.title };
    else if ("brandId" in change) {
      const { brandId: _, ...rest } = record.topic;
      if (change.brandId !== null && !this.brands.has(change.brandId)) throw new UnknownBrandError();
      const before = record.topic.brandId;
      record.topic = change.brandId === null ? rest : { ...rest, brandId: change.brandId.toLowerCase() };
      // A pick belongs to one brand and does not come back with it.
      if (record.topic.brandId !== before) await this.automation.setPick(id, null);
    }
    else {
      record.archived = change.archived;
      if (change.archived) for (const run of this.studioRuns.get(record.topic.id) ?? []) archiveStudioRun(run);
    }
    return { ...record.topic };
  }

  /** UUIDs are case-insensitive in PostgreSQL, so lookups are too. */
  private find(id: string): MemoryTopic | undefined {
    if (this.byId.has(id)) return this.byId.get(id);
    const canonical = id.toLowerCase();
    return this.topics.find(({ topic }) => topic.id.toLowerCase() === canonical);
  }

  async readBrief(topicId: string): Promise<BriefView | null> {
    const record = this.byId.get(topicId);
    if (!record) return null;
    return projectBriefView(this.briefProjection(record));
  }

  async readRevisions(topicId: string, kind: OutputKind): Promise<ReadRevisionsResult> {
    const record = this.byId.get(topicId);
    if (!record) return null;
    // Nothing here yields between reading the brief state and the revisions,
    // so flags, choices and history come from one state of the topic.
    return projectRevisionView(this.revisionProjection(record, kind));
  }

  async saveRevision(
    topicId: string,
    kind: OutputKind,
    input: SaveRevisionInput,
  ): Promise<SaveRevisionResult> {
    const record = this.byId.get(topicId);
    if (!record) return null;
    // Do not yield between check and append: a competing save or a status
    // change runs entirely before or entirely after this operation.
    const projection = this.revisionProjection(record, kind);
    const append = planRevisionAppend(projection, input, randomUUID());
    if ("conflict" in append) return append;
    // Project before publishing the append; callers only receive detached data.
    const view = projectRevisionView({
      ...projection,
      revisions: [...projection.revisions, append],
    });
    const previous = kind === "Video" ? this.head(record, "Video") : undefined;
    if (previous) {
      const choices = inheritedChoices(
        append.id, narrationLinesFrom(append.text),
        this.revisionSelections(record, previous), record.narrationTakes,
      );
      const slots = new Map(record.slots.get(previous.id));
      // Generated motion belongs to its original revision. Retain the source still.
      const promoted = this.promotedProvenance(record);
      for (const [slot, id] of slots) {
        slots.set(slot, promoted.get(id.toLowerCase())?.sourceAssetId ?? id);
      }
      if (slots.size) record.slots.set(append.id, slots);
      record.narrationSelections.push(...choices);
    }
    record.revisions.push(append);
    return view;
  }

  async recordDecision(
    topicId: string,
    kind: OutputKind,
    input: DecisionInput,
  ): Promise<ReadRevisionsResult> {
    const record = this.byId.get(topicId);
    if (!record) return null;
    // No yield between check and publish: competing operations run wholly
    // before or after this one.
    const projection = this.revisionProjection(record, kind);
    const plan = planDecision(projection, input);
    if ("conflict" in plan) return plan;
    const stored: StoredDecision = { ...plan.decision };
    const others = record.decisions.filter((row) => row.revisionId !== stored.revisionId);
    const view = projectRevisionView({ ...projection, decisions: [...others, stored] });
    record.decisions = [...others, stored];
    if (kind === "Post" && stored.status === "Approved") this.automation.approved(topicId, stored.revisionId, this.clock().getTime());
    return view;
  }

  async importMedia(topicId: string, input: MediaImport): Promise<MediaAsset | null> {
    const record = this.find(topicId);
    if (!record) return null;
    const bytes = Buffer.from(input.base64, "base64");
    const meta: MediaAsset = {
      id: randomUUID(),
      name: input.name.trim(),
      mime: input.mime,
      size: bytes.length,
      rights: input.rights.trim(),
    };
    record.media.push({ meta, bytes });
    return { ...meta };
  }

  async listMedia(topicId: string): Promise<MediaAsset[] | null> {
    const record = this.find(topicId);
    if (!record) return null;
    // The provenance of a derived clip is rebuilt from the job that promoted
    // it, so no import ever reports one and nothing is stored on the asset.
    const promoted = this.promotedProvenance(record);
    return record.media.map(({ meta }) =>
      projectMediaAsset(meta, promoted.get(meta.id.toLowerCase()) ?? null),
    );
  }

  /**
   * The bytes of one recorded-rights asset of this topic, for the studio runner
   * to freeze into a claimed job. Detached so callers never alias stored bytes.
   */
  async readMediaBytes(topicId: string, assetId: string): Promise<Buffer | null> {
    const record = this.find(topicId);
    const wanted = assetId.toLowerCase();
    const asset = record?.media.find(({ meta }) => meta.id.toLowerCase() === wanted);
    return asset ? Buffer.from(asset.bytes) : null;
  }

  /** The derived provenance of every promoted clip of one topic, by asset id. */
  private promotedProvenance(record: MemoryTopic): Map<string, MotionProvenance> {
    const promoted = new Map<string, MotionProvenance>();
    for (const job of record.motionJobs) {
      if (job.assetId === null) continue;
      promoted.set(job.assetId.toLowerCase(), motionProvenance(job));
    }
    return promoted;
  }

  /** Whether one stored asset of this topic is the clip a motion job promoted. */
  private promotedMotionClip(record: MemoryTopic, assetId: string): boolean {
    const wanted = assetId.toLowerCase();
    return record.motionJobs.some(
      (job) => job.assetId !== null && job.assetId.toLowerCase() === wanted,
    );
  }

  private videoRevision(record: MemoryTopic, revisionId: string): StoredRevision | undefined {
    const id = revisionId.toLowerCase();
    return record.revisions.find((row) => row.kind === "Video" && row.id.toLowerCase() === id);
  }

  async readMedia(topicId: string, revisionId: string): Promise<MediaView | null> {
    const record = this.find(topicId);
    const revision = record && this.videoRevision(record, revisionId);
    if (!record || !revision) return null;
    // Snapshot the slots before yielding; imports are append-only.
    const slots = new Map(record.slots.get(revision.id) ?? []);
    const assets = await this.listMedia(topicId);
    if (assets === null) return null;
    return projectMediaView(revision.id, assets, slots);
  }

  async setMedia(
    topicId: string,
    revisionId: string,
    input: MediaSelection,
  ): Promise<MediaView | MediaConflict | null> {
    const record = this.find(topicId);
    const revision = record && this.videoRevision(record, revisionId);
    if (!record || !revision) return null;
    // Validate and publish without yielding: no race window.
    const chosen = new Map(record.slots.get(revision.id) ?? []);
    if (input.assetId === null) {
      chosen.delete(input.slot);
    } else {
      const wanted = input.assetId.toLowerCase();
      const asset = record.media.find(({ meta }) => meta.id.toLowerCase() === wanted);
      if (!asset || !slotAcceptsMime(input.slot, asset.meta.mime)) return { conflict: true };
      // A derived clip belongs to the one revision and beat that chose it, so
      // no generic assignment may select it, whatever the slot or the style.
      if (this.promotedMotionClip(record, wanted)) return { conflict: true };
      chosen.set(input.slot, asset.meta.id);
    }
    record.slots.set(revision.id, chosen);
    const assets = await this.listMedia(topicId);
    return projectMediaView(revision.id, assets ?? [], chosen);
  }

  /** The current head of one kind: its highest stored version. */
  private head(record: MemoryTopic, kind: OutputKind): StoredRevision | undefined {
    return record.revisions
      .filter((row) => row.kind === kind)
      .reduce<StoredRevision | undefined>(
        (current, row) => (current === undefined || row.version > current.version ? row : current),
        undefined,
      );
  }

  /** Everything one admission reads of the topic and its owned Video revision. */
  private renderAdmission(record: MemoryTopic, revision: StoredRevision): RenderAdmission {
    const snapshot = record.snapshots.find((row) => row.id === revision.snapshotId);
    const liveLosses = new Map(
      record.claims.map((claim) => [claim.id.toLowerCase(), claim.verificationLosses]),
    );
    const decision = record.decisions.find(
      (row) => row.revisionId.toLowerCase() === revision.id.toLowerCase(),
    );
    return {
      topicId: record.topic.id,
      revisionId: revision.id,
      headRevisionId: this.head(record, "Video")?.id ?? null,
      status: decision?.status ?? null,
      // A revision whose brief is missing has no clean evidence to prepare.
      needsReview:
        snapshot === undefined || evidenceNeedsReview(snapshot.evidence, liveLosses),
      savedSlots: savedSlotsFrom(record.slots.get(revision.id) ?? new Map<string, string>()),
    };
  }

  async queueRender(
    topicId: string,
    revisionId: string,
    slots: RenderSlots,
  ): Promise<QueueRenderResult> {
    const record = this.find(topicId);
    const revision = record && this.videoRevision(record, revisionId);
    if (!record || !revision) return null;
    // Read, check and publish without yielding: the head, decision, evidence
    // and slots of one admission are one critical section, so a competing slot
    // write runs entirely before or entirely after it.
    const now = this.clock();
    const admission = this.renderAdmission(record, revision);
    const plan = planRenderAdmission(admission, slots);
    if ("conflict" in plan) return plan;
    const dedupeKey = renderKey(admission.topicId, admission.revisionId, plan);
    const existing = record.renderJobs.find((job) => job.dedupeKey === dedupeKey);
    if (existing !== undefined) return projectRenderJob(existing, now);
    const job: MemoryRenderJob = {
      id: randomUUID(),
      topicId: admission.topicId,
      revisionId: admission.revisionId,
      slots: { ...plan },
      dedupeKey,
      state: "queued",
      progress: 0,
      receipt: null,
      lease: null,
      leaseExpiresAt: null,
      createdAt: now.toISOString(),
    };
    record.renderJobs.push(job);
    return projectRenderJob(job, now);
  }

  async readRender(topicId: string, revisionId: string): Promise<ReadRenderResult> {
    const record = this.find(topicId);
    const revision = record && this.videoRevision(record, revisionId);
    if (!record || !revision) return null;
    // The current saved selection decides which job, if any, this revision has.
    const savedSlots = savedSlotsFrom(record.slots.get(revision.id) ?? new Map<string, string>());
    const dedupeKey = renderKey(record.topic.id, revision.id, savedSlots);
    const job = record.renderJobs.find((row) => row.dedupeKey === dedupeKey);
    return { job: job === undefined ? null : projectRenderJob(job, this.clock()) };
  }

  async claimRender(): Promise<RenderClaim | null> {
    // Sample the server clock here, at the serialized transition: nothing
    // below yields, so selection, checks and write are one critical section.
    const now = this.clock();
    let oldest: MemoryRenderJob | undefined;
    for (const record of this.topics) {
      for (const job of record.renderJobs) {
        if (!claimEligible(job, now)) continue;
        if (oldest !== undefined && !jobPrecedes(job, oldest)) continue;
        oldest = job;
      }
    }
    if (oldest === undefined) return null;
    const lease = randomUUID();
    oldest.state = "running";
    oldest.progress = 0;
    oldest.receipt = null;
    oldest.lease = lease;
    oldest.leaseExpiresAt = new Date(now.getTime() + RENDER_LEASE_MS);
    return projectRenderClaim(oldest, lease);
  }

  async reportRender(
    jobId: string,
    lease: string,
    progress: RenderReport["progress"],
  ): Promise<ReportRenderResult> {
    const job = this.findRenderJob(jobId);
    if (job === undefined) return null;
    // Check and publish without yielding: a competing report or claim runs
    // entirely before or entirely after this one.
    const now = this.clock();
    const plan = planRenderReport(job, lease, progress, now);
    if ("conflict" in plan) return plan;
    if (plan.progress === 100) {
      job.state = "prepared";
      job.progress = 100;
      job.receipt = plan.receipt;
      // Prepared is terminal, so the finished attempt holds no live lease.
      job.lease = null;
      job.leaseExpiresAt = null;
    } else {
      job.progress = 50;
    }
    return projectRenderJob(job, now);
  }

  /** One stored job of any topic by its id, matching ids case-insensitively. */
  private findRenderJob(jobId: string): MemoryRenderJob | undefined {
    const wanted = jobId.toLowerCase();
    for (const record of this.topics) {
      const job = record.renderJobs.find((row) => row.id.toLowerCase() === wanted);
      if (job !== undefined) return job;
    }
    return undefined;
  }

  /** One stored take of any topic by its id, matching ids case-insensitively. */
  private findTake(takeId: string): MemoryNarrationTake | undefined {
    const wanted = takeId.toLowerCase();
    for (const record of this.topics) {
      const take = record.narrationTakes.find((row) => row.id.toLowerCase() === wanted);
      if (take !== undefined) return take;
    }
    return undefined;
  }

  async claimTake(): Promise<TakeClaim | null> {
    // Sample the server clock here, at the serialized transition: nothing
    // below yields, so the oldest queued take, its check and the new lease are
    // one critical section and no two claims can start the same attempt.
    const now = this.clock();
    let oldest: MemoryNarrationTake | undefined;
    for (const record of this.topics) {
      for (const take of record.narrationTakes) {
        // Only queued work is claimable: an interrupted attempt is never
        // resubmitted automatically, and a ready or failed one is terminal.
        if (!claimableNarrationTake(take)) continue;
        if (oldest !== undefined && !takePrecedes(take, oldest)) continue;
        oldest = take;
      }
    }
    if (oldest === undefined) return null;
    const lease = randomUUID();
    oldest.state = "running";
    oldest.lease = lease;
    oldest.leaseExpiresAt = new Date(now.getTime() + NARRATION_LEASE_MS);
    return projectTakeClaim(oldest, lease);
  }

  async finishTake(takeId: string, finish: FinishTake): Promise<FinishTakeResult> {
    // The payload is checked before anything is located: a recording no take
    // may store is refused whatever the take is doing, and no attempt is
    // touched by it.
    const bytes = finish.audio === null ? null : decodeNarrationAudio(finish.audio);
    if (finish.audio !== null && bytes === null) return { invalid: true };
    const take = this.findTake(takeId);
    if (take === undefined) return null;
    // Check and publish without yielding: a competing finish or claim of this
    // take runs entirely before or entirely after this one, so only the first
    // terminal transition is stored.
    const now = this.clock();
    const plan = planNarrationFinish(take, finish.lease, bytes, now);
    if ("conflict" in plan) return plan;
    // The state, the recording and the released lease change together.
    take.state = plan.state;
    take.audio = plan.state === "ready" ? plan.audio : null;
    take.lease = null;
    take.leaseExpiresAt = null;
    return projectNarrationTake(take, now);
  }

  async readTakeAudio(
    topicId: string,
    revisionId: string,
    takeId: string,
  ): Promise<Buffer | null> {
    const record = this.find(topicId);
    const revision = record && this.videoRevision(record, revisionId);
    if (!record || !revision) return null;
    // Nothing here yields, so the saved board, the take and its bytes are one
    // state of the store.
    const scope = this.narrationScope(record, revision);
    const wanted = takeId.toLowerCase();
    const take = record.narrationTakes.find((row) => row.id.toLowerCase() === wanted);
    if (take === undefined || take.state !== "ready" || take.audio === null) return null;
    // Only a take this revision's view shows may be played: its own, or a
    // ready take of the same topic with the same beat and identical line.
    if (!takeVisibleIn(scope, take)) return null;
    return Buffer.from(take.audio);
  }

  /** Everything one narration operation reads of the topic and its Video revision. */
  private narrationScope(record: MemoryTopic, revision: StoredRevision): NarrationScope {
    return {
      topicId: record.topic.id,
      revisionId: revision.id,
      headRevisionId: this.head(record, "Video")?.id ?? null,
      lines: narrationLinesFrom(revision.text),
    };
  }

  /** The view of one revision from the takes and choices the topic holds now. */
  private narrationView(record: MemoryTopic, revision: StoredRevision): NarrationView {
    const scope = this.narrationScope(record, revision);
    // Nothing here yields, so the board, takes and choices are one state.
    return projectNarrationView({
      scope,
      takes: record.narrationTakes,
      selections: record.narrationSelections,
      now: this.clock(),
    });
  }

  async readNarration(topicId: string, revisionId: string): Promise<NarrationView | null> {
    const record = this.find(topicId);
    const revision = record && this.videoRevision(record, revisionId);
    if (!record || !revision) return null;
    return this.narrationView(record, revision);
  }

  async queueTake(topicId: string, revisionId: string, request: QueueTake): Promise<NarrationResult> {
    const record = this.find(topicId);
    const revision = record && this.videoRevision(record, revisionId);
    if (!record || !revision) return null;
    // Read, check and publish without yielding: the head, the saved lines,
    // the duplicate lookup and the insert are one critical section, so a
    // competing queue or edit runs entirely before or entirely after this.
    const scope = this.narrationScope(record, revision);
    const plan = planNarrationQueue(scope, request);
    if (plan.outcome === "conflict") return { conflict: true };
    const id = request.id.toLowerCase();
    const existing = this.findTake(id);
    if (existing !== undefined) {
      // The take id is unique across topics: only the identical request is
      // answered with the current view, anything else conflicts.
      if (!sameNarrationRequest(existing, scope, plan.input)) return { conflict: true };
      return this.narrationView(record, revision);
    }
    const now = this.clock();
    record.narrationTakes.push({
      id,
      topicId: record.topic.id,
      revisionId: revision.id,
      ...plan.input,
      state: "queued",
      lease: null,
      leaseExpiresAt: null,
      queuedAt: now,
      audio: null,
    });
    return this.narrationView(record, revision);
  }

  async selectTake(
    topicId: string,
    revisionId: string,
    request: SelectTake,
  ): Promise<NarrationResult> {
    const record = this.find(topicId);
    const revision = record && this.videoRevision(record, revisionId);
    if (!record || !revision) return null;
    // Read, compare and publish without yielding: the candidate, the stored
    // choice and the expected choice are one critical section, so two
    // selections of one beat cannot both observe the same expected choice.
    const scope = this.narrationScope(record, revision);
    const current = selectedTakeId(record.narrationSelections, scope, request.beat);
    const plan = planNarrationSelection(
      { scope, takes: record.narrationTakes, current },
      request,
    );
    if (plan.outcome === "missing") return null;
    if (plan.outcome === "conflict") return { conflict: true };
    if (plan.outcome === "unchanged") return this.narrationView(record, revision);
    const replaces = (row: StoredNarrationSelection): boolean =>
      row.beat === request.beat && row.revisionId.toLowerCase() === revision.id.toLowerCase();
    const chosen: StoredNarrationSelection = {
      topicId: record.topic.id,
      revisionId: revision.id,
      beat: request.beat,
      takeId: plan.takeId,
    };
    const others = record.narrationSelections.filter((row) => !replaces(row));
    // Project before publishing the change; callers only receive detached data.
    const view = projectNarrationView({
      scope,
      takes: record.narrationTakes,
      selections: [...others, chosen],
      now: this.clock(),
    });
    record.narrationSelections = [...others, chosen];
    return view;
  }

  async seedReadyTake(
    topicId: string,
    revisionId: string,
    seed: ReadyTakeSeed,
  ): Promise<NarrationTake | NarrationConflict | null> {
    const record = this.find(topicId);
    const revision = record && this.videoRevision(record, revisionId);
    if (!record || !revision) return null;
    if (!storableNarrationTake(seed)) return { conflict: true };
    const id = seed.id.toLowerCase();
    // One take id holds one take, across every topic of this store.
    if (this.findTake(id) !== undefined) return { conflict: true };
    const now = this.clock();
    const take: MemoryNarrationTake = {
      id,
      topicId: record.topic.id,
      revisionId: revision.id,
      beat: seed.beat,
      line: seed.line,
      voice: seed.voice,
      seed: seed.seed,
      state: "ready",
      lease: null,
      leaseExpiresAt: null,
      queuedAt: now,
      audio: Buffer.from(seed.audio, "base64"),
    };
    record.narrationTakes.push(take);
    return projectNarrationTake(take, now);
  }

  /**
   * The motion attempts of one saved Video revision, oldest first. Nothing
   * here yields, so the revision, its jobs and their states are one state of
   * the store.
   */
  async readMotion(topicId: string, revisionId: string): Promise<MotionView | null> {
    const record = this.find(topicId);
    const revision = record && this.videoRevision(record, revisionId);
    if (!record || !revision) return null;
    const wanted = revision.id.toLowerCase();
    return projectMotionView(
      revision.id,
      record.motionJobs.filter((job) => job.revisionId.toLowerCase() === wanted),
      this.clock(),
    );
  }

  /**
   * Admits one deliberate motion attempt for a confirmed still. Read, check and
   * publish without yielding: the replay mapping, the saved board, the still,
   * the live attempt of the beat and the insert are one critical section, so a
   * competing queue or an assignment write runs entirely before or after it.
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
    const record = this.find(topicId);
    const revision = record && this.videoRevision(record, revisionId);
    if (!record || !revision) return null;
    const now = this.clock();
    const wanted = revision.id.toLowerCase();
    // Replay is answered before any current selection: the identical request
    // returns its original job even after the assignment changed, and a
    // changed body under that id conflicts.
    const replay = record.motionJobs.find(
      (job) => job.requestId === input.requestId && job.revisionId.toLowerCase() === wanted,
    );
    if (replay !== undefined) {
      if (!sameMotionRequest(replay, input)) return { conflict: true };
      return projectMotionJob(replay, now);
    }
    const plan = planMotionQueue(this.motionAdmission(record, revision), input);
    if (plan.conflict) return { conflict: true };
    // A running attempt whose lease ran out is interrupted before the beat is
    // admitted again: expired work is never silently treated as still running.
    this.interruptExpiredMotion(record, revision, plan.frozen.beat, now);
    const live = record.motionJobs.find(
      (job) =>
        job.revisionId.toLowerCase() === wanted &&
        job.beat === plan.frozen.beat &&
        (job.state === "queued" || job.state === "running"),
    );
    if (live !== undefined) return { conflict: true };
    const job: StoredMotionJob = {
      id: randomUUID(),
      topicId: record.topic.id,
      revisionId: revision.id,
      beat: plan.frozen.beat,
      sourceAssetId: plan.frozen.sourceAssetId,
      direction: plan.frozen.direction,
      seed: plan.frozen.seed,
      workflow: plan.frozen.workflow,
      state: "queued",
      assetId: null,
      lease: null,
      leaseExpiresAt: null,
      requestId: input.requestId,
      requestKey: input.key,
      seq: (this.sequences.motion += 1),
    };
    record.motionJobs.push(job);
    return projectMotionJob(job, now);
  }

  /**
   * Ends every running attempt of one beat whose lease deadline has been
   * reached, keeping the frozen inputs and any promoted asset it already has.
   */
  private interruptExpiredMotion(
    record: MemoryTopic,
    revision: StoredRevision,
    beat: StoredMotionJob["beat"],
    now: Date,
  ): void {
    const wanted = revision.id.toLowerCase();
    for (const job of record.motionJobs) {
      if (job.revisionId.toLowerCase() !== wanted || job.beat !== beat) continue;
      if (job.state !== "running" || !motionLeaseExpired(job.leaseExpiresAt, now)) continue;
      job.state = "interrupted";
      job.lease = null;
      job.leaseExpiresAt = null;
    }
  }

  /**
   * Claims the oldest queued motion job. Nothing here yields: the
   * reconciliation of expired attempts, the stale check and the new lease are
   * one critical section, so no two claims start the same attempt and no stale
   * job's bytes are ever served.
   */
  async claimMotion(): Promise<MotionClaim | null> {
    const now = this.clock();
    // A running attempt whose lease deadline has been reached is stored as
    // interrupted before anything is selected, and is never claimed again.
    for (const record of this.topics) {
      for (const job of record.motionJobs) {
        if (job.state !== "running" || !motionLeaseExpired(job.leaseExpiresAt, now)) continue;
        job.state = "interrupted";
        job.lease = null;
        job.leaseExpiresAt = null;
      }
    }
    const queued: Array<{ record: MemoryTopic; job: StoredMotionJob }> = [];
    for (const record of this.topics) {
      for (const job of record.motionJobs) {
        // Only queued work is claimed: an interrupted attempt is never
        // resubmitted, and a ready or failed one is terminal.
        if (claimableMotionJob(job)) queued.push({ record, job });
      }
    }
    queued.sort((left, right) => left.job.seq - right.job.seq);
    for (const { record, job } of queued) {
      const revision = this.videoRevision(record, job.revisionId);
      const image = this.motionClaimStill(record, job, revision);
      if (image === null) {
        // Stale queued work is failed before its bytes are exposed.
        job.state = "failed";
        job.lease = null;
        job.leaseExpiresAt = null;
        continue;
      }
      const lease = randomUUID();
      job.state = "running";
      job.lease = lease;
      job.leaseExpiresAt = new Date(now.getTime() + MOTION_LEASE_MS);
      return projectMotionClaim(job, lease, image);
    }
    return null;
  }

  /**
   * The frozen still of one queued job, or null when the job is stale: its
   * revision, archived topic, saved board, flagged brief, beat assignment or
   * still type no longer match the admission the job was given.
   */
  private motionClaimStill(
    record: MemoryTopic,
    job: StoredMotionJob,
    revision: StoredRevision | undefined,
  ): MotionClaimImage | null {
    if (revision === undefined) return null;
    if (!motionJobAdmissible(this.motionAdmission(record, revision), job)) return null;
    const wanted = job.sourceAssetId.toLowerCase();
    const asset = record.media.find(({ meta }) => meta.id.toLowerCase() === wanted);
    if (asset === undefined) return null;
    return motionClaimImage(asset.meta.mime, asset.bytes);
  }

  /**
   * Records the terminal outcome of one running motion attempt. The payload is
   * checked before anything is located, so a clip no job may store is refused
   * whatever the attempt is doing and no lease is consumed. Nothing here
   * yields: the lease check, the state and the private bytes change together,
   * so only one terminal transition is ever stored.
   */
  async finishMotion(jobId: string, finish: MotionFinish): Promise<FinishMotionResult> {
    const payload = motionFinishPayload(finish);
    if (payload.kind === "invalid") return { invalid: true };
    if (payload.kind === "tooLarge") return { tooLarge: true };
    const owner = this.motionJobOwner(jobId);
    if (owner === undefined) return null;
    const now = this.clock();
    const plan = planMotionFinish(owner.job, finish.lease, payload, now);
    if ("conflict" in plan) return plan;
    // The state, the private clip and the released lease change together; no
    // saved slot, asset or preview is touched by a finish.
    owner.job.state = plan.state;
    owner.job.lease = null;
    owner.job.leaseExpiresAt = null;
    if (plan.state === "ready") {
      this.motionCandidates.set(owner.job.id.toLowerCase(), plan.clip);
    }
    return projectMotionJob(owner.job, now);
  }

  /** One stored motion job and the topic record that holds it. */
  private motionJobOwner(
    jobId: string,
  ): { record: MemoryTopic; job: StoredMotionJob } | undefined {
    const wanted = jobId.toLowerCase();
    for (const record of this.topics) {
      const job = record.motionJobs.find((row) => row.id.toLowerCase() === wanted);
      if (job !== undefined) return { record, job };
    }
    return undefined;
  }

  /**
   * The stored bytes of one private kind of a motion job of this topic and
   * revision. Nothing here yields, so the ownership, the state and the bytes
   * it serves describe one state of the store.
   */
  async readMotionBytes(
    topicId: string,
    revisionId: string,
    jobId: string,
    kind: MotionBytesKind,
  ): Promise<Buffer | null> {
    const owner = this.motionJobOwner(jobId);
    if (owner === undefined) return null;
    // Only the job of this topic and revision serves its own bytes.
    if (owner.record.topic.id.toLowerCase() !== topicId.toLowerCase()) return null;
    if (owner.job.revisionId.toLowerCase() !== revisionId.toLowerCase()) return null;
    if (kind === "source") {
      // The still the job froze stays readable in every state, so a creator
      // can compare it with a clip that has not arrived yet.
      const wanted = owner.job.sourceAssetId.toLowerCase();
      const asset = owner.record.media.find(({ meta }) => meta.id.toLowerCase() === wanted);
      // A detached copy: the caller's bytes and the stored row share no memory.
      return asset === undefined ? null : Buffer.from(asset.bytes);
    }
    // A queued, running, interrupted or failed attempt holds no clip at all.
    if (owner.job.state !== "ready") return null;
    const candidate = this.motionCandidates.get(owner.job.id.toLowerCase());
    if (candidate !== undefined) return Buffer.from(candidate);
    // Once the creator uses the clip the bytes live in the promoted asset, and
    // the job keeps serving its own clip from there.
    const promotedId = owner.job.assetId;
    if (promotedId === null) return null;
    const promoted = owner.record.media.find(
      ({ meta }) => meta.id.toLowerCase() === promotedId.toLowerCase(),
    );
    return promoted === undefined ? null : Buffer.from(promoted.bytes);
  }

  /**
   * Moves one saved slot to a ready clip or back to the still it animated. The
   * check and the write happen without yielding, so a competing choice, a
   * reassignment or a queue admission runs entirely before or entirely after
   * this: one original slot yields exactly one promotion, and every other slot,
   * asset and revision is left as it was.
   */
  async chooseMotion(
    topicId: string,
    revisionId: string,
    jobId: string,
    choice: MotionChoice,
  ): Promise<MotionChoiceResult> {
    const record = this.find(topicId);
    const revision = record && this.videoRevision(record, revisionId);
    if (!record || !revision) return null;
    const wanted = jobId.toLowerCase();
    const job = record.motionJobs.find(
      (row) =>
        row.id.toLowerCase() === wanted && row.revisionId.toLowerCase() === revision.id.toLowerCase(),
    );
    // A job of another topic, another revision or no job at all is not here.
    if (job === undefined) return null;
    const plan = planMotionChoice(this.motionAdmission(record, revision), job, choice);
    if ("conflict" in plan) return plan;
    const chosen = new Map(record.slots.get(revision.id) ?? []);
    if (plan.outcome === "promote") {
      // Everything the promotion needs is resolved before anything changes, so
      // a damaged row leaves the slot, the library and the job untouched.
      const source = record.media.find(
        ({ meta }) => meta.id.toLowerCase() === job.sourceAssetId.toLowerCase(),
      );
      const clip = this.motionCandidates.get(job.id.toLowerCase());
      if (source === undefined || clip === undefined) return { conflict: true };
      const promoted: MediaAsset = {
        id: randomUUID(),
        name: generatedMotionName(source.meta.name),
        mime: "video/mp4",
        size: clip.length,
        rights: source.meta.rights,
      };
      // The one copy of the clip moves from the private candidate to the
      // promoted asset; the job then refers to it for every later use.
      record.media.push({ meta: promoted, bytes: clip });
      this.motionCandidates.delete(job.id.toLowerCase());
      job.assetId = promoted.id;
      chosen.set(job.beat, promoted.id);
    } else if (plan.outcome === "adopt") {
      chosen.set(job.beat, plan.assetId);
    } else {
      chosen.set(job.beat, plan.sourceAssetId);
    }
    record.slots.set(revision.id, chosen);
    const assets = await this.listMedia(topicId);
    return projectMediaView(revision.id, assets ?? [], chosen);
  }

  /** Everything one motion admission reads of the topic and its Video revision. */
  private motionAdmission(record: MemoryTopic, revision: StoredRevision): MotionAdmission {
    const snapshot = record.snapshots.find((row) => row.id === revision.snapshotId);
    const liveLosses = new Map(
      record.claims.map((claim) => [claim.id.toLowerCase(), claim.verificationLosses]),
    );
    return {
      topicId: record.topic.id,
      revisionId: revision.id,
      headRevisionId: this.head(record, "Video")?.id ?? null,
      archived: record.archived,
      board: decodeNarrationBoard(revision.text),
      needsReview: snapshot === undefined || evidenceNeedsReview(snapshot.evidence, liveLosses),
      savedSlots: savedSlotsFrom(record.slots.get(revision.id) ?? new Map<string, string>()),
      assetMimes: this.assetMimes(record),
    };
  }

  /**
   * Admits one private preview job for a saved Video revision. Read, check and
   * publish without yielding: the replay mapping, the saved inputs, the active
   * equivalent job and the insert are one critical section, so a competing
   * queue or an assignment write runs entirely before or entirely after this.
   */
  async queuePreview(
    topicId: string,
    revisionId: string,
    request: QueuePreview,
  ): Promise<QueuePreviewResult> {
    const record = this.find(topicId);
    const revision = record && this.videoRevision(record, revisionId);
    if (!record || !revision) return null;
    const now = this.clock();
    const requestId = request.requestId.toLowerCase();
    const submittedKey = previewKey(
      record.topic.id,
      revision.id,
      PREVIEW_RENDERER_VERSION,
      request.visuals,
      request.soundtrack,
    );
    // Replay is checked before any current selection: the identical body is
    // answered with its original job even after the assignment changed.
    const wanted = revision.id.toLowerCase();
    const mapping = record.previewRequests.find(
      (row) => row.requestId === requestId && row.revisionId.toLowerCase() === wanted,
    );
    if (mapping !== undefined) {
      if (mapping.payloadKey !== submittedKey) return { conflict: true };
      const mapped = record.previewJobs.find(
        (job) => job.id.toLowerCase() === mapping.jobId.toLowerCase(),
      );
      if (mapped === undefined) return { conflict: true };
      return projectPreviewJob(mapped, now);
    }
    const plan = planPreviewQueue(this.previewAdmission(record, revision), request);
    if (plan.conflict) return { conflict: true };
    const active = record.previewJobs.find(
      (job) =>
        job.key === plan.frozen.key && (job.state === "queued" || job.state === "running"),
    );
    const job: MemoryPreviewJob =
      active ?? {
        id: randomUUID(),
        topicId: record.topic.id,
        revisionId: revision.id,
        rendererVersion: plan.frozen.rendererVersion,
        board: plan.frozen.board,
        visuals: [...plan.frozen.visuals] as PreviewVisualIds,
        soundtrack: plan.frozen.soundtrack,
        state: "queued",
        error: null,
        lease: null,
        leaseExpiresAt: null,
        attempts: 0,
        key: plan.frozen.key,
        seq: (this.sequences.preview += 1),
      };
    if (active === undefined) record.previewJobs.push(job);
    // Every accepted request keeps its own mapping to the job it answered.
    record.previewRequests.push({
      topicId: record.topic.id,
      revisionId: revision.id,
      requestId,
      payloadKey: plan.frozen.key,
      jobId: job.id,
    });
    return projectPreviewJob(job, now);
  }

  async readPreview(topicId: string, revisionId: string): Promise<PreviewView | null> {
    const record = this.find(topicId);
    const revision = record && this.videoRevision(record, revisionId);
    if (!record || !revision) return null;
    // Nothing here yields, so the saved assignment, choices and jobs are one
    // state of the store.
    const savedSlots = savedSlotsFrom(record.slots.get(revision.id) ?? new Map<string, string>());
    return projectPreviewView({
      savedSlots,
      visualMimes: previewVisualMimes(savedSlots, this.assetMimes(record)),
      selections: this.revisionSelections(record, revision),
      jobs: record.previewJobs.filter(
        (job) => job.revisionId.toLowerCase() === revision.id.toLowerCase(),
      ),
      now: this.clock(),
    });
  }

  async seedFinishedPreview(
    jobId: string,
    error: PreviewErrorCode | null,
    artifacts?: PreviewArtifactSeed,
  ): Promise<PreviewJob | null> {
    const job = this.findPreviewJob(jobId);
    // Only an active attempt may end, so a second call changes nothing.
    if (job === undefined || (job.state !== "queued" && job.state !== "running")) return null;
    job.state = error === null ? "ready" : "failed";
    job.error = error;
    job.lease = null;
    job.leaseExpiresAt = null;
    if (error === null && artifacts !== undefined) {
      const stored: MemoryPreviewArtifacts = {};
      if (artifacts.video !== undefined && artifacts.video !== null) {
        stored.video = Buffer.from(artifacts.video);
      }
      if (artifacts.captions !== undefined && artifacts.captions !== null) {
        stored.captions = Buffer.from(artifacts.captions);
      }
      this.previewArtifacts.set(job.id.toLowerCase(), stored);
    }
    return projectPreviewJob(job, this.clock());
  }

  /** One stored preview job of any topic by its id, matching canonically. */
  private findPreviewJob(jobId: string): MemoryPreviewJob | undefined {
    return this.previewJobOwner(jobId)?.job;
  }

  /** One stored preview job and the topic record that holds it. */
  private previewJobOwner(
    jobId: string,
  ): { record: MemoryTopic; job: MemoryPreviewJob } | undefined {
    const wanted = jobId.toLowerCase();
    for (const record of this.topics) {
      const job = record.previewJobs.find((row) => row.id.toLowerCase() === wanted);
      if (job !== undefined) return { record, job };
    }
    return undefined;
  }

  /**
   * Claims the oldest claimable job. Nothing here yields, so the candidate,
   * its check and the new lease are one critical section: no two claims can
   * receive one job, and a reclaim replaces the expired lease it found.
   */
  async claimPreview(): Promise<PreviewClaim | null> {
    // Sample the server clock here, at the serialized transition.
    const now = this.clock();
    // Insertion order decides: the oldest claimable job is looked at first.
    const eligible = this.topics
      .flatMap((owner) => owner.previewJobs.map((job) => ({ owner, job })))
      .filter(({ job }) => previewClaimEligible(job, now))
      .sort((left, right) => left.job.seq - right.job.seq);
    const next = eligible.findIndex(({ job }) => !previewAttemptsSpent(job));
    const awarded = next === -1 ? undefined : eligible[next];
    // The manifest is resolved before anything changes: a damaged row throws
    // here and leaves every job exactly as it was.
    const inputs = awarded && this.previewInputs(awarded.owner, awarded.job);
    // Only the abandoned jobs this claim had to pass are failed by it.
    for (const { job } of next === -1 ? eligible : eligible.slice(0, next)) {
      Object.assign(job, ABANDONED_PREVIEW);
    }
    if (awarded === undefined || inputs === undefined) return null;
    const oldest = awarded.job;
    const lease = randomUUID();
    oldest.state = "running";
    oldest.error = null;
    oldest.lease = lease;
    oldest.leaseExpiresAt = new Date(now.getTime() + PREVIEW_LEASE_MS);
    oldest.attempts += 1;
    return projectPreviewClaim(oldest, lease, inputs);
  }

  /** The ordered input manifest of one frozen job, resolved from stored rows. */
  private previewInputs(record: MemoryTopic, job: MemoryPreviewJob): PreviewInputDescriptor[] {
    return previewInputManifest(previewInputRefs(job), (ref) =>
      this.previewInputSource(record, ref),
    );
  }

  /** The stored MIME type and exact byte length of one frozen reference. */
  private previewInputSource(record: MemoryTopic, ref: PreviewInputRef): PreviewInputSource | null {
    const wanted = ref.id.toLowerCase();
    if (ref.source === "media") {
      const asset = record.media.find(({ meta }) => meta.id.toLowerCase() === wanted);
      return asset === undefined ? null : { mime: asset.meta.mime, bytes: asset.bytes.length };
    }
    // Only a finished recording holds bytes, so a take that is not ready
    // resolves to nothing.
    const take = record.narrationTakes.find(
      (row) => row.id.toLowerCase() === wanted && row.state === "ready",
    );
    if (take === undefined || take.audio === null) return null;
    return { mime: "audio/flac", bytes: take.audio.length };
  }

  /** The stored bytes behind one frozen reference, or null for none. */
  private previewInputBytes(record: MemoryTopic, ref: PreviewInputRef): Buffer | null {
    const wanted = ref.id.toLowerCase();
    if (ref.source === "media") {
      return record.media.find(({ meta }) => meta.id.toLowerCase() === wanted)?.bytes ?? null;
    }
    // Only a finished recording holds bytes, so a take that is not ready
    // resolves to nothing.
    const take = record.narrationTakes.find(
      (row) => row.id.toLowerCase() === wanted && row.state === "ready",
    );
    return take?.audio ?? null;
  }

  async readPreviewInput(
    jobId: string,
    lease: string,
    index: number,
  ): Promise<ReadPreviewInputResult> {
    const owner = this.previewJobOwner(jobId);
    if (owner === undefined) return null;
    // Nothing here yields, so the lease check and the bytes it unlocks are one
    // state of the store.
    if (!previewLeaseLive(owner.job, lease, this.clock())) return { conflict: true };
    if (!Number.isInteger(index) || index < 0) return null;
    const ref = previewInputRefs(owner.job)[index];
    if (ref === undefined) return null;
    const bytes = this.previewInputBytes(owner.record, ref);
    // A detached copy: the caller's bytes and the stored row share no memory.
    return bytes === null ? null : Buffer.from(bytes);
  }

  async renewPreview(jobId: string, lease: string): Promise<boolean> {
    const owner = this.previewJobOwner(jobId);
    if (owner === undefined) return false;
    const now = this.clock();
    // Only the attempt's own live lease extends, and the lease value the
    // worker holds stays the same.
    if (!previewLeaseLive(owner.job, lease, now)) return false;
    owner.job.leaseExpiresAt = new Date(now.getTime() + PREVIEW_LEASE_MS);
    return true;
  }

  async finishPreview(jobId: string, finish: PreviewFinish): Promise<FinishPreviewResult> {
    // The payload is checked before anything is located: a pair no preview may
    // store is refused whatever the job is doing, and no attempt is touched.
    const payload = previewFinishPayload(finish);
    if (payload.kind === "invalid") return { invalid: true };
    if (payload.kind === "tooLarge") return { tooLarge: true };
    const owner = this.previewJobOwner(jobId);
    if (owner === undefined) return null;
    // Check and publish without yielding: the state, the artifacts and the
    // released lease change together, so only one terminal transition is ever
    // stored and both artifacts become visible at once.
    const now = this.clock();
    const plan = planPreviewFinish(owner.job, finish.lease, payload, now);
    if ("conflict" in plan) return plan;
    owner.job.state = plan.state;
    owner.job.error = plan.state === "failed" ? plan.error : null;
    owner.job.lease = null;
    owner.job.leaseExpiresAt = null;
    if (plan.state === "ready") {
      // The artifacts are kept apart from the status row, as the table is.
      this.previewArtifacts.set(owner.job.id.toLowerCase(), {
        video: plan.mp4,
        captions: plan.vtt,
      });
    }
    return projectPreviewJob(owner.job, now);
  }

  async readPreviewMedia(
    topicId: string,
    revisionId: string,
    jobId: string,
    kind: PreviewArtifactKind,
  ): Promise<Buffer | null> {
    const owner = this.previewJobOwner(jobId);
    if (owner === undefined) return null;
    // Only the job of this topic and revision, and only once it is ready: a
    // queued, running or failed attempt holds no artifact at all.
    if (owner.record.topic.id.toLowerCase() !== topicId.toLowerCase()) return null;
    if (owner.job.revisionId.toLowerCase() !== revisionId.toLowerCase()) return null;
    if (owner.job.state !== "ready") return null;
    const stored = this.previewArtifacts.get(owner.job.id.toLowerCase());
    const bytes = stored?.[kind];
    // A detached copy: the caller's bytes and the stored row share no memory.
    return bytes === undefined ? null : Buffer.from(bytes);
  }

  /** The stored job of one owned revision and topic by id, or undefined. */
  private cutJob(
    record: MemoryTopic,
    revision: StoredRevision,
    jobId: string,
  ): MemoryPreviewJob | undefined {
    const wanted = jobId.toLowerCase();
    return record.previewJobs.find(
      (job) =>
        job.id.toLowerCase() === wanted &&
        job.revisionId.toLowerCase() === revision.id.toLowerCase(),
    );
  }

  /** Everything one cut review projects, read without yielding. */
  private cutReviewScope(
    record: MemoryTopic,
    revision: StoredRevision,
    job: MemoryPreviewJob,
  ): CutReviewScope {
    const snapshot = record.snapshots.find((row) => row.id === revision.snapshotId);
    const liveLosses = new Map(
      record.claims.map((claim) => [claim.id.toLowerCase(), claim.verificationLosses]),
    );
    const scriptDecision = record.decisions.find(
      (row) => row.revisionId.toLowerCase() === revision.id.toLowerCase(),
    );
    const revisionJobs = record.previewJobs
      .filter((row) => row.revisionId.toLowerCase() === revision.id.toLowerCase())
      .sort((left, right) => left.seq - right.seq);
    const lastReady = [...revisionJobs].reverse().find((row) => row.state === "ready");
    const savedSlots = savedSlotsFrom(
      record.slots.get(revision.id) ?? new Map<string, string>(),
    );
    const storedArtifacts = this.previewArtifacts.get(job.id.toLowerCase());
    const storedDecision = record.previewDecisions.get(job.id.toLowerCase());
    return {
      topicId: record.topic.id,
      revisionId: revision.id,
      job,
      headRevisionId: this.head(record, "Video")?.id ?? null,
      archived: record.archived,
      needsReview:
        snapshot === undefined || evidenceNeedsReview(snapshot.evidence, liveLosses),
      scriptStatus: scriptDecision?.status ?? null,
      savedSlots,
      selectedTakes: previewSelected(this.revisionSelections(record, revision)),
      lastReadyJobId: lastReady?.id ?? null,
      decision: storedDecision === undefined ? null : storedDecision,
      artifacts: {
        video: storedArtifacts?.video !== undefined && storedArtifacts.video.length > 0,
        captions: storedArtifacts?.captions ?? null,
      },
    };
  }

  /**
   * Reads one ready cut's review. Nothing here yields, so locating the
   * revision and job, deriving the blockers and reading the stored decision
   * describe one state of the store.
   */
  async readCutReview(
    topicId: string,
    revisionId: string,
    jobId: string,
  ): Promise<ReadCutReviewResult> {
    const record = this.find(topicId);
    const revision = record && this.videoRevision(record, revisionId);
    if (!record || !revision) return null;
    const job = this.cutJob(record, revision, jobId);
    if (job === undefined) return null;
    if (job.state !== "ready") return { conflict: true };
    return planCutReview(this.cutReviewScope(record, revision, job));
  }

  /**
   * Records one cut decision. Read, check and publish without yielding: the
   * blockers, the stored decision and the insert are one critical section, so
   * two concurrent decisions of one job leave exactly one stored.
   */
  async decideCut(
    topicId: string,
    revisionId: string,
    jobId: string,
    decision: CutDecision,
  ): Promise<DecideCutResult> {
    const record = this.find(topicId);
    const revision = record && this.videoRevision(record, revisionId);
    if (!record || !revision) return null;
    const job = this.cutJob(record, revision, jobId);
    if (job === undefined) return null;
    if (job.state !== "ready") return { conflict: true };
    const scope = this.cutReviewScope(record, revision, job);
    if (firstCutBlocker(scope) !== null) return { conflict: true };
    if (scope.decision !== null) return { conflict: true };
    const captionsEndMs = cutCaptionsEndMs(scope.artifacts);
    if (captionsEndMs === null) return { conflict: true };
    const plan = planCutDecision(decision, captionsEndMs);
    if (!plan.ok) return { invalidPosition: true };
    record.previewDecisions.set(job.id.toLowerCase(), plan.decision);
    return planCutReview({ ...scope, decision: plan.decision });
  }

  /**
   * Exports one artifact of an approved ready cut. The whole operation is
   * synchronous, so the eligibility this export is admitted on and the bytes
   * it copies describe one state of the store: nothing can publish a newer
   * ready cut, archive the topic or change an input in between.
   */
  async exportCut(
    topicId: string,
    revisionId: string,
    jobId: string,
    kind: PreviewArtifactKind,
  ): Promise<ExportCutResult> {
    const record = this.find(topicId);
    const revision = record && this.videoRevision(record, revisionId);
    if (!record || !revision) return null;
    const job = this.cutJob(record, revision, jobId);
    if (job === undefined) return null;
    if (job.state !== "ready") return { conflict: true };
    // The same blockers and decision a review projects: an undecided cut, a
    // feedback cut or any blocker exports nothing at all.
    if (!planCutReview(this.cutReviewScope(record, revision, job)).canExport) {
      return { conflict: true };
    }
    const bytes = this.previewArtifacts.get(job.id.toLowerCase())?.[kind];
    // A cut whose stored pair is damaged serves no file, whatever it decided.
    if (bytes === undefined || bytes.length === 0) return { conflict: true };
    // A detached copy: the caller's bytes and the stored row share no memory.
    return Buffer.from(bytes);
  }

  /** Everything one preview admission reads of the topic and its Video revision. */
  private previewAdmission(record: MemoryTopic, revision: StoredRevision): PreviewAdmission {
    const savedSlots = savedSlotsFrom(record.slots.get(revision.id) ?? new Map<string, string>());
    return {
      topicId: record.topic.id,
      revisionId: revision.id,
      headRevisionId: this.head(record, "Video")?.id ?? null,
      archived: record.archived,
      board: decodeNarrationBoard(revision.text),
      savedSlots,
      visualMimes: previewVisualMimes(savedSlots, this.assetMimes(record)),
      selections: previewSelectionsFrom(
        this.revisionSelections(record, revision).map((row) => ({
          beat: row.beat,
          takeId: row.takeId,
          ready:
            record.narrationTakes.find(
              (take) => take.id.toLowerCase() === row.takeId.toLowerCase(),
            )?.state === "ready",
        })),
      ),
    };
  }

  /** The MIME type of each imported asset, keyed by its canonical id. */
  private assetMimes(record: MemoryTopic): Map<string, string> {
    return new Map(record.media.map(({ meta }) => [meta.id.toLowerCase(), meta.mime]));
  }

  /** One revision's saved narration choices, at most one per beat. */
  private revisionSelections(
    record: MemoryTopic,
    revision: StoredRevision,
  ): StoredNarrationSelection[] {
    const wanted = revision.id.toLowerCase();
    return record.narrationSelections.filter(
      (row) => row.revisionId.toLowerCase() === wanted,
    );
  }

  /**
   * The topic's state as one revision view reads it: the frozen briefs with
   * their live counters plus the whole append-only history. Both the shared
   * projection and the shared append plan select the requested kind out of it,
   * so Post and Video never mix.
   */
  private revisionProjection(record: MemoryTopic, kind: OutputKind): RevisionProjection {
    const brief = this.briefProjection(record);
    return {
      topicId: record.topic.id,
      format: record.topic.format,
      kind,
      snapshots: brief.snapshots,
      revisions: record.revisions,
      decisions: record.decisions,
      liveLosses: brief.liveLosses,
    };
  }

  async freezeBrief(topicId: string, input: FreezeBriefInput): Promise<FreezeBriefResult> {
    const record = this.byId.get(topicId);
    if (!record) return null;
    // Do not yield between read/check/write: status transitions and competing
    // freezes can only run before or after this entire operation.
    const projection = this.briefProjection(record);
    const view = projectBriefView(projection);
    if (input.previewToken !== view.previewToken || projection.verified.length === 0) {
      return { conflict: true };
    }
    const snapshot: StoredSnapshot = {
      id: randomUUID(),
      topicId: record.topic.id,
      version: projection.snapshots.reduce((max, row) => Math.max(max, row.version), 0) + 1,
      direction: input.direction.trim(),
      evidence: projection.verified.map(evidence => ({ ...evidence })),
    };
    // Project before publishing the append; callers only receive detached data.
    const result = projectBriefView({ ...projection, snapshots: [...projection.snapshots, snapshot] });
    record.snapshots.push(snapshot);
    return result;
  }

  private briefProjection(record: MemoryTopic): BriefProjection {
    const sources = new Map(record.sources.map((source) => [source.id, source]));
    const verified: StoredEvidence[] = [];
    let openCount = 0;
    let disputedCount = 0;
    for (const claim of record.claims) {
      if (claim.status === "verified") {
        const source = sources.get(claim.sourceId);
        if (source === undefined) {
          throw new Error(`Claim ${claim.id} references missing source ${claim.sourceId}`);
        }
        verified.push({
          claimId: claim.id,
          text: claim.text,
          sourceId: claim.sourceId,
          kind: source.kind,
          value: source.value,
          verificationLosses: claim.verificationLosses,
        });
      } else if (claim.status === "open") {
        openCount += 1;
      } else if (claim.status === "disputed") {
        disputedCount += 1;
      }
    }
    return {
      topicId: record.topic.id,
      verified,
      openCount,
      disputedCount,
      snapshots: record.snapshots,
      liveLosses: new Map(record.claims.map((claim) => [claim.id.toLowerCase(), claim.verificationLosses])),
    };
  }

  exportBackup(): AsyncIterable<BackupRecord> {
    return exportMemoryBackup(this.backupState());
  }

  async restoreBackup(records: AsyncIterable<BackupRecord>): Promise<RestoreResult> {
    const result = await restoreMemoryBackup(records, this.backupState());
    // Restored work is no news, so notices start off.
    if (!("conflict" in result)) await this.changeNotices(() => null);
    return result;
  }

  /**
   * The store's state as the backup reads and a restore replaces it. The
   * transient studio maps are handed over too, so a successful restore
   * discards them with the editorial state they belonged to.
   */
  private backupState(): MemoryBackupState {
    return {
      brands: this.brandRows,
      topics: this.topics,
      byId: this.byId,
      previewArtifacts: this.previewArtifacts,
      motionCandidates: this.motionCandidates,
      sequences: this.sequences,
      studioRuns: this.studioRuns,
      studioRequests: this.studioRequests,
      studioBodies: this.studioBodies,
      studioJobs: this.studioJobs,
    };
  }
}

/** Optional collaborators one application's storage is built with. */
export interface TopicStorageOptions {
  /** The server clock every render transition samples; defaults to the system clock. */
  now?: TopicClock;
  /**
   * Test-only seam around a cut's eligibility query: production never sets it.
   * An overlapping-transaction case pauses here while a second session commits
   * a later finish.
   */
  afterCutEligibilityQuery?: () => Promise<void> | void;
}

@Module({})
export class TopicStorageModule {
  static register(config: TopicsConfig, options: TopicStorageOptions = {}): DynamicModule {
    const storage = selectTopicStorage(config);
    const base = { module: TopicStorageModule, exports: [TOPIC_STORE] };
    const clock = { provide: TOPIC_CLOCK, useValue: options.now ?? (() => new Date()) };
    if (storage.mode === "memory") {
      return {
        ...base,
        providers: [clock, { provide: TOPIC_STORE, useClass: MemoryTopicStore }],
      };
    }
    return {
      ...base,
      imports: [
        PrismaModule.forRootAsync({
          useFactory: () => prismaOptions(storage.url),
        }),
      ],
      providers: [
        clock,
        PrismaTopicRepository,
        // Raw statements cannot rely on a configured schema search path.
        { provide: TOPIC_SCHEMA, useValue: topicSchemaFromUrl(storage.url) },
        // Only set by an overlapping-transaction database case.
        ...(options.afterCutEligibilityQuery === undefined
          ? []
          : [
              {
                provide: CUT_ELIGIBILITY_QUERY_HOOK,
                useValue: options.afterCutEligibilityQuery,
              },
            ]),
        { provide: TOPIC_STORE, useExisting: PrismaTopicRepository },
      ],
    };
  }
}
