import type {
  BriefView,
  Claim,
  CutDecision,
  CutReview,
  DecisionInput,
  FinishTake,
  FreezeBriefInput,
  MediaAsset,
  MediaImport,
  MediaSelection,
  MediaView,
  MotionChoice,
  MotionClaim,
  MotionFinish,
  MotionJob,
  MotionView,
  NarrationBeat,
  NarrationTake,
  NarrationView,
  NarrationVoice,
  OutputKind,
  PreviewClaim,
  PreviewErrorCode,
  PreviewFinish,
  PreviewJob,
  PreviewView,
  QueueMotion,
  QueuePreview,
  QueueTake,
  RenderClaim,
  RenderJob,
  RenderReport,
  RenderSlots,
  Research,
  ResearchSource,
  RevisionView,
  SaveRevisionInput,
  SelectTake,
  TakeClaim,
  Topic,
} from "@veyra/contracts";
import { TOPIC_DATABASE_UNAVAILABLE_MESSAGE } from "../../config/topics";
import type { AutomationStore } from "../automation/standing";
import type { NoticeStore } from "../notices/notice-rules";
import type { BrandStore } from "../brands/brand-profile";
import type { StudioStore } from "./studio-store";

export const TOPIC_STORE = Symbol("TOPIC_STORE");

/**
 * The server clock a store samples at each serialized render transition. The
 * default is the system clock; tests inject a controllable one.
 */
export type TopicClock = () => Date;

/** Injection token of the server clock; defaults to the system clock. */
export const TOPIC_CLOCK = Symbol("TOPIC_CLOCK");

/**
 * Raised when a topic id is already stored; the accepted record is kept. Both
 * stores signal a duplicate the same way, as PostgreSQL rejects the id.
 */
export class TopicConflictError extends Error {
  constructor(readonly topicId: string) {
    super(`Topic ${topicId} already exists`);
    this.name = "TopicConflictError";
  }
}

/** A domain conflict, not a rejected storage operation (HTTP mapping is external). */
export interface BriefFreezeConflict {
  readonly conflict: true;
}

export type FreezeBriefResult = BriefView | BriefFreezeConflict | null;

/** A domain conflict on a revision read or save (HTTP mapping is external). */
export interface RevisionConflict {
  readonly conflict: true;
}

/** A revision view, a domain conflict, or null for a missing topic. */
export type ReadRevisionsResult = RevisionView | RevisionConflict | null;

/** The result of appending one revision: the full view, a conflict or null. */
export type SaveRevisionResult = RevisionView | RevisionConflict | null;

/** A domain conflict on a media selection (HTTP mapping is external). */
export interface MediaConflict {
  readonly conflict: true;
}

export const MEDIA_SLOTS = ["Hook", "Setup", "Change", "Result", "Takeaway", "Audio"] as const;

/** Whether a slot accepts an asset of this MIME type. */
export function slotAcceptsMime(slot: MediaSelection["slot"], mime: string): boolean {
  return slot === "Audio"
    ? mime === "audio/wav"
    : mime === "image/png" || mime === "image/jpeg" || mime === "video/mp4";
}

/** A full view: all six keys, null for unset slots. */
export function projectMediaView(
  revisionId: string,
  assets: MediaView["assets"],
  chosen: ReadonlyMap<string, string>,
): MediaView {
  const slots = Object.fromEntries(
    MEDIA_SLOTS.map((slot) => [slot, chosen.get(slot) ?? null]),
  ) as MediaView["slots"];
  return { revisionId, assets: assets.map((asset) => ({ ...asset })), slots };
}

/** A domain conflict on render admission (HTTP mapping is external). */
export interface RenderConflict {
  readonly conflict: true;
}

/**
 * The outcome of one admission: the public job, which is the stored job for
 * an input already queued, a conflict for ineligible input, or null for an
 * absent, foreign or non-Video revision.
 */
export type QueueRenderResult = RenderJob | RenderConflict | null;

/**
 * One owned Video revision's lookup: the job matching its current saved
 * selection, or null when no current selection has been prepared.
 */
export interface RenderLookupResult {
  readonly job: RenderJob | null;
}

