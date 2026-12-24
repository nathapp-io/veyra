/**
 * The private recording of one narration take: canonical padded base64 of a
 * complete FLAC file, at most 4 MiB decoded. The wire rejects anything else
 * before store dispatch, and the stores apply the same rules themselves so a
 * take never holds bytes no browser could play.
 */

/** The largest recording a take may store, decoded. */
export const MAX_NARRATION_AUDIO_BYTES = 4 * 1024 * 1024;

/** The four-byte FLAC stream marker. */
const FLAC_SIGNATURE = "fLaC";

/** A STREAMINFO block is always exactly this many bytes. */
const STREAMINFO_LENGTH = 34;

/** Canonical padded base64: the whole alphabet, padding only at the end. */
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

/**
 * Decodes one recording the wire or a caller supplied. Returns null for
 * anything a take must not store: an empty string, malformed or non-canonical
 * base64, decoded audio above the 4 MiB limit, and bytes that are not a
 * complete FLAC file with a complete STREAMINFO header and at least one audio
 * frame after its metadata.
 */
export function decodeNarrationAudio(base64: unknown): Buffer<ArrayBuffer> | null {
  if (typeof base64 !== "string" || base64.length === 0) return null;
  if (base64.length % 4 !== 0 || !BASE64.test(base64)) return null;
  const bytes = Buffer.from(base64, "base64");
  // Canonical: the payload is exactly what re-encoding the decoded bytes
  // produces, so an unpadded, oversized or non-zero pad-bit copy is refused.
  if (bytes.toString("base64") !== base64) return null;
  if (bytes.length === 0 || bytes.length > MAX_NARRATION_AUDIO_BYTES) return null;
  return isCompleteFlac(bytes) ? bytes : null;
}

/** Whether the bytes are one complete FLAC file, metadata and frame included. */
function isCompleteFlac(bytes: Buffer): boolean {
  if (bytes.length < 4 + 4 + STREAMINFO_LENGTH) return false;
  if (bytes.subarray(0, 4).toString("latin1") !== FLAC_SIGNATURE) return false;
  // The metadata blocks are walked in order from the signature: STREAMINFO is
  // always the first and is exactly 34 bytes long, and the last block is the
  // one whose last-block flag is set.
  let offset = 4;
  let first = true;
  for (;;) {
    if (offset + 4 > bytes.length) return false;
    const header = bytes[offset];
    const last = (header & 0x80) !== 0;
    const type = header & 0x7f;
    const length = bytes.readUIntBE(offset + 1, 3);
    // 127 is not a metadata block type any decoder accepts.
    if (type === 127) return false;
    if (first && (type !== 0 || length !== STREAMINFO_LENGTH)) return false;
    if (offset + 4 + length > bytes.length) return false;
    if (first && !hasStreamInfoFields(bytes.subarray(offset + 4, offset + 4 + length))) {
      return false;
    }
    first = false;
    offset += 4 + length;
    if (last) break;
  }
  // A complete recording carries at least one audio frame after its metadata:
  // metadata on its own is not something a player can start.
  return offset < bytes.length;
}

/**
 * Whether a STREAMINFO block describes audio at all: a sample rate and a bit
 * depth inside the range FLAC defines. A header of zeros is not a recording.
 */
function hasStreamInfoFields(info: Buffer): boolean {
  const sampleRate = (info[10] << 12) | (info[11] << 4) | (info[12] >> 4);
  const bitsPerSample = ((info[12] & 0x01) << 4) | (info[13] >> 4);
  const depth = bitsPerSample + 1;
  return sampleRate > 0 && depth >= 4 && depth <= 32;
}
