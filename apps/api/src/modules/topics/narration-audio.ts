/**
 * The private recording of one narration take: canonical padded base64 of a
 * complete FLAC file, at most 4 MiB decoded. The wire rejects anything else
 * before store dispatch, and the stores apply the same rules themselves so a
 * take never holds bytes no browser could play.
 *
 * "Complete" is checked structurally, not by trusting a decoder: the signature,
 * the metadata chain with a complete STREAMINFO header, and every audio frame
 * from the end of the metadata to the last byte of the recording, each with its
 * header and both checksums (CRC-8 over the header, CRC-16 over the frame). A
 * recording that stops in the middle of a frame, whose checksums do not match
 * or that carries bytes no frame decodes is refused, so a take is never marked
 * ready with something a player cannot finish.
 */

/** The largest recording a take may store, decoded. */
export const MAX_NARRATION_AUDIO_BYTES = 4 * 1024 * 1024;

/** The four-byte FLAC stream marker. */
const FLAC_SIGNATURE = "fLaC";

/** A STREAMINFO block is always exactly this many bytes. */
const STREAMINFO_LENGTH = 34;

/** Canonical padded base64: the whole alphabet, padding only at the end. */
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

/** The bit depths a frame's sample size code declares; 0 reads STREAMINFO. */
const SAMPLE_SIZES: Readonly<Record<number, number>> = { 1: 8, 2: 12, 4: 16, 5: 20, 6: 24 };

/**
 * Decodes one recording the wire or a caller supplied. Returns null for
 * anything a take must not store: an empty string, malformed or non-canonical
 * base64, decoded audio above the 4 MiB limit, and bytes that are not a
 * complete FLAC file — a valid metadata chain followed by audio frames that
 * together fill the rest of the recording.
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

/** Whether the bytes are one complete FLAC file, metadata and frames included. */
function isCompleteFlac(bytes: Buffer): boolean {
  if (bytes.length < 4 + 4 + STREAMINFO_LENGTH) return false;
  if (bytes.subarray(0, 4).toString("latin1") !== FLAC_SIGNATURE) return false;
  // The metadata blocks are walked in order from the signature: STREAMINFO is
  // always the first, appears only once and is exactly 34 bytes long, and the
  // last block is the one whose last-block flag is set.
  let offset = 4;
  let streamInfo: StreamInfo | null = null;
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
    if (!first && type === 0) return false;
    if (offset + 4 + length > bytes.length) return false;
    if (first) {
      streamInfo = streamInfoFields(
        bytes.subarray(offset + 4, offset + 4 + length),
      );
      if (streamInfo === null) return false;
    }
    first = false;
    offset += 4 + length;
    if (last) break;
  }
  if (streamInfo === null) return false;
  // The recording is the frames that follow, and nothing else: they are walked
  // in order, so a truncated frame, damaged checksum or trailing junk refuses
  // the whole recording instead of being mistaken for playable audio. The
  // STREAMINFO block sizes, encoded frame-size bounds and declared sample
  // count constrain the frames: every frame stays inside the declared bounds
  // (except that a final frame may end its block early) and the decoded
  // samples must add up to the declared total when the header says it is
  // known.
  let frames = 0;
  let decodedSamples = 0;
  let previousBlockSize: number | null = null;
  while (offset < bytes.length) {
    const next = frameEnd(bytes, offset, streamInfo.bitsPerSample);
    if (next === null) return false;
    const frameBytes = next.end - offset;
    if (next.blockSize > streamInfo.maxBlockSize) return false;
    // A recorded encoded frame-size bound constrains every parsed frame; zero
    // on either side means the encoder did not measure that bound.
    if (streamInfo.maxFrameSize !== 0 && frameBytes > streamInfo.maxFrameSize) {
      return false;
    }
    if (streamInfo.minFrameSize !== 0 && frameBytes < streamInfo.minFrameSize) {
      return false;
    }
    if (
      previousBlockSize !== null &&
      previousBlockSize < streamInfo.minBlockSize
    ) {
      return false;
    }
    previousBlockSize = next.blockSize;
    decodedSamples += next.blockSize;
    offset = next.end;
    frames += 1;
  }
  if (frames === 0) return false;
  if (
    streamInfo.totalSamples !== 0 &&
    decodedSamples !== streamInfo.totalSamples
  ) {
    return false;
  }
  return true;
}

