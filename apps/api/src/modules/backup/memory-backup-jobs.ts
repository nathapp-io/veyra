import type { BrandProfile } from "@veyra/contracts";
/**
 * The media, slot and job records of the memory store's backup: the export
 * that writes them from one snapshot of the store, and the apply step that
 * turns one of those records back into staged store state. The editorial
 * records and the publication of a restore stay in memory-backup.ts.
 *
 * A job record never carries a lease or a lease deadline. A job the store
 * reads as running is written with the public state interrupted, and a
 * restored interrupted job is stored in the one form that store reads back as
 * interrupted: a render, narration or preview job as running with no live
 * lease, and a motion job as its own interrupted state.
 */
import type {
  MediaAsset,
  MediaImport,
  MediaSelection,
  PreviewBoard,
  PreviewSoundtrack,
  PreviewVisualIds,
  PreviewSlots,
} from "@veyra/contracts";
import type { StoredRevision } from "../topics/brief-view";
import { storedCutDecision } from "../topics/cut-review-view";
import type { StoredMotionJob } from "../topics/motion-view";
import type { StudioJobOwner, StudioRequest, StudioRun, StudioStepBody } from "../topics/studio-store";
import type {
  MemoryNarrationTake,
  MemoryPreviewArtifacts,
  MemoryPreviewJob,
  MemoryRenderJob,
  MemoryTopic,
} from "../topics/topic-storage.module";
import { BackupInvalidError, type BackupCounts, type BackupRecord } from "./backup-records";

/**
 * The insertion sequences a memory store handed out: preview and motion rows
 * order by them, as PostgreSQL rows order by their SERIAL columns. A restore
 * raises them past every row it restored, so new rows sort after restored ones.
 */
export interface MemorySequences {
  /** The last preview job insertion sequence handed out. */
  preview: number;
  /** The last motion job insertion sequence handed out. */
  motion: number;
}

/** The memory store state the backup reads and a restore replaces. */
export interface MemoryBackupState {
  /** Brands oldest first. */
  brands: BrandProfile[];
  /** Topics newest first, exactly as `list` reads them. */
  topics: MemoryTopic[];
  /** Lookups by the exact stored id, as every topic operation reads them. */
  byId: Map<string, MemoryTopic>;
  /** The private artifact pairs of ready preview jobs, keyed canonically. */
  previewArtifacts: Map<string, MemoryPreviewArtifacts>;
  /** The private candidate clip of every ready motion job, keyed canonically. */
  motionCandidates: Map<string, Buffer>;
  /** The insertion counters a restore raises past every restored job. */
  sequences: MemorySequences;
  /**
   * The transient studio runs, keyed by the canonical topic id their steps
   * lease against. No record of an archive ever carries one: the export
   * ignores this half of the state and a successful restore discards it, so no
   * lease a run handed out outlives the editorial state that replaced it.
   */
  studioRuns: Map<string, StudioRun[]>;
  /** Frozen studio submission receipts, keyed by the canonical request id. */
  studioRequests: Map<string, StudioRequest>;
  /** Immutable studio step bytes, discarded with the transient runs they belong to. */
  studioBodies: Map<string, StudioStepBody>;
  /** Indexed transient job owners, discarded with their runs. */
  studioJobs: Map<string, StudioJobOwner>;
}

/** One staged revision and the topic record that holds it. */
export interface StagedRevision {
  owner: MemoryTopic;
  revision: StoredRevision;
}

/** One staged media asset and the topic record that holds it. */
export interface StagedMedia {
  owner: MemoryTopic;
  meta: MediaAsset;
}

/** One staged preview job and the topic record that holds it. */
export interface StagedPreviewJob {
  owner: MemoryTopic;
  job: MemoryPreviewJob;
}

/**
 * The half-built installation one restore accumulates before it publishes.
 * The editorial records fill the topics and revisions; the media and job
 * records fill the rest, so every reference resolves to an earlier record.
 */
