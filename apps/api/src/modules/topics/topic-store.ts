import type { Topic } from "@veyra/contracts";
import { TOPIC_DATABASE_UNAVAILABLE_MESSAGE } from "../../config/topics";

/** The storage contract the topic routes read and write through. */
export interface TopicStore {
  /** Additional limits of the storage representation, if any. */
  titleValidationError?(title: string): string | undefined;
  insert(topic: Topic): Promise<Topic>;
  list(): Promise<Topic[]>;
  /**
   * Releases whatever the store holds. A store that owns connections
   * implements this Nest lifecycle hook; the provider forwards the
   * application's shutdown to it.
   */
  onModuleDestroy?(): Promise<void>;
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
