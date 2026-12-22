/// <reference lib="es2024.string" />
import { Inject, Injectable, type OnModuleInit } from "@nestjs/common";
import {
  TRANSACTION_MANAGER,
  type ITransactionManager,
} from "@nathapp/nestjs-data";
import {
  AbstractPrismaRepository,
  PrismaService,
  type PrismaClientLike,
} from "@nathapp/nestjs-prisma";
import type { Claim, Format, Research, ResearchSource, Style, Topic } from "@veyra/contracts";
import {
  Prisma,
  PrismaClient,
  type Topic as TopicRow,
} from "../../generated/prisma/client.js";
import { TOPIC_DATABASE_UNAVAILABLE_MESSAGE } from "../../config/topics";
import type { TopicStore } from "./topic-store";

/** Raised when a topic id is already stored; the original record is kept. */
export class TopicConflictError extends Error {
  constructor(readonly topicId: string) {
    super(`Topic ${topicId} already exists`);
    this.name = "TopicConflictError";
  }
}

@Injectable()
export class PrismaTopicRepository
  extends AbstractPrismaRepository<Topic, TopicRow>
  implements TopicStore, OnModuleInit
{
  constructor(
    @Inject(TRANSACTION_MANAGER) tx: ITransactionManager,
    private readonly prisma: PrismaService<PrismaClient>,
  ) {
    super(tx);
  }

  async onModuleInit() {
    try {
      await this.ready();
    } catch {
      await this.prisma.onModuleDestroy();
      throw new Error(TOPIC_DATABASE_UNAVAILABLE_MESSAGE);
    }
  }

  async ready() {
    await this.prisma.client.topic.findFirst({ select: { id: true } });
  }

  protected modelDelegate(client: PrismaClientLike) {
    return (client as PrismaClient).topic;
  }

  protected toDomain(row: TopicRow): Topic {
    return {
      id: row.id,
      title: row.title,
      format: row.format as Format,
      ...(row.style === null ? {} : { style: row.style as Style }),
    };
  }

  protected toPersistenceCreate(topic: Topic) {
    return {
      id: topic.id,
      title: topic.title,
      format: topic.format,
      style: topic.style ?? null,
    };
  }

  protected toPersistenceUpdate(patch: Partial<Topic>) {
    return {
      title: patch.title,
      format: patch.format,
      style: patch.format === "Post" ? null : patch.style,
    };
  }

  /** Reject titles that cannot round-trip through UTF-8 PostgreSQL TEXT. */
  titleValidationError(title: string): string | undefined {
    if (title.includes("\u0000")) {
      return "title must not contain NUL characters";
    }
    if (!title.isWellFormed()) {
      return "title must be well-formed Unicode";
    }
    return undefined;
  }

  /**
   * Inserts a new topic. The supplied id is used as-is and an existing id is
   * never updated: a duplicate raises {@link TopicConflictError} so the stored
   * record stays the one that was accepted first.
   */
  async insert(topic: Topic): Promise<Topic> {
    const errorMessage = this.titleValidationError(topic.title);
    if (errorMessage !== undefined) {
      throw new TypeError(errorMessage);
    }
    try {
      return await this.create(topic);
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new TopicConflictError(topic.id);
      }
      throw error;
    }
  }

  /** Returns stored topics, newest insert first, using the internal sequence. */
  async list(archived = false): Promise<Topic[]> {
    const rows = await this.tx.getClient<PrismaClient>().topic.findMany({
      where: { archived },
      orderBy: { seq: "desc" },
    });
    return rows.map((row) => this.toDomain(row));
  }

  async research(topicId: string) {
    // Join in one schema-aware statement for a consistent snapshot.
    const topic = await this.tx.getClient<PrismaClient>().topic.findUnique({
      relationLoadStrategy: "join",
      where: { id: topicId },
      select: { sources: {
        orderBy: { seq: "asc" },
        select: { id: true, kind: true, value: true, claims: true },
      } },
    });
    if (!topic) return null;
    const sources = topic.sources.map(({ id, kind, value }) => ({ id, kind, value }));
    const claims = topic.sources.flatMap(source => source.claims)
      .sort((a, b) => a.seq - b.seq)
      .map(({ id, sourceId, text, status }) => ({ id, sourceId, text, status }));
    return { sources, claims } as Research;
  }

  async addSource(topicId: string, source: ResearchSource) {
    const db = this.tx.getClient<PrismaClient>();
    if (!await db.topic.count({ where: { id: topicId } })) return null;
    await db.researchSource.create({ data: { topicId, ...source } });
    return { ...source };
  }

  async addClaim(topicId: string, claim: Claim) {
    const db = this.tx.getClient<PrismaClient>();
    if (!await db.researchSource.count({ where: { topicId, id: claim.sourceId } })) return null;
    await db.claim.create({ data: { topicId, ...claim } });
    return { ...claim };
  }

  async setClaimStatus(topicId: string, claimId: string, status: Claim["status"]) {
    const [row] = await this.tx.getClient<PrismaClient>().claim.updateManyAndReturn({
      where: { topicId, id: claimId },
      data: { status },
      select: { id: true, sourceId: true, text: true },
    });
    return row ? { ...row, status } : null;
  }

  async patchTopic(id: string, change: { title: string } | { archived: boolean }): Promise<Topic | null> {
    const rows = await this.tx.getClient<PrismaClient>().topic.updateManyAndReturn({
      where: { id },
      data: change,
    });
    return rows.length ? this.toDomain(rows[0]) : null;
  }
}

function isUniqueViolation(error: unknown): boolean {
  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    return error.code === "P2002";
  }
  // A raw driver unique violation reaches here if the client does not wrap it.
  return (
    error instanceof Error &&
    (error as Error & { code?: unknown }).code === "23505"
  );
}