export interface MemoryRestoreStaging {
  /** Brands in archive order. */
  brands: BrandProfile[];
  /** Staged topics by canonical id, in restore order. */
  topics: Map<string, MemoryTopic>;
  /** The staged topics in the order their records arrived. */
  order: MemoryTopic[];
  /** Every staged revision by canonical id. */
  revisions: Map<string, StagedRevision>;
  /** Every staged media asset by canonical id. */
  media: Map<string, StagedMedia>;
  /** Every staged narration take by canonical id, with its topic. */
  takes: Map<string, MemoryTopic>;
  /** Every staged preview job by canonical id. */
  previewJobs: Map<string, StagedPreviewJob>;
  /** Every staged motion job by canonical id, with its topic. */
  motionJobs: Map<string, MemoryTopic>;
  /** The private artifact pairs of the restored ready preview jobs. */
  previewArtifacts: Map<string, MemoryPreviewArtifacts>;
  /** The private candidate clips of the restored ready motion jobs. */
  motionCandidates: Map<string, Buffer>;
  /** The count of applied records of every type. */
  counts: BackupCounts;
  /** The last preview insertion sequence assigned to a restored job. */
  previewSeq: number;
  /** The last motion insertion sequence assigned to a restored job. */
  motionSeq: number;
}

/** Every record type beyond the editorial six: media, slots and jobs. */
export type MediaAndJobRecord = Exclude<
  BackupRecord,
  { type: "topic" | "source" | "claim" | "brief" | "revision" | "decision" }
>;

/** A restore staging holding nothing yet, ready for the first record. */
export function emptyRestoreStaging(counts: BackupCounts): MemoryRestoreStaging {
  return {
    brands: [],
    topics: new Map(),
    order: [],
    revisions: new Map(),
    media: new Map(),
    takes: new Map(),
    previewJobs: new Map(),
    motionJobs: new Map(),
    previewArtifacts: new Map(),
    motionCandidates: new Map(),
    counts,
    previewSeq: 0,
    motionSeq: 0,
  };
}

/**
 * The media, slot and job records of one memory store, in table order and in
 * insertion order inside each type. Every row is copied into fresh plain
 * values, bytes included, so a write after the snapshot cannot change a
 * record the export already built.
 */
