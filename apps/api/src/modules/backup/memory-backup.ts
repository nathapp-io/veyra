import type { Topic } from "@veyra/contracts";
import { guideOf } from "../brands/brand-profile";
import type { MemoryTopic } from "../topics/topic-storage.module";
import { BackupInvalidError, type BackupRecord } from "./backup-records";
import { emptyBackupCounts, type RestoreResult } from "./backup-store";
import {
  applyMediaAndJobRecord,
  emptyRestoreStaging,
  mediaAndJobRecords,
  type MemoryBackupState,
  type MemoryRestoreStaging,
} from "./memory-backup-jobs";

/**
 * The stores with a restore in flight, keyed by the topics array whose
 * identity never changes, so a second overlapping restore conflicts before it
 * pulls a record.
 */
const restoring = new WeakSet<MemoryTopic[]>();

/**
 * Yields the records of one memory store: the editorial records, then the
 * media, slot and job records, grouped in table order with insertion order
 * inside each type. The snapshot is taken when iteration starts, so a write
 * after the first record was pulled is absent from the rest. The transient
 * studio half of the state is never read: no candidate, claim of a draft and
 * no consent token reaches an archive.
 */
export function exportMemoryBackup(state: MemoryBackupState): AsyncIterable<BackupRecord> {
  return {
    async *[Symbol.asyncIterator](): AsyncGenerator<BackupRecord> {
      // Both halves are built before the first record is yielded, so the
      // whole export describes the one state iteration started on.
      const editorial = editorialRecords(state);
      const mediaAndJobs = mediaAndJobRecords(state);
      for (const record of editorial) yield record;
      for (const record of mediaAndJobs) yield record;
    },
  };
}

/**
 * The whole editorial state as records, oldest insertion first. Every row is
 * copied into fresh plain values, so a later write cannot change a record the
 * snapshot already built.
 */
function editorialRecords(state: MemoryBackupState): BackupRecord[] {
  // `topics` is newest first; insertion order is its reverse.
  const inserted = [...state.topics].reverse();
  const records: BackupRecord[] = state.brands.map(({ id, name, revision, ...guide }) =>
    ({ type: "brand", row: { id, name, revision, ...guideOf(guide) } }));
  for (const record of inserted) {
    records.push({
      type: "topic",
      row: {
        id: record.topic.id,
        title: record.topic.title,
        format: record.topic.format,
        style: record.topic.style ?? null,
        archived: record.archived,
        ...(record.topic.brandId === undefined ? {} : { brandId: record.topic.brandId }),
      },
    });
  }
  for (const record of inserted) {
    for (const source of record.sources) {
      records.push({
        type: "source",
        row: {
          id: source.id,
          topicId: record.topic.id,
          kind: source.kind,
          value: source.value,
        },
      });
    }
  }
  for (const record of inserted) {
    for (const claim of record.claims) {
      records.push({
        type: "claim",
        row: {
          id: claim.id,
          topicId: record.topic.id,
          sourceId: claim.sourceId,
          text: claim.text,
          status: claim.status,
          verificationLosses: claim.verificationLosses,
        },
      });
    }
  }
  for (const record of inserted) {
    for (const snapshot of record.snapshots) {
      records.push({
        type: "brief",
        row: {
          id: snapshot.id,
          topicId: snapshot.topicId,
          version: snapshot.version,
          direction: snapshot.direction,
          evidence: snapshot.evidence.map((entry) => ({
            claimId: entry.claimId,
            text: entry.text,
            sourceId: entry.sourceId,
            kind: entry.kind,
            value: entry.value,
            verificationLosses: entry.verificationLosses,
          })),
        },
      });
    }
  }
  for (const record of inserted) {
    for (const revision of record.revisions) {
      records.push({
        type: "revision",
        row: {
          id: revision.id,
          topicId: revision.topicId,
          snapshotId: revision.snapshotId,
          kind: revision.kind,
          version: revision.version,
          text: revision.text,
        },
      });
    }
  }
  for (const record of inserted) {
    for (const decision of record.decisions) {
      records.push({
        type: "decision",
        row: {
          revisionId: decision.revisionId,
          status: decision.status,
          note: decision.note,
        },
      });
    }
  }
  return records;
}

