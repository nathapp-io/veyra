/**
 * The PostgreSQL half of backup and restore: the export that reads one
 * snapshot of an installation, and the restore that applies one archive in one
 * transaction. The codec above this module carries the record bytes; a store
 * only has to write its whole state as records and build its whole state from
 * them, which is what these two functions do.
 *
 * A record never carries a worker lease or a lease deadline. A job the store
 * reads as running is written with the public state interrupted, and a
 * restored interrupted job is stored in the one form this store reads back as
 * interrupted: a render job as running with no lease, and a narration or
 * preview job as running with a fresh placeholder lease whose deadline has
 * already passed, because the schema requires a lease on every running row of
 * those two tables. A motion job stores interrupted as its own state.
 *
 * The transient studio runs, their candidates and their consent receipts are
 * in no archive at all: an export never reads those two tables, and a restore
 * clears them inside its own transaction so no lease they handed out outlives
 * the editorial state the restore installed.
 */
import { randomUUID } from "node:crypto";
import type { ITransactionManager } from "@nathapp/nestjs-data";
import type {
  Claim,
  EditorialState,
  Format,
  MediaSelection,
  MotionBeat,
  MotionWorkflow,
  NarrationBeat,
  NarrationVoice,
  OutputKind,
  PreviewBoard,
  PreviewErrorCode,
  PreviewNarrationTakeIds,
  PreviewSoundtrack,
  Style,
} from "@veyra/contracts";
import type { BrandGuide } from "@veyra/contracts";
import { brandNameKey, guideOf } from "../brands/brand-profile";
import { Prisma, PrismaClient } from "../../generated/prisma/client.js";
import type { StoredEvidence } from "../topics/brief-view";
import { storedPreviewBoard } from "../topics/preview-view";
import { TopicStorageUnavailableError } from "../topics/topic-store";
import {
  BackupInvalidError,
  type BackupBriefRow,
  type BackupCounts,
  type BackupDecisionRow,
  type BackupMotionState,
  type BackupNarrationState,
  type BackupPreviewState,
  type BackupRecord,
  type BackupRenderJobRow,
  type BackupRenderState,
  type BackupRevisionRow,
  type BackupSourceRow,
} from "./backup-records";
import { readStoredFile, streamTransaction } from "./backup-stream";
import { emptyBackupCounts, type RestoreResult } from "./backup-store";

/**
 * The advisory lock key one restore takes for its whole transaction, with a
 * nonblocking attempt: a restore that finds the key held conflicts instead of
 * waiting. Any fixed value works as long as nothing else in the database uses
 * it; the key is exported so a case can hold it. The render, narration,
 * preview and motion claims use their own keys, so a restore never waits for
 * a claim.
 */
export const BACKUP_RESTORE_LOCK_KEY = 0x76657976;

/**
 * The transaction one export or restore runs in lasts far longer than the
 * five-second default: an archive is read and written record by record, and
 * every statement of it is a separate query.
 */
const BACKUP_TX_TIMEOUT_MS = 10 * 60_000;

/** Waiting for a pooled connection is separate from the work of the archive. */
const BACKUP_TX_MAX_WAIT_MS = 10_000;

/**
 * One export reads from one snapshot: the repeatable-read transaction gives
 * every statement of it the same view of the database, so a write that lands
 * after the first record was pulled is absent from the rest of the export.
 */
const EXPORT_TX_OPTIONS = {
  isolationLevel: "RepeatableRead",
  timeout: BACKUP_TX_TIMEOUT_MS,
  maxWait: BACKUP_TX_MAX_WAIT_MS,
} as const;

/**
 * One restore runs in one transaction, read committed: it takes the restore
 * lock first and then reads the installation a competing restore just
 * committed, which a repeatable-read snapshot taken before the lock would not
 * see.
 */
const RESTORE_TX_OPTIONS = {
  timeout: BACKUP_TX_TIMEOUT_MS,
  maxWait: BACKUP_TX_MAX_WAIT_MS,
} as const;

/**
 * The deadline of the placeholder lease a restored interrupted narration or
 * preview job carries. The schema requires a lease and a deadline on every
 * running row of those two tables, while the projections read a running row
 * whose deadline has passed as interrupted: the epoch is earlier than any
 * clock the store ever reads.
 */
const PLACEHOLDER_LEASE_DEADLINE = new Date(0);

/** Names one table for a raw statement, qualified by the configured schema. */
export type TableName = (name: string) => string;

/**
 * One entry of an archive: a record, or the read that completes a record whose
 * file is still in the database.
 */
type ArchiveEntry = BackupRecord | (() => Promise<BackupRecord>);

/**
 * Yields the records of one consistent view of the PostgreSQL store, grouped by
 * type in table order and in insertion order inside one type. The snapshot is
 * taken when iteration starts, so a write that lands after the first record was
 * pulled is absent from the rest of the export.
 *
 * Every row is read before the first record is yielded, but files are not:
 * each one is read when its record is due, so an export holds one file at a
 * time however large the installation is. A storage failure rejects the
 * iteration with the public unavailability error.
 */
