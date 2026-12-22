import type { BriefView, Claim, FreezeBriefInput, Research, ResearchSource, Topic } from "@veyra/contracts";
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
