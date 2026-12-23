/// <reference lib="es2024.string" />
import { randomUUID } from "node:crypto";
import { Inject, Injectable, Optional, type OnModuleInit } from "@nestjs/common";
import {
  TRANSACTION_MANAGER,
  type ITransactionManager,
} from "@nathapp/nestjs-data";
import {
  AbstractPrismaRepository,
  PrismaService,
  type PrismaClientLike,
} from "@nathapp/nestjs-prisma";
import type {
  BriefView,
  Claim,
  DecisionInput,
  EditorialState,
  Format,
  FreezeBriefInput,
  MediaAsset,
  MediaImport,
  MediaSelection,
  MediaView,
  OutputKind,
  Research,
  ResearchSource,
  SaveRevisionInput,
  Style,
  Topic,
} from "@veyra/contracts";
import {
  Prisma,
  PrismaClient,
  type Topic as TopicRow,
} from "../../generated/prisma/client.js";
import { TOPIC_DATABASE_UNAVAILABLE_MESSAGE } from "../../config/topics";
import {
  planDecision,
  planRevisionAppend,
  projectBriefView,
  projectRevisionView,
  type BriefProjection,
  type RevisionProjection,
  type StoredDecision,
  type StoredEvidence,
  type StoredRevision,
  type StoredSnapshot,
} from "./brief-view";
import {
  TopicConflictError,
  projectMediaView,
  slotAcceptsMime,
  type FreezeBriefResult,
  type MediaConflict,
  type ReadRevisionsResult,
  type SaveRevisionResult,
  type TopicStore,
} from "./topic-store";

/**
 * The configured schema raw statements must address: generated queries are
 * qualified by Prisma, raw ones would fall back to the session search path.
 */
export const TOPIC_SCHEMA = Symbol("TOPIC_SCHEMA");

// A stored duplicate keeps the record accepted first, in both stores.
export { TopicConflictError };

