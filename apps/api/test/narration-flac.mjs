/**
 * Generated FLAC fixtures for the narration suites. Every recording is built
 * here from bytes, so no binary asset is committed and no external encoder has
 * to be installed: `tinyFlac()` is a complete decodable FLAC file (sixteen
 * silent samples, mono, 16-bit, 8000 Hz) carrying a complete STREAMINFO
 * header, a CRC-8 frame header check and a CRC-16 frame checksum.
 *
 * `zeroAlignmentPaddingFlac()` and `nonzeroAlignmentPaddingFlac()` are the pair
 * that isolates a frame's byte-alignment padding: both carry valid checksums
 * for the bytes they hold and differ only in the padding bits a frame must
 * leave cleared.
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
function streamInfo(
  totalSamples = BLOCK_SAMPLES,
  bitsPerSample = BITS_PER_SAMPLE,
  minBlockSize = BLOCK_SAMPLES,
  maxBlockSize = BLOCK_SAMPLES,
  minFrameSize = 0,
  maxFrameSize = 0,
) {
  const info = Buffer.alloc(34);
  info.writeUInt16BE(minBlockSize, 0);
  info.writeUInt16BE(maxBlockSize, 2);
  // Minimum and maximum encoded frame size in bytes. Zero means the encoder
  // did not measure them, so the bounds constrain nothing.
  info.writeUIntBE(minFrameSize, 4, 3);
  info.writeUIntBE(maxFrameSize, 7, 3);
  // Bytes 10..17: 20 bits sample rate, 3 bits channels-1, 5 bits bits-1, then
  // 36 bits of total samples.
  const packed =
    (BigInt(SAMPLE_RATE) << 44n) |
    (0n << 41n) |
    (BigInt(bitsPerSample - 1) << 36n) |
    BigInt(totalSamples);
  for (let index = 0; index < 8; index += 1) {
    info[10 + index] = Number((packed >> BigInt(56 - 8 * index)) & 0xffn);
  }
  // Bytes 18..33 stay zero: an unknown MD5 of the unencoded audio.
  return info;
}

/** The header of one mono, 16-bit, 8000 Hz frame of `blockSize` samples. */
function frameHeader(frameNumber = 0, blockSize = BLOCK_SAMPLES) {
  if (blockSize < 1 || blockSize > 256) {
    throw new RangeError(`The synthetic frame header cannot code ${blockSize} samples`);
  }
  return Buffer.from([0xff, 0xf8, 0x60, 0x00, frameNumber, blockSize - 1]);
}

/** One CONSTANT subframe: zero padding, type 000000, no wasted bits, silence. */
const SUBFRAME = Buffer.from([0x00, 0x00, 0x00]);

/** One frame from its header and subframe bytes, with both checksums applied. */
function checkedFrame(header, subframe = SUBFRAME) {
  const body = Buffer.concat([header, Buffer.from([crc8(header)]), subframe]);
  const checksum = crc16(body);
  return Buffer.concat([body, Buffer.from([(checksum >> 8) & 0xff, checksum & 0xff])]);
}