/** A lookup result, or null for an absent, foreign or non-Video revision. */
export type ReadRenderResult = RenderLookupResult | null;

/**
 * One report's outcome: the public job after the transition, a domain conflict
 * for an invalid live-lease or progress check, or null for a missing job.
 */
export type ReportRenderResult = RenderJob | RenderConflict | null;

/** A domain conflict on preview admission or replay (HTTP mapping is external). */
export interface PreviewConflict {
  readonly conflict: true;
}

/**
 * The outcome of one preview admission: the public job, which is the stored
 * job a replayed body or an equivalent active input already answered, a
 * conflict for ineligible input, or null for an absent, foreign or Post
 * revision.
 */
export type QueuePreviewResult = PreviewJob | PreviewConflict | null;

/** The artifact kinds one ready preview stores and serves. */
export type PreviewArtifactKind = "video" | "captions";

/** A finish whose artifact pair is not something any preview may store. */
export interface PreviewArtifactsInvalid {
  readonly invalid: true;
}

/** A finish whose artifact pair passes a documented decoded limit. */
export interface PreviewArtifactsTooLarge {
  readonly tooLarge: true;
}

/**
 * One finish's outcome: the terminal public job, a domain conflict for a lease
 * that is not the attempt's live one, `{invalid:true}` for an empty, malformed
 * or structurally incomplete pair, `{tooLarge:true}` for a pair over a decoded
 * limit, or null for a job that is not stored.
 */
export type FinishPreviewResult =
  | PreviewJob
  | PreviewConflict
  | PreviewArtifactsInvalid
  | PreviewArtifactsTooLarge
  | null;

/**
 * One leased input read's outcome: the indexed input's bytes, a domain
 * conflict for a lease that is not the attempt's live one, or null for a job
 * that is not stored or an index outside the frozen manifest.
 */
export type ReadPreviewInputResult = Buffer | PreviewConflict | null;

/** A domain conflict on narration queueing or selection (HTTP mapping is external). */
export interface NarrationConflict {
  readonly conflict: true;
}

/**
 * The result of queueing or selecting a take: the revision's full view, a
 * domain conflict, or null for a missing or inaccessible revision.
 */
export type NarrationResult = NarrationView | NarrationConflict | null;

/** A finish whose recording is not a complete FLAC file inside the limit. */
export interface NarrationAudioInvalid {
  readonly invalid: true;
}

/**
 * One finish's outcome: the terminal public take, a domain conflict for a
 * lease that is not the attempt's live one, `{invalid:true}` for a recording
 * no take may store, or null for a take that is not stored.
 */
export type FinishTakeResult =
  | NarrationTake
  | NarrationConflict
  | NarrationAudioInvalid
  | null;

/**
 * One already-ready take a test fixture seeds, with its synthetic recording
 * as canonical padded base64. Selection cases need ready rows before the claim
 * and finish of US-003 exist; no request path seeds takes.
 */
export interface ReadyTakeSeed {
  id: string;
  beat: NarrationBeat;
  line: string;
  voice: NarrationVoice;
  seed: number;
  audio: string;
}

/** The optional stored artifact pair a test-fixture ready preview may carry. */
export interface PreviewArtifactSeed {
  /** Raw video bytes to store, or absent/null to store no video artifact. */
  video?: Buffer | null;
  /** Raw caption bytes to store, or absent/null to store no caption artifact. */
  captions?: Buffer | null;
}

/** A domain conflict on a cut review write or an export (HTTP mapping is external). */
export interface CutConflict {
  readonly conflict: true;
}

/** An otherwise eligible feedback position outside the caption timeline. */
export interface CutInvalidPosition {
  readonly invalidPosition: true;
}

/** One cut review read: the projection, a nonready conflict, or null if absent. */
export type ReadCutReviewResult = CutReview | CutConflict | null;

/** One cut decision write: the updated projection, conflict, invalidPosition or null. */
export type DecideCutResult = CutReview | CutConflict | CutInvalidPosition | null;