@Injectable()
export class PrismaTopicRepository
  extends AbstractPrismaRepository<Topic, TopicRow>
  implements TopicStore, OnModuleInit
{
  constructor(
    @Inject(TRANSACTION_MANAGER) tx: ITransactionManager,
    private readonly prisma: PrismaService<PrismaClient>,
    @Optional() @Inject(TOPIC_SCHEMA) private readonly schema?: string,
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

  /**
   * Changes one claim's status and keeps its private verification counter:
   * the counter moves exactly once when the claim leaves `verified`, inside
   * the same transaction as the status write.
   */
  async setClaimStatus(topicId: string, claimId: string, status: Claim["status"]) {
    return this.tx.run(async () => {
      const db = this.tx.getClient<PrismaClient>();
      // The topic row serializes this transition with every snapshot freeze.
      await this.lockTopic(db, topicId);
      const current = await db.claim.findFirst({
        where: { topicId, id: claimId },
        select: { status: true },
      });
      if (!current) return null;
      const leavingVerified = current.status === "verified" && status !== "verified";
      const [row] = await db.claim.updateManyAndReturn({
        where: { topicId, id: claimId },
        data: {
          status,
          ...(leavingVerified ? { verificationLosses: { increment: 1 } } : {}),
        },
        select: { id: true, sourceId: true, text: true },
      });
      return row ? { ...row, status } : null;
    });
  }

  async patchTopic(id: string, change: { title: string } | { archived: boolean }): Promise<Topic | null> {
    const rows = await this.tx.getClient<PrismaClient>().topic.updateManyAndReturn({
      where: { id },
      data: change,
    });
    return rows.length ? this.toDomain(rows[0]) : null;
  }

  async readBrief(topicId: string): Promise<BriefView | null> {
    const projection = await this.readBriefProjection(this.tx.getClient<PrismaClient>(), topicId);
    return projection === null ? null : projectBriefView(projection);
  }

  async readRevisions(topicId: string, kind: OutputKind): Promise<ReadRevisionsResult> {
    const projection = await this.readRevisionProjection(this.tx.getClient<PrismaClient>(), topicId, kind);
    return projection === null ? null : projectRevisionView(projection);
  }

  async saveRevision(
    topicId: string,
    kind: OutputKind,
    input: SaveRevisionInput,
  ): Promise<SaveRevisionResult> {
    return this.tx.run(async (): Promise<SaveRevisionResult> => {
      // Join the active Nathapp transaction (including an outer rollback).
      const db = this.tx.getClient<PrismaClient>();
      // The topic row serializes this append with every brief write and with
      // competing saves of either kind, so the checks and the insert below see
      // one stable history.
      await this.lockTopic(db, topicId);
      const projection = await this.readRevisionProjection(db, topicId, kind);
      if (projection === null) return null;
      const append = planRevisionAppend(projection, input, randomUUID());
      if ("conflict" in append) return append;
      // Allocate from visible revision rows, not a sequence: rollbacks must
      // restore availability. The topic lock serializes allocation; the unique
      // (topicId, kind, version) constraint is the final storage backstop.
      const row = await db.outputRevision.create({
        data: {
          id: append.id,
          topicId: append.topicId,
          snapshotId: append.snapshotId,
          kind: append.kind,
          version: append.version,
          text: append.text,
        },
        select: {
          id: true,
          topicId: true,
          snapshotId: true,
          kind: true,
          version: true,
          text: true,
        },
      });
      // The consistent state read under the lock plus our own appended row; no
      // second live read can mix later evidence into the returned view.
      return projectRevisionView({
        ...projection,
        revisions: [...projection.revisions, { ...row, kind: row.kind as OutputKind }],
      });
    });
  }

  async recordDecision(
    topicId: string,
    kind: OutputKind,
    input: DecisionInput,
  ): Promise<ReadRevisionsResult> {
    return this.tx.run(async (): Promise<ReadRevisionsResult> => {
      const db = this.tx.getClient<PrismaClient>();
      // Shares the topic lock with saves and verification loss, so the head
      // and its evidence cannot change between the check and the write.
      await this.lockTopic(db, topicId);
      const projection = await this.readRevisionProjection(db, topicId, kind);
      if (projection === null) return null;
      const plan = planDecision(projection, input);
      if ("conflict" in plan) return plan;
      const { decision } = plan;
      if (plan.insert) {
        await db.editorialDecision.create({
          data: { revisionId: decision.revisionId, status: decision.status, note: decision.note },
        });
      } else {
        // Finalize only an existing In review row, once.
        const { count } = await db.editorialDecision.updateMany({
          where: { revisionId: decision.revisionId, status: "In review" },
          data: { status: decision.status, note: decision.note },
        });
        if (count !== 1) return { conflict: true };
      }
      const others = (projection.decisions ?? []).filter(
        (row) => row.revisionId.toLowerCase() !== decision.revisionId.toLowerCase(),
      );
      return projectRevisionView({ ...projection, decisions: [...others, decision] });
    });
  }

  async importMedia(topicId: string, input: MediaImport): Promise<MediaAsset | null> {
    return this.tx.run(async () => {
      // Join the active Nathapp transaction (including an outer rollback).
      const db = this.tx.getClient<PrismaClient>();
      if (!await db.topic.count({ where: { id: topicId } })) return null;
      const bytes = Buffer.from(input.base64, "base64");
      const row = await db.mediaAsset.create({
        data: {
          topicId,
          name: input.name.trim(),
          mime: input.mime,
          size: bytes.length,
          rights: input.rights.trim(),
          bytes,
        },
        select: { id: true, name: true, mime: true, size: true, rights: true },
      });
      return { ...row, mime: row.mime as MediaAsset["mime"] };
    });
  }

  async listMedia(topicId: string): Promise<MediaAsset[] | null> {
    const topic = await this.tx.getClient<PrismaClient>().topic.findUnique({
      relationLoadStrategy: "join",
      where: { id: topicId },
      select: {
        mediaAssets: {
          orderBy: { seq: "asc" },
          select: { id: true, name: true, mime: true, size: true, rights: true },
        },
      },
    });
    if (!topic) return null;
    return topic.mediaAssets.map((row) => ({ ...row, mime: row.mime as MediaAsset["mime"] }));
  }

  async readMedia(topicId: string, revisionId: string): Promise<MediaView | null> {
    if (!UUID_PATTERN.test(topicId) || !UUID_PATTERN.test(revisionId)) return null;
    const db = this.tx.getClient<PrismaClient>();
    const revision = await db.outputRevision.findFirst({
      where: { topicId, id: revisionId, kind: "Video" },
      select: { id: true },
    });
    if (!revision) return null;
    // Slots first: imports are append-only, so every selected asset is
    // present in the later asset listing.
    const rows = await db.mediaSlot.findMany({
      where: { topicId, revisionId: revision.id },
      select: { slot: true, assetId: true },
    });
    const assets = await this.listMedia(topicId);
    if (assets === null) return null;
    return projectMediaView(revision.id, assets, new Map(rows.map((r) => [r.slot, r.assetId])));
  }

  async setMedia(
    topicId: string,
    revisionId: string,
    input: MediaSelection,
  ): Promise<MediaView | MediaConflict | null> {
    if (!UUID_PATTERN.test(topicId) || !UUID_PATTERN.test(revisionId)) return null;
    return this.tx.run(async (): Promise<MediaView | MediaConflict | null> => {
      const db = this.tx.getClient<PrismaClient>();
      // The topic row serializes slot writes; the composite keys and the slot
      // primary key remain the storage backstops.
      await this.lockTopic(db, topicId);
      const revision = await db.outputRevision.findFirst({
        where: { topicId, id: revisionId, kind: "Video" },
        select: { id: true },
      });
      if (!revision) return null;
      if (input.assetId === null) {
        await db.mediaSlot.deleteMany({
          where: { topicId, revisionId: revision.id, slot: input.slot },
        });
      } else {
        if (!UUID_PATTERN.test(input.assetId)) return { conflict: true };
        const asset = await db.mediaAsset.findFirst({
          where: { topicId, id: input.assetId },
          select: { id: true, mime: true },
        });
        if (!asset || !slotAcceptsMime(input.slot, asset.mime)) return { conflict: true };
        await db.mediaSlot.upsert({
          where: { topicId_revisionId_slot: { topicId, revisionId: revision.id, slot: input.slot } },
          create: { topicId, revisionId: revision.id, slot: input.slot, assetId: asset.id },
          update: { assetId: asset.id },
        });
      }
      const assets = await this.listMedia(topicId);
      const rows = await db.mediaSlot.findMany({
        where: { topicId, revisionId: revision.id },
        select: { slot: true, assetId: true },
      });
      return projectMediaView(revision.id, assets ?? [], new Map(rows.map((r) => [r.slot, r.assetId])));
    });
  }

  /**
   * One statement reads the format, the frozen briefs, their live claim
   * counters and the requested history, so flags, choices and history of a
   * single view always describe the same state of the database. The kind
   * filter narrows the rows here; the shared projection selects the kind too.
   */
  private async readRevisionProjection(
    db: PrismaClient,
    topicId: string,
    kind: OutputKind,
  ): Promise<RevisionProjection | null> {
    const topic = await db.topic.findUnique({
      relationLoadStrategy: "join",
      where: { id: topicId },
      select: {
        id: true,
        format: true,
        sources: {
          select: { claims: { select: { id: true, verificationLosses: true } } },
        },
        briefSnapshots: {
          select: {
            id: true,
            topicId: true,
            version: true,
            direction: true,
            evidence: true,
            revisions: {
              where: { kind },
              select: {
                id: true,
                topicId: true,
                snapshotId: true,
                kind: true,
                version: true,
                text: true,
                // The optional one-to-one decision joins in the same statement.
                decision: { select: { revisionId: true, status: true, note: true } },
              },
            },
          },
        },
      },
    });
    if (!topic) return null;
    const snapshots: StoredSnapshot[] = topic.briefSnapshots.map(row => ({
      id: row.id,
      topicId: row.topicId,
      version: row.version,
      direction: row.direction,
      evidence: storedEvidence(row.evidence),
    }));
    const decisions: StoredDecision[] = [];
    const revisions: StoredRevision[] = topic.briefSnapshots
      .flatMap(row => row.revisions)
      .map(row => {
        if (row.decision !== null) {
          decisions.push({
            revisionId: row.decision.revisionId,
            status: storedEditorialStatus(row.decision.status),
            note: row.decision.note,
          });
        }
        return {
          id: row.id,
          topicId: row.topicId,
          snapshotId: row.snapshotId,
          kind: row.kind as OutputKind,
          version: row.version,
          text: row.text,
        };
      });
    return {
      topicId: topic.id,
      format: topic.format as Format,
      kind,
      snapshots,
      revisions,
      decisions,
      liveLosses: new Map(
        topic.sources
          .flatMap(source => source.claims)
          .map(claim => [claim.id, claim.verificationLosses]),
      ),
    };
  }

  async freezeBrief(topicId: string, input: FreezeBriefInput): Promise<FreezeBriefResult> {
    return this.tx.run(async () => {
      // Join the active Nathapp transaction (including an outer rollback).
      const db = this.tx.getClient<PrismaClient>();
      await this.lockTopic(db, topicId);
      const projection = await this.readBriefProjection(db, topicId);
      if (projection === null) return null;
      const view = projectBriefView(projection);
      if (input.previewToken !== view.previewToken || projection.verified.length === 0) {
        return { conflict: true };
      }
      // Allocate from visible snapshot rows, not a sequence: rollbacks must
      // restore availability. The topic lock serializes allocation; the unique
      // (topicId, version) constraint is the final storage backstop.
      const row = await db.briefSnapshot.create({
        data: {
          topicId: projection.topicId,
          version: projection.snapshots.reduce((max, snapshot) => Math.max(max, snapshot.version), 0) + 1,
          direction: input.direction.trim(),
          evidence: projection.verified.map(evidence => ({ ...evidence })),
        },
      });
      const snapshot: StoredSnapshot = {
        id: row.id,
        topicId: row.topicId,
        version: row.version,
        direction: row.direction,
        evidence: storedEvidence(row.evidence),
      };
      // The consistent state read under the lock plus our own appended row;
      // no second live read can mix later evidence into the returned view.
      return projectBriefView({ ...projection, snapshots: [...projection.snapshots, snapshot] });
    });
  }

  private async readBriefProjection(db: PrismaClient, topicId: string): Promise<BriefProjection | null> {
    // Join in one statement: the claims and the snapshots of one topic are
    // then read from the same consistent view of the database.
    const topic = await db.topic.findUnique({
      relationLoadStrategy: "join",
      where: { id: topicId },
      select: {
        id: true,
        sources: {
          select: {
            id: true,
            kind: true,
            value: true,
            claims: {
              select: {
                id: true,
                sourceId: true,
                text: true,
                status: true,
                verificationLosses: true,
                seq: true,
              },
            },
          },
        },
        briefSnapshots: {
          select: { id: true, topicId: true, version: true, direction: true, evidence: true },
        },
      },
    });
    if (!topic) return null;
    const claims = topic.sources
      .flatMap(source => source.claims.map(claim => ({ ...claim, source })))
      .sort((a, b) => a.seq - b.seq);
    const verified: StoredEvidence[] = claims
      .filter(claim => claim.status === "verified")
      .map(claim => ({
        claimId: claim.id,
        text: claim.text,
        sourceId: claim.sourceId,
        kind: claim.source.kind as ResearchSource["kind"],
        value: claim.source.value,
        verificationLosses: claim.verificationLosses,
      }));
    const snapshots: StoredSnapshot[] = topic.briefSnapshots.map(row => ({
      id: row.id,
      topicId: row.topicId,
      version: row.version,
      direction: row.direction,
      evidence: storedEvidence(row.evidence),
    }));
    return {
      topicId: topic.id,
      verified,
      openCount: claims.filter(claim => claim.status === "open").length,
      disputedCount: claims.filter(claim => claim.status === "disputed").length,
      snapshots,
      liveLosses: new Map(claims.map(claim => [claim.id, claim.verificationLosses])),
    };
  }

  /**
   * Locks the topic row every brief write shares: a competing status
   * transition or snapshot freeze on the same topic waits for this
   * transaction to finish. Nothing is locked for a topic that is not stored.
   */
  private async lockTopic(db: PrismaClient, topicId: string): Promise<void> {
    // Raw SQL is not schema-qualified by Prisma, so name the schema here.
    const topics = this.schema === undefined
      ? '"topics"'
      : `${quoteIdentifier(this.schema)}."topics"`;
    await db.$queryRawUnsafe(
      `SELECT "id" FROM ${topics} WHERE "id" = $1::uuid FOR UPDATE`,
      topicId,
    );
  }
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** One stored JSONB evidence value as the private shape it was frozen with. */
function storedEvidence(value: Prisma.JsonValue): StoredEvidence[] {
  if (!Array.isArray(value)) {
    throw new TypeError("Stored brief evidence must be an array");
  }
  return value.map((entry) => {
    const fields = entry !== null && typeof entry === "object" && !Array.isArray(entry)
      ? (entry as Record<string, Prisma.JsonValue>)
      : {};
    const { claimId, text, sourceId, kind, value: citation, verificationLosses } = fields;
    if (
      typeof claimId !== "string" ||
      typeof text !== "string" ||
      typeof sourceId !== "string" ||
      (kind !== "url" && kind !== "citation") ||
      typeof citation !== "string" ||
      typeof verificationLosses !== "number" ||
      !Number.isInteger(verificationLosses) ||
      verificationLosses < 0
    ) {
      throw new TypeError("Stored brief evidence entry is malformed");
    }
    return {
      claimId,
      text,
      sourceId,
      kind,
      value: citation,
      verificationLosses,
    };
  });
}

/** One stored decision status as the public union it must belong to. */
function storedEditorialStatus(value: string): EditorialState["status"] {
  if (value === "In review" || value === "Approved" || value === "Changes requested") {
    return value;
  }
  throw new TypeError(`Stored editorial decision status is unknown: ${value}`);
}

/** A PostgreSQL quoted identifier: doubling embedded quotes keeps it exact. */
function quoteIdentifier(name: string): string {
  return `"${name.replaceAll('"', '""')}"`;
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
