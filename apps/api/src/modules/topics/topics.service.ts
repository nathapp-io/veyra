import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException, PayloadTooLargeException } from "@nestjs/common";
import { EventEmitter2 } from "@nestjs/event-emitter";
import { randomUUID } from "node:crypto";
import { UnknownBrandError, type BrandConflict } from "../brands/brand-profile";
import type { Brand, BrandInput, BrandUpdate, MediaAsset, MediaImport, MediaSelection, MediaView, BriefView, ClaimInput, ClaimUpdate, CutDecision, CutReview, DecisionInput, FinishTake, FreezeBriefInput, MotionChoice, MotionClaim, MotionFinish, MotionJob, MotionView, NarrationTake, NarrationView, OutputKind, PreviewClaim, PreviewFinish, PreviewJob, PreviewView, QueueMotion, QueuePreview, QueueTake, RenderJob, RenderReport, RenderSlots, RevisionView, SaveRevisionInput, SelectTake, SourceInput, TakeClaim, Topic, TopicInput } from "@veyra/contracts";
import {
  TOPIC_STORE,
  type PreviewArtifactKind,
  type MotionBytesKind,
  type TopicChange,
  type TopicStore,
  type MediaConflict,
  TopicStorageUnavailableError,
} from "./topic-store";

function isFreezeConflict(value: BriefView | { readonly conflict: true }): value is { readonly conflict: true } {
  return "conflict" in value && value.conflict === true;
}

function isRevisionConflict(value: RevisionView | { readonly conflict: true }): value is { readonly conflict: true } {
  return "conflict" in value && value.conflict === true;
}

@Injectable()
export class TopicsService {
  constructor(
    @Inject(TOPIC_STORE) private readonly store: TopicStore,
    private readonly events: EventEmitter2,
  ) {}

  /** Newest topic first, read from the store selected at startup. */
  progress() {
    return this.callStore(() => this.store.progress());
  }

  listBrands(): Promise<Brand[]> {
    return this.callStore(() => this.store.listBrands());
  }

  createBrand(input: BrandInput): Promise<Brand> {
    return this.settled(() => this.store.createBrand(input));
  }

  saveBrand(id: string, update: BrandUpdate): Promise<Brand> {
    return this.settled(() => this.store.saveBrand(id, update));
  }

  async deleteBrand(id: string): Promise<void> {
    if (!await this.callStore(() => this.store.deleteBrand(id))) throw new NotFoundException();
  }

  private async settled(call: () => Promise<Brand | BrandConflict | null>): Promise<Brand> {
    const result = await this.existing(call);
    if ("conflict" in result) throw new ConflictException();
    return result;
  }

  list(archived?: boolean): Promise<Topic[]> {
    return this.callStore(() => archived === undefined ? this.store.list() : this.store.list(archived));
  }

  private async existing<T>(call: () => Promise<T | null>): Promise<T> {
    const result = await this.callStore(call);
    if (result === null) throw new NotFoundException();
    return result;
  }

  research(id: string) {
    return this.existing(() => this.store.research(id));
  }

  readBrief(id: string): Promise<BriefView> {
    return this.existing(() => this.store.readBrief(id));
  }

  async readRevisions(id: string, kind: OutputKind): Promise<RevisionView> {
    const result = await this.callStore(() => this.store.readRevisions(id, kind));
    if (result === null) throw new NotFoundException();
    if (isRevisionConflict(result)) throw new ConflictException();
    return result;
  }

  async saveRevision(id: string, kind: OutputKind, input: SaveRevisionInput): Promise<RevisionView> {
    const result = await this.callStore(() => this.store.saveRevision(id, kind, input));
    if (result === null) throw new NotFoundException();
    if (isRevisionConflict(result)) throw new ConflictException();
    return result;
  }

  /**
   * Records one review decision on the exact current head of a kind. A missing
   * topic is a 404, an invalid transition a 409 and a failed storage call the
   * sanitized 503 of the shared filter.
   */
  async recordDecision(id: string, kind: OutputKind, input: DecisionInput): Promise<RevisionView> {
    const result = await this.callStore(() => this.store.recordDecision(id, kind, input));
    if (result === null) throw new NotFoundException();
    if (isRevisionConflict(result)) throw new ConflictException();
    return result;
  }

  importMedia(id: string, input: MediaImport): Promise<MediaAsset> {
    return this.existing(() => this.store.importMedia(id, input));
  }

