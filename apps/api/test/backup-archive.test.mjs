/**
 * Backup archive codec: encoding records into a gzip stream of JSON lines and
 * reading them back with the header, trailer count and checksum checks.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import { Readable } from "node:stream";
import { constants as zlibConstants, crc32, createGzip, gunzipSync, gzipSync } from "node:zlib";
import {
  BACKUP_RECORD_TYPES,
  BackupInvalidError,
} from "../dist/modules/backup/backup-records.js";
import {
  decodeBackup,
  encodeBackup,
  summarizeBackup,
} from "../dist/modules/backup/backup-archive.js";

const CREATED_AT = new Date("2026-12-25T08:00:00.000Z");
/** One archive line's bytes, line feed included. */
const LINE_LIMIT = 100663296;

const ID = {
  topic: "11111111-1111-4111-8111-111111111111",
  source: "22222222-2222-4222-8222-222222222222",
  claim: "33333333-3333-4333-8333-333333333333",
  brief: "44444444-4444-4444-8444-444444444444",
  revision: "55555555-5555-4555-8555-555555555555",
  media: "77777777-7777-4777-8777-777777777777",
  renderJob: "88888888-8888-4888-8888-888888888888",
  narrationTake: "99999999-9999-4999-8999-999999999999",
  previewJob: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  previewRequest: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  motionJob: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
  motionRequest: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
};

const IMAGE_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01, 0x02]);
const AUDIO_BYTES = Buffer.from([0x66, 0x4c, 0x61, 0x43, 0x00, 0x07]);
const CLIP_BYTES = Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70]);

function fixtureRecords() {
  const scenes = [0, 1, 2, 3, 4].map((index) => ({
    seconds: index + 1,
    line: `Line ${index}`,
    caption: `Caption ${index}`,
    note: "",
  }));
  return [
    {
      type: "brand",
      row: {
        id: "99999999-9999-4999-8999-999999999999",
        name: "Synthetic brand",
        revision: 2,
        voice: "Calm.",
        readers: "",
        examples: [],
        avoidWords: ["leverage"],
        avoidTopics: "",
      },
    },
    {
      type: "topic",
      row: {
        id: ID.topic,
        title: "Image conversion",
        format: "Both",
        style: "Color",
        archived: false,
      },
    },
    {
      type: "source",
      row: {
        id: ID.source,
        topicId: ID.topic,
        kind: "url",
        value: "https://example.test/a",
      },
    },
    {
      type: "claim",
      row: {
        id: ID.claim,
        topicId: ID.topic,
        sourceId: ID.source,
        text: "Saved 400 KB",
        status: "verified",
        verificationLosses: 1,
      },
    },
    {
      type: "brief",
      row: {
        id: ID.brief,
        topicId: ID.topic,
        version: 1,
        direction: "Compare the file sizes",
        evidence: [
          {
            claimId: ID.claim,
            text: "Saved 400 KB",
            sourceId: ID.source,
            kind: "url",
            value: "https://example.test/a",
            verificationLosses: 1,
          },
        ],
      },
    },
    {
      type: "revision",
      row: {
        id: ID.revision,
        topicId: ID.topic,
        snapshotId: ID.brief,
        kind: "Post",
        version: 1,
        text: "Draft text",
      },
    },
    {
      type: "decision",
      row: {
        revisionId: ID.revision,
        status: "Changes requested",
        note: "Explain the sample size",
      },
    },
    {
      type: "media",
      row: {
        id: ID.media,
        topicId: ID.topic,
        name: "before.png",
        mime: "image/png",
        size: IMAGE_BYTES.length,
        rights: "Owned",
        bytesBase64: IMAGE_BYTES.toString("base64"),
      },
    },
    {
      type: "slot",
      row: {
        topicId: ID.topic,
        revisionId: ID.revision,
        slot: "Hook",
        assetId: ID.media,
      },
    },
    {
      type: "renderJob",
      row: {
        id: ID.renderJob,
        topicId: ID.topic,
        revisionId: ID.revision,
        slots: {
          Hook: ID.media,
          Setup: ID.media,
          Change: ID.media,
          Result: ID.media,
          Takeaway: ID.media,
          Audio: null,
        },
        state: "queued",
        progress: 0,
        receipt: null,
        dedupeKey: "topic:revision:Hook:Setup:Change:Result:Takeaway",
        createdAt: "2026-12-25T08:00:01.000Z",
      },
    },
    {
      type: "narrationTake",
      row: {
        id: ID.narrationTake,
        topicId: ID.topic,
        revisionId: ID.revision,
        beat: "Hook",
        line: "Line 0",
        voice: "River",
        seed: 42,
        state: "queued",
        queuedAt: "2026-12-25T08:00:02.000Z",
        audioBase64: AUDIO_BYTES.toString("base64"),
      },
    },
    {
      type: "narrationSelection",
      row: {
        topicId: ID.topic,
        revisionId: ID.revision,
        beat: "Hook",
        takeId: ID.narrationTake,
      },
    },
    {
      type: "previewJob",
      row: {
        id: ID.previewJob,
        topicId: ID.topic,
        revisionId: ID.revision,
        rendererVersion: 1,
        board: { style: "Color", scenes },
        visuals: [ID.media, ID.media, ID.media, ID.media, ID.media],
        soundtrack: { kind: "silent" },
        state: "queued",
        error: null,
        dedupeKey: "preview-key",
      },
    },
    {
      type: "previewRequest",
      row: {
        topicId: ID.topic,
        revisionId: ID.revision,
        requestId: ID.previewRequest,
        payloadKey: "request-key",
        jobId: ID.previewJob,
      },
    },
    {
      type: "previewArtifact",
      row: {
        topicId: ID.topic,
        jobId: ID.previewJob,
        kind: "video",
        bytesBase64: CLIP_BYTES.toString("base64"),
      },
    },
    {
      type: "previewDecision",
      row: {
        jobId: ID.previewJob,
        status: "Approved",
        note: null,
        positionMs: null,
      },
    },
    {
      type: "motionJob",
      row: {
        id: ID.motionJob,
        topicId: ID.topic,
        revisionId: ID.revision,
        beat: "Hook",
        sourceAssetId: ID.media,
        direction: "Push in slightly",
        seed: 7,
        workflow: "wan22-i2v-v1",
        state: "queued",
        assetId: null,
        requestId: ID.motionRequest,
        requestKey: "motion-key",
      },
    },
    {
      type: "motionCandidate",
      row: {
        topicId: ID.topic,
        jobId: ID.motionJob,
        bytesBase64: CLIP_BYTES.toString("base64"),
      },
    },
  ];
}

