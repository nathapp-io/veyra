import {
  Inject,
  Injectable,
  OnModuleDestroy,
  OnModuleInit,
} from "@nestjs/common";
import type { Topic } from "@veyra/contracts";
import topicsConfig, {
  selectTopicStorage,
  TOPIC_DATABASE_UNAVAILABLE_MESSAGE,
  type TopicsConfig,
} from "../../config/topics";
import { PostgresTopicStore } from "./postgres-topic-store";
import type { TopicStore } from "./topic-store";

/**
 * In-memory backlog for an installation without a database URL. One instance
 * belongs to one application, so two applications never share topics.
 */
class MemoryTopicStore implements TopicStore {
  private readonly topics: Topic[] = [];

  async insert(topic: Topic): Promise<Topic> {
    this.topics.unshift(topic);
    return topic;
  }

  async list(): Promise<Topic[]> {
    return this.topics.slice();
  }
}

/**
 * Selects the single topic store this application uses and proves it can serve
 * before the application starts handling requests. A configured database that
 * cannot be reached or has not been migrated stops startup instead of falling
 * back to memory.
 */
@Injectable()
export class TopicStoreProvider implements OnModuleInit, OnModuleDestroy {
  private selected?: TopicStore;

  constructor(
    @Inject(topicsConfig.KEY) private readonly config: TopicsConfig,
  ) {}

  /** The store chosen at startup, available once the module is initialized. */
  get store(): TopicStore {
    if (this.selected === undefined) {
      throw new Error(
        "Topic storage was requested before initialization finished",
      );
    }
    return this.selected;
  }

  async onModuleInit(): Promise<void> {
    const selection = selectTopicStorage(this.config);
    if (selection.mode === "memory") {
      this.selected = new MemoryTopicStore();
      return;
    }
    const store = new PostgresTopicStore(selection.url);
    try {
      await store.ready();
    } catch {
      // Release the pool this attempt opened before reporting availability.
      await store.onModuleDestroy().catch(() => undefined);
      throw new Error(TOPIC_DATABASE_UNAVAILABLE_MESSAGE);
    }
    this.selected = store;
  }

  /** Shuts the selected store down with the application that owns it. */
  async onModuleDestroy(): Promise<void> {
    const store = this.selected;
    this.selected = undefined;
    await store?.onModuleDestroy?.();
  }
}
