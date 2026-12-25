import type { Readable } from "node:stream";
import { decodeBackup } from "./backup-archive";
import {
  BACKUP_RECORD_TYPES,
  type BackupCounts,
  type BackupHeader,
  type BackupSummary,
} from "./backup-records";
import type { BackupStore } from "./backup-store";

/**
 * What one accepted restore produced: the summary of the archive it applied,
 * or the conflict of an installation that already holds a topic or another
 * restore.
 */
export type RestoreArchiveOutcome =
  | { readonly summary: BackupSummary }
  | { readonly conflict: true };

/**
 * Applies one archive stream to the store: reads and checks the header, hands
 * the record stream to the store and reports the counts it applied beside the
 * header the archive named.
 *
 * Nothing is rewritten here. A format, record, reference or checksum failure
 * is the codec's BackupInvalidError, a storage failure is the store's
 * TopicStorageUnavailableError, and the conflict answers before any record is
 * pulled, so a store holding a topic never reaches a record check.
 */
export async function restoreArchive(
  store: BackupStore,
  archive: Readable,
): Promise<RestoreArchiveOutcome> {
  const decoded = await decodeBackup(archive);
  const result = await store.restoreBackup(decoded.records);
  if ("conflict" in result) return { conflict: true };
  return { summary: summarize(decoded.header, result) };
}

/** The archive's header beside the records its restore applied. */
function summarize(header: BackupHeader, counts: BackupCounts): BackupSummary {
  let records = 0;
  for (const type of BACKUP_RECORD_TYPES) records += counts[type];
  return {
    format: header.format,
    createdAt: header.createdAt,
    records,
    counts,
  };
}