async function* iterate(records) {
  for (const record of records) yield record;
}

async function collect(stream) {
  const chunks = [];
  for await (const chunk of stream) chunks.push(chunk);
  return Buffer.concat(chunks);
}

/** Valid uncompressed archive content for the given records. */
function archiveContent(records, options = {}) {
  const header = JSON.stringify({
    format: "VeyraBackup/1",
    createdAt: CREATED_AT.toISOString(),
  });
  const recordLines = records.map((record) => `${JSON.stringify(record)}\n`);
  const preceding = `${header}\n${recordLines.join("")}`;
  const sha256 =
    options.sha256 ?? createHash("sha256").update(preceding, "utf8").digest("hex");
  const trailer = JSON.stringify({
    type: "end",
    records: options.records ?? records.length,
    sha256,
  });
  return `${preceding}${trailer}\n`;
}

function gzipped(content) {
  return Readable.from([gzipSync(Buffer.from(content, "utf8"))]);
}

async function catchError(promise) {
  try {
    await promise;
    return null;
  } catch (error) {
    return error;
  }
}

test("AC-1 decodeBackup yields encoded records deeply equal and in order", async () => {
  const records = fixtureRecords();
  assert.deepEqual(
    records.map((record) => record.type),
    [...BACKUP_RECORD_TYPES],
    "the fixture holds one record of every type in table order",
  );
  const decoded = await decodeBackup(encodeBackup(iterate(records), CREATED_AT));
  const out = [];
  for await (const record of decoded.records) out.push(record);
  assert.deepEqual(out, records);
});

test("AC-2 decodeBackup resolves the header format and UTC ISO createdAt", async () => {
  const createdAt = new Date("2026-03-01T10:20:30.456+02:00");
  const decoded = await decodeBackup(encodeBackup(iterate([]), createdAt));
  assert.equal(decoded.header.format, "VeyraBackup/1");
  assert.equal(decoded.header.createdAt, "2026-03-01T08:20:30.456Z");
  for await (const record of decoded.records) {
    assert.fail(`unexpected record ${record.type}`);
  }
});