  async motionStill(id: string, revisionId: string, assetId: string) {
    const view = await this.readMedia(id, revisionId);
    const asset = view.assets.find(a => a.id === assetId);
    if (!asset || (asset.mime !== "image/png" && asset.mime !== "image/jpeg") ||
        !Object.entries(view.slots).some(([beat, value]) => beat !== "Audio" && value === assetId))
      throw new NotFoundException();
    return this.existing(() => this.store.readMediaBytes(id, assetId));
  }

  readMedia(id: string, revisionId: string): Promise<MediaView> {
    return this.existing(() => this.store.readMedia(id, revisionId));
  }

  async queueRender(id: string, revisionId: string, slots: RenderSlots): Promise<RenderJob> {
    const result = await this.callStore(() => this.store.queueRender(id, revisionId, slots));
    if (result === null) throw new NotFoundException();
    if ("conflict" in result) throw new ConflictException();
    return result;
  }

  async readRender(id: string, revisionId: string): Promise<RenderJob | null> {
    const result = await this.callStore(() => this.store.readRender(id, revisionId));
    if (result === null) throw new NotFoundException();
    return result.job;
  }

  async claimRender() {
    return this.callStore(() => this.store.claimRender());
  }

  async reportRender(jobId: string, lease: string, progress: RenderReport["progress"]): Promise<RenderJob> {
    const result = await this.callStore(() => this.store.reportRender(jobId, lease, progress));
    if (result === null) throw new NotFoundException();
    if ("conflict" in result) throw new ConflictException();
    return result;
  }

  /**
   * One saved Video revision's confirmed preview inputs and latest job. A
   * missing or foreign revision is a 404; a historical revision still reads.
   */
  readPreview(topicId: string, revisionId: string): Promise<PreviewView> {
    return this.existing(() => this.store.readPreview(topicId, revisionId));
  }

  /** Admits one private preview snapshot of the current saved board. */
  async queuePreview(
    topicId: string,
    revisionId: string,
    request: QueuePreview,
  ): Promise<PreviewJob> {
    const result = await this.callStore(() => this.store.queuePreview(topicId, revisionId, request));
    if (result === null) throw new NotFoundException();
    if ("conflict" in result) throw new ConflictException();
    return result;
  }

  /** The oldest claimable preview job with its fresh lease, or null. */
  claimPreview(): Promise<PreviewClaim | null> {
    return this.callStore(() => this.store.claimPreview());
  }

  /**
   * The bytes of one indexed input of the claimed manifest. A missing job or
   * an index outside the manifest is a 404; a lease that is not the running
   * attempt's live one is a 409.
   */
  async readPreviewInput(jobId: string, lease: string, index: number): Promise<Buffer> {
    const result = await this.callStore(() => this.store.readPreviewInput(jobId, lease, index));
    if (result === null) throw new NotFoundException();
    if (Buffer.isBuffer(result)) return result;
    throw new ConflictException();
  }

  /** Extends a live lease to sixty seconds from now; a stale lease conflicts. */
  async renewPreview(jobId: string, lease: string): Promise<true> {
    const renewed = await this.callStore(() => this.store.renewPreview(jobId, lease));
    if (!renewed) throw new ConflictException();
    return true;
  }

  /**
   * Records one attempt's terminal outcome. A missing job is a 404, a pair no
   * preview may store a 400, a pair past a decoded limit a 413 and a lease
   * that is not the attempt's live one a 409.
   */
  async finishPreview(jobId: string, finish: PreviewFinish): Promise<PreviewJob> {
    const result = await this.callStore(() => this.store.finishPreview(jobId, finish));
    if (result === null) throw new NotFoundException();
    if ("invalid" in result) throw new BadRequestException();
    if ("tooLarge" in result) throw new PayloadTooLargeException();
    if ("conflict" in result) throw new ConflictException();
    return result;
  }

  /** The stored bytes of one artifact of a ready preview this revision owns. */
  readPreviewMedia(
    topicId: string,
    revisionId: string,
    jobId: string,
    kind: PreviewArtifactKind,
  ): Promise<Buffer> {
    return this.existing(() =>
      this.store.readPreviewMedia(topicId, revisionId, jobId, kind),
    );
  }

