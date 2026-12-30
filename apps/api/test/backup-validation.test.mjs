/**
 * Backup record validation: record and reference checks of the archive
 * validator, exercised through the records iterable of decodeBackup.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { createHash, randomBytes } from "node:crypto";
import { Readable } from "node:stream";
import { gzipSync } from "node:zlib";
import { BackupInvalidError } from "../dist/modules/backup/backup-records.js";
import { decodeBackup } from "../dist/modules/backup/backup-archive.js";

const CREATED_AT = new Date("2026-12-25T08:00:00.000Z");
const HEADER = JSON.stringify({
  format: "VeyraBackup/1",
  createdAt: CREATED_AT.toISOString(),
});
const LINE_LIMIT = 100663296;

const ID = {
  topic: "11111111-1111-4111-8111-111111111111",
  otherTopic: "12121212-1212-4212-8212-121212121212",
  source: "22222222-2222-4222-8222-222222222222",
  otherSource: "23232323-2323-4232-8232-232323232323",
  claim: "33333333-3333-4333-8333-333333333333",
  brief: "44444444-4444-4444-8444-444444444444",
  otherBrief: "45454545-4545-4545-8545-454545454545",
  revision: "55555555-5555-4555-8555-555555555555",
  media: "77777777-7777-4777-8777-777777777777",
  renderJob: "88888888-8888-4888-8888-888888888888",
  narrationTake: "99999999-9999-4999-8999-999999999999",
  previewJob: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  previewRequest: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  motionJob: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
  motionRequest: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
};

const MEDIA_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
const CLIP_BYTES = Buffer.from([0x00, 0x00, 0x00, 0x18]);
const AUDIO_BYTES = Buffer.from([0x66, 0x4c, 0x61, 0x43]);

function topicRecord(row = {}) {
  return {
    type: "topic",
    row: {
      id: ID.topic,
      title: "Image conversion",
      format: "Both",
      style: "Color",
      archived: false,
      ...row,
    },
  };
}

function sourceRecord(row = {}) {
  return {
    type: "source",
    row: {
      id: ID.source,
      topicId: ID.topic,
      kind: "url",
      value: "https://example.test/a",
      ...row,
    },
  };
}

function claimRecord(row = {}) {
  return {
    type: "claim",
    row: {
      id: ID.claim,
      topicId: ID.topic,
      sourceId: ID.source,
      text: "Saved 400 KB",
      status: "verified",
      verificationLosses: 0,
      ...row,
    },
  };
}

function briefRecord(row = {}) {
  return {
    type: "brief",
    row: {
      id: ID.brief,
      topicId: ID.topic,
      version: 1,
      direction: "Compare the file sizes",
      evidence: [],
      ...row,
    },
  };
}

function revisionRecord(row = {}) {
  return {
    type: "revision",
    row: {
      id: ID.revision,
      topicId: ID.topic,
      snapshotId: ID.brief,
      kind: "Video",
      version: 1,
      text: "Draft text",
      ...row,
    },
  };
}

function decisionRecord(row = {}) {
  return {
    type: "decision",
    row: {
      revisionId: ID.revision,
      status: "Approved",
      note: null,
      ...row,
    },
  };
}

function mediaRecord(row = {}) {
  return {
    type: "media",
    row: {
      id: ID.media,
      topicId: ID.topic,
      name: "before.png",
      mime: "image/png",
      size: MEDIA_BYTES.length,
      rights: "Owned",
      bytesBase64: MEDIA_BYTES.toString("base64"),
      ...row,
    },
  };
}

function slotRecord(row = {}) {
  return {
    type: "slot",
    row: {
      topicId: ID.topic,
      revisionId: ID.revision,
      slot: "Hook",
      assetId: ID.media,
      ...row,
    },
  };
}

function renderSlots(assetId = ID.media) {
  return {
    Hook: assetId,
    Setup: assetId,
    Change: assetId,
    Result: assetId,
    Takeaway: assetId,
    Audio: null,
  };
}

function renderJobRecord(row = {}) {
  return {
    type: "renderJob",
    row: {
      id: ID.renderJob,
      topicId: ID.topic,
      revisionId: ID.revision,
      slots: renderSlots(),
      state: "queued",
      progress: 0,
      receipt: null,
      dedupeKey: "render-key",
      createdAt: "2026-12-25T08:00:01.000Z",
      ...row,
    },
  };
}

function narrationTakeRecord(row = {}) {
  return {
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
      ...row,
    },
  };
}

function narrationSelectionRecord(row = {}) {
  return {
    type: "narrationSelection",
    row: {
      topicId: ID.topic,
      revisionId: ID.revision,
      beat: "Hook",
      takeId: ID.narrationTake,
      ...row,
    },
  };
}

function previewBoard() {
  return {
    style: "Color",
    scenes: [0, 1, 2, 3, 4].map((index) => ({
      seconds: index + 1,
      line: `Line ${index}`,
      caption: `Caption ${index}`,
      note: "",
    })),
  };
}

function previewJobRecord(row = {}) {
  return {
    type: "previewJob",
    row: {
      id: ID.previewJob,
      topicId: ID.topic,
      revisionId: ID.revision,
      rendererVersion: 1,
      board: previewBoard(),
      visuals: [ID.media, ID.media, ID.media, ID.media, ID.media],
      soundtrack: {
        kind: "narration",
        takeIds: [ID.narrationTake, ID.narrationTake, ID.narrationTake, ID.narrationTake, ID.narrationTake],
      },
      state: "queued",
      error: null,
      dedupeKey: "preview-key",
      ...row,
    },
  };
}

function previewRequestRecord(row = {}) {
  return {
    type: "previewRequest",
    row: {
      topicId: ID.topic,
      revisionId: ID.revision,
      requestId: ID.previewRequest,
      payloadKey: "request-key",
      jobId: ID.previewJob,
      ...row,
    },
  };
}

function previewArtifactRecord(row = {}) {
  return {
    type: "previewArtifact",
    row: {
      topicId: ID.topic,
      jobId: ID.previewJob,
      kind: "video",
      bytesBase64: CLIP_BYTES.toString("base64"),
      ...row,
    },
  };
}

function previewDecisionRecord(row = {}) {
  return {
    type: "previewDecision",
    row: {
      jobId: ID.previewJob,
      status: "Approved",
      note: null,
      positionMs: null,
      ...row,
    },
  };
}

function motionJobRecord(row = {}) {
  return {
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
      ...row,
    },
  };
}

function motionCandidateRecord(row = {}) {
  return {
    type: "motionCandidate",
    row: {
      topicId: ID.topic,
      jobId: ID.motionJob,
      bytesBase64: CLIP_BYTES.toString("base64"),
      ...row,
    },
  };
}

function validRecords() {
  return [
    topicRecord(),
    sourceRecord(),
    claimRecord(),
    briefRecord({
      evidence: [
        {
          claimId: ID.claim,
          text: "Saved 400 KB",
          sourceId: ID.source,
          kind: "url",
          value: "https://example.test/a",
          verificationLosses: 0,
        },
      ],
    }),
    revisionRecord(),
    decisionRecord(),
    mediaRecord(),
    slotRecord(),
    renderJobRecord(),
    narrationTakeRecord(),
    narrationSelectionRecord(),
    previewJobRecord(),
    previewRequestRecord(),
    previewArtifactRecord(),
    previewDecisionRecord(),
    motionJobRecord(),
    motionCandidateRecord(),
  ];
}

function gzipped(content) {
  return Readable.from([gzipSync(Buffer.from(content, "utf8"))]);
}

/**
 * A complete archive over the given lines. An object line is encoded as JSON;
 * a string line is written verbatim (with a line feed appended).
 */