test("AC-3 encodeBackup trailer records equals the number of records written", async () => {
  const records = fixtureRecords().slice(0, 3);
  const archive = await collect(encodeBackup(iterate(records), CREATED_AT));
  const lines = gunzipSync(archive).toString("utf8").split("\n");
  const trailer = JSON.parse(lines[lines.length - 2]);
  assert.equal(trailer.type, "end");
  assert.equal(trailer.records, 3);
});

test("AC-4 encodeBackup trailer sha256 covers every preceding uncompressed byte", async () => {
  const records = fixtureRecords().slice(0, 4);
  const archive = await collect(encodeBackup(iterate(records), CREATED_AT));
  const uncompressed = gunzipSync(archive);
  const text = uncompressed.toString("utf8");
  const lines = text.split("\n");
  const trailerLine = lines[lines.length - 2];
  const trailer = JSON.parse(trailerLine);
  assert.match(trailer.sha256, /^[0-9a-f]{64}$/);
  const trailerBytes = Buffer.byteLength(trailerLine, "utf8") + 1;
  const preceding = uncompressed.subarray(0, uncompressed.length - trailerBytes);
  assert.equal(
    trailer.sha256,
    createHash("sha256").update(preceding).digest("hex"),
  );
});

test("AC-5 encodeBackup emits its header before pulling the record iterable", async () => {
  let pulls = 0;
  const records = {
    [Symbol.asyncIterator]() {
      return {
        async next() {
          pulls += 1;
          return { done: true, value: undefined };
        },
      };
    },
  };
  const decoded = await decodeBackup(encodeBackup(records, CREATED_AT));
  assert.equal(pulls, 0);
  assert.equal(decoded.header.format, "VeyraBackup/1");
  for await (const record of decoded.records) {
    assert.fail(`unexpected record ${record.type}`);
  }
  assert.equal(pulls, 1);
});

test("AC-6 summarizeBackup of a zero-record archive resolves records 0", async () => {
  const summary = await summarizeBackup(encodeBackup(iterate([]), CREATED_AT));
  assert.equal(summary.records, 0);
  assert.equal(summary.format, "VeyraBackup/1");
  assert.equal(summary.createdAt, CREATED_AT.toISOString());
});

test("AC-7 summarizeBackup counts every record type with zero for absent types", async () => {
  const records = fixtureRecords().filter((record) =>
    ["topic", "source", "claim"].includes(record.type),
  );
  const summary = await summarizeBackup(encodeBackup(iterate(records), CREATED_AT));
  assert.deepEqual(Object.keys(summary.counts), [...BACKUP_RECORD_TYPES]);
  assert.equal(summary.records, 3);
  assert.equal(summary.counts.topic, 1);
  assert.equal(summary.counts.source, 1);
  assert.equal(summary.counts.claim, 1);
  assert.equal(summary.counts.brief, 0);
  assert.equal(summary.counts.motionCandidate, 0);
});

test("AC-8 decodeBackup rejects with format for a stream that is not gzip", async () => {
  const error = await catchError(
    decodeBackup(Readable.from([Buffer.from('{"format":"VeyraBackup/1"}\n')])),
  );
  assert.ok(error instanceof BackupInvalidError);
  assert.equal(error.reason, "format");
});

test("AC-9 decodeBackup rejects with format for a header whose format is VeyraBackup/2", async () => {
  const content = `${JSON.stringify({
    format: "VeyraBackup/2",
    createdAt: CREATED_AT.toISOString(),
  })}\n{"type":"end","records":0,"sha256":"${"0".repeat(64)}"}\n`;
  const error = await catchError(decodeBackup(gzipped(content)));
  assert.ok(error instanceof BackupInvalidError);
  assert.equal(error.reason, "format");
});

test("decodeBackup rejects with format for a header createdAt that is not a UTC ISO-8601 timestamp", async () => {
  const cases = [
    "December 25, 2026", // parseable by Date.parse, not ISO-8601
    "2026-12-25T10:00:00+02:00", // ISO-8601 with a non-UTC offset
    "2026-12-25T08:00:00", // ISO-8601 without a UTC designator
    "2026-02-30T08:00:00.000Z", // parseable, but not a real calendar time
  ];
  for (const createdAt of cases) {
    const content = `${JSON.stringify({ format: "VeyraBackup/1", createdAt })}\n`;
    const error = await catchError(decodeBackup(gzipped(content)));
    assert.ok(error instanceof BackupInvalidError, `expected invalid header for ${createdAt}`);
    assert.equal(error.reason, "format", `expected format reason for ${createdAt}`);
  }
});