/**
 * Applies the records of one archive to an empty memory store: every record
 * or none. Resolves to the count of applied records, or to a conflict without
 * pulling a record when the store holds any topic or another restore is
 * already running. An error thrown by the record iterable rejects unchanged
 * and leaves the store holding no topic.
 */
export async function restoreMemoryBackup(
  records: AsyncIterable<BackupRecord>,
  state: MemoryBackupState,
): Promise<RestoreResult> {
  // The check and the claim happen before the first await, so a second call
  // in the same tick sees the claimed store and conflicts at once.
  if (state.topics.length > 0 || state.brands.length > 0 || restoring.has(state.topics)) return { conflict: true };
  restoring.add(state.topics);
  try {
    const staging = emptyRestoreStaging(emptyBackupCounts());
    for await (const record of records) {
      switch (record.type) {
        case "brand": {
          const { id, name, revision, ...guide } = record.row;
          staging.brands.push({ id: id.toLowerCase(), name, revision, ...guideOf(guide) });
          staging.counts.brand += 1;
          break;
        }
        case "topic": {
          const row = record.row;
          const topic: Topic =
            row.style === null
              ? { id: row.id, title: row.title, format: row.format }
              : { id: row.id, title: row.title, format: row.format, style: row.style };
          if (row.brandId !== undefined) {
            topic.brandId = row.brandId.toLowerCase();
            if (!staging.brands.some(({ id }) => id === topic.brandId)) throw new BackupInvalidError("reference");
          }
          const created = emptyMemoryTopic(topic, row.archived);
          staging.topics.set(row.id.toLowerCase(), created);
          staging.order.push(created);
          staging.counts.topic += 1;
          break;
        }
        case "source": {
          const row = record.row;
          const owner = ownerOf(staging, row.topicId);
          owner.sources.push({ id: row.id, kind: row.kind, value: row.value });
          staging.counts.source += 1;
          break;
        }
        case "claim": {
          const row = record.row;
          const owner = ownerOf(staging, row.topicId);
          owner.claims.push({
            id: row.id,
            sourceId: row.sourceId,
            text: row.text,
            status: row.status,
            verificationLosses: row.verificationLosses,
          });
          staging.counts.claim += 1;
          break;
        }
        case "brief": {
          const row = record.row;
          const owner = ownerOf(staging, row.topicId);
          // Match PostgreSQL UUID equality for restored brief/revision links.
          owner.snapshots.push({
            id: row.id.toLowerCase(),
            topicId: owner.topic.id,
            version: row.version,
            direction: row.direction,
            evidence: row.evidence.map((entry) => ({
              claimId: entry.claimId,
              text: entry.text,
              sourceId: entry.sourceId,
              kind: entry.kind,
              value: entry.value,
              verificationLosses: entry.verificationLosses,
            })),
          });
          staging.counts.brief += 1;
          break;
        }
        case "revision": {
          const row = record.row;
          const owner = ownerOf(staging, row.topicId);
          const revision = {
            id: row.id,
            topicId: owner.topic.id,
            snapshotId: row.snapshotId.toLowerCase(),
            kind: row.kind,
            version: row.version,
            text: row.text,
          };
          owner.revisions.push(revision);
          staging.revisions.set(row.id.toLowerCase(), { owner, revision });
          staging.counts.revision += 1;
          break;
        }
        case "decision": {
          const row = record.row;
          const staged = staging.revisions.get(row.revisionId.toLowerCase());
          if (staged === undefined) throw new BackupInvalidError("reference");
          staged.owner.decisions.push({
            revisionId: row.revisionId,
            status: row.status,
            note: row.note,
          });
          staging.counts.decision += 1;
          break;
        }
        default:
          // Media, slots and jobs are applied by the job-record module.
          applyMediaAndJobRecord(record, staging);
          break;
      }
    }
    publishRestore(state, staging);
    return staging.counts;
  } finally {
    restoring.delete(state.topics);
  }
}