function archiveOf(lines) {
  const preceding =
    `${HEADER}\n` +
    lines
      .map((line) => `${typeof line === "string" ? line : JSON.stringify(line)}\n`)
      .join("");
  const sha256 = createHash("sha256").update(preceding, "utf8").digest("hex");
  const trailer = JSON.stringify({ type: "end", records: lines.length, sha256 });
  return gzipped(`${preceding}${trailer}\n`);
}

/** The error the decoded records iterable throws, or null when it drains. */
async function failureOf(archive) {
  const decoded = await decodeBackup(archive);
  try {
    for await (const record of decoded.records) void record;
  } catch (error) {
    return error;
  }
  return null;
}

async function assertReason(archive, reason) {
  const error = await failureOf(archive);
  assert.ok(
    error instanceof BackupInvalidError,
    `expected BackupInvalidError of reason ${reason}, got ${error}`,
  );
  assert.equal(error.reason, reason);
  assert.equal(error.message, `Backup archive is invalid: ${reason}`);
}

/** A record line that on its own would be acceptable, over the line limit. */
function oversizedRecordLine() {
  const empty = JSON.stringify(topicRecord({ title: "" }));
  const length = LINE_LIMIT - Buffer.byteLength(empty, "utf8") + 1;
  const line = JSON.stringify(topicRecord({ title: "x".repeat(length) }));
  assert.ok(Buffer.byteLength(line, "utf8") > LINE_LIMIT);
  return line;
}

test("a valid archive with every record type and its references decodes", async () => {
  const records = validRecords();
  const decoded = await decodeBackup(archiveOf(records));
  const read = [];
  for await (const record of decoded.records) read.push(record);
  assert.deepEqual(read, records);
});

test("AC-1 a record line whose type is unknown fails as record", async () => {
  await assertReason(archiveOf([{ type: "mystery", row: {} }]), "record");
});

test("AC-2 a topic row that lacks its title key fails as record", async () => {
  const line = topicRecord();
  delete line.row.title;
  await assertReason(archiveOf([line]), "record");
});

test("AC-3 a topic row with a key outside the table fails as record", async () => {
  await assertReason(archiveOf([topicRecord({ note: "extra" })]), "record");
});