test("AC-10 records iterable yields complete records then throws checksum without a trailer", async () => {
  const records = fixtureRecords().slice(0, 2);
  const header = JSON.stringify({
    format: "VeyraBackup/1",
    createdAt: CREATED_AT.toISOString(),
  });
  const content = `${header}\n${records.map((record) => `${JSON.stringify(record)}\n`).join("")}`;
  const decoded = await decodeBackup(gzipped(content));
  const seen = [];
  let error = null;
  try {
    for await (const record of decoded.records) seen.push(record);
  } catch (caught) {
    error = caught;
  }
  assert.deepEqual(seen, records);
  assert.ok(error instanceof BackupInvalidError);
  assert.equal(error.reason, "checksum");
});

test("AC-11 records iterable throws checksum for a gzip stream truncated after the header", async () => {
  const records = fixtureRecords().slice(0, 3);
  const full = gzipSync(Buffer.from(archiveContent(records), "utf8"));
  // Drop the gzip trailer so the stream decompresses after the header and
  // then ends without a complete gzip stream.
  const truncated = full.subarray(0, full.length - 8);
  const decoded = await decodeBackup(Readable.from([truncated]));
  assert.equal(decoded.header.format, "VeyraBackup/1");
  const error = await catchError(
    (async () => {
      for await (const record of decoded.records) void record;
    })(),
  );
  assert.ok(error instanceof BackupInvalidError);
  assert.equal(error.reason, "checksum");
});

test("AC-12 records iterable throws checksum for a trailer whose sha256 is wrong", async () => {
  const records = fixtureRecords().slice(0, 2);
  const content = archiveContent(records, { sha256: "0".repeat(64) });
  const decoded = await decodeBackup(gzipped(content));
  const error = await catchError(
    (async () => {
      for await (const record of decoded.records) void record;
    })(),
  );
  assert.ok(error instanceof BackupInvalidError);
  assert.equal(error.reason, "checksum");
});

test("AC-13 records iterable throws checksum for a trailer whose records value is wrong", async () => {
  const records = fixtureRecords().slice(0, 2);
  const content = archiveContent(records, { records: 3 });
  const decoded = await decodeBackup(gzipped(content));
  const error = await catchError(
    (async () => {
      for await (const record of decoded.records) void record;
    })(),
  );
  assert.ok(error instanceof BackupInvalidError);
  assert.equal(error.reason, "checksum");
});

test("AC-14 records iterable throws checksum for a line after the trailer", async () => {
  const records = fixtureRecords().slice(0, 2);
  const content = `${archiveContent(records)}${JSON.stringify(records[0])}\n`;
  const decoded = await decodeBackup(gzipped(content));
  const error = await catchError(
    (async () => {
      for await (const record of decoded.records) void record;
    })(),
  );
  assert.ok(error instanceof BackupInvalidError);
  assert.equal(error.reason, "checksum");
});

test("a corrupt gzip trailer fails as checksum after the records, whatever the chunk layout", async () => {
  const records = fixtureRecords().slice(0, 2);
  const full = gzipSync(Buffer.from(archiveContent(records), "utf8"));
  // Only the CRC32 that closes the gzip member is damaged, so the compressed
  // content itself decodes whole and the member ends in a trailer failure.
  const corrupted = Buffer.from(full);
  corrupted[corrupted.length - 8] ^= 0xff;
  const layouts = [
    ["one chunk", [corrupted]],
    [
      "the trailer in its own chunk",
      [corrupted.subarray(0, corrupted.length - 8), corrupted.subarray(corrupted.length - 8)],
    ],
    [
      "the trailer split across chunks",
      [corrupted.subarray(0, corrupted.length - 4), corrupted.subarray(corrupted.length - 4)],
    ],
  ];
  for (const [name, chunks] of layouts) {
    const decoded = await decodeBackup(Readable.from(chunks));
    assert.equal(decoded.header.format, "VeyraBackup/1", `${name}: the valid header is exposed`);
    const seen = [];
    let error = null;
    try {
      for await (const record of decoded.records) seen.push(record);
    } catch (caught) {
      error = caught;
    }
    assert.deepEqual(seen, records, `${name}: every valid record is exposed before the failure`);
    assert.ok(error instanceof BackupInvalidError, `${name}: expected a BackupInvalidError`);
    assert.equal(error.reason, "checksum", name);
    assert.equal(error.message, "Backup archive is invalid: checksum", name);
  }
});