export function mediaAndJobRecords(state: MemoryBackupState): BackupRecord[] {
  // `topics` is newest first; insertion order is its reverse.
  const inserted = [...state.topics].reverse();
  const records: BackupRecord[] = [];
  // Preview and motion jobs order by one insertion sequence across the whole
  // store, not by their topic: a restore renumbers them in archive order, so
  // grouping them by topic would hand the next claim to the wrong job. The
  // topic travels beside each job for the records that name it.
  const previewJobs = inserted
    .flatMap((record) => record.previewJobs.map((job) => ({ topic: record, job })))
    .sort((left, right) => left.job.seq - right.job.seq);
  const motionJobs = inserted
    .flatMap((record) => record.motionJobs.map((job) => ({ topic: record, job })))
    .sort((left, right) => left.job.seq - right.job.seq);
  for (const record of inserted) {
    for (const asset of record.media) {
      records.push({
        type: "media",
        row: {
          id: asset.meta.id,
          topicId: record.topic.id,
          name: asset.meta.name,
          mime: asset.meta.mime,
          size: asset.meta.size,
          rights: asset.meta.rights,
          bytesBase64: asset.bytes.toString("base64"),
        },
      });
    }
  }
  for (const record of inserted) {
    for (const [revisionId, chosen] of record.slots) {
      for (const [slot, assetId] of chosen) {
        records.push({
          type: "slot",
          row: {
            topicId: record.topic.id,
            revisionId,
            slot: slot as MediaSelection["slot"],
            assetId,
          },
        });
      }
    }
  }
  for (const record of inserted) {
    for (const job of record.renderJobs) {
      records.push({
        type: "renderJob",
        row: {
          id: job.id,
          topicId: job.topicId,
          revisionId: job.revisionId,
          slots: { ...job.slots },
          state: job.state === "running" ? "interrupted" : job.state,
          progress: job.progress,
          receipt: job.receipt === null ? null : { ...job.receipt },
          dedupeKey: job.dedupeKey,
          createdAt: job.createdAt,
        },
      });
    }
  }
  for (const record of inserted) {
    for (const take of record.narrationTakes) {
      records.push({
        type: "narrationTake",
        row: {
          id: take.id,
          topicId: take.topicId,
          revisionId: take.revisionId,
          beat: take.beat,
          line: take.line,
          voice: take.voice,
          seed: take.seed,
          ...(take.speed === undefined ? {} : { speed: take.speed }),
          state: take.state === "running" ? "interrupted" : take.state,
          queuedAt: take.queuedAt.toISOString(),
          audioBase64: take.audio === null ? null : take.audio.toString("base64"),
        },
      });
    }
  }
  for (const record of inserted) {
    for (const chosen of record.narrationSelections) {
      records.push({
        type: "narrationSelection",
        row: {
          topicId: chosen.topicId,
          revisionId: chosen.revisionId,
          beat: chosen.beat,
          takeId: chosen.takeId,
        },
      });
    }
  }
  for (const { job } of previewJobs) {
    records.push({
      type: "previewJob",
      row: {
        id: job.id,
        topicId: job.topicId,
        revisionId: job.revisionId,
        rendererVersion: job.rendererVersion,
        board: copyBoard(job.board),
        visuals: copyVisuals(job.visuals),
        soundtrack: copySoundtrack(job.soundtrack),
        state: job.state === "running" ? "interrupted" : job.state,
        error: job.error,
        dedupeKey: job.key,
      },
    });
  }
  for (const record of inserted) {
    for (const request of record.previewRequests) {
      records.push({
        type: "previewRequest",
        row: {
          topicId: request.topicId,
          revisionId: request.revisionId,
          requestId: request.requestId,
          payloadKey: request.payloadKey,
          jobId: request.jobId,
        },
      });
    }
  }
  for (const { topic, job } of previewJobs) {
    const artifacts = state.previewArtifacts.get(job.id.toLowerCase());
    if (artifacts === undefined) continue;
    if (artifacts.video !== undefined) {
      records.push({
        type: "previewArtifact",
        row: {
          topicId: topic.topic.id,
          jobId: job.id,
          kind: "video",
          bytesBase64: artifacts.video.toString("base64"),
        },
      });
    }
    if (artifacts.captions !== undefined) {
      records.push({
        type: "previewArtifact",
        row: {
          topicId: topic.topic.id,
          jobId: job.id,
          kind: "captions",
          bytesBase64: artifacts.captions.toString("base64"),
        },
      });
    }
  }
  for (const { topic, job } of previewJobs) {
    const decision = topic.previewDecisions.get(job.id.toLowerCase());
    if (decision === undefined) continue;
    records.push({
      type: "previewDecision",
      row: {
        jobId: job.id,
        status: decision.status,
        note: decision.note,
        positionMs: decision.positionMs,
      },
    });
  }
  for (const { job } of motionJobs) {
    records.push({
      type: "motionJob",
      row: {
        id: job.id,
        topicId: job.topicId,
        revisionId: job.revisionId,
        beat: job.beat,
        sourceAssetId: job.sourceAssetId,
        direction: job.direction,
        seed: job.seed,
        workflow: job.workflow,
        state: job.state === "running" ? "interrupted" : job.state,
        assetId: job.assetId,
        requestId: job.requestId,
        requestKey: job.requestKey,
      },
    });
  }
  for (const { topic, job } of motionJobs) {
    const clip = state.motionCandidates.get(job.id.toLowerCase());
    if (clip === undefined) continue;
    records.push({
      type: "motionCandidate",
      row: {
        topicId: topic.topic.id,
        jobId: job.id,
        bytesBase64: clip.toString("base64"),
      },
    });
  }
  return records;
}

/**
 * Applies one media, slot or job record to the staged installation. Every
 * reference must name an earlier record of the same topic or revision, so an
 * impossible row fails the whole restore before anything is published.
 */