  /**
   * One ready cut's review: its stored decision, the first applicable blocker
   * and both capability flags. A missing or mismatched topic, revision or job
   * is a 404 and a job that has not finished is a 409; a blocked or historical
   * cut still reads its own projection.
   */
  async readCutReview(topicId: string, revisionId: string, jobId: string): Promise<CutReview> {
    const result = await this.callStore(() =>
      this.store.readCutReview(topicId, revisionId, jobId),
    );
    if (result === null) throw new NotFoundException();
    if ("conflict" in result) throw new ConflictException();
    return result;
  }

  /**
   * Records one approval or feedback exactly once for one ready cut. A missing
   * or mismatched resource is a 404, a position outside the caption timeline a
   * 400, and any blocker, nonready job or already decided cut a 409.
   */
  async decideCut(
    topicId: string,
    revisionId: string,
    jobId: string,
    decision: CutDecision,
  ): Promise<CutReview> {
    const result = await this.callStore(() =>
      this.store.decideCut(topicId, revisionId, jobId, decision),
    );
    if (result === null) throw new NotFoundException();
    if ("invalidPosition" in result) throw new BadRequestException();
    if ("conflict" in result) throw new ConflictException();
    return result;
  }

  /**
   * The exact stored bytes of one artifact of an approved ready cut that is
   * still eligible. A missing or mismatched resource is a 404; a cut that is
   * not approved, no longer eligible, not ready or stores no such artifact is
   * a 409.
   */
  async exportCut(
    topicId: string,
    revisionId: string,
    jobId: string,
    kind: PreviewArtifactKind,
  ): Promise<Buffer> {
    const result = await this.callStore(() =>
      this.store.exportCut(topicId, revisionId, jobId, kind),
    );
    if (result === null) throw new NotFoundException();
    if (!Buffer.isBuffer(result)) throw new ConflictException();
    return result;
  }

  /**
   * One saved Video revision's private audition view. A missing or foreign
   * revision is a 404; a historical board still reads its own saved view.
   */
  readNarration(topicId: string, revisionId: string): Promise<NarrationView> {
    return this.existing(() => this.store.readNarration(topicId, revisionId));
  }

  /** Admits one audition of the current saved board, or conflicts on refusal. */
  async queueTake(topicId: string, revisionId: string, request: QueueTake): Promise<NarrationView> {
    const result = await this.callStore(() => this.store.queueTake(topicId, revisionId, request));
    if (result === null) throw new NotFoundException();
    if ("conflict" in result) throw new ConflictException();
    return result;
  }

  /** Chooses one ready take of the current saved board, or conflicts on refusal. */
  async selectTake(
    topicId: string,
    revisionId: string,
    request: SelectTake,
  ): Promise<NarrationView> {
    const result = await this.callStore(() => this.store.selectTake(topicId, revisionId, request));
    if (result === null) throw new NotFoundException();
    if ("conflict" in result) throw new ConflictException();
    return result;
  }

  /** The oldest queued take with its fresh lease, or null when nothing waits. */
  claimTake(): Promise<TakeClaim | null> {
    return this.callStore(() => this.store.claimTake());
  }

  /**
   * Records one attempt's terminal outcome. A recording no take may store is
   * a 400, a lease that is not the attempt's live one a 409 and a take that is
   * not stored a 404, so nothing partial was ever playable.
   */
  async finishTake(takeId: string, finish: FinishTake): Promise<NarrationTake> {
    const result = await this.callStore(() => this.store.finishTake(takeId, finish));
    if (result === null) throw new NotFoundException();
    if ("invalid" in result) throw new BadRequestException();
    if ("conflict" in result) throw new ConflictException();
    return result;
  }

  /** The recorded bytes of one ready take this revision's view shows. */
  readTakeAudio(topicId: string, revisionId: string, takeId: string): Promise<Buffer> {
    return this.existing(() => this.store.readTakeAudio(topicId, revisionId, takeId));
  }

  /**
   * One saved Video revision's private motion attempts, oldest first. A
   * missing, foreign or Post revision is a 404; a historical revision still
   * reads its own saved attempts.
   */
  readMotion(topicId: string, revisionId: string): Promise<MotionView> {
    return this.existing(() => this.store.readMotion(topicId, revisionId));
  }

  /** Admits one deliberate motion attempt of the current saved board. */
  async queueMotion(
    topicId: string,
    revisionId: string,
    request: QueueMotion,
  ): Promise<MotionJob> {
    const result = await this.callStore(() => this.store.queueMotion(topicId, revisionId, request));
    if (result === null) throw new NotFoundException();
    if ("conflict" in result) throw new ConflictException();
    return result;
  }