/** The recording properties one complete STREAMINFO block declares. */
type StreamInfo = {
  bitsPerSample: number;
  minBlockSize: number;
  maxBlockSize: number;
  minFrameSize: number;
  maxFrameSize: number;
  totalSamples: number;
};

/**
 * The properties a complete STREAMINFO block describes, or null when the
 * header names no real audio: block sizes inside the range FLAC defines and
 * in order, encoded frame-size bounds consistent with each other, a sample
 * rate and a bit depth in range. A header of zeros is not a recording.
 */
function streamInfoFields(info: Buffer): StreamInfo | null {
  // The minimum block size is at least sixteen samples, and the minimum
  // cannot exceed the maximum; the maximum is a 16-bit value so it is already
  // inside FLAC's 65,535 sample ceiling.
  const minBlockSize = info.readUInt16BE(0);
  const maxBlockSize = info.readUInt16BE(2);
  if (minBlockSize < 16 || maxBlockSize < minBlockSize) return null;
  // Minimum and maximum encoded frame size in bytes. Zero means the encoder
  // did not record the bound, so it constrains nothing; when both are known
  // the minimum cannot exceed the maximum.
  const minFrameSize = info.readUIntBE(4, 3);
  const maxFrameSize = info.readUIntBE(7, 3);
  if (
    minFrameSize !== 0 &&
    maxFrameSize !== 0 &&
    minFrameSize > maxFrameSize
  ) {
    return null;
  }
  const sampleRate = (info[10] << 12) | (info[11] << 4) | (info[12] >> 4);
  const bitsPerSample =
    (((info[12] & 0x01) << 4) | (info[13] >> 4)) + 1;
  if (sampleRate <= 0 || bitsPerSample < 4 || bitsPerSample > 32) return null;
  // A zero total sample count means the encoder did not record it (a
  // streaming encoder); otherwise the frames must decode to exactly this many.
  const totalSamples =
    (info[13] & 0x0f) * 0x1_0000_0000 + info.readUInt32BE(14);
  return {
    bitsPerSample,
    minBlockSize,
    maxBlockSize,
    minFrameSize,
    maxFrameSize,
    totalSamples,
  };
}

/**
 * Where the frame that starts at `offset` ends and how many samples it
 * decodes, or null when the bytes there are not one complete frame: the
 * header and its CRC-8, then one subframe per channel, then the frame's
 * CRC-16, all parsed to the exact bit the frame says it ends on rather than
 * guessed from the byte length.
 */
function frameEnd(
  bytes: Buffer,
  offset: number,
  streamInfoBits: number,
): { end: number; blockSize: number } | null {
  if (offset + 6 > bytes.length) return null;
  // Sync code 11111111 111110, reserved bit 0 and the blocking strategy bit.
  if (bytes[offset] !== 0xff || (bytes[offset + 1] & 0xfe) !== 0xf8) return null;
  const blockSizeCode = (bytes[offset + 2] >> 4) & 0x0f;
  const sampleRateCode = bytes[offset + 2] & 0x0f;
  const channelAssignment = (bytes[offset + 3] >> 4) & 0x0f;
  const sampleSizeCode = (bytes[offset + 3] >> 1) & 0x07;
  // The last bit of the header byte is reserved, and so are several codes.
  if ((bytes[offset + 3] & 0x01) !== 0) return null;
  if (channelAssignment > 10) return null;
  if (sampleRateCode === 15) return null;
  const bitsPerSample = sampleSizeCode === 0 ? streamInfoBits : SAMPLE_SIZES[sampleSizeCode];
  if (bitsPerSample === undefined) return null;

  let cursor = offset + 4;
  // The frame or sample number, coded in one to seven UTF-8-like bytes.
  const coded = codedNumberLength(bytes, cursor);
  if (coded === null) return null;
  cursor += coded;

  const blockSize = readBlockSize(bytes, blockSizeCode, cursor);
  if (blockSize === null) return null;
  if (blockSizeCode === 6) cursor += 1;
  if (blockSizeCode === 7) cursor += 2;
  // A sample rate code that carries its value in the header.
  if (sampleRateCode === 12) cursor += 1;
  else if (sampleRateCode === 13 || sampleRateCode === 14) cursor += 2;
  if (cursor >= bytes.length) return null;
  if (bytes[cursor] !== crc8(bytes.subarray(offset, cursor))) return null;

  const channels = channelAssignment < 8 ? channelAssignment + 1 : 2;
  const reader = new BitReader(bytes, cursor + 1, bytes.length);
  for (let channel = 0; channel < channels; channel += 1) {
    const channelBits = bitsPerSample + (isSideChannel(channelAssignment, channel) ? 1 : 0);
    if (!readSubframe(reader, channelBits, blockSize)) return null;
  }
  if (!reader.alignToByte()) return null;
  const footer = reader.byteOffset;
  if (footer + 2 > bytes.length) return null;
  const checksum = (bytes[footer] << 8) | bytes[footer + 1];
  if (checksum !== crc16(bytes.subarray(offset, footer))) return null;
  return { end: footer + 2, blockSize };
}

