/**
 * The private artifact pair of one preview job: a fast-start MP4 and the
 * WebVTT captions of the same attempt, sent to finish as canonical base64
 * inside one JSON body. The stores apply these rules themselves, so a ready
 * preview never holds bytes no browser could play and no artifact is ever
 * stored over its decoded limit.
 *
 * "Structurally complete" is decided without decoding any media: every
 * top-level MP4 box fits inside the file and the file carries the ftyp, moov
 * and mdat boxes a fast-start file needs, and the captions are UTF-8 WebVTT
 * whose every cue carries a well-formed timing. Full decode verification stays
 * with the worker that produced the file.
 */

/** The largest MP4 a preview may store, decoded: 64 MiB. */
export const MAX_PREVIEW_MP4_BYTES = 64 * 1024 * 1024;

/** The largest caption document a preview may store, decoded: 64 KiB. */
export const MAX_PREVIEW_CAPTIONS_BYTES = 64 * 1024;

/** Canonical padded base64: the whole alphabet, padding only at the end. */
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

/** One decoded artifact pair, or why the pair may not be stored. */
export type PreviewArtifactsOutcome =
  | { readonly kind: "ok"; readonly mp4: Buffer<ArrayBuffer>; readonly vtt: Buffer<ArrayBuffer> }
  | { readonly kind: "invalid" }
  | { readonly kind: "tooLarge" };

/**
 * Decodes and checks one artifact pair a finish carried. A pair is refused as
 * `invalid` when either field is missing, empty, not canonical base64, or not
 * a structurally complete MP4 and WebVTT document, and as `tooLarge` when
 * either decoded artifact passes its documented limit. The decoded lengths are
 * checked before any format rule, so an oversized file is reported as such
 * however malformed it is.
 */
export function decodePreviewArtifacts(mp4: unknown, vtt: unknown): PreviewArtifactsOutcome {
  const video = decodeBase64(mp4);
  const captions = decodeBase64(vtt);
  if (video === null || captions === null) return { kind: "invalid" };
  if (video.length > MAX_PREVIEW_MP4_BYTES || captions.length > MAX_PREVIEW_CAPTIONS_BYTES) {
    return { kind: "tooLarge" };
  }
  if (!isCompleteMp4(video) || !isCompleteWebVtt(captions)) return { kind: "invalid" };
  return { kind: "ok", mp4: video, vtt: captions };
}

/**
 * The bytes one field carries, or null for anything a finish must not store:
 * a missing value, an empty string, malformed or non-canonical base64. The
 * payload is exactly what re-encoding the decoded bytes produces, so an
 * unpadded or non-zero pad-bit copy is refused.
 */
function decodeBase64(value: unknown): Buffer<ArrayBuffer> | null {
  if (typeof value !== "string" || value.length === 0) return null;
  if (value.length % 4 !== 0 || !BASE64.test(value)) return null;
  const bytes = Buffer.from(value, "base64");
  if (bytes.toString("base64") !== value) return null;
  return bytes;
}

/** The top-level boxes a fast-start MP4 must carry. */
const REQUIRED_BOXES = ["ftyp", "moov", "mdat"] as const;

/**
 * Whether the bytes are one sequence of complete top-level MP4 boxes that
 * includes ftyp, moov and mdat. Box bounds are checked, so a size that reaches
 * past the file, a box smaller than its own header and a header cut in half
 * all refuse the file. The order of the boxes is the worker's business.
 */
function isCompleteMp4(bytes: Buffer): boolean {
  const types = new Set<string>();
  let offset = 0;
  while (offset < bytes.length) {
    if (offset + 8 > bytes.length) return false;
    const declared = bytes.readUInt32BE(offset);
    const type = bytes.subarray(offset + 4, offset + 8).toString("latin1");
    let size: number;
    let header = 8;
    if (declared === 1) {
      // A 64-bit largesize follows the type instead of the 32-bit size.
      if (offset + 16 > bytes.length) return false;
      const large = bytes.readBigUInt64BE(offset + 8);
      if (large < 16n || large > BigInt(bytes.length - offset)) return false;
      size = Number(large);
      header = 16;
    } else if (declared === 0) {
      // A zero size means the box extends to the end of the file.
      size = bytes.length - offset;
    } else {
      size = declared;
    }
    if (size < header) return false;
    if (offset + size > bytes.length) return false;
    types.add(type);
    offset += size;
  }
  return REQUIRED_BOXES.every((type) => types.has(type));
}

/** Canonical WebVTT: the header line, then blank-line separated blocks. */
const WEBVTT_HEADER = /^WEBVTT(?:[ \t].*)?$/;

