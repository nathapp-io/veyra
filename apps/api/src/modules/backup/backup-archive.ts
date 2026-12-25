import { createHash } from "node:crypto";
import { Readable } from "node:stream";
import {
  constants as zlibConstants,
  crc32,
  createGzip,
  createInflateRaw,
  type Gzip,
  type InflateRaw,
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
const LINE_FEED = 0x0a;
/** One record line's bytes, line feed included: fits the largest artifact. */
const MAX_LINE_BYTES = 100663296;
/**
 * Compressed bytes handed to one inflate write. A write that fails discards
 * what it decoded, so the writes stay small, and one write also bounds how
 * much output a single step of the decoder produces.
 */
const INFLATE_WRITE_BYTES = 16384;
/** The framing of a gzip member: a header, a deflate body and a trailer. */
const GZIP_ID_FIRST = 0x1f;
const GZIP_ID_SECOND = 0x8b;
const GZIP_METHOD_DEFLATE = 8;
const GZIP_HEADER_BYTES = 10;
/** The CRC32 and ISIZE that close one gzip member. */
const GZIP_TRAILER_BYTES = 8;
const GZIP_FLAG_HCRC = 0x02;
const GZIP_FLAG_EXTRA = 0x04;
const GZIP_FLAG_NAME = 0x08;
const GZIP_FLAG_COMMENT = 0x10;
const GZIP_FLAG_RESERVED = 0xe0;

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
 * Pulls the lines of one gzip archive out of its compressed stream, a line at
 * a time. Nothing is read from the archive until a line needs more bytes.
 *
 * The gzip framing is read here rather than by a zlib gunzip stream: zlib
 * judges a member's CRC32 as soon as it holds the eight trailer bytes and
 * drops the output of the write that fails the check, so a corrupt trailer
 * would take the lines decoded by the rest of that write with it. Reading the
 * trailer here keeps every decoded byte, so a corrupt, padded or multi-member
 * stream reports its failure after the lines it decoded, whatever chunks the
 * archive arrives in.
 *
 * Decoded bytes are retained as compact chunks for at most one bounded
 * inflate write of read-ahead. Lines are materialized only on request, not
 * once per line feed in highly compressible input. The line limit is still
 * checked as chunks arrive, stopping inflation of an oversized open line.
 */
class ArchiveLines {
  private readonly archive: Readable;
  private readonly source: AsyncIterator<unknown>;
  /** Compact decoded chunks not yet served, oldest first. */
  private readonly chunks: Buffer[] = [];
  private chunkOffset = 0;
  /** Bytes since the last line feed scanned by acceptDecoded. */
  private scannedLineBytes = 0;
  /** The chunks of the one line being assembled, none holding a line feed. */
  private readonly line: Buffer[] = [];
  /** The bytes of the line being assembled so far. */
  private lineBytes = 0;
  private decoded: AsyncGenerator<void, void, undefined> | null = null;
  /** The whole compressed stream was decoded. */
  private finished = false;
  /** The compressed stream is truncated or corrupt. */
  private broken = false;
  /** The pending line is past the limit and nothing more is buffered. */
  private overLimit = false;
  /** Reason reported for a failing stream; format until the header is valid. */
  failureReason: BackupReason = "format";

  constructor(archive: Readable) {
    this.archive = archive;
    this.source = archive[Symbol.asyncIterator]();
  }

  /**
   * The next line, or null once the stream ends between lines. Bytes the
   * archive decoded but never terminated come back as one unterminated line,
   * and a line past the limit or a stream that fails is reported only after
   * every line decoded before it has been served.
   */
  async nextLine(): Promise<ArchiveLine | null> {
    for (;;) {
      const line = this.takeDecodedLine();
      if (line !== null) return line;
      if (this.overLimit) throw new BackupInvalidError("record");
      if (this.broken) throw new BackupInvalidError(this.failureReason);
      if (this.finished) return this.takeUnterminatedLine();
      await this.pull();
    }
  }

  close(): void {
    void this.decoded?.return(undefined).catch(() => undefined);
    if (!this.archive.destroyed) this.archive.destroy();
  }

  /** Materializes only the next requested line, retaining a compact suffix. */
  private takeDecodedLine(): ArchiveLine | null {
    while (this.chunks.length > 0) {
      const chunk = this.chunks[0];
      const start = this.chunkOffset;
      const feed = chunk.indexOf(LINE_FEED, start);
      if (feed < 0) {
        this.line.push(chunk.subarray(start));
        this.lineBytes += chunk.length - start;
        this.chunks.shift();
        this.chunkOffset = 0;
        continue;
      }
      const raw = Buffer.concat([...this.line, chunk.subarray(start, feed + 1)]);
      this.line.length = 0;
      this.lineBytes = 0;
      this.chunkOffset = feed + 1;
      if (this.chunkOffset === chunk.length) {
        this.chunks.shift();
        this.chunkOffset = 0;
      }
      return {
        text: raw.subarray(0, raw.length - 1).toString("utf8"),
        raw,
        terminated: true,
      };
    }
    return null;
  }

  /** The bytes of a stream that ended without a final line feed. */
  private takeUnterminatedLine(): ArchiveLine | null {
    if (this.lineBytes === 0) return null;
    const raw = Buffer.concat(this.line.splice(0));
    this.lineBytes = 0;
    return { text: raw.toString("utf8"), raw, terminated: false };
  }

  /** Advances the decoder by one inflate write, or records its failure. */
  private async pull(): Promise<void> {
    for (;;) {
      if (this.decoded === null) this.decoded = this.decodeCompressed();
      let step: IteratorResult<void, void>;
      try {
        step = await this.decoded.next();
      } catch {
        this.broken = true;
        return;
      }
      if (step.done) {
        this.finished = true;
        return;
      }
      // Let nextLine consume compact bytes before inflating another write.
      if (this.chunks.length > 0 || this.overLimit) return;
    }
  }

  /**
   * Checks line lengths without allocating per-line buffers, strings or
   * objects. Only chunks are queued; nextLine does the actual splitting.
   * A limit failure preserves preceding complete lines for stream ordering.
   */
  private acceptDecoded(chunk: Buffer): void {
    if (this.overLimit) return;
    let start = 0;
    while (start < chunk.length) {
      const feed = chunk.indexOf(LINE_FEED, start);
      const end = feed < 0 ? chunk.length : feed + 1;
      if (this.scannedLineBytes + end - start > MAX_LINE_BYTES) {
        this.overLimit = true;
        if (start > 0) this.chunks.push(chunk.subarray(0, start));
        return;
      }
      this.scannedLineBytes = feed < 0 ? this.scannedLineBytes + end - start : 0;
      start = end;
    }
    this.chunks.push(chunk);
  }

  /**
   * Decodes into compact chunks, one bounded inflate write per step. The
   * caller drains those chunks lazily before requesting the next step.
   */
  private async *decodeCompressed(): AsyncGenerator<void, void, undefined> {
    /** Compressed bytes read from the archive and not yet consumed. */
    let pending: Buffer = Buffer.alloc(0);
    let sourceDone = false;
    /** Reads the next compressed chunk into `pending`; false at the end. */
    const more = async (): Promise<boolean> => {
      if (sourceDone) return false;
      const next = await this.source.next();
      if (next.done) {
        sourceDone = true;
        return false;
      }
      const chunk = toBuffer(next.value);
      if (chunk.length > 0) {
        pending = pending.length === 0 ? chunk : Buffer.concat([pending, chunk]);
      }
      return true;
    };
    /** Waits until `pending` holds at least `count` bytes. */
    const need = async (count: number): Promise<boolean> => {
      while (pending.length < count) {
        if (!(await more())) return false;
      }
      return true;
    };
    /** CRC32 of the current member header, excluding its FHCRC bytes. */
    let headerCrc = 0;
    const consumeHeader = (count: number): void => {
      headerCrc = crc32(pending.subarray(0, count), headerCrc);
      pending = pending.subarray(count);
    };
    /** Hashes and discards a header field incrementally, including its NUL. */
    const skipZeroTerminated = async (): Promise<boolean> => {
      for (;;) {
        const end = pending.indexOf(0);
        if (end >= 0) {
          consumeHeader(end + 1);
          return true;
        }
        // No byte scanned here is needed again. In particular, an unbounded
        // FNAME/FCOMMENT must not be retained, concatenated or rescanned.
        consumeHeader(pending.length);
        if (!(await more())) return false;
      }
    };
    const failure = (): BackupInvalidError =>
      new BackupInvalidError(this.failureReason);

    for (;;) {
      // One gzip member: its header, its deflate body and its trailer.
      if (!(await need(GZIP_HEADER_BYTES))) {
        // The stream ends on a member boundary, or leaves bytes that cannot
        // start another member: the padding some writers append, for one.
        if (pending.length === 0) return;
        throw failure();
      }
      if (
        pending[0] !== GZIP_ID_FIRST ||
        pending[1] !== GZIP_ID_SECOND ||
        pending[2] !== GZIP_METHOD_DEFLATE ||
        (pending[3] & GZIP_FLAG_RESERVED) !== 0
      ) {
        throw failure();
      }
      const flags = pending[3];
      headerCrc = 0;
      consumeHeader(GZIP_HEADER_BYTES);
      if ((flags & GZIP_FLAG_EXTRA) !== 0) {
        if (!(await need(2))) throw failure();
        const extra = pending.readUInt16LE(0);
        if (!(await need(2 + extra))) throw failure();
        consumeHeader(2 + extra);
      }
      if ((flags & GZIP_FLAG_NAME) !== 0 && !(await skipZeroTerminated())) {
        throw failure();
      }
      if ((flags & GZIP_FLAG_COMMENT) !== 0 && !(await skipZeroTerminated())) {
        throw failure();
      }
      if ((flags & GZIP_FLAG_HCRC) !== 0) {
        if (!(await need(2))) throw failure();
        if (pending.readUInt16LE(0) !== (headerCrc & 0xffff)) throw failure();
        pending = pending.subarray(2);
      }

      // The deflate body. A raw inflater reports how many of the bytes it was
      // handed it consumed, so the trailer starts where that count stops.
      const inflate = createInflateRaw();
      let memberCrc = 0;
      let memberBytes = 0;
      let inflateFailed = false;
      inflate.on("data", (chunk: Buffer) => {
        memberCrc = crc32(chunk, memberCrc);
        memberBytes += chunk.length;
        this.acceptDecoded(chunk);
      });
      inflate.on("error", () => {
        inflateFailed = true;
      });
      try {
        /** Bytes handed to this member's inflater. */
        let fed = 0;
        /** Bytes of the deflate body consumed so far, dropped from `pending`. */
        let consumed = 0;
        for (;;) {
          // Bytes the inflater did not take mean its stream ended inside the
          // last piece, so what is left in `pending` starts with the trailer.
          if (fed > consumed) break;
          if (pending.length === 0 && !(await more())) throw failure();
          const size = Math.min(pending.length, INFLATE_WRITE_BYTES);
          const piece = pending.subarray(0, size);
          fed += size;
          await writeInflate(inflate, piece);
          if (inflateFailed) throw failure();
          const taken = inflate.bytesWritten;
          if (taken > consumed) {
            pending = pending.subarray(taken - consumed);
            consumed = taken;
          }
          // Nothing more is read once a line is past its limit.
          if (this.overLimit) return;
          yield;
        }

        // The trailer closes the member: the CRC32 and ISIZE of its bytes.
        if (!(await need(GZIP_TRAILER_BYTES))) throw failure();
        const trailerCrc = pending.readUInt32LE(0);
        const trailerSize = pending.readUInt32LE(4);
        pending = pending.subarray(GZIP_TRAILER_BYTES);
        if (trailerCrc !== memberCrc >>> 0 || trailerSize !== memberBytes >>> 0) {
          throw failure();
        }
      } finally {
        inflate.destroy();
      }
    }
  }
}

/**
 * Hands one piece of a deflate body to its inflater and waits for the write.
 * A write that fails the stream calls this promise back through the stream's
 * error event instead of the write callback, so both settle it.
 */
function writeInflate(inflate: InflateRaw, chunk: Buffer): Promise<void> {
  return new Promise<void>((resolve) => {
    let settled = false;
    const finish = (): void => {
      if (settled) return;
      settled = true;
      inflate.off("error", finish);
      resolve();
    };
    inflate.once("error", finish);
    inflate.write(chunk, finish);
  });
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
