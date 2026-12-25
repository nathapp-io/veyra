import { createHash } from "node:crypto";
import { Readable } from "node:stream";
import {
  constants as zlibConstants,
  createGunzip,
  createGzip,
  type Gunzip,
  type Gzip,
} from "node:zlib";
import {
  BACKUP_RECORD_TYPES,
  BackupInvalidError,
  isBackupRecordType,
  type BackupCounts,
  type BackupHeader,
  type BackupReason,
  type BackupRecord,
  type BackupSummary,
} from "./backup-records";
import { createBackupValidator } from "./backup-validation";

export { BackupInvalidError } from "./backup-records";
export type {
  BackupCounts,
  BackupFormat,
  BackupHeader,
  BackupReason,
  BackupRecord,
  BackupRecordType,
  BackupSummary,
} from "./backup-records";

/** The header value every archive of this codec carries. */
const BACKUP_FORMAT = "VeyraBackup/1";
const GZIP_MAGIC_FIRST = 0x1f;
const GZIP_MAGIC_SECOND = 0x8b;
const LINE_FEED = 0x0a;
/** One record line's bytes, line feed included: fits the largest artifact. */
const MAX_LINE_BYTES = 100663296;
/** The CRC32 and ISIZE that close one gzip member. */
const GZIP_TRAILER_BYTES = 8;

/** A valid header and the lazy stream of its records. */
export interface DecodedBackup {
  header: BackupHeader;
  records: AsyncIterable<BackupRecord>;
}

/**
 * Encodes records into a gzip stream of UTF-8 JSON lines: the header line, one
 * line per record as the iterable produces it, then the trailer line carrying
 * the record count and the SHA-256 of every preceding uncompressed byte. The
 * header is written before the records iterable is first pulled, and an error
 * thrown by the iterable ends the stream with that error.
 */
export function encodeBackup(
  records: AsyncIterable<BackupRecord>,
  createdAt: Date,
): Readable {
  return new BackupEncoder(records, createdAt);
}

/**
 * Reads the header of an archive. Resolves once the header is valid and
 * rejects for a format failure; the returned records iterable validates and
 * yields each record line in stream order.
 */
export async function decodeBackup(archive: Readable): Promise<DecodedBackup> {
  const lines = new ArchiveLines(archive);
  let first: ArchiveLine | null;
  let header: BackupHeader;
  try {
    first = await lines.nextLine();
    if (first === null) throw new BackupInvalidError("format");
    header = parseHeader(first.text);
  } catch (error) {
    lines.close();
    archive.destroy();
    throw asBackupError(error, "format");
  }
  lines.failureReason = "checksum";
  return {
    header,
    records: decodeRecords(lines, first.raw),
  };
}

/**
 * Drains an archive and resolves its header, record count and per-type counts
 * only when the whole archive, checksum included, is valid.
 */
export async function summarizeBackup(archive: Readable): Promise<BackupSummary> {
  const decoded = await decodeBackup(archive);
  const counts = zeroCounts();
  let records = 0;
  for await (const record of decoded.records) {
    if (!isBackupRecordType(record.type)) {
      throw new BackupInvalidError("record");
    }
    counts[record.type] += 1;
    records += 1;
  }
  return {
    format: decoded.header.format,
    createdAt: decoded.header.createdAt,
    records,
    counts,
  };
}

function zeroCounts(): BackupCounts {
  const counts = {} as BackupCounts;
  for (const type of BACKUP_RECORD_TYPES) counts[type] = 0;
  return counts;
}

function asBackupError(error: unknown, reason: BackupReason): BackupInvalidError {
  if (error instanceof BackupInvalidError) return error;
  return new BackupInvalidError(reason);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Validates the first line: a JSON object with the one format and a UTC time. */
function parseHeader(text: string): BackupHeader {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new BackupInvalidError("format");
  }
  if (!isPlainObject(parsed)) throw new BackupInvalidError("format");
  if (parsed.format !== BACKUP_FORMAT) throw new BackupInvalidError("format");
  if (!isUtcTimestamp(parsed.createdAt)) throw new BackupInvalidError("format");
  return { format: BACKUP_FORMAT, createdAt: parsed.createdAt };
}

const UTC_TIMESTAMP =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,9})?Z$/;

/**
 * Whether a value is a UTC ISO-8601 timestamp in the extended form: a real
 * calendar date and time followed by the UTC designator, fractions allowed.
 */
