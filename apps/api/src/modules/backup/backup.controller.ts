import { Controller, ForbiddenException, Get, Headers, Inject, Res, UseFilters } from "@nestjs/common";
import type { Readable } from "node:stream";
import { encodeBackup } from "./backup-archive";
import type { BackupRecord } from "./backup-records";
import type { BackupStore } from "./backup-store";
import { TOPIC_STORE } from "../topics/topic-store";
import { TopicStorageUnavailableFilter } from "../topics/topic-storage-unavailable.filter";

/** The one media type of a Veyra backup archive. */
export const BACKUP_MEDIA_TYPE = "application/vnd.veyra.backup";

/** The reply surface these routes use before a body is piped. */
interface StreamReply {
  header(name: string, value: string): unknown;
}

/**
 * The installation's backup over the loopback API. The archive is piped, never
 * collected: the first record is pulled before the headers are declared, so a
 * storage failure that early still answers the plain JSON 503 body, and a
 * failure after them ends the connection with bytes no reader accepts.
 *
 * A request that carries an Origin header is refused before any other check and
 * before any storage call: the studio origin never reaches these routes.
 */
@Controller()
@UseFilters(TopicStorageUnavailableFilter)
export class BackupController {
  constructor(@Inject(TOPIC_STORE) private readonly store: BackupStore) {}

  @Get("backup")
  async downloadBackup(
    @Headers("origin") origin: string | undefined,
    @Res({ passthrough: true }) reply: StreamReply,
  ): Promise<Readable> {
    refuseOrigin(origin);
    const createdAt = new Date();
    // The snapshot is taken by the first pull: it happens here, behind the
    // refusal checks, and its failure is still answerable with JSON.
    const records = this.store.exportBackup()[Symbol.asyncIterator]();
    const first = await records.next();
    reply.header("Content-Type", BACKUP_MEDIA_TYPE);
    reply.header("Cache-Control", "no-store");
    reply.header("Content-Disposition", attachmentDisposition(createdAt));
    return encodeBackup(prependFirst(first, records), createdAt);
  }
}

/** Refuses a request that carries an Origin header before anything else. */
export function refuseOrigin(origin: string | undefined): void {
  if (origin !== undefined) throw new ForbiddenException();
}

/**
 * The records of one export with the already pulled first record restored, so
 * the encoder sees the whole iterable while the controller inspected its head.
 */
async function* prependFirst(
  first: IteratorResult<BackupRecord>,
  rest: AsyncIterator<BackupRecord>,
): AsyncIterable<BackupRecord> {
  try {
    if (!first.done) yield first.value;
    for (;;) {
      const next = await rest.next();
      if (next.done) return;
      yield next.value;
    }
  } finally {
    if (typeof rest.return === "function") {
      try {
        await rest.return();
      } catch {
        // An iterator's own teardown never replaces the export outcome.
      }
    }
  }
}

/** The attachment naming one archive after the instant it was taken. */
function attachmentDisposition(createdAt: Date): string {
  const stamp = createdAt.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
  return `attachment; filename="veyra-${stamp}.veyra-backup"`;
}