/** The length in bytes of the UTF-8-like coded frame or sample number. */
function codedNumberLength(bytes: Buffer, offset: number): number | null {
  if (offset >= bytes.length) return null;
  const lead = bytes[offset];
  if (lead < 0x80) return 1;
  let ones = 0;
  while (ones < 8 && ((lead >> (7 - ones)) & 1) === 1) ones += 1;
  // A continuation byte (10xxxxxx), 0xFF and a single lead byte are not codes;
  // seven lead ones start the longest code, seven bytes of sample number.
  if (ones < 2 || ones > 7) return null;
  if (offset + ones > bytes.length) return null;
  for (let index = 1; index < ones; index += 1) {
    if ((bytes[offset + index] & 0xc0) !== 0x80) return null;
  }
  return ones;
}

/** The block size a frame header declares, or null when its code is reserved. */
function readBlockSize(bytes: Buffer, code: number, cursor: number): number | null {
  if (code === 0) return null;
  if (code === 1) return 192;
  if (code >= 2 && code <= 5) return 576 << (code - 2);
  if (code >= 8) return 256 << (code - 8);
  // Codes 6 and 7 carry the size in an 8 or 16 bit value inside the header.
  if (code === 6) return cursor < bytes.length ? bytes[cursor] + 1 : null;
  if (cursor + 2 > bytes.length) return null;
  return bytes.readUInt16BE(cursor) + 1;
}

/** Whether a channel of this assignment is the side channel, one bit wider. */
function isSideChannel(assignment: number, channel: number): boolean {
  if (assignment === 8) return channel === 1;
  if (assignment === 9) return channel === 0;
  if (assignment === 10) return channel === 1;
  return false;
}

/**
 * Reads one subframe of `channels` bits per sample, consuming exactly the bits
 * the subframe type declares: a constant sample, the whole block verbatim, a
 * fixed predictor of one to four orders, or a linear predictor with its
 * precision, shift and coefficients ahead of the residual.
 */
function readSubframe(reader: BitReader, channelBits: number, blockSize: number): boolean {
  const padding = reader.readBits(1);
  if (padding !== 0) return false;
  const type = reader.readBits(6);
  if (type < 0) return false;
  const wastedFlag = reader.readBits(1);
  if (wastedFlag !== 0 && wastedFlag !== 1) return false;
  let wasted = 0;
  if (wastedFlag === 1) {
    const unary = reader.readUnary();
    if (unary < 0) return false;
    wasted = unary + 1;
  }
  const bitsPerSample = channelBits - wasted;
  // A subframe cannot waste away every bit of its samples.
  if (bitsPerSample <= 0) return false;

  if (type === 0) return reader.skipBits(bitsPerSample);
  if (type === 1) return reader.skipBits(bitsPerSample * blockSize);
  if (type >= 8 && type <= 12) {
    const order = type - 8;
    return reader.skipBits(bitsPerSample * order) && readResidual(reader, blockSize, order);
  }
  if (type >= 32) {
    const order = (type & 0x1f) + 1;
    if (!reader.skipBits(bitsPerSample * order)) return false;
    const precision = reader.readBits(4);
    // 0b1111 is not a precision any encoder may write.
    if (precision < 0 || precision === 0x0f) return false;
    if (reader.readBits(5) < 0) return false;
    return reader.skipBits((precision + 1) * order) && readResidual(reader, blockSize, order);
  }
  // 2..7 and 13..31 are reserved subframe types.
  return false;
}

/**
 * Reads one coded residual: the partition order, then each partition's coding
 * parameter and its samples, either Rice coded (an unary quotient and a
 * remainder of `parameter` bits) or, for the escape parameter, raw values of a
 * declared width. Every residual is consumed, so the following frame starts at
 * the byte the encoder ended this one on.
 */
