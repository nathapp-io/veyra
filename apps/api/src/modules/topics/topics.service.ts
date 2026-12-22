import { BadRequestException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import { EventEmitter2 } from "@nestjs/event-emitter";
import { randomUUID } from "node:crypto";
import type { Topic, TopicInput } from "@veyra/contracts";
import {
  TOPIC_STORE,
  type TopicStore,
  TopicStorageUnavailableError,
} from "./topic-store";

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