export function exportPrismaBackup(
  tx: ITransactionManager,
  table: TableName,
): AsyncIterable<BackupRecord> {
  return {
    async *[Symbol.asyncIterator](): AsyncGenerator<BackupRecord> {
      const records = streamTransaction<BackupRecord>(tx, EXPORT_TX_OPTIONS, async (emit) => {
        const db = tx.getClient<PrismaClient>();
        for (const entry of await archiveEntries(db, table)) {
          await emit(typeof entry === "function" ? await entry() : entry);
        }
      });
      try {
        yield* records;
      } catch {
        // The driver error is discarded: only the fixed public message remains.
        throw new TopicStorageUnavailableError();
      }
    },
  };
}

/**
 * Applies one archive to an empty PostgreSQL installation: every record or
 * none. Resolves to the count of applied records of every type, or to a
 * conflict without pulling a record when the store holds any topic or another
 * restore already runs. When the record iteration throws, that same error
 * rejects and the transaction rolls back, so the store holds no topic.
 */
export async function restorePrismaBackup(
  records: AsyncIterable<BackupRecord>,
  tx: ITransactionManager,
): Promise<RestoreResult> {
  // The caller's own stream failure leaves the store through this holder, so
  // it is told apart from a statement failure of the restore itself.
  const stream: { failed: boolean; cause: unknown } = { failed: false, cause: undefined };
  try {
    return await tx.run(async () => {
      const db = tx.getClient<PrismaClient>();
      // Two restores never both succeed: one restore holds the
      // transaction-scoped advisory lock for its whole transaction, and a
      // second that finds it taken conflicts at once instead of waiting for
      // the installation to change. Waiting would make an overlapping restore
      // of an empty archive succeed after the first committed nothing, and
      // would hold the lock query against the pool's own query timeout.
      const lock = await db.$queryRawUnsafe<{ locked: boolean }[]>(
        "SELECT pg_try_advisory_xact_lock($1::bigint) AS locked",
        BACKUP_RESTORE_LOCK_KEY,
      );
      if (lock[0]?.locked !== true) return { conflict: true };
      // A restore is accepted only by an installation holding no topic at all,
      // archived ones included, and no brand.
      if ((await db.topic.count()) > 0 || (await db.brandProfile.count()) > 0) return { conflict: true };
      // Transient studio runs, their candidates and their consent receipts are
      // private to the installation that started them and appear in no
      // archive. Their removal commits in this same transaction as the
      // installed rows, so every lease a run handed out is fenced by exactly
      // the commit that replaced the editorial state, and a refused or failed
      // restore leaves the runs and their generations untouched. Requests name
      // their run, so they go first.
      await db.studioRequest.deleteMany();
      await db.studioRun.deleteMany();
      // Restored work is no news, so notices start off.
      await db.telegramNotice.deleteMany();

      const seen = emptySeenRecords();
      const counts = emptyBackupCounts();
      let iterator: AsyncIterator<BackupRecord>;
      try {
        // The iterable is opened only once the installation is known empty: a
        // conflicting restore never pulls a record.
        iterator = records[Symbol.asyncIterator]();
      } catch (error) {
        stream.failed = true;
        stream.cause = error;
        throw error;
      }
      for (;;) {
        let next: IteratorResult<BackupRecord>;
        try {
          next = await iterator.next();
        } catch (error) {
          // The caller's own stream failure is rethrown as it is below.
          stream.failed = true;
          stream.cause = error;
          throw error;
        }
        if (next.done) break;
        await applyRecord(db, next.value, seen, counts);
      }
      return counts;
    }, RESTORE_TX_OPTIONS);
  } catch (error) {
    if (stream.failed && error === stream.cause) throw error;
    if (error instanceof BackupInvalidError) throw error;
    // The one database error code the driver wrapper preserves is the unique
    // violation: a record sequence that breaks a unique key names a row the
    // archive already carried.
    if (isUniqueViolation(error)) throw new BackupInvalidError("reference");
    throw new TopicStorageUnavailableError();
  }
}

/**
 * The entries of one installation, in table order and in insertion order
 * inside one type. Every row is copied into fresh plain values, and a row with
 * a file becomes the read that completes it.
 */
