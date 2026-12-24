import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import { EventEmitter2 } from "@nestjs/event-emitter";
import { randomUUID } from "node:crypto";
import type { MediaAsset, MediaImport, MediaSelection, MediaView, BriefView, ClaimInput, ClaimUpdate, DecisionInput, FinishTake, FreezeBriefInput, NarrationTake, NarrationView, OutputKind, QueueTake, RenderJob, RenderReport, RenderSlots, RevisionView, SaveRevisionInput, SelectTake, SourceInput, TakeClaim, Topic, TopicInput } from "@veyra/contracts";
import {
  TOPIC_STORE,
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

  async patchTopic(id: string, change: { title: string } | { archived: boolean }): Promise<Topic> {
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
    } catch {
      throw new TopicStorageUnavailableError();
    }
  }
}
