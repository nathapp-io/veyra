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
 */
class ArchiveLines {
  private readonly archive: Readable;
  private readonly source: AsyncIterator<unknown>;
  private readonly gunzip: Gunzip = createGunzip();
  private readonly received: Buffer[] = [];
  private buffer = Buffer.alloc(0);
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
      const end = this.buffer.indexOf(LINE_FEED);
      if (end >= 0) {
        const raw = this.buffer.subarray(0, end + 1);
        const text = this.buffer.subarray(0, end).toString("utf8");
        this.buffer = this.buffer.subarray(end + 1);
        return { text, raw, terminated: true };
      }
      if (this.done) {
        if (this.buffer.length === 0) return null;
        const raw = this.buffer;
        this.buffer = Buffer.alloc(0);
        return { text: raw.toString("utf8"), raw, terminated: false };
      }
      await this.pull();
    }
  }

  close(): void {
    this.gunzip.destroy();
    if (!this.archive.destroyed) this.archive.destroy();
  }

  private takeReceived(): void {
    if (this.received.length === 0) return;
    const produced = Buffer.concat(this.received.splice(0));
    this.buffer = Buffer.concat([this.buffer, produced]);
  }

  private async pull(): Promise<void> {
    this.takeReceived();
    if (this.gunzipError !== null) throw new BackupInvalidError(this.failureReason);
    if (this.gunzipEnded) {
      this.done = true;
      return;
    }
    if (this.sourceDone) {
      await this.finishGunzip();
      this.takeReceived();
      if (this.gunzipError !== null) throw new BackupInvalidError(this.failureReason);
      if (this.gunzipEnded) this.done = true;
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
    await this.writeGunzip(chunk);
    this.takeReceived();
    if (this.gunzipError !== null) throw new BackupInvalidError(this.failureReason);
  }

  private async writeGunzip(chunk: Buffer): Promise<void> {
    try {
      await new Promise<void>((resolve, reject) => {
        let settled = false;
        const finish = (error?: Error | null): void => {
          if (settled) return;
          settled = true;
          this.gunzip.off("error", onError);
          if (error) reject(error);
          else resolve();
        };
        const onError = (error: Error): void => finish(error);
        this.gunzip.once("error", onError);
        this.gunzip.write(chunk, finish);
      });
    } catch {
      throw new BackupInvalidError(this.failureReason);
    }
    if (this.gunzipError !== null) throw new BackupInvalidError(this.failureReason);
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
      if (line.raw.length > MAX_LINE_BYTES) {
        throw new BackupInvalidError("record");
      }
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