async function archiveEntries(db: PrismaClient, table: TableName): Promise<ArchiveEntry[]> {
  const records: ArchiveEntry[] = [];

  for (const row of await db.brandProfile.findMany({ orderBy: { seq: "asc" } })) {
    records.push({
      type: "brand",
      row: { id: row.id, name: row.name, revision: row.revision, ...guideOf(row.guide as unknown as BrandGuide) },
    });
  }

  for (const row of await db.topic.findMany({
    orderBy: { seq: "asc" },
    select: { id: true, title: true, format: true, style: true, archived: true, brandId: true },
  })) {
    records.push({
      type: "topic",
      row: {
        id: row.id,
        title: row.title,
        format: row.format as Format,
        style: row.style as Style | null,
        archived: row.archived,
        ...(row.brandId === null ? {} : { brandId: row.brandId }),
      },
    });
  }

  for (const row of await db.researchSource.findMany({
    orderBy: { seq: "asc" },
    select: { id: true, topicId: true, kind: true, value: true },
  })) {
    records.push({
      type: "source",
      row: {
        id: row.id,
        topicId: row.topicId,
        kind: row.kind as BackupSourceRow["kind"],
        value: row.value,
      },
    });
  }

  for (const row of await db.claim.findMany({
    orderBy: { seq: "asc" },
    select: { id: true, topicId: true, sourceId: true, text: true, status: true, verificationLosses: true },
  })) {
    records.push({
      type: "claim",
      row: {
        id: row.id,
        topicId: row.topicId,
        sourceId: row.sourceId,
        text: row.text,
        status: row.status as Claim["status"],
        verificationLosses: row.verificationLosses,
      },
    });
  }

  for (const row of await db.briefSnapshot.findMany({
    orderBy: [{ topicId: "asc" }, { version: "asc" }],
    select: { id: true, topicId: true, version: true, direction: true, evidence: true },
  })) {
    const brief: BackupBriefRow = {
      id: row.id,
      topicId: row.topicId,
      version: row.version,
      direction: row.direction,
      evidence: evidenceRows(row.evidence),
    };
    records.push({ type: "brief", row: brief });
  }

  for (const row of await db.outputRevision.findMany({
    orderBy: [{ topicId: "asc" }, { kind: "asc" }, { version: "asc" }],
    select: { id: true, topicId: true, snapshotId: true, kind: true, version: true, text: true },
  })) {
    const revision: BackupRevisionRow = {
      id: row.id,
      topicId: row.topicId,
      snapshotId: row.snapshotId,
      kind: row.kind as OutputKind,
      version: row.version,
      text: row.text,
    };
    records.push({ type: "revision", row: revision });
  }

  for (const row of await db.editorialDecision.findMany({
    orderBy: { revisionId: "asc" },
    select: { revisionId: true, status: true, note: true },
  })) {
    const decision: BackupDecisionRow = {
      revisionId: row.revisionId,
      status: row.status as EditorialState["status"],
      note: row.note,
    };
    records.push({ type: "decision", row: decision });
  }

  for (const row of await db.mediaAsset.findMany({
    orderBy: { seq: "asc" },
    select: { id: true, topicId: true, name: true, mime: true, size: true, rights: true },
  })) {
    records.push(async () => ({
      type: "media",
      row: {
        id: row.id,
        topicId: row.topicId,
        name: row.name,
        mime: row.mime,
        size: row.size,
        rights: row.rights,
        bytesBase64: await readStoredFile(db, {
          table: table("media_assets"),
          column: "bytes",
          key: "id",
          id: row.id,
        }),
      },
    }));
  }

  for (const row of await db.mediaSlot.findMany({
    orderBy: [{ topicId: "asc" }, { revisionId: "asc" }, { slot: "asc" }],
    select: { topicId: true, revisionId: true, slot: true, assetId: true },
  })) {
    records.push({
      type: "slot",
      row: {
        topicId: row.topicId,
        revisionId: row.revisionId,
        slot: row.slot as MediaSelection["slot"],
        assetId: row.assetId,
      },
    });
  }

  for (const row of await db.renderJob.findMany({
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: {
      id: true,
      topicId: true,
      revisionId: true,
      dedupeKey: true,
      hookAssetId: true,
      setupAssetId: true,
      changeAssetId: true,
      resultAssetId: true,
      takeawayAssetId: true,
      audioAssetId: true,
      state: true,
      progress: true,
      receiptVersion: true,
      createdAt: true,
    },
  })) {
    records.push({
      type: "renderJob",
      row: {
        id: row.id,
        topicId: row.topicId,
        revisionId: row.revisionId,
        slots: {
          Hook: row.hookAssetId,
          Setup: row.setupAssetId,
          Change: row.changeAssetId,
          Result: row.resultAssetId,
          Takeaway: row.takeawayAssetId,
          Audio: row.audioAssetId,
        },
        state: archiveRenderState(row.state),
        progress: storedProgress(row.progress),
        receipt: row.receiptVersion === null
          ? null
          : { version: storedReceiptVersion(row.receiptVersion), jobId: row.id },
        dedupeKey: row.dedupeKey,
        createdAt: row.createdAt.toISOString(),
      },
    });
  }

  for (const row of await db.narrationTake.findMany({
    orderBy: [{ queuedAt: "asc" }, { id: "asc" }],
    select: {
      id: true,
      topicId: true,
      revisionId: true,
      beat: true,
      line: true,
      voice: true,
      seed: true,
      speed: true,
      state: true,
      queuedAt: true,
    },
  })) {
    records.push(async () => ({
      type: "narrationTake",
      row: {
        id: row.id,
        topicId: row.topicId,
        revisionId: row.revisionId,
        beat: row.beat === "Continuous" ? row.beat : row.beat as NarrationBeat,
        line: row.line,
        voice: row.voice as NarrationVoice,
        seed: row.seed,
        ...(row.speed === 100 ? {} : { speed: row.speed }),
        state: archiveNarrationState(row.state),
        queuedAt: row.queuedAt.toISOString(),
        // Only a ready take stores a recording, as its table requires.
        audioBase64: row.state !== "ready"
          ? null
          : await readStoredFile(db, {
              table: table("narration_takes"),
              column: "audio",
              key: "id",
              id: row.id,
            }),
      },
    }));
  }

  for (const row of await db.narrationSelection.findMany({
    orderBy: [{ topicId: "asc" }, { revisionId: "asc" }, { beat: "asc" }],
    select: { topicId: true, revisionId: true, beat: true, takeId: true },
  })) {
    records.push({
      type: "narrationSelection",
      row: {
        topicId: row.topicId,
        revisionId: row.revisionId,
        beat: row.beat as NarrationBeat,
        takeId: row.takeId,
      },
    });
  }

  const previewJobs = await db.previewJob.findMany({
    orderBy: { seq: "asc" },
    select: {
      id: true,
      topicId: true,
      revisionId: true,
      dedupeKey: true,
      rendererVersion: true,
      board: true,
      hookVisualId: true,
      setupVisualId: true,
      changeVisualId: true,
      resultVisualId: true,
      takeawayVisualId: true,
      soundtrackKind: true,
      audioAssetId: true,
      hookTakeId: true,
      setupTakeId: true,
      changeTakeId: true,
      resultTakeId: true,
      takeawayTakeId: true,
      state: true,
      error: true,
    },
  });
  for (const row of previewJobs) {
    records.push({
      type: "previewJob",
      row: {
        id: row.id,
        topicId: row.topicId,
        revisionId: row.revisionId,
        rendererVersion: row.rendererVersion,
        board: storedPreviewBoard(row.board),
        visuals: [
          row.hookVisualId,
          row.setupVisualId,
          row.changeVisualId,
          row.resultVisualId,
          row.takeawayVisualId,
        ],
        soundtrack: storedSoundtrack(row),
        state: archivePreviewState(row.state),
        error: row.error as PreviewErrorCode | null,
        dedupeKey: row.dedupeKey,
      },
    });
  }

  for (const row of await db.previewRequest.findMany({
    orderBy: [{ topicId: "asc" }, { revisionId: "asc" }, { requestId: "asc" }],
    select: { topicId: true, revisionId: true, requestId: true, payloadKey: true, jobId: true },
  })) {
    records.push({
      type: "previewRequest",
      row: {
        topicId: row.topicId,
        revisionId: row.revisionId,
        requestId: row.requestId,
        payloadKey: row.payloadKey,
        jobId: row.jobId,
      },
    });
  }

  // The artifacts of one job travel beside the job itself: its video first,
  // then its captions, as the store wrote them.
  const artifactKinds = new Map<string, Set<string>>();
  for (const row of await db.previewArtifact.findMany({ select: { jobId: true, kind: true } })) {
    const kinds = artifactKinds.get(row.jobId.toLowerCase()) ?? new Set<string>();
    kinds.add(row.kind);
    artifactKinds.set(row.jobId.toLowerCase(), kinds);
  }
  for (const job of previewJobs) {
    for (const kind of ["video", "captions"] as const) {
      if (artifactKinds.get(job.id.toLowerCase())?.has(kind) !== true) continue;
      records.push(async () => ({
        type: "previewArtifact",
        row: {
          topicId: job.topicId,
          jobId: job.id,
          kind,
          bytesBase64: await readStoredFile(db, {
            table: table("preview_artifacts"),
            column: "bytes",
            key: "jobId",
            id: job.id,
            kind,
          }),
        },
      }));
    }
  }

  for (const row of await db.previewDecision.findMany({
    orderBy: { jobId: "asc" },
    select: { jobId: true, status: true, note: true, positionMs: true },
  })) {
    records.push({
      type: "previewDecision",
      row: {
        jobId: row.jobId,
        status: row.status as "Approved" | "Changes requested",
        note: row.note,
        positionMs: row.positionMs,
      },
    });
  }

  const motionJobs = await db.motionJob.findMany({
    orderBy: { seq: "asc" },
    select: {
      id: true,
      topicId: true,
      revisionId: true,
      beat: true,
      sourceAssetId: true,
      direction: true,
      seed: true,
      workflow: true,
      state: true,
      assetId: true,
      requestId: true,
      requestKey: true,
    },
  });
  for (const row of motionJobs) {
    records.push({
      type: "motionJob",
      row: {
        id: row.id,
        topicId: row.topicId,
        revisionId: row.revisionId,
        beat: row.beat as MotionBeat,
        sourceAssetId: row.sourceAssetId,
        direction: row.direction,
        seed: row.seed,
        workflow: row.workflow as MotionWorkflow,
        state: archiveMotionState(row.state),
        assetId: row.assetId,
        requestId: row.requestId,
        requestKey: row.requestKey,
      },
    });
  }

  for (const row of await db.motionCandidate.findMany({
    orderBy: { jobId: "asc" },
    select: { topicId: true, jobId: true },
  })) {
    records.push(async () => ({
      type: "motionCandidate",
      row: {
        topicId: row.topicId,
        jobId: row.jobId,
        bytesBase64: await readStoredFile(db, {
          table: table("motion_candidates"),
          column: "bytes",
          key: "jobId",
          id: row.jobId,
        }),
      },
    }));
  }

  return records;
}