test("a corrupt gzip member followed by zero padding fails as checksum after the records", async () => {
  const records = fixtureRecords().slice(0, 2);
  const full = gzipSync(Buffer.from(archiveContent(records), "utf8"));
  // The member decodes whole and only its CRC32 is damaged. Four zero bytes
  // follow it, as some writers pad a gzip stream with, so the trailer is not
  // the last eight bytes of the archive.
  const corrupted = Buffer.from(full);
  corrupted[corrupted.length - 8] ^= 0xff;
  const padded = Buffer.concat([corrupted, Buffer.alloc(4)]);
  const layouts = [
    ["one chunk", [padded]],
    [
      "the padding in its own chunk",
      [padded.subarray(0, padded.length - 4), padded.subarray(padded.length - 4)],
    ],
    [
      "the trailer and the padding apart",
      [padded.subarray(0, padded.length - 8), padded.subarray(padded.length - 8)],
    ],
    [
      "two bytes into the trailer",
      [padded.subarray(0, padded.length - 10), padded.subarray(padded.length - 10)],
    ],
  ];
  for (const [name, chunks] of layouts) {
    const decoded = await decodeBackup(Readable.from(chunks));
    assert.equal(decoded.header.format, "VeyraBackup/1", `${name}: the valid header is exposed`);
    const { seen, error } = await drainRecords(decoded.records);
    assert.deepEqual(seen, records, `${name}: every valid record is exposed before the failure`);
    assert.ok(error instanceof BackupInvalidError, `${name}: expected a BackupInvalidError`);
    assert.equal(error.reason, "checksum", name);
    assert.equal(error.message, "Backup archive is invalid: checksum", name);
  }
});

test("a valid gzip member followed by zero padding fails as checksum after the records", async () => {
  const records = fixtureRecords().slice(0, 2);
  const padded = Buffer.concat([
    gzipSync(Buffer.from(archiveContent(records), "utf8")),
    Buffer.alloc(4),
  ]);
  for (const [name, chunks] of [
    ["one chunk", [padded]],
    ["the padding in its own chunk", [padded.subarray(0, padded.length - 4), padded.subarray(padded.length - 4)]],
  ]) {
    const decoded = await decodeBackup(Readable.from(chunks));
    assert.equal(decoded.header.format, "VeyraBackup/1", `${name}: the valid header is exposed`);
    const { seen, error } = await drainRecords(decoded.records);
    assert.deepEqual(seen, records, `${name}: every valid record is exposed before the failure`);
    assert.ok(error instanceof BackupInvalidError, `${name}: expected a BackupInvalidError`);
    assert.equal(error.reason, "checksum", name);
  }
});

test("an archive written as two gzip members decodes whole", async () => {
  const records = fixtureRecords().slice(0, 2);
  const lines = archiveContent(records).split(/(?<=\n)/);
  // The first member carries the header and the first record, the second the
  // rest: gzip readers treat concatenated members as one stream.
  const members = [
    gzipSync(Buffer.from(lines.slice(0, 2).join(""), "utf8")),
    gzipSync(Buffer.from(lines.slice(2).join(""), "utf8")),
  ];
  const archive = Buffer.concat(members);
  for (const [name, chunks] of [
    ["one chunk", [archive]],
    ["one chunk per member", members],
  ]) {
    const decoded = await decodeBackup(Readable.from(chunks));
    assert.equal(decoded.header.format, "VeyraBackup/1", name);
    const { seen, error } = await drainRecords(decoded.records);
    assert.equal(error, null, `${name}: expected the whole archive to decode`);
    assert.deepEqual(seen, records, name);
  }
  assert.equal(
    (await summarizeBackup(Readable.from([archive]))).records,
    records.length,
    "the whole two-member archive is valid",
  );
});