function isUtcTimestamp(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const match = UTC_TIMESTAMP.exec(value);
  if (match === null) return false;
  const time = Date.parse(value);
  if (Number.isNaN(time)) return false;
  const date = new Date(time);
  return (
    date.getUTCFullYear() === Number(match[1]) &&
    date.getUTCMonth() + 1 === Number(match[2]) &&
    date.getUTCDate() === Number(match[3]) &&
    date.getUTCHours() === Number(match[4]) &&
    date.getUTCMinutes() === Number(match[5]) &&
    date.getUTCSeconds() === Number(match[6])
  );
}

/** Writes the header before pulling, one record per pull, and ends with error. */
class BackupEncoder extends Readable {
  private readonly gzip: Gzip = createGzip();
  private readonly compressed: Buffer[] = [];
  private readonly hash = createHash("sha256");
  private readonly recordsIterator: AsyncIterator<BackupRecord>;
  private readonly createdAt: Date;
  private phase: "header" | "records" | "trailer" | "done" = "header";
  private count = 0;
  private working = false;
  private ended = false;

  constructor(records: AsyncIterable<BackupRecord>, createdAt: Date) {
    // A zero high water mark keeps the pull model strict: a record is only
    // pulled when the consumer asks for more compressed bytes.
    super({ highWaterMark: 0 });
    this.recordsIterator = records[Symbol.asyncIterator]();
    this.createdAt = createdAt;
    this.gzip.on("data", (chunk: Buffer) => {
      this.compressed.push(chunk);
    });
    this.gzip.on("error", (error: Error) => this.fail(error));
  }

  override _read(): void {
    if (this.working || this.ended) return;
    this.working = true;
    void this.pump()
      .catch((error: unknown) => this.fail(error))
      .finally(() => {
        this.working = false;
      });
  }

  private fail(error: unknown): void {
    if (this.ended) return;
    this.ended = true;
    this.destroy(error instanceof Error ? error : new Error(String(error)));
  }

  private async pump(): Promise<void> {
    if (this.phase === "header") {
      const line = `${JSON.stringify({
        format: BACKUP_FORMAT,
        createdAt: this.createdAt.toISOString(),
      })}\n`;
      this.hash.update(line, "utf8");
      this.phase = "records";
      await this.writeCompressed(line);
      return;
    }
    if (this.phase === "records") {
      const next = await this.recordsIterator.next();
      if (next.done) {
        this.phase = "trailer";
        const trailer = `${JSON.stringify({
          type: "end",
          records: this.count,
          sha256: this.hash.digest("hex"),
        })}\n`;
        await this.writeCompressed(trailer);
        this.phase = "done";
        await this.finishGzip();
        if (!this.ended) {
          this.ended = true;
          this.push(null);
        }
        return;
      }
      const line = `${JSON.stringify(next.value)}\n`;
      this.hash.update(line, "utf8");
      this.count += 1;
      await this.writeCompressed(line);
    }
  }

  private async writeCompressed(text: string): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      this.gzip.write(text, "utf8", (error?: Error | null) => {
        if (error) reject(error);
        else resolve();
      });
    });
    await new Promise<void>((resolve, reject) => {
      this.gzip.flush(zlibConstants.Z_SYNC_FLUSH, (error?: Error | null) => {
        if (error) reject(error);
        else resolve();
      });
    });
    this.pushCompressed();
  }

  private pushCompressed(): void {
    if (this.compressed.length === 0) return;
    this.push(Buffer.concat(this.compressed.splice(0)));
  }

  private async finishGzip(): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      const onEnd = (): void => {
        cleanup();
        resolve();
      };
      const onError = (error: Error): void => {
        cleanup();
        reject(error);
      };
      const cleanup = (): void => {
        this.gzip.off("end", onEnd);
        this.gzip.off("error", onError);
      };
      this.gzip.once("end", onEnd);
      this.gzip.once("error", onError);
      this.gzip.end();
    });
    this.pushCompressed();
  }

  override _destroy(error: Error | null, callback: (error?: Error | null) => void): void {
    this.ended = true;
    this.gzip.destroy();
    const iterator = this.recordsIterator;
    if (typeof iterator.return === "function") {
      void Promise.resolve(iterator.return()).catch(() => undefined);
    }
    callback(error);
  }
}