/** The identities and references one restore has already applied. */
interface SeenRecords {
  brands: Set<string>;
  topics: Set<string>;
  sources: Map<string, string>;
  claims: Set<string>;
  briefs: Map<string, string>;
  briefVersions: Set<string>;
  revisions: Map<string, string>;
  revisionVersions: Set<string>;
  decisions: Set<string>;
  media: Map<string, string>;
  slots: Set<string>;
  renderJobs: Set<string>;
  takes: Map<string, string>;
  selections: Set<string>;
  previewJobs: Map<string, { topicId: string; revisionId: string }>;
  previewRequests: Set<string>;
  previewArtifacts: Set<string>;
  previewDecisions: Set<string>;
  motionJobs: Map<string, string>;
  motionCandidates: Set<string>;
}

function emptySeenRecords(): SeenRecords {
  return {
    brands: new Set(),
    topics: new Set(),
    sources: new Map(),
    claims: new Set(),
    briefs: new Map(),
    briefVersions: new Set(),
    revisions: new Map(),
    revisionVersions: new Set(),
    decisions: new Set(),
    media: new Map(),
    slots: new Set(),
    renderJobs: new Set(),
    takes: new Map(),
    selections: new Set(),
    previewJobs: new Map(),
    previewRequests: new Set(),
    previewArtifacts: new Set(),
    previewDecisions: new Set(),
    motionJobs: new Map(),
    motionCandidates: new Set(),
  };
}