test("Library rejects unsupported editorial decisions during archive validation", async () => {
  for (const status of ["Draft", "Drafting", ""]) {
    const records = validRecords();
    records.find((record) => record.type === "decision").row.status = status;
    await assertReason(archiveOf(records), "record");
  }
});

test("AC-4 a renderJob row whose state is running fails as record", async () => {
  await assertReason(archiveOf([renderJobRecord({ state: "running" })]), "record");
});

test("AC-5 a media row whose bytesBase64 is not canonical padded base64 fails as record", async () => {
  for (const bytesBase64 of ["AQIDBA", "AB==", "AQID BA==", "AQID\n"]) {
    await assertReason(
      archiveOf([mediaRecord({ bytesBase64 })]),
      "record",
    );
  }
});

test("AC-6 a media row whose decoded bytes length differs from size fails as record", async () => {
  await assertReason(
    archiveOf([mediaRecord({ size: MEDIA_BYTES.length + 1 })]),
    "record",
  );
});

test("AC-7 a record line longer than 100663296 bytes fails as record", async () => {
  // A valid JSON record line over the limit: with no length check it would be
  // accepted as an ordinary topic record.
  await assertReason(gzipped(`${HEADER}\n${oversizedRecordLine()}\n`), "record");
  // A line over the limit that is not JSON and is not terminated: the limit
  // check decides the reason, not the JSON parse or the missing trailer.
  const garbage = "x".repeat(LINE_LIMIT + 1);
  await assertReason(gzipped(`${HEADER}\n${garbage}`), "record");
});

test("AC-8 a source record after the first claim record fails as record", async () => {
  const lines = [
    topicRecord(),
    sourceRecord(),
    claimRecord(),
    sourceRecord({ id: ID.otherSource }),
  ];
  await assertReason(archiveOf(lines), "record");
});

test("AC-9 a second topic record repeating an id fails as reference", async () => {
  const lines = [
    topicRecord(),
    topicRecord({ title: "Another title" }),
  ];
  await assertReason(archiveOf(lines), "reference");
});

test("AC-10 a second brief record with the same topicId and version fails as reference", async () => {
  const lines = [
    topicRecord(),
    briefRecord(),
    briefRecord({ id: ID.otherBrief }),
  ];
  await assertReason(archiveOf(lines), "reference");
});

test("AC-11 a source whose topicId names no earlier topic fails as reference", async () => {
  await assertReason(archiveOf([sourceRecord()]), "reference");
});

test("AC-12 a revision whose snapshotId names a brief of another topic fails as reference", async () => {
  const lines = [
    topicRecord(),
    topicRecord({ id: ID.otherTopic }),
    briefRecord({ id: ID.otherBrief, topicId: ID.otherTopic }),
    revisionRecord({ topicId: ID.topic, snapshotId: ID.otherBrief }),
  ];
  await assertReason(archiveOf(lines), "reference");
});

test("AC-13 a slot whose assetId names media of another topic fails as reference", async () => {
  const lines = [
    topicRecord(),
    topicRecord({ id: ID.otherTopic }),
    briefRecord(),
    revisionRecord(),
    mediaRecord({ topicId: ID.otherTopic }),
    slotRecord({ topicId: ID.topic, revisionId: ID.revision, assetId: ID.media }),
  ];
  await assertReason(archiveOf(lines), "reference");
});

test("AC-14 a previewArtifact whose jobId names no earlier previewJob fails as reference", async () => {
  await assertReason(archiveOf([previewArtifactRecord()]), "reference");
});

test("AC-15 a claim lacking text and naming an unknown source fails as record", async () => {
  const line = claimRecord({ sourceId: ID.otherSource });
  delete line.row.text;
  const error = await failureOf(archiveOf([line]));
  assert.ok(error instanceof BackupInvalidError);
  assert.equal(error.reason, "record");
  assert.equal(error.message, "Backup archive is invalid: record");
});

test("a media row holding one multi-megabyte value decodes", async () => {
  // One import of several mebibytes is one media row: its base64 value runs to
  // millions of characters and must be checked without exhausting the stack.
  const bytes = randomBytes(5 * 1024 * 1024);
  const record = mediaRecord({ size: bytes.length, bytesBase64: bytes.toString("base64") });
  const decoded = await decodeBackup(archiveOf([topicRecord(), record]));
  const read = [];
  for await (const each of decoded.records) read.push(each);
  assert.deepEqual(read, [topicRecord(), record]);
});

test("a media row whose multi-megabyte value is not base64 fails as record", async () => {
  // A valid base64 prefix of millions of characters with one bad character at
  // its end: the reason is the record, never an engine error.
  const bytesBase64 = `${"A".repeat(5 * 1024 * 1024 - 1)}!`;
  await assertReason(
    archiveOf([topicRecord(), mediaRecord({ size: (bytesBase64.length / 4) * 3, bytesBase64 })]),
    "record",
  );
});
