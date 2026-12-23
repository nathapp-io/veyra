import type {
  BriefView,
  Claim,
  DecisionInput,
  FreezeBriefInput,
  MediaAsset,
  MediaImport,
  MediaSelection,
  MediaView,
  OutputKind,
  Research,
  ResearchSource,
  RevisionView,
  SaveRevisionInput,
  Topic,
} from "@veyra/contracts";
import { TOPIC_DATABASE_UNAVAILABLE_MESSAGE } from "../../config/topics";

export const TOPIC_STORE = Symbol("TOPIC_STORE");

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

/** The storage contract the topic routes read and write through. */
export interface TopicStore {
  /** Additional limits of the storage representation, if any. */
  titleValidationError?(title: string): string | undefined;
  insert(topic: Topic): Promise<Topic>;
  list(archived?: boolean): Promise<Topic[]>;
  research(topicId: string): Promise<Research | null>;
  addSource(topicId: string, source: ResearchSource): Promise<ResearchSource | null>;
  addClaim(topicId: string, claim: Claim): Promise<Claim | null>;
  setClaimStatus(topicId: string, claimId: string, status: Claim["status"]): Promise<Claim | null>;
  patchTopic(id: string, change: { title: string } | { archived: boolean }): Promise<Topic | null>;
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
  /** Metadata only, in insertion order; null for an unknown topic. */
  listMedia(topicId: string): Promise<MediaAsset[] | null>;
  /** The topic library and six slots of a saved Video revision, else null. */
  readMedia(topicId: string, revisionId: string): Promise<MediaView | null>;
  /**
   * Atomically replaces or (null assetId) clears one slot. Null for an absent,
   * foreign or non-Video revision; a conflict for a missing/foreign asset or
   * an incompatible MIME type, leaving selections unchanged.
   */
  setMedia(
    topicId: string,
    revisionId: string,
    input: MediaSelection,
  ): Promise<MediaView | MediaConflict | null>;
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