test("a corrupt second gzip member fails as checksum after the records", async () => {
  const records = fixtureRecords().slice(0, 2);
  const lines = archiveContent(records).split(/(?<=\n)/);
  const first = gzipSync(Buffer.from(lines.slice(0, 2).join(""), "utf8"));
  const second = Buffer.from(gzipSync(Buffer.from(lines.slice(2).join(""), "utf8")));
  // Only the CRC32 that closes the second member is damaged.
  second[second.length - 8] ^= 0xff;
  const archive = Buffer.concat([first, second]);
  const layouts = [
    ["one chunk", [archive]],
    ["one chunk per member", [first, second]],
    [
      "the second trailer in its own chunk",
      [Buffer.concat([first, second.subarray(0, second.length - 8)]), second.subarray(second.length - 8)],
    ],
  ];
  for (const [name, chunks] of layouts) {
    const decoded = await decodeBackup(Readable.from(chunks));
    assert.equal(decoded.header.format, "VeyraBackup/1", `${name}: the valid header is exposed`);
    const { seen, error } = await drainRecords(decoded.records);
    assert.deepEqual(seen, records, `${name}: every valid record is exposed before the failure`);
    assert.ok(error instanceof BackupInvalidError, `${name}: expected a BackupInvalidError`);
    assert.equal(error.reason, "checksum", name);
  }
});

test("a corrupt first gzip member fails as checksum before the second member is read", async () => {
  const records = fixtureRecords().slice(0, 2);
  const lines = archiveContent(records).split(/(?<=\n)/);
  const first = Buffer.from(gzipSync(Buffer.from(lines.slice(0, 2).join(""), "utf8")));
  first[first.length - 8] ^= 0xff;
  const second = gzipSync(Buffer.from(lines.slice(2).join(""), "utf8"));
  const decoded = await decodeBackup(Readable.from([Buffer.concat([first, second])]));
  assert.equal(decoded.header.format, "VeyraBackup/1");
  const { seen, error } = await drainRecords(decoded.records);
  assert.deepEqual(
    seen,
    records.slice(0, 1),
    "the record the first member carries is exposed before the failure",
  );
  assert.ok(error instanceof BackupInvalidError);
  assert.equal(error.reason, "checksum");
});

test("a line past the limit wins over a corrupt gzip trailer in the same write", async () => {
  // The line limit is a record failure that the stream reaches before the
  // member's trailer, and the first failing check in stream order decides.
  const header = `${JSON.stringify({
    format: "VeyraBackup/1",
    createdAt: CREATED_AT.toISOString(),
  })}\n`;
  const chunk = await oneCompressedChunk([header, "x".repeat(LINE_LIMIT + (1 << 20))], {
    level: 9,
  });
  const corrupted = Buffer.from(chunk);
  corrupted[corrupted.length - 8] ^= 0xff;
  const decoded = await decodeBackup(Readable.from([corrupted]));
  assert.equal(decoded.header.format, "VeyraBackup/1", "the valid header is exposed");
  const { error } = await drainRecords(decoded.records);
  assert.ok(error instanceof BackupInvalidError, `expected a BackupInvalidError, got ${error}`);
  assert.equal(error.reason, "record");
  assert.equal(error.message, "Backup archive is invalid: record");
});

test("an oversized line inside one compressed write fails as record and keeps earlier lines", async () => {
  const records = fixtureRecords().slice(0, 2);
  const lines = records.map((record) => `${JSON.stringify(record)}\n`);
  const header = `${JSON.stringify({
    format: "VeyraBackup/1",
    createdAt: CREATED_AT.toISOString(),
  })}\n`;
  // One compressed write carries the header, two valid records and a line
  // that never ends and grows past the limit.
  const chunk = await oneCompressedChunk(
    [header, ...lines, "x".repeat(LINE_LIMIT + (1 << 20))],
    { level: 9 },
  );
  const decoded = await decodeBackup(Readable.from([chunk]));
  assert.equal(decoded.header.format, "VeyraBackup/1");
  const { seen, error } = await drainRecords(decoded.records);
  assert.deepEqual(seen, records, "the lines before the failure are served");
  assert.ok(error instanceof BackupInvalidError, `expected a BackupInvalidError, got ${error}`);
  assert.equal(error.reason, "record");
});

/** One compressed chunk holding `parts` as one complete gzip member. */
async function oneCompressedChunk(parts, options = {}) {
  const encoder = createGzip(options);
  const pieces = [];
  encoder.on("data", (chunk) => pieces.push(chunk));
  for (const part of parts) {
    await new Promise((resolve, reject) => {
      encoder.write(part, "utf8", (error) => (error ? reject(error) : resolve()));
    });
  }
  await new Promise((resolve) => encoder.end(resolve));
  return Buffer.concat(pieces);
}

