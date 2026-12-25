import type { BackupRecord } from "./backup-records";

/**
 * Checks one parsed record line in stream order and returns it as a record.
 * The function keeps the identities and references it has already seen, so an
 * archive gets one validator for all of its record lines.
 */
export type BackupRecordValidator = (line: unknown) => BackupRecord;

/**
 * Creates the validator for one archive. This story accepts every parsed
 * record line; the record and reference checks fill the function in without
 * changing its signature.
 */
export function createBackupValidator(): BackupRecordValidator {
  return (line: unknown) => line as BackupRecord;
}
