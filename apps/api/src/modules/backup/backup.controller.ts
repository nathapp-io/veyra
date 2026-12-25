import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  ForbiddenException,
  Get,
  Headers,
  HttpCode,
  Inject,
  Post,
  Res,
  UnsupportedMediaTypeException,
  UseFilters,
} from "@nestjs/common";
import { JsonResponse } from "@nathapp/nestjs-common";
import { Readable } from "node:stream";
import { encodeBackup } from "./backup-archive";
import { BackupInvalidError, type BackupRecord } from "./backup-records";
import type { BackupStore } from "./backup-store";
import { restoreArchive, type RestoreArchiveOutcome } from "./restore-archive";
import { TOPIC_STORE } from "../topics/topic-store";
import { TopicStorageUnavailableFilter } from "../topics/topic-storage-unavailable.filter";

/** The one media type of a Veyra backup archive. */
export const BACKUP_MEDIA_TYPE = "application/vnd.veyra.backup";

/** The fixed message a restore into an installation holding a topic answers. */
export const INSTALLATION_NOT_EMPTY = "Installation is not empty";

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

  /**
   * Restores one archive into an installation that holds no topic at all,
   * every record or none. The archive is piped from the request itself, never
   * collected, so the body size is the archive's own business.
   *
   * The checks run in their one order: an Origin header is refused first, then
   * any other media type, then a store holding a topic, then the archive's own
   * format, records, references and checksum, and the shared filter answers a
   * storage failure. A refusal of any kind leaves the installation unchanged.
   */
  @Post("restore")
  @HttpCode(201)
  async restore(
    @Headers("origin") origin: string | undefined,
    @Headers("content-type") contentType: string | undefined,
    @Body() body: unknown,
  ) {
    refuseOrigin(origin);
    if (!isBackupMediaType(contentType)) throw new UnsupportedMediaTypeException();
    const outcome = await this.applyArchive(body);
    if ("conflict" in outcome) throw new ConflictException(INSTALLATION_NOT_EMPTY);
    return JsonResponse.Ok(outcome.summary);
  }

  /**
   * Applies the piped archive, reporting an invalid archive as its own fixed
   * message. A storage failure is left for the shared filter, and nothing
   * else is caught: an unexpected failure stays a 500 without record content.
   */
  private async applyArchive(body: unknown): Promise<RestoreArchiveOutcome> {
    try {
      return await restoreArchive(this.store, archiveStream(body));
    } catch (error) {
      if (error instanceof BackupInvalidError) {
        throw new BadRequestException(error.message);
      }
      throw error;
    }
  }
}

/**
 * Refuses a request that carries an Origin header before any check or storage
 * call. The instance also refuses it in an onRequest hook, before Fastify
 * parses a content type or a body; this keeps the guarantee for a handler the
 * hook was never installed on.
 */
export function refuseOrigin(origin: string | undefined): void {
  if (origin !== undefined) throw new ForbiddenException();
}

/** Whether a Content-Type header names the one media type a restore accepts. */
export function isBackupMediaType(contentType: string | undefined): boolean {
  if (contentType === undefined) return false;
  const [mediaType] = contentType.split(";");
  return mediaType.trim().toLowerCase() === BACKUP_MEDIA_TYPE;
}

/**
 * The request's own archive stream. The content type parser hands the body
 * over unread, so anything else cannot be an archive.
 */
function archiveStream(body: unknown): Readable {
  if (body instanceof Readable) return body;
  throw new BackupInvalidError("format");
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