function readResidual(reader: BitReader, blockSize: number, predictorOrder: number): boolean {
  const method = reader.readBits(2);
  // 0 and 1 are the two Rice methods; 2 and 3 are reserved.
  if (method < 0 || method > 1) return false;
  const parameterBits = method === 0 ? 4 : 5;
  const escape = method === 0 ? 15 : 31;
  const partitionOrder = reader.readBits(4);
  if (partitionOrder < 0) return false;
  const partitions = 1 << partitionOrder;
  const partitionSamples = blockSize >> partitionOrder;
  // The partitions must split the block evenly into this many samples each.
  if (partitionSamples << partitionOrder !== blockSize) return false;
  for (let partition = 0; partition < partitions; partition += 1) {
    const samples = partitionSamples - (partition === 0 ? predictorOrder : 0);
    if (samples < 0) return false;
    const parameter = reader.readBits(parameterBits);
    if (parameter < 0) return false;
    if (parameter === escape) {
      const rawBits = reader.readBits(5);
      if (rawBits < 0) return false;
      if (rawBits > 0 && !reader.skipBits(rawBits * samples)) return false;
      continue;
    }
    for (let index = 0; index < samples; index += 1) {
      if (reader.readUnary() < 0) return false;
      if (!reader.skipBits(parameter)) return false;
    }
  }
  return true;
}

/** Reads the frame's bits, most significant first, bounded by the buffer. */
class BitReader {
  private bit: number;
  private readonly limit: number;

  constructor(
    private readonly bytes: Buffer,
    startByte: number,
    endByte: number,
  ) {
    this.bit = startByte * 8;
    this.limit = endByte * 8;
  }

  /** The byte the cursor sits in, valid only while the cursor is aligned. */
  get byteOffset(): number {
    return this.bit >> 3;
  }

  /** Consumes `count` bits as an unsigned value, or -1 when they run out. */
  readBits(count: number): number {
    if (this.bit + count > this.limit) return -1;
    let value = 0;
    for (let index = 0; index < count; index += 1) {
      const position = this.bit + index;
      value = value * 2 + ((this.bytes[position >> 3] >> (7 - (position & 7))) & 1);
    }
    this.bit += count;
    return value;
  }

  /** Consumes `count` bits of data the structure does not need the value of. */
  skipBits(count: number): boolean {
    if (count < 0 || this.bit + count > this.limit) return false;
    this.bit += count;
    return true;
  }

  /** Counts zero bits up to the next one, or -1 when the bits run out. */
  readUnary(): number {
    let count = 0;
    while (this.bit < this.limit) {
      if ((this.bit & 7) === 0 && this.bit + 8 <= this.limit && this.bytes[this.bit >> 3] === 0) {
        // A whole zero byte is eight more zeros, without reading them one by one.
        this.bit += 8;
        count += 8;
        continue;
      }
      const position = this.bit;
      const value = (this.bytes[position >> 3] >> (7 - (position & 7))) & 1;
      this.bit += 1;
      if (value === 1) return count;
      count += 1;
    }
    return -1;
  }

  /**
   * Moves to the next byte boundary, as every frame pads its last subframe.
   * The remaining bits are the frame's own alignment padding: it is covered by
   * the frame checksum and every encoder writes zeros there, so a frame that
   * pads with data refuses the recording. An already aligned frame pads
   * nothing and consumes no bits.
   */
  alignToByte(): boolean {
    const aligned = (this.bit + 7) & ~7;
    if (aligned > this.limit) return false;
    // readBits advances the cursor exactly to the boundary and reports -1 only
    // when those bits run past the buffer, which the check above already ruled
    // out; anything but zeros is not padding.
    return this.readBits(aligned - this.bit) === 0;
  }
}

/** CRC-8 (polynomial x^8 + x^2 + x + 1) of the bytes of one frame header. */
function crc8(bytes: Buffer): number {
  let crc = 0;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc & 0x80) !== 0 ? ((crc << 1) ^ 0x07) & 0xff : (crc << 1) & 0xff;
    }
  }
  return crc;
}

/** CRC-16 (polynomial x^16 + x^15 + x^2 + x + 1) of the bytes of one frame. */
function crc16(bytes: Buffer): number {
  let crc = 0;
  for (const byte of bytes) {
    crc ^= byte << 8;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc & 0x8000) !== 0 ? ((crc << 1) ^ 0x8005) & 0xffff : (crc << 1) & 0xffff;
    }
  }
  return crc;
}