/** One record's identity, as UUID columns compare it. */
function canonical(id: string): string {
  return id.toLowerCase();
}

/** One composite identity, serialized so no field can spill into another. */
function compositeKey(...parts: (string | number)[]): string {
  return JSON.stringify(parts);
}

/** A reference no earlier record satisfied: the whole restore is refused. */
function referenceFailure(): never {
  throw new BackupInvalidError("reference");
}

/** One identity that must not repeat inside one archive. */
function firstOccurrence<T>(seen: Set<T>, identity: T): void {
  if (seen.has(identity)) referenceFailure();
  seen.add(identity);
}

/**
 * Applies one record as its own statement. Every reference is checked against
 * the records already applied, so a sequence that names a row the archive
 * never carried fails the whole restore before its row is written.
 */
async function applyRecord(
  db: PrismaClient,
  record: BackupRecord,
  seen: SeenRecords,
  counts: BackupCounts,
): Promise<void> {
  switch (record.type) {
    case "brand": {
      const { id, name, revision, ...guide } = record.row;
      firstOccurrence(seen.brands, canonical(id));
      await db.brandProfile.create({
        data: { id, name, nameKey: brandNameKey(name), revision, guide: guideOf(guide) as unknown as Prisma.InputJsonObject },
      });
      break;
    }
    case "topic": {
      const row = record.row;
      if (row.brandId !== undefined && !seen.brands.has(canonical(row.brandId))) referenceFailure();
      const id = canonical(row.id);
      firstOccurrence(seen.topics, id);
      await db.topic.create({
        data: {
          id: row.id,
          title: row.title,
          format: row.format,
          style: row.style,
          archived: row.archived,
          brandId: row.brandId ?? null,
        },
      });
      break;
    }
    case "source": {
      const row = record.row;
      const id = canonical(row.id);
      const topicId = canonical(row.topicId);
      if (seen.sources.has(id)) referenceFailure();
      if (!seen.topics.has(topicId)) referenceFailure();
      await db.researchSource.create({
        data: { id: row.id, topicId: row.topicId, kind: row.kind, value: row.value },
      });
      seen.sources.set(id, topicId);
      break;
    }
    case "claim": {
      const row = record.row;
      const topicId = canonical(row.topicId);
      firstOccurrence(seen.claims, canonical(row.id));
      if (!seen.topics.has(topicId)) referenceFailure();
      if (seen.sources.get(canonical(row.sourceId)) !== topicId) referenceFailure();
      await db.claim.create({
        data: {
          id: row.id,
          topicId: row.topicId,
          sourceId: row.sourceId,
          text: row.text,
          status: row.status,
          verificationLosses: row.verificationLosses,
        },
      });
      break;
    }
    case "brief": {
      const row = record.row;
      const id = canonical(row.id);
      const topicId = canonical(row.topicId);
      const version = compositeKey(topicId, row.version);
      if (seen.briefs.has(id) || seen.briefVersions.has(version)) referenceFailure();
      if (!seen.topics.has(topicId)) referenceFailure();
      await db.briefSnapshot.create({
        data: {
          id: row.id,
          topicId: row.topicId,
          version: row.version,
          direction: row.direction,
          evidence: row.evidence as unknown as Prisma.InputJsonValue,
        },
      });
      seen.briefs.set(id, topicId);
      seen.briefVersions.add(version);
      break;
    }
    case "revision": {
      const row = record.row;
      const id = canonical(row.id);
      const topicId = canonical(row.topicId);
      const version = compositeKey(topicId, row.kind, row.version);
      if (seen.revisions.has(id) || seen.revisionVersions.has(version)) referenceFailure();
      if (seen.briefs.get(canonical(row.snapshotId)) !== topicId) referenceFailure();
      await db.outputRevision.create({
        data: {
          id: row.id,
          topicId: row.topicId,
          snapshotId: row.snapshotId,
          kind: row.kind,
          version: row.version,
          text: row.text,
        },
      });
      seen.revisions.set(id, topicId);
      seen.revisionVersions.add(version);
      break;
    }
    case "decision": {
      const row = record.row;
      const revisionId = canonical(row.revisionId);
      firstOccurrence(seen.decisions, revisionId);
      if (!seen.revisions.has(revisionId)) referenceFailure();
      await db.editorialDecision.create({
        data: { revisionId: row.revisionId, status: row.status, note: row.note },
      });
      break;
    }
    case "media": {
      const row = record.row;
      const id = canonical(row.id);
      const topicId = canonical(row.topicId);
      if (seen.media.has(id)) referenceFailure();
      if (!seen.topics.has(topicId)) referenceFailure();
      await db.mediaAsset.create({
        data: {
          id: row.id,
          topicId: row.topicId,
          name: row.name,
          mime: row.mime,
          size: row.size,
          rights: row.rights,
          bytes: Buffer.from(row.bytesBase64, "base64"),
        },
      });
      seen.media.set(id, topicId);
      break;
    }
    case "slot": {
      const row = record.row;
      const topicId = canonical(row.topicId);
      const revisionId = canonical(row.revisionId);
      firstOccurrence(seen.slots, compositeKey(revisionId, row.slot));
      if (seen.revisions.get(revisionId) !== topicId) referenceFailure();
      if (seen.media.get(canonical(row.assetId)) !== topicId) referenceFailure();
      await db.mediaSlot.create({
        data: {
          topicId: row.topicId,
          revisionId: row.revisionId,
          slot: row.slot,
          assetId: row.assetId,
        },
      });
      break;
    }
    case "renderJob": {
      const row = record.row;
      const id = canonical(row.id);
      const topicId = canonical(row.topicId);
      firstOccurrence(seen.renderJobs, id);
      if (seen.revisions.get(canonical(row.revisionId)) !== topicId) referenceFailure();
      for (const assetId of renderSlotAssets(row.slots)) {
        if (assetId !== null && seen.media.get(canonical(assetId)) !== topicId) referenceFailure();
      }
      await db.renderJob.create({
        data: {
          id: row.id,
          topicId: row.topicId,
          revisionId: row.revisionId,
          dedupeKey: row.dedupeKey,
          hookAssetId: row.slots.Hook,
          setupAssetId: row.slots.Setup,
          changeAssetId: row.slots.Change,
          resultAssetId: row.slots.Result,
          takeawayAssetId: row.slots.Takeaway,
          audioAssetId: row.slots.Audio,
          // An interrupted render job is stored as a running attempt with no
          // lease: it reads as interrupted and the next claim takes it.
          state: row.state === "interrupted" ? "running" : row.state,
          progress: row.progress,
          lease: null,
          leaseExpiresAt: null,
          receiptVersion: row.receipt === null ? null : row.receipt.version,
          createdAt: new Date(row.createdAt),
        },
      });
      break;
    }
    case "narrationTake": {
      const row = record.row;
      const topicId = canonical(row.topicId);
      if (seen.takes.has(canonical(row.id))) referenceFailure();
      if (seen.revisions.get(canonical(row.revisionId)) !== topicId) referenceFailure();
      const state = row.state === "interrupted" ? "running" : row.state;
      const lease = state === "running" ? randomUUID() : null;
      await db.narrationTake.create({
        data: {
          id: row.id,
          topicId: row.topicId,
          revisionId: row.revisionId,
          beat: row.beat,
          line: row.line,
          voice: row.voice,
          seed: row.seed,
          speed: row.speed ?? 100,
          state,
          lease,
          leaseExpiresAt: lease === null ? null : PLACEHOLDER_LEASE_DEADLINE,
          audio: row.audioBase64 === null ? null : Buffer.from(row.audioBase64, "base64"),
          queuedAt: new Date(row.queuedAt),
        },
      });
      seen.takes.set(canonical(row.id), topicId);
      break;
    }
    case "narrationSelection": {
      const row = record.row;
      const topicId = canonical(row.topicId);
      const revisionId = canonical(row.revisionId);
      firstOccurrence(seen.selections, compositeKey(revisionId, row.beat));
      if (seen.revisions.get(revisionId) !== topicId) referenceFailure();
      if (seen.takes.get(canonical(row.takeId)) !== topicId) referenceFailure();
      await db.narrationSelection.create({
        data: {
          topicId: row.topicId,
          revisionId: row.revisionId,
          beat: row.beat,
          takeId: row.takeId,
        },
      });
      break;
    }
    case "previewJob": {
      const row = record.row;
      const id = canonical(row.id);
      const topicId = canonical(row.topicId);
      const revisionId = canonical(row.revisionId);
      if (seen.previewJobs.has(id)) referenceFailure();
      if (seen.revisions.get(revisionId) !== topicId) referenceFailure();
      for (const assetId of row.visuals) {
        if (assetId !== null && seen.media.get(canonical(assetId)) !== topicId) referenceFailure();
      }
      if (
        row.soundtrack.kind === "wav" &&
        seen.media.get(canonical(row.soundtrack.assetId)) !== topicId
      ) {
        referenceFailure();
      }
      if (row.soundtrack.kind === "narration") {
        for (const takeId of row.soundtrack.takeIds) {
          if (seen.takes.get(canonical(takeId)) !== topicId) referenceFailure();
        }
      }
      const state = row.state === "interrupted" ? "running" : row.state;
      const lease = state === "running" ? randomUUID() : null;
      await db.previewJob.create({
        data: {
          id: row.id,
          topicId: row.topicId,
          revisionId: row.revisionId,
          dedupeKey: row.dedupeKey,
          rendererVersion: row.rendererVersion,
          board: boardValue(row.board),
          hookVisualId: row.visuals[0],
          setupVisualId: row.visuals[1],
          changeVisualId: row.visuals[2],
          resultVisualId: row.visuals[3],
          takeawayVisualId: row.visuals[4],
          soundtrackKind: row.soundtrack.kind,
          audioAssetId: row.soundtrack.kind === "wav" ? row.soundtrack.assetId : null,
          hookTakeId: soundtrackTake(row.soundtrack, 0),
          setupTakeId: soundtrackTake(row.soundtrack, 1),
          changeTakeId: soundtrackTake(row.soundtrack, 2),
          resultTakeId: soundtrackTake(row.soundtrack, 3),
          takeawayTakeId: soundtrackTake(row.soundtrack, 4),
          state,
          error: row.error,
          lease,
          leaseExpiresAt: lease === null ? null : PLACEHOLDER_LEASE_DEADLINE,
        },
      });
      seen.previewJobs.set(id, { topicId, revisionId });
      break;
    }
    case "previewRequest": {
      const row = record.row;
      const topicId = canonical(row.topicId);
      const revisionId = canonical(row.revisionId);
      firstOccurrence(seen.previewRequests, compositeKey(revisionId, canonical(row.requestId)));
      const job = seen.previewJobs.get(canonical(row.jobId));
      if (job === undefined || job.topicId !== topicId || job.revisionId !== revisionId) {
        referenceFailure();
      }
      await db.previewRequest.create({
        data: {
          topicId: row.topicId,
          revisionId: row.revisionId,
          requestId: row.requestId,
          payloadKey: row.payloadKey,
          jobId: row.jobId,
        },
      });
      break;
    }
    case "previewArtifact": {
      const row = record.row;
      const topicId = canonical(row.topicId);
      const jobId = canonical(row.jobId);
      firstOccurrence(seen.previewArtifacts, compositeKey(jobId, row.kind));
      const job = seen.previewJobs.get(jobId);
      if (job === undefined || job.topicId !== topicId) referenceFailure();
      // Only the two artifact kinds a preview stores have a row; an archive
      // naming any other kind is counted and carries nothing to restore.
      if (row.kind === "video" || row.kind === "captions") {
        await db.previewArtifact.create({
          data: {
            topicId: row.topicId,
            jobId: row.jobId,
            kind: row.kind,
            bytes: Buffer.from(row.bytesBase64, "base64"),
          },
        });
      }
      break;
    }
    case "previewDecision": {
      const row = record.row;
      const jobId = canonical(row.jobId);
      firstOccurrence(seen.previewDecisions, jobId);
      if (!seen.previewJobs.has(jobId)) referenceFailure();
      await db.previewDecision.create({
        data: {
          jobId: row.jobId,
          status: row.status,
          note: row.note,
          positionMs: row.positionMs,
        },
      });
      break;
    }
    case "motionJob": {
      const row = record.row;
      const id = canonical(row.id);
      const topicId = canonical(row.topicId);
      if (seen.motionJobs.has(id)) referenceFailure();
      if (seen.revisions.get(canonical(row.revisionId)) !== topicId) referenceFailure();
      if (seen.media.get(canonical(row.sourceAssetId)) !== topicId) referenceFailure();
      if (row.assetId !== null && seen.media.get(canonical(row.assetId)) !== topicId) {
        referenceFailure();
      }
      await db.motionJob.create({
        data: {
          id: row.id,
          topicId: row.topicId,
          revisionId: row.revisionId,
          beat: row.beat,
          sourceAssetId: row.sourceAssetId,
          direction: row.direction,
          seed: row.seed,
          workflow: row.workflow,
          // The consent a motion job is admitted with is always the literal
          // true, so no archive carries it: every restored job stores it.
          allowTransfer: true,
          requestId: row.requestId,
          requestKey: row.requestKey,
          state: row.state,
          assetId: row.assetId,
          lease: null,
          leaseExpiresAt: null,
        },
      });
      seen.motionJobs.set(id, topicId);
      break;
    }
    case "motionCandidate": {
      const row = record.row;
      const topicId = canonical(row.topicId);
      const jobId = canonical(row.jobId);
      firstOccurrence(seen.motionCandidates, jobId);
      if (seen.motionJobs.get(jobId) !== topicId) referenceFailure();
      await db.motionCandidate.create({
        data: {
          topicId: row.topicId,
          jobId: row.jobId,
          bytes: Buffer.from(row.bytesBase64, "base64"),
        },
      });
      break;
    }
  }
  counts[record.type] += 1;
}