  /** The oldest queued motion job with its fresh lease, or null when idle. */
  claimMotion(): Promise<MotionClaim | null> {
    return this.callStore(() => this.store.claimMotion());
  }

  /**
   * Records one attempt's terminal outcome. A clip no job may store is a 400,
   * one past the decoded limit a 413, a lease that is not the attempt's live
   * one a 409 and a job that is not stored a 404.
   */
  async finishMotion(jobId: string, finish: MotionFinish): Promise<MotionJob> {
    const result = await this.callStore(() => this.store.finishMotion(jobId, finish));
    if (result === null) throw new NotFoundException();
    if ("invalid" in result) throw new BadRequestException();
    if ("tooLarge" in result) throw new PayloadTooLargeException();
    if ("conflict" in result) throw new ConflictException();
    return result;
  }

  /** The stored bytes of one private still or clip of a motion job. */
  readMotionBytes(
    topicId: string,
    revisionId: string,
    jobId: string,
    kind: MotionBytesKind,
  ): Promise<Buffer> {
    return this.existing(() =>
      this.store.readMotionBytes(topicId, revisionId, jobId, kind),
    );
  }

  /**
   * Moves one saved visual slot to the clip of a ready motion job or back to
   * the still it animated. A missing or mismatched resource is a 404 and a
   * stale or ineligible choice a 409.
   */
  async chooseMotion(
    topicId: string,
    revisionId: string,
    jobId: string,
    choice: MotionChoice,
  ): Promise<MediaView> {
    const result = await this.callStore(() =>
      this.store.chooseMotion(topicId, revisionId, jobId, choice),
    );
    if (result === null) throw new NotFoundException();
    if ("conflict" in result) throw new ConflictException();
    return result;
  }

  async setMedia(id: string, revisionId: string, input: MediaSelection): Promise<MediaView> {
    const result = await this.callStore(() => this.store.setMedia(id, revisionId, input));
    if (result === null) throw new NotFoundException();
    if ("conflict" in result && (result as MediaConflict).conflict === true) throw new ConflictException();
    return result as MediaView;
  }

  async freezeBrief(id: string, input: FreezeBriefInput): Promise<BriefView> {
    const result = await this.callStore(() => this.store.freezeBrief(id, input));
    if (result === null) throw new NotFoundException();
    if (isFreezeConflict(result)) throw new ConflictException();
    return result;
  }

  addSource(id: string, input: SourceInput) {
    return this.existing(() => this.store.addSource(id, { ...input, id: randomUUID() }));
  }

  addClaim(id: string, input: ClaimInput) {
    return this.existing(() => this.store.addClaim(id, { ...input, id: randomUUID(), status: "open" }));
  }

  setClaimStatus(id: string, claimId: string, status: ClaimUpdate["status"]) {
    return this.existing(() => this.store.setClaimStatus(id, claimId, status));
  }

  async patchTopic(id: string, change: TopicChange): Promise<Topic> {
    const saved = await this.callStore(() => this.store.patchTopic(id, change));
    if (saved === null) {
      throw new NotFoundException();
    }
    return saved;
  }

  async create(input: TopicInput): Promise<Topic> {
    const topic: Topic = {
      id: randomUUID(),
      title: input.title.trim(),
      format: input.format,
      ...(input.format === "Post" ? {} : { style: input.style }),
      ...(input.brandId == null ? {} : { brandId: input.brandId.toLowerCase() }),
    };
    const store = this.store;
    const titleError = store.titleValidationError?.(topic.title);
    if (titleError) {
      throw new BadRequestException(titleError);
    }
    const saved = await this.callStore(() => store.insert(topic));
    // A confirmed insert precedes delivery. A listener that throws is not a
    // storage failure, so it is raised as it is.
    this.events.emit("topic.created", { id: saved.id });
    return saved;
  }

  /**
   * Translates a failed storage call into the public unavailability error. The
   * driver error is discarded so credentials never reach a response.
   */
  private async callStore<T>(call: () => Promise<T>): Promise<T> {
    try {
      return await call();
    } catch (error) {
      // Not a storage failure: the brand is gone or never existed.
      if (error instanceof UnknownBrandError) throw new ConflictException();
      throw new TopicStorageUnavailableError();
    }
  }
}
