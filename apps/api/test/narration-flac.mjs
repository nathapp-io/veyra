/**
 * Generated FLAC fixtures for the narration suites. Every recording is built
 * here from bytes, so no binary asset is committed and no external encoder has
 * to be installed: `tinyFlac()` is a complete decodable FLAC file (sixteen
 * silent samples, mono, 16-bit, 8000 Hz) carrying a complete STREAMINFO
 * header, a CRC-8 frame header check and a CRC-16 frame checksum.
 *
 * `paddedFlac(4194304)` is the boundary fixture: the same tiny file with the
 * last-metadata-block flag cleared on STREAMINFO and a final PADDING block
 * inserted before the first frame, its three-byte length and zero payload
 * sized so the whole file is exactly the requested number of bytes.
 */

/** The largest recording a take may store, decoded. */
export const MAX_AUDIO_BYTES = 4 * 1024 * 1024;

const BLOCK_SAMPLES = 16;
const SAMPLE_RATE = 8000;
const BITS_PER_SAMPLE = 16;

/** End of the tiny file's metadata: signature, STREAMINFO header and block. */
const METADATA_END = 4 + 4 + 34;

const FLAC_SIGNATURE = Buffer.from("fLaC", "latin1");

/** CRC-8 (polynomial x^8 + x^2 + x + 1) of one frame header. */
function crc8(bytes) {
  let crc = 0;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc & 0x80) !== 0 ? ((crc << 1) ^ 0x07) & 0xff : (crc << 1) & 0xff;
    }
  }
  return crc;
}

/** CRC-16 (polynomial x^16 + x^15 + x^2 + x + 1) of one whole frame. */
function crc16(bytes) {
  let crc = 0;
  for (const byte of bytes) {
    crc ^= byte << 8;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc & 0x8000) !== 0 ? ((crc << 1) ^ 0x8005) & 0xffff : (crc << 1) & 0xffff;
    }
  }
  return crc;
}

/** The 34-byte STREAMINFO block of the tiny file. */
function streamInfo() {
  const info = Buffer.alloc(34);
  info.writeUInt16BE(BLOCK_SAMPLES, 0);
  info.writeUInt16BE(BLOCK_SAMPLES, 2);
  // Minimum and maximum frame size stay zero: the encoder did not measure them.
  // Bytes 10..17: 20 bits sample rate, 3 bits channels-1, 5 bits bits-1, then
  // 36 bits of total samples.
  const packed =
    (BigInt(SAMPLE_RATE) << 44n) |
    (0n << 41n) |
    (BigInt(BITS_PER_SAMPLE - 1) << 36n) |
    BigInt(BLOCK_SAMPLES);
  for (let index = 0; index < 8; index += 1) {
    info[10 + index] = Number((packed >> BigInt(56 - 8 * index)) & 0xffn);
  }
  // Bytes 18..33 stay zero: an unknown MD5 of the unencoded audio.
  return info;
}

/** The one audio frame of the tiny file: a constant subframe of silence. */
function audioFrame() {
  const header = Buffer.from([0xff, 0xf8, 0x60, 0x00, 0x00, BLOCK_SAMPLES - 1]);
  const body = Buffer.concat([
    header,
    Buffer.from([crc8(header)]),
    // One CONSTANT subframe: zero padding, type 000000, no wasted bits.
    Buffer.from([0x00, 0x00, 0x00]),
  ]);
  const checksum = crc16(body);
  return Buffer.concat([body, Buffer.from([(checksum >> 8) & 0xff, checksum & 0xff])]);
}

/** A complete decodable FLAC file, 54 bytes long. */
export function tinyFlac() {
  return Buffer.concat([
    FLAC_SIGNATURE,
    Buffer.from([0x80, 0x00, 0x00, 34]),
    streamInfo(),
    audioFrame(),
  ]);
}

/** The tiny file as canonical padded base64, the wire shape of a recording. */
export function tinyFlacBase64() {
  return tinyFlac().toString("base64");
}

/**
 * The tiny file padded to exactly `totalBytes`: the last-block flag is cleared
 * on STREAMINFO and a final PADDING block with zero payload fills the gap
 * before the first frame, including its own four-byte header.
 */