export function applyMediaAndJobRecord(
  record: MediaAndJobRecord,
  staging: MemoryRestoreStaging,
): void {
  switch (record.type) {
    case "media": {
      const row = record.row;
      const owner = stagedTopic(staging, row.topicId);
      const meta: MediaAsset = {
        id: row.id,
        name: row.name,
        // The codec checks that the bytes are canonical base64 of the recorded
        // size, not which MIME member the asset names: an archive is trusted
        // to come from a Veyra export once its structure holds.
        mime: row.mime as MediaImport["mime"],
        size: row.size,
        rights: row.rights,
      };
      owner.media.push({ meta, bytes: Buffer.from(row.bytesBase64, "base64") });
      staging.media.set(row.id.toLowerCase(), { owner, meta });
      staging.counts.media += 1;
      return;
    }
    case "slot": {
      const row = record.row;
      const staged = ownedRevision(staging, row.topicId, row.revisionId);
      const asset = ownedMedia(staging, row.topicId, row.assetId);
      const chosen =
        staged.owner.slots.get(staged.revision.id) ?? new Map<string, string>();
      chosen.set(row.slot, asset.id);
      staged.owner.slots.set(staged.revision.id, chosen);
      staging.counts.slot += 1;
      return;
    }
    case "renderJob": {
      const row = record.row;
      const staged = ownedRevision(staging, row.topicId, row.revisionId);
      for (const assetId of [
        row.slots.Hook,
        row.slots.Setup,
        row.slots.Change,
        row.slots.Result,
        row.slots.Takeaway,
        row.slots.Audio,
      ]) {
        if (assetId !== null) ownedMedia(staging, row.topicId, assetId);
      }
      // Interrupted is the read projection of a running attempt whose lease
      // is not live: stored as running with no lease, the next claim takes it.
      const job: MemoryRenderJob = {
        id: row.id,
        topicId: staged.owner.topic.id,
        revisionId: staged.revision.id,
        slots: {
          Hook: row.slots.Hook,
          Setup: row.slots.Setup,
          Change: row.slots.Change,
          Result: row.slots.Result,
          Takeaway: row.slots.Takeaway,
          Audio: row.slots.Audio,
        },
        dedupeKey: row.dedupeKey,
        state: row.state === "interrupted" ? "running" : row.state,
        progress: row.progress,
        receipt: row.receipt === null ? null : { ...row.receipt },
        lease: null,
        leaseExpiresAt: null,
        createdAt: row.createdAt,
      };
      staged.owner.renderJobs.push(job);
      staging.counts.renderJob += 1;
      return;
    }
    case "narrationTake": {
      const row = record.row;
      const staged = ownedRevision(staging, row.topicId, row.revisionId);
      // An interrupted take is stored as a running attempt without a lease:
      // it reads as interrupted and is never claimed again.
      const take: MemoryNarrationTake = {
        id: row.id,
        topicId: staged.owner.topic.id,
        revisionId: staged.revision.id,
        beat: row.beat,
        line: row.line,
        voice: row.voice,
        seed: row.seed,
        ...(row.speed === undefined ? {} : { speed: row.speed }),
        state: row.state === "interrupted" ? "running" : row.state,
        lease: null,
        leaseExpiresAt: null,
        queuedAt: new Date(row.queuedAt),
        audio: row.audioBase64 === null ? null : Buffer.from(row.audioBase64, "base64"),
      };
      staged.owner.narrationTakes.push(take);
      staging.takes.set(row.id.toLowerCase(), staged.owner);
      staging.counts.narrationTake += 1;
      return;
    }
    case "narrationSelection": {
      const row = record.row;
      const staged = ownedRevision(staging, row.topicId, row.revisionId);
      ownedTake(staging, row.topicId, row.takeId);
      staged.owner.narrationSelections.push({
        topicId: staged.owner.topic.id,
        revisionId: staged.revision.id,
        beat: row.beat,
        takeId: row.takeId,
      });
      staging.counts.narrationSelection += 1;
      return;
    }
    case "previewJob": {
      const row = record.row;
      const staged = ownedRevision(staging, row.topicId, row.revisionId);
      const owner = staged.owner;
      for (const assetId of row.visuals) {
        if (assetId !== null) ownedMedia(staging, row.topicId, assetId);
      }
      if (row.soundtrack.kind === "wav") {
        ownedMedia(staging, row.topicId, row.soundtrack.assetId);
      }
      if (row.soundtrack.kind === "narration") {
        for (const takeId of row.soundtrack.takeIds) {
          ownedTake(staging, row.topicId, takeId);
        }
      }
      // A restored job's sequence is the order its own record arrived in, so
      // every row the store admits later sorts after it.
      staging.previewSeq += 1;
      const job: MemoryPreviewJob = {
        id: row.id,
        topicId: owner.topic.id,
        revisionId: staged.revision.id,
        rendererVersion: row.rendererVersion,
        board: copyBoard(row.board),
        visuals: copyVisuals(row.visuals),
        soundtrack: copySoundtrack(row.soundtrack),
        state: row.state === "interrupted" ? "running" : row.state,
        error: row.error,
        lease: null,
        leaseExpiresAt: null,
        attempts: 0,
        key: row.dedupeKey,
        seq: staging.previewSeq,
      };
      owner.previewJobs.push(job);
      staging.previewJobs.set(row.id.toLowerCase(), { owner, job });
      staging.counts.previewJob += 1;
      return;
    }
    case "previewRequest": {
      const row = record.row;
      const staged = ownedRevision(staging, row.topicId, row.revisionId);
      const held = ownedPreviewJob(staging, row.topicId, row.jobId);
      if (held.job.revisionId.toLowerCase() !== staged.revision.id.toLowerCase()) {
        referenceFailure();
      }
      staged.owner.previewRequests.push({
        topicId: staged.owner.topic.id,
        revisionId: staged.revision.id,
        // Request identities are stored canonical, as queuePreview writes them.
        requestId: row.requestId.toLowerCase(),
        payloadKey: row.payloadKey,
        jobId: held.job.id,
      });
      staging.counts.previewRequest += 1;
      return;
    }
    case "previewArtifact": {
      const row = record.row;
      const held = ownedPreviewJob(staging, row.topicId, row.jobId);
      const key = held.job.id.toLowerCase();
      const bytes = Buffer.from(row.bytesBase64, "base64");
      const stored = staging.previewArtifacts.get(key) ?? {};
      // Only the two artifact kinds a preview stores are kept; any other name
      // is an artifact this build never serves.
      if (row.kind === "video") {
        stored.video = bytes;
        staging.previewArtifacts.set(key, stored);
      } else if (row.kind === "captions") {
        stored.captions = bytes;
        staging.previewArtifacts.set(key, stored);
      }
      staging.counts.previewArtifact += 1;
      return;
    }
    case "previewDecision": {
      const row = record.row;
      const held = stagedPreviewJob(staging, row.jobId);
      // A decision stores exactly the three recorded fields; a combination no
      // exported decision ever carries fails the restore instead of being
      // stored as a row no read could project.
      held.owner.previewDecisions.set(held.job.id.toLowerCase(), storedCutDecision(row));
      staging.counts.previewDecision += 1;
      return;
    }
    case "motionJob": {
      const row = record.row;
      const staged = ownedRevision(staging, row.topicId, row.revisionId);
      ownedMedia(staging, row.topicId, row.sourceAssetId);
      if (row.assetId !== null) ownedMedia(staging, row.topicId, row.assetId);
      // The transfer consent a motion job was admitted with is always the
      // literal true, so no record carries it: this store keeps every job
      // under that consent, restored ones included.
      staging.motionSeq += 1;
      const job: StoredMotionJob = {
        id: row.id,
        topicId: staged.owner.topic.id,
        revisionId: staged.revision.id,
        beat: row.beat,
        sourceAssetId: row.sourceAssetId,
        direction: row.direction,
        seed: row.seed,
        workflow: row.workflow,
        state: row.state,
        assetId: row.assetId,
        lease: null,
        leaseExpiresAt: null,
        requestId: row.requestId,
        requestKey: row.requestKey,
        seq: staging.motionSeq,
      };
      staged.owner.motionJobs.push(job);
      staging.motionJobs.set(row.id.toLowerCase(), staged.owner);
      staging.counts.motionJob += 1;
      return;
    }
    case "motionCandidate": {
      const row = record.row;
      const owner = staging.motionJobs.get(row.jobId.toLowerCase());
      if (owner === undefined) referenceFailure();
      if (owner.topic.id.toLowerCase() !== row.topicId.toLowerCase()) referenceFailure();
      staging.motionCandidates.set(
        row.jobId.toLowerCase(),
        Buffer.from(row.bytesBase64, "base64"),
      );
      staging.counts.motionCandidate += 1;
      return;
    }
  }
}