/**
 * One cut export: the exact stored bytes of the requested artifact of this
 * approved ready cut, a domain conflict for a cut that may not be exported or
 * that stores no such artifact, or null for an absent or mismatched topic,
 * revision or job.
 */
export type ExportCutResult = Buffer | CutConflict | null;

/** A domain conflict on motion admission (HTTP mapping is external). */
export interface MotionConflict {
  readonly conflict: true;
}

/**
 * The outcome of one motion admission: the public job, which is the stored job
 * an already-used request id answered, a conflict for a request the storage
 * cannot hold or an ineligible revision, or null for an absent, foreign or Post
 * revision.
 */
export type QueueMotionResult = MotionJob | MotionConflict | null;

/**
 * The outcome of one choice: the full saved view of the revision after the
 * slot moved, a conflict for a stale expected slot, a different source, a
 * nonready job or an ineligible revision, or null for an absent, foreign or
 * Post revision, a job of another topic or revision, or an unreadable path.
 */
export type MotionChoiceResult = MediaView | MotionConflict | null;

/** The two private byte kinds one motion job serves. */
export type MotionBytesKind = "source" | "clip";

/** A finish whose clip is not one complete MP4 inside the decoded limit. */
export interface MotionClipInvalid {
  readonly invalid: true;
}

/** A finish whose decoded clip is past the documented 10 MiB limit. */
export interface MotionClipTooLarge {
  readonly tooLarge: true;
}

/**
 * One finish's outcome: the terminal public job, a domain conflict for a lease
 * that is not the attempt's live one, `{invalid:true}` for a clip that is not
 * canonical base64 of one complete MP4, `{tooLarge:true}` for a clip past the
 * decoded limit, or null for a job that is not stored. A refusal of any kind
 * leaves the attempt untouched.
 */
export type FinishMotionResult =
  | MotionJob
  | MotionConflict
  | MotionClipInvalid
  | MotionClipTooLarge
  | null;

/** One change of a topic's own fields. A null brandId clears the brand. */
export type TopicChange = { title: string } | { archived: boolean } | { brandId: string | null };