test("AC-15 a wrong trailer's BackupInvalidError message names checksum only", async () => {
  const records = fixtureRecords().slice(0, 2);
  const content = archiveContent(records, { sha256: "f".repeat(64) });
  const decoded = await decodeBackup(gzipped(content));
  const error = await catchError(
    (async () => {
      for await (const record of decoded.records) void record;
    })(),
  );
  assert.ok(error instanceof BackupInvalidError);
  assert.equal(error.message, "Backup archive is invalid: checksum");
});

test("encodeBackup ends the stream with the error its record iteration throws", async () => {
  const failure = new Error("record iteration failed");
  const records = {
    async *[Symbol.asyncIterator]() {
      yield fixtureRecords()[0];
      throw failure;
    },
  };
  const error = await catchError(collect(encodeBackup(records, CREATED_AT)));
  assert.equal(error, failure);
});

test("a header line past the byte limit fails as record without being parsed", async () => {
  const line = JSON.stringify({
    format: "VeyraBackup/1",
    createdAt: CREATED_AT.toISOString(),
    pad: "x".repeat(LINE_LIMIT + 1),
  });
  assert.ok(Buffer.byteLength(line, "utf8") > LINE_LIMIT, "the fixture header must be over the limit");
  const error = await catchError(
    decodeBackup(gzipped(`${line}\n`)),
  );
  assert.ok(error instanceof BackupInvalidError, `expected a BackupInvalidError, got ${error}`);
  assert.equal(error.reason, "record");
  assert.equal(error.message, "Backup archive is invalid: record");
});

test("a line growing past the byte limit fails while the source still owes input", async () => {
  const pieces = await unterminatedLinePieces();
  let next = 0;
  // The source stops answering once its pieces are spent, so a codec that kept
  // pulling for the rest of the line would never answer at all.
  const archive = new Readable({
    read() {
      if (next < pieces.length) this.push(pieces[next]);
      next += 1;
    },
  });
  const decoded = await decodeBackup(archive);
  const timedOut = Symbol("timed out");
  let timer;
  const outcome = await Promise.race([
    drainRecords(decoded.records),
    new Promise((resolve) => {
      timer = setTimeout(() => resolve(timedOut), 10_000);
    }),
  ]);
  clearTimeout(timer);
  assert.notEqual(
    outcome,
    timedOut,
    "an oversized unterminated line must be refused, not awaited",
  );
  assert.ok(
    outcome.error instanceof BackupInvalidError,
    `expected a BackupInvalidError, got ${outcome.error}`,
  );
  assert.equal(outcome.error.reason, "record");
  assert.equal(outcome.error.message, "Backup archive is invalid: record");
});

/**
 * Compressed pieces of an archive whose one record line is never terminated
 * and grows past the line limit: a header line, then the same block over and
 * over, flushed so each piece stands on its own.
 */
async function unterminatedLinePieces() {
  const encoder = createGzip({ level: 9 });
  const pieces = [];
  encoder.on("data", (chunk) => pieces.push(chunk));
  const flush = () =>
    new Promise((resolve) => encoder.flush(zlibConstants.Z_SYNC_FLUSH, resolve));
  const header = `${JSON.stringify({
    format: "VeyraBackup/1",
    createdAt: CREATED_AT.toISOString(),
  })}\n`;
  const block = "x".repeat(1 << 20);
  encoder.write(`${header}${block}`, "utf8");
  await flush();
  let written = header.length + block.length;
  const target = LINE_LIMIT + (1 << 20);
  while (written < target) {
    encoder.write(block, "utf8");
    await flush();
    written += block.length;
  }
  return pieces;
}

/** Adds every optional gzip header field, with FHCRC covering them all. */
function withHeaderCrc(content) {
  const member = gzipSync(content);
  const fixed = Buffer.from(member.subarray(0, 10));
  fixed[3] = 0x02 | 0x04 | 0x08 | 0x10;
  const header = Buffer.concat([
    fixed,
    Buffer.from([3, 0, 11, 22, 33]), // XLEN and extra bytes
    Buffer.from("fixture-name\0fixture-comment\0"),
  ]);
  const checksum = Buffer.alloc(2);
  checksum.writeUInt16LE(crc32(header) & 0xffff);
  return { bytes: Buffer.concat([header, checksum, member.subarray(10)]), header };
}