/** A reference no earlier record satisfied: the whole restore is refused. */
function referenceFailure(): never {
  throw new BackupInvalidError("reference");
}

/** The staged topic a record names, or a reference failure for none. */
function stagedTopic(staging: MemoryRestoreStaging, topicId: string): MemoryTopic {
  const owner = staging.topics.get(topicId.toLowerCase());
  if (owner === undefined) referenceFailure();
  return owner;
}

/** The staged revision a record names, or a reference failure for none. */
function stagedRevision(staging: MemoryRestoreStaging, revisionId: string): StagedRevision {
  const staged = staging.revisions.get(revisionId.toLowerCase());
  if (staged === undefined) referenceFailure();
  return staged;
}

/** The staged revision of one topic, failing the reference of another's. */
function ownedRevision(
  staging: MemoryRestoreStaging,
  topicId: string,
  revisionId: string,
): StagedRevision {
  const staged = stagedRevision(staging, revisionId);
  if (staged.owner.topic.id.toLowerCase() !== topicId.toLowerCase()) referenceFailure();
  return staged;
}

/** The staged media asset of one topic, failing the reference of another's. */
function ownedMedia(
  staging: MemoryRestoreStaging,
  topicId: string,
  assetId: string,
): MediaAsset {
  const held = staging.media.get(assetId.toLowerCase());
  if (held === undefined) referenceFailure();
  if (held.owner.topic.id.toLowerCase() !== topicId.toLowerCase()) referenceFailure();
  return held.meta;
}