/** The six frozen asset ids of one archived render job, Audio last. */
function renderSlotAssets(slots: BackupRenderJobRow["slots"]): (string | null)[] {
  return [slots.Hook, slots.Setup, slots.Change, slots.Result, slots.Takeaway, slots.Audio];
}

/** The frozen board as the JSON value the job row stores. */
function boardValue(board: PreviewBoard): Prisma.InputJsonValue {
  return {
    style: board.style,
    scenes: board.scenes.map((scene) => ({
      seconds: scene.seconds,
      line: scene.line,
      caption: scene.caption,
      note: scene.note,
    })),
  };
}

/** One frozen narration take id, or null for the other soundtrack modes. */
function soundtrackTake(soundtrack: PreviewSoundtrack, index: number): string | null {
  return soundtrack.kind === "narration" ? soundtrack.takeIds[index] : null;
}

/** The frozen soundtrack the job columns hold: silent, one WAV or five takes. */
function storedSoundtrack(row: {
  id: string;
  soundtrackKind: string;
  audioAssetId: string | null;
  hookTakeId: string | null;
  setupTakeId: string | null;
  changeTakeId: string | null;
  resultTakeId: string | null;
  takeawayTakeId: string | null;
}): PreviewSoundtrack {
  if (row.soundtrackKind === "silent") return { kind: "silent" };
  if (row.soundtrackKind === "wav") {
    if (row.audioAssetId === null) {
      throw new TypeError(`WAV preview job ${row.id} has no frozen asset id`);
    }
    return { kind: "wav", assetId: row.audioAssetId };
  }
  if (row.soundtrackKind === "narration") {
    const takeIds = [
      row.hookTakeId,
      row.setupTakeId,
      row.changeTakeId,
      row.resultTakeId,
      row.takeawayTakeId,
    ];
    if (takeIds.some((id) => id === null)) {
      throw new TypeError(`Narration preview job ${row.id} has an unfrozen take`);
    }
    return { kind: "narration", takeIds: takeIds as PreviewNarrationTakeIds };
  }
  throw new TypeError(`Stored preview soundtrack kind is unknown: ${row.soundtrackKind}`);
}