for (const layout of ["one chunk", "byte chunks"]) {
  const chunks = (bytes) => layout === "one chunk"
    ? [bytes]
    : Array.from(bytes, (byte) => Buffer.from([byte]));

  test(`FHCRC validates fixed and optional fields on every member (${layout})`, async () => {
    const first = withHeaderCrc(archiveContent([]));
    const empty = withHeaderCrc("");
    const bytes = Buffer.concat([first.bytes, empty.bytes]);
    assert.equal(gunzipSync(bytes).toString(), archiveContent([]));
    assert.equal((await summarizeBackup(Readable.from(chunks(bytes)))).records, 0);

    for (const member of ["first", "subsequent"]) {
      const fixture = member === "first" ? first : empty;
      // Mutate each covered field without changing its structure, then the
      // CRC itself. The body/trailer and archive SHA-256 remain unchanged.
      for (const offset of [4, 12, 15, 28, fixture.header.length]) {
        const corrupt = Buffer.from(fixture.bytes);
        corrupt[offset] ^= 1;
        const archive = member === "first"
          ? corrupt
          : Buffer.concat([first.bytes, corrupt]);
        assert.throws(() => gunzipSync(archive), /header crc mismatch/);
        const error = await catchError(summarizeBackup(Readable.from(chunks(archive))));
        assert.ok(error instanceof BackupInvalidError, `${member}, byte ${offset}`);
        assert.equal(error.reason, member === "first" ? "format" : "checksum");
      }
    }
  });
}

for (const flag of [0x08, 0x10]) {
  for (const terminated of [false, true]) {
    test(`gzip header field ${flag} is discarded incrementally (terminated: ${terminated})`, async () => {
      const member = gzipSync(archiveContent([]));
      const header = Buffer.from(member.subarray(0, 10));
      header[3] = flag;
      const block = Buffer.alloc(4096, 0x61);
      const concat = Buffer.concat;
      let largestConcat = 0;
      // Observe copying, not memory or wall-clock timing: consumed header
      // bytes must never rejoin later source chunks.
      Buffer.concat = function (list, ...args) {
        largestConcat = Math.max(largestConcat, list.reduce((sum, part) => sum + part.length, 0));
        return Reflect.apply(concat, this, [list, ...args]);
      };
      let error;
      try {
        const archive = Readable.from((async function* () {
          yield header;
          for (let i = 0; i < 128; i += 1) yield block;
          if (terminated) {
            yield Buffer.from([0]);
            yield member.subarray(10);
          }
        })());
        error = await catchError(summarizeBackup(archive));
      } finally {
        Buffer.concat = concat;
      }
      if (terminated) assert.equal(error, null);
      else {
        assert.ok(error instanceof BackupInvalidError);
        assert.equal(error.reason, "format");
      }
      assert.ok(largestConcat < block.length * 2, `rescanned/copied ${largestConcat} bytes`);
    });
  }
}

test("decoded lines are materialized only when requested, even with dense line feeds", async () => {
  const header = archiveContent([]).split("\n")[0];
  const archive = Readable.from([gzipSync(`${header}\n${"\n".repeat(100_000)}`)]);
  const toString = Buffer.prototype.toString;
  let materialized = 0;
  Buffer.prototype.toString = function (encoding, ...args) {
    if (encoding === "utf8") materialized += 1;
    return Reflect.apply(toString, this, [encoding, ...args]);
  };
  let decoded;
  let afterHeader;
  let outcome;
  try {
    decoded = await decodeBackup(archive);
    afterHeader = materialized;
    outcome = await drainRecords(decoded.records);
  } finally {
    Buffer.prototype.toString = toString;
    archive.destroy();
  }
  assert.equal(afterHeader, 1, "only the requested header line is materialized");
  assert.equal(materialized, 2, "stop at the first invalid record line");
  assert.ok(outcome.error instanceof BackupInvalidError);
  assert.equal(outcome.error.reason, "record");
});

/** Drains a decoded record iterable, reporting what it yielded or threw. */
async function drainRecords(records) {
  const seen = [];
  try {
    for await (const record of records) seen.push(record);
    return { seen, error: null };
  } catch (error) {
    return { seen, error };
  }
}