/** Whether one staged narration take belongs to the named topic. */
function ownedTake(staging: MemoryRestoreStaging, topicId: string, takeId: string): void {
  const owner = staging.takes.get(takeId.toLowerCase());
  if (owner === undefined) referenceFailure();
  if (owner.topic.id.toLowerCase() !== topicId.toLowerCase()) referenceFailure();
}

/** The staged preview job a record names, or a reference failure for none. */
function stagedPreviewJob(staging: MemoryRestoreStaging, jobId: string): StagedPreviewJob {
  const held = staging.previewJobs.get(jobId.toLowerCase());
  if (held === undefined) referenceFailure();
  return held;
}

/** The staged preview job of one topic, failing the reference of another's. */
function ownedPreviewJob(
  staging: MemoryRestoreStaging,
  topicId: string,
  jobId: string,
): StagedPreviewJob {
  const held = stagedPreviewJob(staging, jobId);
  if (held.owner.topic.id.toLowerCase() !== topicId.toLowerCase()) referenceFailure();
  return held;
}

/** A detached copy of one frozen preview board. */
function copyBoard(board: PreviewBoard): PreviewBoard {
  return {
    style: board.style,
    scenes: board.scenes.map((scene) => ({
      seconds: scene.seconds,
      line: scene.line,
      caption: scene.caption,
      note: scene.note,
    })) as PreviewBoard["scenes"],
  };
}

/** A detached copy of the five frozen visual ids. */
function copyVisuals(visuals: PreviewVisualIds): PreviewVisualIds {
  return [visuals[0], visuals[1], visuals[2], visuals[3], visuals[4]];
}

/** A detached copy of one frozen soundtrack. */
function copySoundtrack(soundtrack: PreviewSoundtrack): PreviewSoundtrack {
  if (soundtrack.kind !== "narration") return { ...soundtrack };
  return {
    kind: "narration",
    takeIds: [...soundtrack.takeIds] as PreviewSlots<string>,
  };
}
