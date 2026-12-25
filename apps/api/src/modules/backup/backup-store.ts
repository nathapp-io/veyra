import {
  BACKUP_RECORD_TYPES,
  type BackupCounts,
  type BackupRecord,
} from "./backup-records";

/**
 * What one restore resolved to: the number of applied records of every type,
 * or the conflict that refuses the restore because the installation holds a
 * topic or another restore already runs.
 */
export type RestoreResult = BackupCounts | { readonly conflict: true };

/**
 * The archive half of a storage backend, kept apart from TopicStore so each
 * store gains it in its own story. Both exportBackup iteration and
 * restoreBackup reject with TopicStorageUnavailableError for a storage
 * failure, while an error thrown by the caller's record iterable is rethrown
 * unchanged.
 */
export interface BackupStore {
  /**
   * Yields the records of one consistent view of the store, taken when
   * iteration starts, grouped by type in table order and in insertion order
   * within one type. A job the store reads as running or interrupted is
   * written with state interrupted, and no lease or lease deadline is ever
   * written.
   */
  exportBackup(): AsyncIterable<BackupRecord>;
  /**
   * Applies every record or none. Resolves to the count of applied records
   * for every record type, or to `{conflict:true}` without pulling a record
   * when the store holds any topic or another restore overlaps. When the
   * record iteration throws, the same error rejects and the store is left
   * holding no topic.
   */
  restoreBackup(records: AsyncIterable<BackupRecord>): Promise<RestoreResult>;
}

/** Every record type keyed to zero: the shape one restore count map has. */
export function emptyBackupCounts(): BackupCounts {
  const counts = {} as BackupCounts;
  for (const type of BACKUP_RECORD_TYPES) counts[type] = 0;
  return counts;
}