/** One stored JSONB evidence column as the frozen rows every brief carries. */
function evidenceRows(value: Prisma.JsonValue): StoredEvidence[] {
  if (!Array.isArray(value)) {
    throw new TypeError("Stored brief evidence must be an array");
  }
  const rows: StoredEvidence[] = [];
  for (const entry of value) {
    if (entry === null || typeof entry !== "object" || Array.isArray(entry)) {
      throw new TypeError("Stored brief evidence entry is malformed");
    }
    const { claimId, text, sourceId, kind, value: citation, verificationLosses } =
      entry as Record<string, Prisma.JsonValue>;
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
    rows.push({ claimId, text, sourceId, kind, value: citation, verificationLosses });
  }
  return rows;
}

/** One stored render lifecycle state as the archive state it carries. */
function archiveRenderState(state: string): BackupRenderState {
  if (state === "queued" || state === "prepared") return state;
  if (state === "running") return "interrupted";
  throw new TypeError(`Stored render state is unknown: ${state}`);
}

/** One stored narration lifecycle state as the archive state it carries. */
function archiveNarrationState(state: string): BackupNarrationState {
  if (state === "queued" || state === "ready" || state === "failed") return state;
  if (state === "running") return "interrupted";
  throw new TypeError(`Stored narration state is unknown: ${state}`);
}

