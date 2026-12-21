import { BadRequestException, Injectable } from "@nestjs/common";
import { EventEmitter2 } from "@nestjs/event-emitter";
import { randomUUID } from "node:crypto";
import type { Topic, TopicInput } from "@veyra/contracts";
import { TopicStoreProvider } from "./topic-store.provider";
import { TopicStorageUnavailableError } from "./topic-store";

@Injectable()
export class TopicsService {
  constructor(
    private readonly storage: TopicStoreProvider,
    private readonly events: EventEmitter2,
  ) {}

  /** Newest topic first, read from the store selected at startup. */
  list(): Promise<Topic[]> {
    return this.callStore(() => this.storage.store.list());
  }

  async create(input: TopicInput): Promise<Topic> {
    const topic: Topic = {
      id: randomUUID(),
      title: input.title.trim(),
      format: input.format,
      ...(input.format === "Post" ? {} : { style: input.style }),
    };
    const store = this.storage.store;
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
