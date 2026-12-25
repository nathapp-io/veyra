/**
 * The one media type a Veyra backup archive carries. It is shared by the two
 * routes and by the early refusal that answers 415 before Fastify parses a
 * body, so every check names the same value.
 */
export const BACKUP_MEDIA_TYPE = "application/vnd.veyra.backup";

/** Whether a Content-Type header names the one media type a restore accepts. */
export function isBackupMediaType(contentType: string | undefined): boolean {
  if (contentType === undefined) return false;
  const [mediaType] = contentType.split(";");
  return mediaType.trim().toLowerCase() === BACKUP_MEDIA_TYPE;
}