/** One line of the uncompressed archive with its raw bytes for the hash. */
interface ArchiveLine {
  /** The line without its trailing line feed. */
  text: string;
  /** The raw bytes of the line, its line feed included when present. */
  raw: Buffer;
  /** Whether the line ended with a line feed. */
  terminated: boolean;
}

/**
 * Pulls uncompressed lines from a gzip archive one at a time. Nothing is
 * pulled from the archive until a line actually needs more input.
 *
 * Decoded bytes wait as a queue of chunks: a line is assembled once, when it
 * is complete, so a line that grows towards the limit is neither copied nor
 * rescanned on every chunk and the limit is enforced while it grows.
 */
class ArchiveLines {
  private readonly archive: Readable;
  private readonly source: AsyncIterator<unknown>;
  private readonly gunzip: Gunzip = createGunzip();
  private readonly received: Buffer[] = [];
  /** Decoded bytes not yet split into lines, oldest chunk first. */
  private input: Buffer[] = [];
  /** The chunks of the one line being assembled, none holding a line feed. */
  private line: Buffer[] = [];
  /** The bytes of the line being assembled so far. */
  private lineBytes = 0;
  private head = Buffer.alloc(0);
  private magicChecked = false;
  private sourceDone = false;
  private gunzipEnded = false;
  private gunzipError: Error | null = null;
  private done = false;
  /** Reason reported for transport failures; format until the header is valid. */
  failureReason: BackupReason = "format";

  constructor(archive: Readable) {
    this.archive = archive;
    this.source = archive[Symbol.asyncIterator]();
    this.gunzip.on("data", (chunk: Buffer) => {
      this.received.push(chunk);
    });
    this.gunzip.on("end", () => {
      this.gunzipEnded = true;
    });
    this.gunzip.on("error", (error: Error) => {
      this.gunzipError = error;
    });
  }

  async nextLine(): Promise<ArchiveLine | null> {
    for (;;) {
      const line = this.takeLine();
      if (line !== null) return line;
      if (this.done) {
        if (this.lineBytes === 0) return null;
        const raw = Buffer.concat(this.line.splice(0));
        this.lineBytes = 0;
        return { text: raw.toString("utf8"), raw, terminated: false };
      }
      await this.pull();
    }
  }

  close(): void {
    this.gunzip.destroy();
    if (!this.archive.destroyed) this.archive.destroy();
  }

  /**
   * Splits the first complete line out of the buffered bytes, or reports null
   * when no line feed has arrived yet. The line limit holds on every line,
   * the header and an unterminated line included, and it is checked before
   * the line's text is decoded.
   */
  private takeLine(): ArchiveLine | null {
    while (this.input.length > 0) {
      const chunk = this.input[0] as Buffer;
      const feed = chunk.indexOf(LINE_FEED);
      if (feed < 0) {
        // The whole chunk continues the line being assembled.
        this.input.shift();
        this.line.push(chunk);
        this.lineBytes += chunk.length;
        // More input would only make the line longer, so the archive is
        // refused here instead of pulling or buffering another byte.
        if (this.lineBytes > MAX_LINE_BYTES) throw new BackupInvalidError("record");
        continue;
      }
      const length = this.lineBytes + feed + 1;
      if (length > MAX_LINE_BYTES) throw new BackupInvalidError("record");
      const tail = chunk.subarray(feed + 1);
      if (tail.length > 0) this.input[0] = tail;
      else this.input.shift();
      const pieces = this.line.splice(0);
      this.lineBytes = 0;
      const raw = Buffer.concat([...pieces, chunk.subarray(0, feed + 1)]);
      return {
        text: raw.subarray(0, raw.length - 1).toString("utf8"),
        raw,
        terminated: true,
      };
    }
    return null;
  }

  /** Whether a buffered line feed is waiting to be split into a line. */
  private hasBufferedLine(): boolean {
    return this.input.some((chunk) => chunk.indexOf(LINE_FEED) >= 0);
  }

  private takeReceived(): void {
    if (this.received.length === 0) return;
    for (const produced of this.received.splice(0)) {
      if (produced.length > 0) this.input.push(produced);
    }
  }