/** The one audio frame of the tiny file: a constant subframe of silence. */
function audioFrame(frameNumber = 0, blockSize = BLOCK_SAMPLES) {
  return checkedFrame(frameHeader(frameNumber, blockSize));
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

/**
 * A complete recording of two frames, the shape a real encoder writes for any
 * audio longer than one block. Both frames carry their own number, checksums
 * and the same STREAMINFO as the tiny file.
 */
export function multiFrameFlac() {
  return Buffer.concat([
    FLAC_SIGNATURE,
    metadataBlock(0, streamInfo(BLOCK_SAMPLES * 2), true),
    audioFrame(0),
    audioFrame(1),
  ]);
}

/**
 * The multi-frame recording cut off exactly between its two complete frames:
 * every byte present is a valid frame, but the STREAMINFO header declares
 * thirty-two samples while only the first frame's sixteen remain.
 */
export function betweenFramesFlac() {
  const full = multiFrameFlac();
  return full.subarray(0, full.length - audioFrame(1).length);
}

/**
 * Malformed STREAMINFO headers whose audio frames keep valid checksums: the
 * frame bytes are the tiny file's own, so only the header rules refuse them.
 */
export function malformedStreamInfoFixtures() {
  const base = streamInfo();
  const frame = audioFrame();
  const recording = (info, ...frames) =>
    encoded(Buffer.concat([FLAC_SIGNATURE, metadataBlock(0, info, true), ...frames]));
  const zeroMin = Buffer.from(base);
  zeroMin.writeUInt16BE(0, 0);
  const belowSixteen = Buffer.from(base);
  belowSixteen.writeUInt16BE(15, 0);
  const reversed = Buffer.from(base);
  reversed.writeUInt16BE(BLOCK_SAMPLES * 2, 0);
  reversed.writeUInt16BE(BLOCK_SAMPLES, 2);
  const fixedThirtyTwo = streamInfo(
    BLOCK_SAMPLES * 2,
    BITS_PER_SAMPLE,
    BLOCK_SAMPLES * 2,
    BLOCK_SAMPLES * 2,
  );
  const maxSixteen = streamInfo(
    BLOCK_SAMPLES + 1,
    BITS_PER_SAMPLE,
    BLOCK_SAMPLES,
    BLOCK_SAMPLES,
  );
  // The tiny file's only frame is twelve bytes long, so a minimum of 13 and a
  // maximum of 11 both contradict it and each other; the frame bytes and their
  // checksums stay the tiny file's own.
  const frameSize = frame.length;
  const reversedFrameSizes = streamInfo(
    BLOCK_SAMPLES,
    BITS_PER_SAMPLE,
    BLOCK_SAMPLES,
    BLOCK_SAMPLES,
    frameSize + 1,
    frameSize - 1,
  );
  const minFrameAboveFrame = streamInfo(
    BLOCK_SAMPLES,
    BITS_PER_SAMPLE,
    BLOCK_SAMPLES,
    BLOCK_SAMPLES,
    frameSize + 1,
    0,
  );
  const maxFrameBelowFrame = streamInfo(
    BLOCK_SAMPLES,
    BITS_PER_SAMPLE,
    BLOCK_SAMPLES,
    BLOCK_SAMPLES,
    0,
    frameSize - 1,
  );
  return [
    [
      "a STREAMINFO block whose minimum block size is zero",
      recording(zeroMin, frame),
    ],
    [
      "a STREAMINFO block whose minimum block size is below sixteen",
      recording(belowSixteen, frame),
    ],
    [
      "a STREAMINFO block whose minimum block size exceeds its maximum",
      recording(reversed, frame),
    ],
    [
      "a non-final frame shorter than the STREAMINFO minimum block size",
      recording(fixedThirtyTwo, audioFrame(0), audioFrame(1)),
    ],
    [
      "a frame longer than the STREAMINFO maximum block size",
      recording(maxSixteen, audioFrame(0, BLOCK_SAMPLES + 1)),
    ],
    [
      "a STREAMINFO block whose minimum frame size exceeds its maximum frame size",
      recording(reversedFrameSizes, frame),
    ],
    [
      "a frame shorter than the STREAMINFO minimum frame size",
      recording(minFrameAboveFrame, frame),
    ],
    [
      "a frame longer than the STREAMINFO maximum frame size",
      recording(maxFrameBelowFrame, frame),
    ],
  ];
}

/**
 * The tiny recording with both encoded frame-size bounds declared: its only
 * frame is exactly twelve bytes, so the header records twelve for each. A
 * validator that rejected every nonzero frame-size field would refuse it.
 */
export function frameSizeBoundedFlac() {
  const frame = audioFrame();
  return Buffer.concat([
    FLAC_SIGNATURE,
    metadataBlock(
      0,
      streamInfo(
        BLOCK_SAMPLES,
        BITS_PER_SAMPLE,
        BLOCK_SAMPLES,
        BLOCK_SAMPLES,
        frame.length,
        frame.length,
      ),
      true,
    ),
    frame,
  ]);
}

/** The tiny file as canonical padded base64, the wire shape of a recording. */
export function tinyFlacBase64() {
  return tinyFlac().toString("base64");
}

/**
 * A recording whose last subframe ends two bytes and a half in: twelve-bit
 * samples make every subframe of this stream a whole number of half bytes, so
 * the frame ends four bits short of a byte boundary and pads with those four
 * bits. The sample size comes from STREAMINFO (frame code 0), so the frame
 * header and its CRC-8 are the tiny file's own.
 */
function paddedSubframeFrame(padding) {
  // 00000000: subframe header (zero pad, CONSTANT, no wasted bits).
  // 0x12 0x3_: twelve bits of the constant sample, then the alignment nibble.
  return checkedFrame(frameHeader(), Buffer.from([0x00, 0x12, 0x30 | padding]));
}

/** The twelve-bit stream both alignment fixtures are frames of. */
function twelveBitMetadata() {
  return metadataBlock(0, streamInfo(BLOCK_SAMPLES, 12), true);
}

/**
 * The valid alignment fixture: a complete decodable 12-bit recording whose
 * frame pads the last four bits of its final byte with zeros, with both
 * checksums computed over the padded frame.
 */
export function zeroAlignmentPaddingFlac() {
  return Buffer.concat([FLAC_SIGNATURE, twelveBitMetadata(), paddedSubframeFrame(0x00)]);
}

/**
 * The same recording with the four alignment padding bits set instead of
 * cleared. Header and frame checksums are valid for the bytes as they stand,
 * so only the rule that a frame pads with zeros separates it from the valid
 * twin: a decoder that ignores those bits would play it.
 */
export function nonzeroAlignmentPaddingFlac() {
  return Buffer.concat([FLAC_SIGNATURE, twelveBitMetadata(), paddedSubframeFrame(0x0f)]);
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
  const recording = (...frames) =>
    Buffer.concat([FLAC_SIGNATURE, metadataBlock(0, streamInfoPayload, true), ...frames]);
  const flip = (bytes, index) => {
    const copy = Buffer.from(bytes);
    copy[index] ^= 0x01;
    return copy;
  };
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
    // Only one STREAMINFO block is permitted, even when a duplicate carries
    // a complete payload and the following frame still has valid checksums.
    [
      "a second STREAMINFO block with an empty payload",
      encoded(
        Buffer.concat([
          FLAC_SIGNATURE,
          metadataOf(false),
          metadataBlock(0, Buffer.alloc(0), true),
          frame,
        ]),
      ),
    ],
    [
      "a second complete STREAMINFO block",
      encoded(Buffer.concat([FLAC_SIGNATURE, metadataOf(false), metadataOf(true), frame])),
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
    // STREAMINFO headers whose frame bytes and checksums are still valid.
    ...malformedStreamInfoFixtures(),
    // The declared count constrains the frames: a file cut cleanly between
    // two complete frames still stops short of the samples it declares.
    [
      "a recording cut off exactly between complete frames",
      encoded(betweenFramesFlac()),
    ],
    [
      "a recording declaring fewer samples than its frames decode",
      encoded(
        Buffer.concat([
          FLAC_SIGNATURE,
          metadataBlock(0, streamInfo(BLOCK_SAMPLES * 2 - 1), true),
          audioFrame(0),
          audioFrame(1),
        ]),
      ),
    ],
    [
      "a recording declaring more samples than its frames decode",
      encoded(
        Buffer.concat([
          FLAC_SIGNATURE,
          metadataBlock(0, streamInfo(BLOCK_SAMPLES + 1), true),
          audioFrame(0),
        ]),
      ),
    ],
    [
      "a recording one byte over 4 MiB",
      paddedFlac(MAX_AUDIO_BYTES + 1).toString("base64"),
    ],
    // Frame-level damage: the metadata is intact and the bytes after it are
    // what a player cannot decode.
    [
      "bytes after the metadata that are no audio frame",
      encoded(recording(Buffer.from("not a flac frame at all", "latin1"))),
    ],
    ["a frame truncated before its frame checksum", encoded(recording(frame.subarray(0, frame.length - 2)))],
    ["a frame truncated inside its subframe", encoded(recording(frame.subarray(0, 8)))],
    ["a frame cut off at its header checksum", encoded(recording(frame.subarray(0, 6)))],
    ["a frame whose header checksum is wrong", encoded(recording(flip(frame, 6)))],
    ["a frame whose frame checksum is wrong", encoded(recording(flip(frame, frame.length - 1)))],
    [
      "a frame with a reserved subframe type",
      encoded(recording(checkedFrame(frameHeader(), Buffer.from([0x04, 0x00, 0x00])))),
    ],
    [
      "a frame with a reserved channel assignment",
      encoded(
        recording(
          checkedFrame(Buffer.from([0xff, 0xf8, 0x60, 0xf0, 0x00, BLOCK_SAMPLES - 1])),
        ),
      ),
    ],
    [
      "a frame with a reserved sample size",
      encoded(
        recording(
          checkedFrame(Buffer.from([0xff, 0xf8, 0x60, 0x06, 0x00, BLOCK_SAMPLES - 1])),
        ),
      ),
    ],
    [
      "a second frame truncated after a complete first frame",
      encoded(recording(audioFrame(0), audioFrame(1).subarray(0, 5))),
    ],
    [
      "bytes appended after the last complete frame",
      encoded(Buffer.concat([tinyFlac(), Buffer.from([0x00, 0x00])])),
    ],
    [
      "a frame whose subframe claims more samples than it holds",
      encoded(
        recording(
          checkedFrame(frameHeader(), Buffer.from([0x02, 0x00, 0x00, 0x00, 0x00, 0x00])),
        ),
      ),
    ],
    [
      "a frame whose alignment padding is not zero",
      nonzeroAlignmentPaddingFlac().toString("base64"),
    ],
  ];
}