/** The storage contract the topic routes read and write through. */
export interface TopicStore extends StudioStore, BrandStore, AutomationStore, NoticeStore {
  /** All selected output writes and the action receipt commit or roll back together. */
  studioReviewTransaction<T>(topicId: string, requestId: string | null, apply: (store: TopicStore) => Promise<T>): Promise<T>;
  /** Trusted promotion only: installs the reviewed ready production under that transaction. */
  attachStudioProduction(topicId: string, revisionId: string, production: import("./studio-review").StudioProduction): Promise<void>;
  /** Additional limits of the storage representation, if any. */
  titleValidationError?(title: string): string | undefined;
  /** Throws UnknownBrandError when the topic names a brand that is not stored. */
  insert(topic: Topic): Promise<Topic>;
  progress(): Promise<import("@veyra/contracts").TopicProgress[]>;
  list(archived?: boolean): Promise<Topic[]>;
  research(topicId: string): Promise<Research | null>;
  addSource(topicId: string, source: ResearchSource): Promise<ResearchSource | null>;
  addClaim(topicId: string, claim: Claim): Promise<Claim | null>;
  setClaimStatus(topicId: string, claimId: string, status: Claim["status"]): Promise<Claim | null>;
  patchTopic(id: string, change: TopicChange): Promise<Topic | null>;
  /** The complete brief view of a stored topic, or null for a missing topic. */
  readBrief(topicId: string): Promise<BriefView | null>;
  /** Append a frozen copy, or return a conflict for stale/ineligible input. */
  freezeBrief(topicId: string, input: FreezeBriefInput): Promise<FreezeBriefResult>;
  /**
   * One output kind's revision history and its eligible brief choices, or null
   * for a missing topic and a conflict for a format that does not offer the
   * requested kind.
   */
  readRevisions(topicId: string, kind: OutputKind): Promise<ReadRevisionsResult>;
  /**
   * Appends one revision to a kind's history. Resolves to the complete view of
   * that kind, null for a missing topic and a conflict for an unsupported
   * format, an ineligible snapshot or a stale expected head. A failed save
   * appends nothing and consumes no version.
   */
  saveRevision(
    topicId: string,
    kind: OutputKind,
    input: SaveRevisionInput,
  ): Promise<SaveRevisionResult>;
  /**
   * Atomically moves the exact current head of one kind through the review
   * state machine. Resolves to the full view, null for a missing topic and a
   * conflict for any ineligible or invalid transition, leaving state unchanged.
   */
  recordDecision(
    topicId: string,
    kind: OutputKind,
    input: DecisionInput,
  ): Promise<ReadRevisionsResult>;
  /**
   * Stores one immutable private import with its decoded bytes. Every call
   * creates an independent asset; resolves to null for a missing topic.
   */
  importMedia(topicId: string, input: MediaImport): Promise<MediaAsset | null>;
  /**
   * Metadata only, in insertion order; null for an unknown topic. A derived
   * MP4 reports the provenance of the motion job that promoted it; every
   * import reports exactly the fields it was stored with.
   */
  listMedia(topicId: string): Promise<MediaAsset[] | null>;
  /**
   * The recorded bytes of one asset of this topic's library, or null for an
   * absent or foreign asset. Used to freeze studio job inputs; callers never
   * alias the stored buffer.
   */
  readMediaBytes(topicId: string, assetId: string): Promise<Buffer | null>;
  /**
   * The topic library and six slots of a saved Video revision, else null.
   * Metadata comes from listMedia, so a derived clip keeps its provenance.
   */
  readMedia(topicId: string, revisionId: string): Promise<MediaView | null>;
  /**
   * Atomically replaces or (null assetId) clears one slot. Null for an absent,
   * foreign or non-Video revision; a conflict for a missing/foreign asset, an
   * incompatible MIME type or a derived asset — a generated clip is only ever
   * selected by a motion choice, whichever revision or beat is asking, leaving
   * selections unchanged.
   */
  setMedia(
    topicId: string,
    revisionId: string,
    input: MediaSelection,
  ): Promise<MediaView | MediaConflict | null>;
  /**
   * Atomically admits the confirmed media of a saved Video revision as one
   * preparation job, freezing the submitted slots. Null for an absent, foreign
   * or non-Video revision; a conflict for a superseded head, an editorial
   * state other than Approved, a flagged brief, an unassigned visual or slots
   * that differ from the saved selection. Repeating an eligible input returns
   * the job already admitted for it.
   */
  queueRender(topicId: string, revisionId: string, slots: RenderSlots): Promise<QueueRenderResult>;
  /**
   * The job whose frozen slots match the revision's current saved selection,
   * or a null job when none has been prepared. Null for an absent, foreign or
   * non-Video revision. A running attempt whose lease deadline has been
   * reached projects as interrupted with its last progress.
   */
  readRender(topicId: string, revisionId: string): Promise<ReadRenderResult>;
  /**
   * Atomically claims the oldest eligible job, ordered by creation time then
   * id: a queued job, or a running one whose attempt lease has expired. The
   * claim replaces the lease with a fresh one, resets progress to zero and
   * leaves the frozen slots untouched. Null when nothing is eligible.
   */
  claimRender(): Promise<RenderClaim | null>;
  /**
   * Reports one step of the job's running attempt. Resolves to the public job
   * after the transition, `{conflict:true}` when the lease is not the job's
   * current live one or the transition is out of order, and null for a job
   * that is not stored.
   */
  reportRender(
    jobId: string,
    lease: string,
    progress: RenderReport["progress"],
  ): Promise<ReportRenderResult>;
  /**
   * The narration view of one saved Video revision: its own takes of every
   * state plus ready takes of the same topic with the same beat and the
   * identical saved line, ordered by queue time then id ascending. Null for an
   * absent, foreign or Post revision; a historical revision still reads its
   * own saved board.
   */
  readNarration(topicId: string, revisionId: string): Promise<NarrationView | null>;
  /**
   * Atomically freezes the confirmed inputs of one saved Video revision and
   * admits a private preview job. Null for an absent, foreign or Post
   * revision; a conflict for an archived topic, a superseded head, a board the
   * saved text does not decode, visuals or a soundtrack that differ from the
   * saved assignment, or a style that cannot render the saved visuals.
   * Repeating a body already answered by this revision's request id returns
   * its original job even when the assignment has since changed, and a changed
   * body under a known request id conflicts. An equivalent active input shares
   * one job, and every request mapping is kept.
   */
  queuePreview(
    topicId: string,
    revisionId: string,
    request: QueuePreview,
  ): Promise<QueuePreviewResult>;
  /**
   * The confirmed inputs of one saved Video revision — the five visual ids
   * with their MIME types, the assigned WAV and the selected take of each beat
   * — beside its latest preview job in insertion order and its newest ready
   * one. Null for an absent, foreign or Post revision. A running attempt whose
   * lease deadline has been reached projects as interrupted.
   */
  readPreview(topicId: string, revisionId: string): Promise<PreviewView | null>;
  /**
   * Test-fixture seam: ends one active preview job the way a finish report
   * will. A null `error` finishes the job ready; when `artifacts` is supplied
   * the named bytes are stored (absent/null kinds stay unstored), so a case
   * can represent a missing or damaged artifact a finish would refuse. A code
   * records the sanitized failure and stores no artifact. Null for a job that
   * is not stored or is already terminal. No request path calls it.
   */
  seedFinishedPreview(
    jobId: string,
    error: PreviewErrorCode | null,
    artifacts?: PreviewArtifactSeed,
  ): Promise<PreviewJob | null>;
  /**
   * Atomically claims the oldest claimable preview job, ordered by insertion
   * sequence: a queued job, or a running one whose attempt lease has expired,
   * which is reclaimed with a fresh lease. Nothing new is frozen: the manifest
   * describes the inputs the job already holds, each distinct (source, id)
   * pair once in first-use order across visuals then audio with its MIME type
   * and exact byte length, resolving a shared UUID in its own namespace. Null
   * when nothing is claimable.
   */
  claimPreview(): Promise<PreviewClaim | null>;
  /**
   * The bytes of the indexed input of the claimed job's frozen manifest. Only
   * the running attempt's own live lease may read them: a replaced or expired
   * lease conflicts and a queued job serves nothing. Null for a job that is
   * not stored, or for an index outside that manifest.
   */
  readPreviewInput(jobId: string, lease: string, index: number): Promise<ReadPreviewInputResult>;
  /**
   * Extends the running attempt's live lease to sixty seconds from this
   * renewal, keeping the lease value the worker holds. True when the lease was
   * extended; false for a lease that is not the job's own live one, including
   * one whose deadline has been reached.
   */
  renewPreview(jobId: string, lease: string): Promise<boolean>;
  /**
   * Records the terminal outcome of one running attempt under its live lease.
   * A validated artifact pair is stored atomically with the ready state, so
   * both artifacts become visible together and a rolled back write leaves
   * neither; a failure report stores no bytes at all. Nothing partial is ever
   * playable and no earlier ready preview changes. Null for a job that is not
   * stored; a conflict for a job that is not running under this exact live
   * lease; `{invalid:true}` for an empty, malformed or structurally incomplete
   * pair and `{tooLarge:true}` for a pair past a decoded limit, neither of
   * which touches the attempt.
   */
  finishPreview(jobId: string, finish: PreviewFinish): Promise<FinishPreviewResult>;
  /**
   * The stored bytes of one artifact of a ready job of this topic and
   * revision. Null for an absent, foreign or Post revision, for a job that
   * belongs to another topic or revision, for a job that has not finished and
   * for a ready job that stores no artifact of this kind.
   */
  readPreviewMedia(
    topicId: string,
    revisionId: string,
    jobId: string,
    kind: PreviewArtifactKind,
  ): Promise<Buffer | null>;
  /**
   * Reviews one ready cut of this topic and Video revision. The projection
   * reports the stored per-job decision, the first applicable blocker and the
   * two capability flags; a ready job on a historical revision or superseded
   * by a newer ready job still reads, blocked by superseded. Null for an
   * absent or mismatched topic, revision or job; a conflict for an existing
   * but nonready job.
   */
  readCutReview(
    topicId: string,
    revisionId: string,
    jobId: string,
  ): Promise<ReadCutReviewResult>;
  /**
   * Records one approval or feedback exactly once for one ready cut. Null for
   * an absent or mismatched topic, revision or job; a conflict for a nonready
   * job, any blocker, or a job already decided; `{invalidPosition:true}` for
   * an otherwise eligible feedback position outside the caption timeline.
   * Nothing about the saved script or Post revision changes.
   */
  decideCut(
    topicId: string,
    revisionId: string,
    jobId: string,
    decision: CutDecision,
  ): Promise<DecideCutResult>;
  /**
   * The exact stored bytes of one artifact of an approved ready cut which is
   * still eligible: the same policy and the same recheck on every read that a
   * decision applies. Null for an absent or mismatched topic, revision or job;
   * a conflict for a nonready job, any blocker, a cut that is not approved or
   * a job that stores no artifact of this kind. Nothing about the cut, its
   * artifacts or its review changes.
   */
  exportCut(
    topicId: string,
    revisionId: string,
    jobId: string,
    kind: PreviewArtifactKind,
  ): Promise<ExportCutResult>;
  /**
   * Admits one private audition of a beat of the current saved board. Null for
   * an absent, foreign or Post revision; a conflict for a superseded head, an
   * undecodable saved board, a line that differs from the saved one or a take
   * id already stored for another request or scope. Repeating the identical
   * request returns the current view; an eligible first request returns the
   * view with the new queued take.
   */
  queueTake(topicId: string, revisionId: string, request: QueueTake): Promise<NarrationResult>;
  /**
   * Chooses one ready take that is visible in the current saved board's view
   * for its beat. Null for an absent, foreign or Post revision and for a
   * candidate the revision's view cannot see; a conflict for a superseded
   * head, an undecodable saved board, a candidate that has not finished or an
   * expected choice that is not the stored one. Rechoosing the stored take
   * with the matching expected choice succeeds unchanged.
   */
  selectTake(topicId: string, revisionId: string, request: SelectTake): Promise<NarrationResult>;
  /**
   * Atomically claims the oldest queued take, ordered by queue time then id.
   * The claim leaves the frozen input untouched and replaces nothing of a
   * previous attempt: it issues a fresh lease valid for twenty minutes from
   * the server time sampled after any lock wait. Only queued work is claimed,
   * so an attempt that reached its deadline projects as interrupted and is
   * never claimed again. Null when nothing is queued.
   */
  claimTake(): Promise<TakeClaim | null>;
  /**
   * Records the terminal outcome of one running attempt under its live lease.
   * A recording is stored atomically with the ready state, and a failure
   * report stores no bytes at all, so nothing partial is ever playable and no
   * previous choice changes. Null for a take that is not stored; a conflict
   * for a take that is not running under this exact live lease; `{invalid:true}`
   * for a recording that is not a complete FLAC file within the decoded size
   * limit, which leaves the attempt untouched.
   */
  finishTake(takeId: string, finish: FinishTake): Promise<FinishTakeResult>;
  /**
   * The recorded bytes of one ready take visible in this saved board's
   * narration view. Null for an absent, foreign or Post revision, and for a
   * take the revision's view cannot see or that has not finished.
   */
  readTakeAudio(topicId: string, revisionId: string, takeId: string): Promise<Buffer | null>;
  /**
   * Test-fixture seam: stores one already-ready take with its synthetic
   * recording, so selection cases have rows the claim and finish of US-003
   * will produce. Null for an absent, foreign or Post revision; a conflict
   * when the take id is already stored anywhere. No request path calls it.
   */
  seedReadyTake(
    topicId: string,
    revisionId: string,
    seed: ReadyTakeSeed,
  ): Promise<NarrationTake | NarrationConflict | null>;
  /**
   * The motion attempts of one saved Video revision, oldest first by insertion
   * sequence. Null for an absent, foreign or Post revision; a superseded
   * revision still reads its own attempts. A running attempt whose lease
   * deadline has been reached projects as interrupted, and the lease, the
   * request identity and the candidate bytes never leave storage.
   */
  readMotion(topicId: string, revisionId: string): Promise<MotionView | null>;
  /**
   * Atomically admits one deliberate motion attempt for the confirmed still of
   * one saved Color or Simple beat, freezing the exact trimmed direction, the
   * source asset, the beat, the seed and the pinned workflow with its consent.
   * Null for an absent, foreign or Post revision; a conflict for a request the
   * storage cannot hold, an archived topic, a superseded head, an undecodable
   * board, Documentary, a flagged brief, an empty slot, a source that is not
   * the still the beat holds, footage, or another live attempt of that beat. A
   * repeated request id of this revision answers its original job even after
   * the assignment changed, and a changed body under that id conflicts.
   */
  queueMotion(topicId: string, revisionId: string, request: QueueMotion): Promise<QueueMotionResult>;
  /**
   * Atomically claims the oldest queued motion job, ordered by insertion
   * sequence, and leases it for twenty minutes from the server time sampled
   * after any lock wait. A queued job that no longer describes the saved board
   * — an archived topic, a superseded head, an undecodable board, Documentary,
   * a flagged brief, a beat that no longer holds the frozen still or a source
   * that is not a still — is failed instead of leased, and every running
   * attempt whose lease deadline has been reached is stored as interrupted
   * first. The claim serves the frozen direction, seed and workflow beside the
   * exact bytes of the still the job froze. Only queued work is claimed, so an
   * interrupted attempt is never resubmitted. Null when nothing is claimable.
   */
  claimMotion(): Promise<MotionClaim | null>;
  /**
   * Records the terminal outcome of one running motion attempt under its live
   * lease. A validated clip is stored privately with the ready state, apart
   * from every metadata read, and a null clip stores a failure with no bytes
   * at all; neither touches a saved slot, an asset or a preview. Null for a
   * job that is not stored; a conflict for a job that is not running under
   * this exact live lease, including one whose deadline has been reached;
   * `{invalid:true}` for a clip that is not canonical base64 of one complete
   * MP4 and `{tooLarge:true}` for one past the decoded limit, neither of which
   * touches the attempt.
   */
  finishMotion(jobId: string, finish: MotionFinish): Promise<FinishMotionResult>;
  /**
   * The stored bytes of one private kind of a motion job of this topic and
   * revision: the exact still the job froze for `source`, or, once the job is
   * ready, the candidate clip it stored or the promoted bytes it moved to a
   * generated asset. Null for an absent, foreign or Post revision, for a job
   * that belongs to another topic or revision, for a clip of a job that has
   * not finished, and for a stored clip that is no longer there.
   */
  readMotionBytes(
    topicId: string,
    revisionId: string,
    jobId: string,
    kind: MotionBytesKind,
  ): Promise<Buffer | null>;
  /**
   * Atomically moves one saved visual slot of a Video revision to the clip of
   * one ready motion job, or back to the still it animated, under the slot
   * value the creator was looking at. The whole admission is rechecked — the
   * active topic, the current head of a decodable Color or Simple board and an
   * unflagged brief — beside the action's own compare: a use takes a beat that
   * still holds the frozen still and promotes the candidate bytes into one
   * generated MP4 of inherited rights, or reuses the asset it already promoted,
   * and a restore takes a beat that holds the promoted clip and returns to the
   * source still, keeping that clip. Resolves to the full saved view of the
   * revision, a conflict for a stale expected slot, a different source, a
   * nonready job or an ineligible revision, and null for an absent, foreign or
   * Post revision or a job of another topic or revision. No other slot, asset,
   * preview, cut or revision changes.
   */
  chooseMotion(
    topicId: string,
    revisionId: string,
    jobId: string,
    choice: MotionChoice,
  ): Promise<MotionChoiceResult>;
}

/**
 * Raised when a storage call fails at request time. It carries only the stable
 * public message: the underlying driver error is discarded so connection
 * details and credentials never reach a response.
 */
export class TopicStorageUnavailableError extends Error {
  constructor() {
    super(TOPIC_DATABASE_UNAVAILABLE_MESSAGE);
    this.name = "TopicStorageUnavailableError";
  }
}