export function paddedFlac(totalBytes = MAX_AUDIO_BYTES) {
  const tiny = tinyFlac();
  const paddingBytes = totalBytes - tiny.length - 4;
  if (paddingBytes < 0 || paddingBytes > 0xffffff) {
    throw new RangeError(`Cannot pad a FLAC file to ${totalBytes} bytes`);
  }
  const padded = Buffer.alloc(totalBytes);
  tiny.copy(padded, 0, 0, METADATA_END);
  padded[4] &= 0x7f;
  padded[METADATA_END] = 0x81;
  padded.writeUIntBE(paddingBytes, METADATA_END + 1, 3);
  tiny.copy(padded, METADATA_END + 4 + paddingBytes, METADATA_END);
  return padded;
}

/** The 4 MiB boundary fixture as canonical padded base64. */
export function paddedFlacBase64(totalBytes = MAX_AUDIO_BYTES) {
  return paddedFlac(totalBytes).toString("base64");
}

/** Every byte of `bytes` with the given edits applied, as canonical base64. */
const encoded = (bytes) => Buffer.from(bytes).toString("base64");

/** One metadata block header plus its payload, as a list of pieces. */
function metadataBlock(type, payload, last) {
  const header = Buffer.alloc(4);
  header[0] = (last ? 0x80 : 0x00) | type;
  header.writeUIntBE(payload.length, 1, 3);
  return Buffer.concat([header, payload]);
}

/**
 * Recordings no take may store, each name saying which rule it breaks. Every
 * fixture is canonically padded base64 unless its name says otherwise, so the
 * payload itself is what is wrong, not the encoding.
 */
export function badAudioFixtures() {
  const streamInfoPayload = streamInfo();
  const zeroRate = Buffer.from(streamInfoPayload);
  zeroRate[10] = 0;
  zeroRate[11] = 0;
  zeroRate[12] &= 0x0f;
  const frame = audioFrame();
  const metadataOf = (last) =>
    metadataBlock(0, streamInfoPayload, last);
  return [
    ["an empty recording", ""],
    ["audio that is not base64", "not base64!"],
    ["base64 of the wrong length", "AAAAA"],
    ["base64 padding inside the payload", "AA=A"],
    ["non-canonical base64 pad bits", "AB=="],
    [
      "unpadded base64",
      Buffer.concat([tinyFlac(), Buffer.from([0])])
        .toString("base64")
        .replace(/=+$/, ""),
    ],
    ["a WAV recording", encoded(Buffer.from("RIFF\x24\x00\x00\x00WAVEfmt ", "latin1"))],
    ["the signature with nothing after it", encoded(FLAC_SIGNATURE)],
    ["a truncated STREAMINFO header", encoded(tinyFlac().subarray(0, 41))],
    [
      "a STREAMINFO block shorter than 34 bytes",
      encoded(
        Buffer.concat([
          FLAC_SIGNATURE,
          metadataBlock(0, streamInfoPayload.subarray(0, 33), true),
          frame,
        ]),
      ),
    ],
    [
      "no STREAMINFO block at all",
      encoded(
        Buffer.concat([
          FLAC_SIGNATURE,
          metadataBlock(1, Buffer.alloc(4), true),
          frame,
        ]),
      ),
    ],
    [
      "a STREAMINFO block flagged as padding",
      encoded(
        Buffer.concat([
          FLAC_SIGNATURE,
          metadataBlock(1, streamInfoPayload, true),
          frame,
        ]),
      ),
    ],
    [
      "a STREAMINFO block with no last-block flag anywhere",
      encoded(Buffer.concat([FLAC_SIGNATURE, metadataOf(false), frame])),
    ],
    [
      "a STREAMINFO block with a zero sample rate",
      encoded(Buffer.concat([FLAC_SIGNATURE, metadataBlock(0, zeroRate, true), frame])),
    ],
    [
      "metadata with no audio frames",
      encoded(Buffer.concat([FLAC_SIGNATURE, metadataOf(true)])),
    ],
    [
      "a padding block longer than the file",
      encoded(
        Buffer.concat([
          FLAC_SIGNATURE,
          metadataOf(false),
          Buffer.from([0x81, 0x00, 0x01, 0x00, 0x00]),
        ]),
      ),
    ],
    [
      "a recording one byte over 4 MiB",
      paddedFlac(MAX_AUDIO_BYTES + 1).toString("base64"),
    ],
  ];
}