/** One stored preview lifecycle state as the archive state it carries. */
function archivePreviewState(state: string): BackupPreviewState {
  if (state === "queued" || state === "ready" || state === "failed") return state;
  if (state === "running") return "interrupted";
  throw new TypeError(`Stored preview state is unknown: ${state}`);
}

/** One stored motion lifecycle state as the archive state it carries. */
function archiveMotionState(state: string): BackupMotionState {
  if (state === "queued" || state === "interrupted" || state === "ready" || state === "failed") {
    return state;
  }
  if (state === "running") return "interrupted";
  throw new TypeError(`Stored motion state is unknown: ${state}`);
}

/** One stored render progress as the union the contract allows. */
function storedProgress(value: number): 0 | 50 | 100 {
  if (value === 0 || value === 50 || value === 100) return value;
  throw new TypeError(`Stored render progress is unknown: ${value}`);
}

/** One stored receipt version as the only version the contract defines. */
function storedReceiptVersion(value: number): 1 {
  if (value === 1) return value;
  throw new TypeError(`Stored render receipt version is unknown: ${value}`);
}

function isUniqueViolation(error: unknown): boolean {
  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    return error.code === "P2002";
  }
  // A raw driver unique violation reaches here if the client does not wrap it.
  return error instanceof Error && (error as Error & { code?: unknown }).code === "23505";
}