/**
 * One cue timing line: an optional hours field, minutes, seconds with three
 * decimal places, the arrow, then the same shape for the end, optionally
 * followed by cue settings. Timing is read from the digits, so a malformed
 * line never parses into a cue.
 */
const CUE_TIMING =
  /^(?:(\d+):)?(\d{2}):(\d{2})\.(\d{3}) --> (?:(\d+):)?(\d{2}):(\d{2})\.(\d{3})(?:[ \t].*)?$/;

/** A NOTE, STYLE or REGION block carries no cue timing of its own. */
const BLOCK_KEYWORD = /^(?:NOTE|STYLE|REGION)(?:[ \t].*)?$/;

/**
 * Whether the bytes are one UTF-8, structurally complete WebVTT document that
 * carries at least one cue: every block is a NOTE, STYLE or REGION block or a
 * cue whose timing line parses and ends after it starts. Caption text is never
 * interpreted as timing, so a caption line cannot smuggle its own cue into a
 * document the store accepted.
 */
function isCompleteWebVtt(bytes: Buffer): boolean {
  return previewCaptionsEndMs(bytes) !== null;
}

/**
 * The maximum cue end of one structurally complete WebVTT document in
 * milliseconds, or null for anything no preview may store or read: an unusable
 * encoding, a malformed block or geometry, or a document with no cue. NOTE,
 * STYLE and REGION blocks carry no cue timing and their timestamps are
 * ignored; every cue timing is parsed, so the maximum does not depend on the
 * block order. A narration recording that overran its scene stretches the
 * cue the worker wrote, so its end is included automatically.
 */
export function previewCaptionsEndMs(bytes: Buffer): number | null {
  const text = decodeUtf8(bytes);
  if (text === null) return null;
  const body = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const lines = body.split(/\r\n|\r|\n/);
  if (!WEBVTT_HEADER.test(lines[0] ?? "")) return null;
  let index = 1;
  let cues = 0;
  let maxEnd: number | null = null;
  while (index < lines.length) {
    const line = lines[index];
    if (isBlank(line)) {
      index += 1;
      continue;
    }
    if (BLOCK_KEYWORD.test(line)) {
      index = skipBlock(lines, index);
      continue;
    }
    // A cue block: an optional identifier line, then its timing line, then the
    // caption text lines up to the next blank line.
    let payload = index + 1;
    let timing = parseCueTiming(line);
    if (timing === null) {
      timing = parseCueTiming(lines[index + 1] ?? "");
      if (timing === null) return null;
      payload = index + 2;
    }
    cues += 1;
    if (maxEnd === null || timing.end > maxEnd) maxEnd = timing.end;
    index = skipBlock(lines, payload);
  }
  return cues > 0 ? maxEnd : null;
}

/** One document decoded strictly, or null when its bytes are not UTF-8. */
function decodeUtf8(bytes: Buffer): string | null {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

/** A blank line: empty or whitespace only. */
function isBlank(line: string): boolean {
  return line.trim() === "";
}

/** The index of the first blank line at or after `index`, or the end. */
function skipBlock(lines: readonly string[], index: number): number {
  let cursor = index;
  while (cursor < lines.length && !isBlank(lines[cursor])) cursor += 1;
  return cursor;
}

/** One cue timing line in milliseconds, or null when it is not a cue. */
interface CueTiming {
  start: number;
  end: number;
}

/**
 * Parses one timing line: both timestamps must parse, every field must be in
 * range, and the cue must end strictly after it starts.
 */
function parseCueTiming(line: string): CueTiming | null {
  const match = CUE_TIMING.exec(line);
  if (match === null) return null;
  const start = timestampMs(match[1], match[2], match[3], match[4]);
  const end = timestampMs(match[5], match[6], match[7], match[8]);
  if (start === null || end === null) return null;
  if (!(end > start)) return null;
  return { start, end };
}

/** One cue timestamp in milliseconds, or null for a field out of range. */
function timestampMs(
  hours: string | undefined,
  minutes: string,
  seconds: string,
  millis: string,
): number | null {
  const h = hours === undefined ? 0 : Number(hours);
  const m = Number(minutes);
  const s = Number(seconds);
  if (!Number.isSafeInteger(h) || !Number.isSafeInteger(m) || !Number.isSafeInteger(s)) {
    return null;
  }
  // Minutes and seconds stay inside an hour, whether or not the hours field
  // was written out; the fractional part is exactly three digits.
  if (m > 59 || s > 59) return null;
  return ((h * 60 + m) * 60 + s) * 1000 + Number(millis);
}
