import { Module, type DynamicModule } from "@nestjs/common";
import { PrismaModule } from "@nathapp/nestjs-prisma";
import type { Topic } from "@veyra/contracts";
import { selectTopicStorage, type TopicsConfig } from "../../config/topics";
import { prismaOptions } from "../../config/prisma";
import { PrismaTopicRepository } from "./prisma-topic.repository";
import { TOPIC_STORE, type TopicStore } from "./topic-store";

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

@Module({})
export class TopicStorageModule {
  static register(config: TopicsConfig): DynamicModule {
    const storage = selectTopicStorage(config);
    const base = { module: TopicStorageModule, exports: [TOPIC_STORE] };
    if (storage.mode === "memory") {
      return {
        ...base,
        providers: [{ provide: TOPIC_STORE, useClass: MemoryTopicStore }],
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
        PrismaTopicRepository,
        { provide: TOPIC_STORE, useExisting: PrismaTopicRepository },
      ],
    };
  }
}
