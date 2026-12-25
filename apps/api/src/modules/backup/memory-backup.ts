import type { Topic } from "@veyra/contracts";
import type { MemoryTopic } from "../topics/topic-storage.module";
import { BackupInvalidError, type BackupRecord } from "./backup-records";
import { emptyBackupCounts, type RestoreResult } from "./backup-store";

/** The memory store state the editorial backup reads and replaces. */
export interface MemoryBackupState {
  /** Topics newest first, exactly as `list` reads them. */
  topics: MemoryTopic[];
  /** Lookups by the exact stored id, as every topic operation reads them. */
  byId: Map<string, MemoryTopic>;
}

/**
 * The stores with a restore in flight, keyed by the topics array whose
 * identity never changes, so a second overlapping restore conflicts before it
 * pulls a record.
 */
const restoring = new WeakSet<MemoryTopic[]>();

/**
 * Yields the editorial records of one memory store: topics, sources, claims,
 * briefs, revisions and decisions, grouped in table order with insertion
 * order inside each type. The snapshot is taken when iteration starts, so a
 * write after the first record was pulled is absent from the rest.
 */
export function exportMemoryBackup(state: MemoryBackupState): AsyncIterable<BackupRecord> {
  return {
    async *[Symbol.asyncIterator](): AsyncGenerator<BackupRecord> {
      const records = editorialRecords(state);
      for (const record of records) yield record;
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
  const records: BackupRecord[] = [];
  for (const record of inserted) {
    records.push({
      type: "topic",
      row: {
        id: record.topic.id,
        title: record.topic.title,
        format: record.topic.format,
        style: record.topic.style ?? null,
        archived: record.archived,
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
 * Applies the editorial records of one archive to an empty memory store: every
 * record or none. Resolves to the count of applied records, or to a conflict
 * without pulling a record when the store holds any topic or another restore
 * is already running. An error thrown by the record iterable rejects unchanged
 * and leaves the store holding no topic.
 */
export async function restoreMemoryBackup(
  records: AsyncIterable<BackupRecord>,
  state: MemoryBackupState,
): Promise<RestoreResult> {
  // The check and the claim happen before the first await, so a second call
  // in the same tick sees the claimed store and conflicts at once.
  if (state.topics.length > 0 || restoring.has(state.topics)) return { conflict: true };
  restoring.add(state.topics);
  try {
    const staged = new Map<string, MemoryTopic>();
    const order: MemoryTopic[] = [];
    const revisionOwners = new Map<string, MemoryTopic>();
    const counts = emptyBackupCounts();
    for await (const record of records) {
      switch (record.type) {
        case "topic": {
          const row = record.row;
          const topic: Topic =
            row.style === null
              ? { id: row.id, title: row.title, format: row.format }
              : { id: row.id, title: row.title, format: row.format, style: row.style };
          const created = emptyMemoryTopic(topic, row.archived);
          staged.set(row.id.toLowerCase(), created);
          order.push(created);
          counts.topic += 1;
          break;
        }
        case "source": {
          const row = record.row;
          const owner = ownerOf(staged, row.topicId);
          owner.sources.push({ id: row.id, kind: row.kind, value: row.value });
          counts.source += 1;
          break;
        }
        case "claim": {
          const row = record.row;
          const owner = ownerOf(staged, row.topicId);
          owner.claims.push({
            id: row.id,
            sourceId: row.sourceId,
            text: row.text,
            status: row.status,
            verificationLosses: row.verificationLosses,
          });
          counts.claim += 1;
          break;
        }
        case "brief": {
          const row = record.row;
          const owner = ownerOf(staged, row.topicId);
          owner.snapshots.push({
            id: row.id,
            topicId: row.topicId,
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
          counts.brief += 1;
          break;
        }
        case "revision": {
          const row = record.row;
          const owner = ownerOf(staged, row.topicId);
          owner.revisions.push({
            id: row.id,
            topicId: row.topicId,
            snapshotId: row.snapshotId,
            kind: row.kind,
            version: row.version,
            text: row.text,
          });
          revisionOwners.set(row.id.toLowerCase(), owner);
          counts.revision += 1;
          break;
        }
        case "decision": {
          const row = record.row;
          const owner = revisionOwners.get(row.revisionId.toLowerCase());
          if (owner === undefined) throw new BackupInvalidError("reference");
          owner.decisions.push({
            revisionId: row.revisionId,
            status: row.status,
            note: row.note,
          });
          counts.decision += 1;
          break;
        }
        default:
          // Media and jobs are applied by the story that owns them.
          break;
      }
    }
    // Everything is published at once, so no partial installation is visible.
    // The replacement is installed with indexed loops: no call receives the
    // whole topic list as arguments, so a large archive cannot hit the
    // runtime's argument limit, and a failed publication restores the store's
    // previous contents so the list and its lookup map never disagree.
    const newestFirst = [...order].reverse();
    const previousTopics = [...state.topics];
    const previousById = new Map(state.byId);
    try {
      state.topics.length = 0;
      for (const record of newestFirst) state.topics.push(record);
      state.byId.clear();
      for (const record of order) state.byId.set(record.topic.id, record);
    } catch (error) {
      state.topics.length = 0;
      for (const record of previousTopics) state.topics.push(record);
      state.byId.clear();
      for (const [id, record] of previousById) state.byId.set(id, record);
      throw error;
    }
    return counts;
  } finally {
    restoring.delete(state.topics);
  }
}

/** The staged topic a record names, or a reference failure for none. */
function ownerOf(staged: ReadonlyMap<string, MemoryTopic>, topicId: string): MemoryTopic {
  const owner = staged.get(topicId.toLowerCase());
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
