import { Module, type DynamicModule } from "@nestjs/common";
import { PrismaModule } from "@nathapp/nestjs-prisma";
import type { Claim, Research, ResearchSource, Topic } from "@veyra/contracts";
import { selectTopicStorage, type TopicsConfig } from "../../config/topics";
import { prismaOptions } from "../../config/prisma";
import { PrismaTopicRepository } from "./prisma-topic.repository";
import { TOPIC_STORE, type TopicStore } from "./topic-store";

/**
 * In-memory backlog for an installation without a database URL. One instance
 * belongs to one application, so two applications never share topics.
 */
class MemoryTopicStore implements TopicStore {
  private readonly topics: Array<{ topic: Topic; archived: boolean }> = [];

  async insert(topic: Topic): Promise<Topic> {
    this.evidence.set(topic.id, { sources: [], claims: [] });
    this.topics.unshift({ topic: { ...topic }, archived: false });
    return { ...topic };
  }

  async list(archived = false): Promise<Topic[]> {
    return this.topics.filter((entry) => entry.archived === archived).map(({ topic }) => ({ ...topic }));
  }

  private readonly evidence = new Map<string, Research>();

  async research(topicId: string) {
    return structuredClone(this.evidence.get(topicId) ?? null);
  }

  async addSource(topicId: string, source: ResearchSource) {
    const research = this.evidence.get(topicId);
    if (!research) return null;
    research.sources.push({ ...source });
    return { ...source };
  }

  async addClaim(topicId: string, claim: Claim) {
    const research = this.evidence.get(topicId);
    if (!research?.sources.some(source => source.id === claim.sourceId)) return null;
    research.claims.push({ ...claim });
    return { ...claim };
  }

  async setClaimStatus(topicId: string, claimId: string, status: Claim["status"]) {
    const claim = this.evidence.get(topicId)?.claims.find(row => row.id === claimId);
    if (!claim) return null;
    claim.status = status;
    return { ...claim };
  }

  async patchTopic(id: string, change: { title: string } | { archived: boolean }): Promise<Topic | null> {
    const canonical = id.toLowerCase();
    const entry = this.topics.find(({ topic }) => topic.id.toLowerCase() === canonical);
    if (!entry) return null;
    if ("title" in change) entry.topic = { ...entry.topic, title: change.title };
    else entry.archived = change.archived;
    return { ...entry.topic };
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