/**
 * Installs the staged installation at once, so no partially restored state is
 * ever visible, and puts every previous row back if an assignment fails. The
 * replacement uses indexed loops: no call receives the whole topic list as
 * arguments, so a large archive cannot hit the runtime's argument limit, and
 * the topic list, its lookup map, the private artifact maps, the insertion
 * counters and the discard of the transient studio runs are published together.
 */
function publishRestore(state: MemoryBackupState, staging: MemoryRestoreStaging): void {
  const newestFirst = [...staging.order].reverse();
  const previousTopics = [...state.topics];
  const previousBrands = [...state.brands];
  const previousById = new Map(state.byId);
  const previousArtifacts = new Map(state.previewArtifacts);
  const previousCandidates = new Map(state.motionCandidates);
  const previousSequences = { ...state.sequences };
  const previousStudioRuns = new Map(state.studioRuns);
  const previousStudioRequests = new Map(state.studioRequests);
  const previousStudioBodies = new Map(state.studioBodies);
  const previousStudioJobs = new Map(state.studioJobs);
  try {
    state.brands.splice(0, state.brands.length, ...staging.brands);
    state.topics.length = 0;
    for (const record of newestFirst) state.topics.push(record);
    state.byId.clear();
    for (const record of staging.order) state.byId.set(record.topic.id, record);
    state.previewArtifacts.clear();
    for (const [id, artifacts] of staging.previewArtifacts) {
      state.previewArtifacts.set(id, artifacts);
    }
    state.motionCandidates.clear();
    for (const [id, clip] of staging.motionCandidates) state.motionCandidates.set(id, clip);
    // New rows sort after every restored row wherever insertion order shows.
    state.sequences.preview = Math.max(state.sequences.preview, staging.previewSeq);
    state.sequences.motion = Math.max(state.sequences.motion, staging.motionSeq);
    // Transient runs fence every lease they handed out: an archive carries no
    // candidate and no consent token, so the installation that installs one
    // holds no run, and no late finish can reach the state restored beside it.
    state.studioRuns.clear();
    state.studioRequests.clear();
    state.studioJobs.clear();
    state.studioBodies.clear();
  } catch (error) {
    state.brands.splice(0, state.brands.length, ...previousBrands);
    state.topics.length = 0;
    for (const record of previousTopics) state.topics.push(record);
    state.byId.clear();
    for (const [id, record] of previousById) state.byId.set(id, record);
    state.previewArtifacts.clear();
    for (const [id, artifacts] of previousArtifacts) {
      state.previewArtifacts.set(id, artifacts);
    }
    state.motionCandidates.clear();
    for (const [id, clip] of previousCandidates) state.motionCandidates.set(id, clip);
    state.studioRuns.clear();
    for (const [id, runs] of previousStudioRuns) state.studioRuns.set(id, runs);
    state.studioRequests.clear();
    for (const [id, request] of previousStudioRequests) state.studioRequests.set(id, request);
    state.studioJobs.clear();
    state.studioBodies.clear();
    for (const [id, body] of previousStudioBodies) state.studioBodies.set(id, body);
    for (const [id, owner] of previousStudioJobs) state.studioJobs.set(id, owner);
    state.sequences.preview = previousSequences.preview;
    state.sequences.motion = previousSequences.motion;
    throw error;
  }
}

/** The staged topic a record names, or a reference failure for none. */
function ownerOf(staging: MemoryRestoreStaging, topicId: string): MemoryTopic {
  const owner = staging.topics.get(topicId.toLowerCase());
  if (owner === undefined) throw new BackupInvalidError("reference");
  return owner;
}

/** One empty topic record with every collection the memory store reads. */
function emptyMemoryTopic(topic: Topic, archived: boolean): MemoryTopic {
  return {
    topic,
    archived,
    sources: [],
    claims: [],
    snapshots: [],
    revisions: [],
    decisions: [],
    media: [],
    slots: new Map(),
    renderJobs: [],
    previewJobs: [],
    previewRequests: [],
    previewDecisions: new Map(),
    narrationTakes: [],
    narrationSelections: [],
    motionJobs: [],
  };
}