  private async pull(): Promise<void> {
    // Bytes already decoded are taken first: everything they form is served
    // before the gzip stream is asked for more or its failure is reported.
    this.takeReceived();
    if (this.hasBufferedLine()) return;
    if (this.gunzipError !== null) throw new BackupInvalidError(this.failureReason);
    if (this.gunzipEnded) {
      this.done = true;
      return;
    }
    if (this.sourceDone) {
      await this.finishGunzip();
      this.takeReceived();
      return;
    }
    let next: IteratorResult<unknown>;
    try {
      next = await this.source.next();
    } catch {
      throw new BackupInvalidError(this.failureReason);
    }
    if (next.done) {
      if (!this.magicChecked) throw new BackupInvalidError("format");
      this.sourceDone = true;
      return;
    }
    let chunk = toBuffer(next.value);
    if (!this.magicChecked) {
      this.head = Buffer.concat([this.head, chunk]);
      if (this.head.length < 2) return;
      if (this.head[0] !== GZIP_MAGIC_FIRST || this.head[1] !== GZIP_MAGIC_SECOND) {
        throw new BackupInvalidError("format");
      }
      this.magicChecked = true;
      chunk = this.head;
      this.head = Buffer.alloc(0);
    }
    await this.feedCompressed(chunk);
    this.takeReceived();
  }

  /**
   * Hands compressed bytes to the decompressor. The last eight bytes of a fed
   * chunk go in a write of their own: they are what closes a gzip member (its
   * CRC32 and ISIZE), and a write that fails discards the output it produced,
   * so the lines the archive decoded before its trailer are handed over
   * before that trailer is judged, whichever chunks the archive arrived in.
   */
  private async feedCompressed(chunk: Buffer): Promise<void> {
    if (chunk.length <= GZIP_TRAILER_BYTES) {
      await this.writeGunzip(chunk);
      return;
    }
    const body = chunk.subarray(0, chunk.length - GZIP_TRAILER_BYTES);
    const tail = chunk.subarray(chunk.length - GZIP_TRAILER_BYTES);
    await this.writeGunzip(body);
    if (this.gunzipError !== null) return;
    await this.writeGunzip(tail);
  }

  /**
   * Hands one write's compressed bytes to the decompressor and waits for them
   * to be consumed. A gzip failure is only recorded here, never thrown: `pull`
   * reports it once every line the write decoded has been served.
   */
  private async writeGunzip(chunk: Buffer): Promise<void> {
    await new Promise<void>((resolve) => {
      let settled = false;
      const finish = (): void => {
        if (settled) return;
        settled = true;
        this.gunzip.off("error", onError);
        resolve();
      };
      const onError = (): void => finish();
      this.gunzip.once("error", onError);
      this.gunzip.write(chunk, finish);
    });
  }

  private async finishGunzip(): Promise<void> {
    if (this.gunzipEnded || this.gunzipError !== null) return;
    await new Promise<void>((resolve) => {
      const done = (): void => {
        this.gunzip.off("end", done);
        this.gunzip.off("error", done);
        resolve();
      };
      this.gunzip.once("end", done);
      this.gunzip.once("error", done);
      this.gunzip.end();
    });
  }
}

function toBuffer(value: unknown): Buffer {
  if (Buffer.isBuffer(value)) return value;
  if (typeof value === "string") return Buffer.from(value, "utf8");
  if (value instanceof Uint8Array) return Buffer.from(value);
  return Buffer.alloc(0);
}

/** Parses and validates the record lines and the trailer in stream order. */
async function* decodeRecords(
  lines: ArchiveLines,
  headerRaw: Buffer,
): AsyncGenerator<BackupRecord> {
  const validate = createBackupValidator();
  const hash = createHash("sha256").update(headerRaw);
  let count = 0;
  let trailerSeen = false;
  try {
    for (;;) {
      const line = await lines.nextLine();
      if (line === null) {
        if (!trailerSeen) throw new BackupInvalidError("checksum");
        return;
      }
      if (trailerSeen) throw new BackupInvalidError("checksum");
      // The line limit is enforced while a line is assembled, so every line
      // that reaches this point is within it.
      let parsed: unknown;
      try {
        parsed = JSON.parse(line.text);
      } catch {
        throw new BackupInvalidError(line.terminated ? "record" : "checksum");
      }
      if (isPlainObject(parsed) && parsed.type === "end") {
        const digest = hash.copy().digest("hex");
        if (parsed.records !== count) throw new BackupInvalidError("checksum");
        if (typeof parsed.sha256 !== "string" || parsed.sha256 !== digest) {
          throw new BackupInvalidError("checksum");
        }
        trailerSeen = true;
        continue;
      }
      hash.update(line.raw);
      count += 1;
      yield validate(parsed);
    }
  } finally {
    lines.close();
  }
}
