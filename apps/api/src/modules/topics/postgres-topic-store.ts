/// <reference lib="es2024.string" />

import { OnModuleDestroy } from "@nestjs/common";
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";
import type { Format, Style, Topic } from "@veyra/contracts";
import { Prisma, PrismaClient } from "../../generated/prisma/client.js";
import { topicSchemaFromUrl } from "../../config/topics.js";

/** Raised when a topic id is already stored; the original record is kept. */
export class TopicConflictError extends Error {
  constructor(readonly topicId: string) {
    super(`Topic ${topicId} already exists`);
    this.name = "TopicConflictError";
  }
}

/** Only the public Topic fields ever leave the database. */
const publicFields = { id: true, title: true, format: true, style: true } as const;

interface TopicRow {
  id: string;
  title: string;
  format: string;
  style: string | null;
}

/**
 * PostgreSQL topic storage backed by Prisma and the node-postgres driver
 * adapter. One instance owns one connection pool; the pool is released through
 * the Nest application lifecycle when the owning application closes.
 */
export class PostgresTopicStore implements OnModuleDestroy {
  private readonly pool: pg.Pool;
  private readonly prisma: PrismaClient;
  private closing?: Promise<void>;

  /**
   * @param url absolute PostgreSQL URL. An optional `schema` query parameter
   * selects the schema the client targets, which lets isolated fixtures share
   * one disposable database without seeing each other's rows.
   */
  constructor(url: string) {
    // Prisma supplies the outer identifier quotes but doesn't escape embedded
    // ones. Double them here, leaving the decoded schema name intact elsewhere.
    const schema = topicSchemaFromUrl(url)?.replaceAll('"', '""');
    this.pool = new pg.Pool({
      connectionString: url,
      connectionTimeoutMillis: 3000,
      query_timeout: 5000,
    });
    const adapter = new PrismaPg(
      this.pool,
      schema === undefined ? undefined : { schema },
    );
    // Prisma serializes the factory in debug logs. Expose only the runtime
    // interface, keeping the pool and its connection string in the closure.
    this.prisma = new PrismaClient({
      adapter: {
        provider: adapter.provider,
        adapterName: adapter.adapterName,
        connect: () => adapter.connect(),
      },
    });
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
      const row = await this.prisma.topic.create({
        data: {
          id: topic.id,
          title: topic.title,
          format: topic.format,
          style: topic.style ?? null,
        },
        select: publicFields,
      });
      return toTopic(row);
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new TopicConflictError(topic.id);
      }
      throw error;
    }
  }

  /** Returns stored topics, newest insert first, using the internal sequence. */
  async list(): Promise<Topic[]> {
    const rows = await this.prisma.topic.findMany({
      select: publicFields,
      orderBy: { seq: "desc" },
    });
    return rows.map(toTopic);
  }

  /**
   * Lightweight read against the migrated table. Rejects when the database is
   * unreachable or the migration has not been applied; never migrates.
   */
  async ready(): Promise<void> {
    await this.prisma.topic.findFirst({ select: { id: true } });
  }

  /**
   * Releases the pool owned by this store. Safe to call more than once: the
   * shutdown work runs once and later callers await the same result.
   */
  async onModuleDestroy(): Promise<void> {
    this.closing ??= (async () => {
      try {
        await this.prisma.$disconnect();
      } finally {
        await this.pool.end();
      }
    })();
    await this.closing;
  }
}

function toTopic(row: TopicRow): Topic {
  // Stored values pass DTO validation before insert, so the casts narrow to the
  // contract's public unions instead of widening them.
  return {
    id: row.id,
    title: row.title,
    format: row.format as Format,
    ...(row.style === null ? {} : { style: row.style as Style }),
  };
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
