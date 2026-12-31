/**
 * POST /restore over the loopback HTTP API. Fastify injection against the real
 * memory store covers the archive round trip and every refusal the checks
 * answer; the 4 MiB upload and the upload a client cuts off need a real
 * loopback socket, because both are observed through the connection itself.
 * Every fixture is synthetic.
 */
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { request as httpRequest } from "node:http";
import { Readable } from "node:stream";
import test, { after } from "node:test";
import { gzipSync } from "node:zlib";
import { createApp } from "../dist/app-wiring.js";
import { encodeBackup, summarizeBackup } from "../dist/modules/backup/backup-archive.js";
import { BACKUP_RECORD_TYPES } from "../dist/modules/backup/backup-records.js";
import { approvedDecision, eligibleCut } from "./cut-review-cases.mjs";
import { markerPair } from "./cut-export-cases.mjs";
import { MOTION_CLIP } from "./motion-lease-cases.mjs";
import { motionBody } from "./motion-queue-cases.mjs";
import { readyTake } from "./narration-store-cases.mjs";
import { queueBody, previewSeed } from "./preview-store-cases.mjs";
import { renderSeed } from "./render-store-cases.mjs";
import {
  TopicStorageUnavailableError,
  TOPIC_STORE,
} from "../dist/modules/topics/topic-store.js";

// Every suite in this process stays database-free: unset the application URL
// for this file only and restore whatever the run started with afterwards.
const ambientDatabaseUrl = process.env.VEYRA_DATABASE_URL;
delete process.env.VEYRA_DATABASE_URL;
after(() => {
  if (ambientDatabaseUrl === undefined) delete process.env.VEYRA_DATABASE_URL;
  else process.env.VEYRA_DATABASE_URL = ambientDatabaseUrl;
});

/** The one media type a restore accepts. */
const MEDIA_TYPE = "application/vnd.veyra.backup";

/** The fixed body every unsupported media type answers. */
const MEDIA_TYPE_REFUSAL = { ret: -1, message: "Unsupported Media Type" };

/** The two routes under test. */
const BACKUP_URL = "/backup";
const RESTORE_URL = "/restore";

/** The stable public body every failed storage call answers. */
const STORAGE_BODY = { ret: -503, message: "Topic database unavailable" };

/** The fixed export time every archive a case builds carries. */
const CREATED_AT = new Date("2026-12-25T08:00:00.000Z");

/** One synthetic topic, as the store's own management routes accept it. */
const topic = (n, extra = {}) => ({
  id: `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`,
  title: `Topic ${n}`,
  format: "Post",
  ...extra,
});

const T_A = topic(1);
const T_B = topic(2);
const T_ARCHIVED = topic(3, { format: "Both", style: "Color" });

/**
 * One application on the memory store, asking the backup routes through
 * Fastify injection. The application is closed after the test.
 */
async function withApp(t) {
  const app = await createApp();
  t.after(() => app.close());
  await app.init();
  return {
    app,
    store: app.get(TOPIC_STORE),
    server: app.getHttpAdapter().getInstance(),
  };
}

/** One POST /restore through Fastify injection. */
function postRestore(server, payload, headers = {}) {
  return server.inject({
    method: "POST",
    url: RESTORE_URL,
    payload,
    headers: { "content-type": MEDIA_TYPE, ...headers },
  });
}

/** The archive body GET /backup answers for one application. */
async function archiveOf(server) {
  const response = await server.inject({ method: "GET", url: BACKUP_URL });
  assert.equal(response.statusCode, 200, response.body);
  return response.rawPayload;
}

/** The list body GET /topics answers, archived topics included or not. */
async function topicsOf(server, archived) {
  const url = archived === undefined ? "/topics" : `/topics?archived=${archived}`;
  const response = await server.inject({ method: "GET", url });
  assert.equal(response.statusCode, 200, response.body);
  return response.json().data;
}

/** Replaces restoreBackup with a counted stub that records every call. */
function stubRestore(store, make) {
  const calls = [];
  store.restoreBackup = (records) => {
    calls.push("restoreBackup");
    return make(records);
  };
  return calls;
}

/**
 * Wraps restoreBackup in a call counter that keeps the store's own behaviour,
 * so a case can tell whether an upload reached the store at all.
 */
function spyRestore(store) {
  const calls = [];
  const original = store.restoreBackup.bind(store);
  store.restoreBackup = (records) => {
    calls.push("restoreBackup");
    return original(records);
  };
  return calls;
}

/** Resolves once the check holds, and fails the case when it never does. */
async function waitFor(check, { attempts = 200, delayMs = 10 } = {}) {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, delayMs));
  }
  throw new Error("the expected state never arrived");
}

/** The bytes of one archive written from these records. */
async function archiveBytes(records) {
  const chunks = [];
  for await (const chunk of encodeBackup(iterate(records), CREATED_AT)) {
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

/** Yields the given records in order, as an archive consumes them. */
async function* iterate(records) {
  for (const record of records) yield record;
}

/** One topic record as an archive carries it. */
function topicRecord(id, extra = {}) {
  return {
    type: "topic",
    row: {
      id,
      title: "Restored topic",
      format: "Post",
      style: null,
      archived: false,
      ...extra,
    },
  };
}

/** One source record of an archived topic. */
function sourceRecord(id, topicId) {
  return {
    type: "source",
    row: { id, topicId, kind: "url", value: "https://example.test/a" },
  };
}

/** One topic and its source: the smallest archive that restores a topic. */
function twoRecordArchive() {
  const topicId = randomUUID();
  return [topicRecord(topicId), sourceRecord(randomUUID(), topicId)];
}

/**
 * One archive long enough that a client can deliver every record before it
 * cuts the connection off, leaving only the trailer undelivered.
 */
async function partialUploadArchive() {
  const topicId = randomUUID();
  const bytes = randomBytes(4096);
  const archive = await archiveBytes([
    topicRecord(topicId),
    {
      type: "media",
      row: {
        id: randomUUID(),
        topicId,
        name: "capture.png",
        mime: "image/png",
        size: bytes.length,
        rights: "Original work",
        bytesBase64: bytes.toString("base64"),
      },
    },
  ]);
  assert.ok(archive.length > 512, "the fixture must leave room for the cut");
  return archive;
}

/**
 * One archive of these records whose trailer names a wrong SHA-256, so every
 * record line is valid and only the checksum refuses it.
 */
function wrongChecksumArchive(records) {
  const lines = [
    JSON.stringify({ format: "VeyraBackup/1", createdAt: CREATED_AT.toISOString() }),
    ...records.map((record) => JSON.stringify(record)),
    JSON.stringify({ type: "end", records: records.length, sha256: "0".repeat(64) }),
  ];
  return gzipSync(Buffer.from(`${lines.join("\n")}\n`, "utf8"));
}

/**
 * One topic and one media record of several mebibytes: a single import of the
 * size a real capture has, carried by the one record type that holds bytes.
 */
async function oversizedArchive() {
  const topicId = randomUUID();
  const bytes = randomBytes(4_400_000);
  // The bytes are random, so gzip cannot shrink the archive below the record
  // itself: the upload is over four mebibytes whichever way it is sent.
  return archiveBytes([
    topicRecord(topicId),
    {
      type: "media",
      row: {
        id: randomUUID(),
        topicId,
        name: "capture.png",
        mime: "image/png",
        size: bytes.length,
        rights: "Original work",
        bytesBase64: bytes.toString("base64"),
      },
    },
  ]);
}

/** One installation holding at least one record of every record type. */
async function everyRecordType(store) {
  await store.createBrand({ name: "Synthetic brand", voice: "", readers: "", examples: [], avoidWords: [], avoidTopics: "" });
  // topic, source, claim, brief, revision (Video and Post), media and slots.
  const seed = await previewSeed(store, { title: "Every record type" });
  // A ready narration take of one beat and its selection.
  const take = await readyTake(store, seed, "Hook");
  const chosen = await store.selectTake(seed.subject.id, seed.revisionId, {
    beat: "Hook",
    takeId: take.id,
    expected: null,
  });
  assert.equal(chosen?.selected?.Hook, take.id, "the seeded take must be selectable");
  // A preview job with the request that queued it and both of its artifacts.
  const pair = markerPair("S");
  const queued = await store.queuePreview(
    seed.subject.id,
    seed.revisionId,
    queueBody(seed, { kind: "silent" }),
  );
  const claim = await store.claimPreview();
  assert.equal(claim?.id, queued.id, "the queued preview must be claimed once");
  const ready = await store.finishPreview(queued.id, {
    lease: claim.lease,
    mp4: pair.mp4,
    vtt: pair.vtt,
  });
  assert.equal(ready.state, "ready", "the preview must finish ready");
  // A ready motion job beside its candidate clip.
  const motion = await store.queueMotion(
    seed.subject.id,
    seed.revisionId,
    motionBody(seed, "Setup"),
  );
  const motionClaim = await store.claimMotion();
  assert.equal(motionClaim?.id, motion.id, "the queued motion must be claimed once");
  const finishedMotion = await store.finishMotion(motion.id, {
    lease: motionClaim.lease,
    clipBase64: MOTION_CLIP,
  });
  assert.equal(finishedMotion.state, "ready", "the motion must finish ready");
  // A queued render job on a topic of its own.
  const render = await renderSeed(store, { title: "Every record type render" });
  const renderJob = await store.queueRender(
    render.subject.id,
    render.revisionId,
    render.slots,
  );
  assert.equal(renderJob.state, "queued", "the render must queue");
  // An approved cut with its recorded decision, and the editorial decisions of
  // its own approved script.
  const cut = await eligibleCut(store, "Every record type cut");
  const decided = await store.decideCut(
    cut.seed.subject.id,
    cut.seed.revisionId,
    cut.job.id,
    approvedDecision,
  );
  assert.equal(decided?.canExport, true, "the approved cut must be exportable");
}

/** One POST over a real loopback socket, answering its status and body. */
function postOverSocket(port, path, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        host: "127.0.0.1",
        port,
        path,
        method: "POST",
        headers: {
          "content-type": MEDIA_TYPE,
          "content-length": body.length,
          ...headers,
        },
      },
      (res) => {
        const chunks = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("end", () =>
          resolve({
            statusCode: res.statusCode,
            body: Buffer.concat(chunks).toString("utf8"),
          }),
        );
        res.on("error", reject);
      },
    );
    req.on("error", reject);
    req.end(body);
  });
}

/**
 * Starts one POST and cuts the connection off after part of the body, the way
 * a killed client does. The client's own socket error is expected.
 */
function cutUploadOff(port, path, body, sentBytes) {
  return new Promise((resolve) => {
    let settled = false;
    const settle = () => {
      if (settled) return;
      settled = true;
      resolve();
    };
    const req = httpRequest({
      host: "127.0.0.1",
      port,
      path,
      method: "POST",
      headers: { "content-type": MEDIA_TYPE, "content-length": body.length },
    });
    req.on("error", settle);
    req.on("response", (res) => {
      res.resume();
      res.on("end", settle);
    });
    req.write(body.subarray(0, sentBytes));
    // Give the server the bytes that arrived, then drop the connection.
    setTimeout(() => {
      req.destroy();
      settle();
    }, 50);
  });
}

test("US-007 AC-1 the body of GET /backup restores into a fresh app with the same topics", async (t) => {
  const source = await withApp(t);
  await source.store.insert(T_A);
  await source.store.insert(T_ARCHIVED);
  await source.store.patchTopic(T_ARCHIVED.id, { archived: true });
  const archive = await archiveOf(source.server);
  const expectedActive = await topicsOf(source.server);
  const expectedArchived = await topicsOf(source.server, true);

  const target = await withApp(t);
  const response = await postRestore(target.server, archive);
  assert.equal(response.statusCode, 201, response.body);

  const restored = await topicsOf(target.server);
  assert.deepEqual(
    restored.map((each) => each.id),
    [T_A.id],
    "the fresh installation must list exactly the topic the archive carried",
  );
  assert.deepEqual(restored, expectedActive);
  assert.deepEqual(await topicsOf(target.server, true), expectedArchived);
});

test("US-007 AC-2 restoring an installation holding every record type counts at least one of each", async (t) => {
  const source = await withApp(t);
  await everyRecordType(source.store);
  const archive = await archiveOf(source.server);

  const target = await withApp(t);
  const response = await postRestore(target.server, archive);
  assert.equal(response.statusCode, 201, response.body);

  const { counts } = response.json().data;
  assert.deepEqual(Object.keys(counts), [...BACKUP_RECORD_TYPES]);
  for (const type of BACKUP_RECORD_TYPES) {
    assert.ok(counts[type] >= 1, `the restored installation counted no ${type}`);
  }
});

test("US-007 AC-3 the 201 body is the Result envelope around the archive summary", async (t) => {
  const source = await withApp(t);
  await source.store.insert(T_A);
  await source.store.addSource(T_A.id, {
    id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    kind: "url",
    value: "https://example.test/a",
  });
  const archive = await archiveOf(source.server);
  const summary = await summarizeBackup(Readable.from(archive));
  assert.equal(summary.records, 2, "the archive must carry a topic and its source");

  const target = await withApp(t);
  const response = await postRestore(target.server, archive);
  assert.equal(response.statusCode, 201, response.body);
  assert.deepEqual(response.json(), { ret: 0, data: summary });
  assert.equal(response.json().data.format, "VeyraBackup/1");
});

test("US-007 AC-4 POST /restore accepts a 4 MiB archive over a real socket", async (t) => {
  const { server } = await withApp(t);
  const archive = await oversizedArchive();
  assert.ok(
    archive.length >= 4 * 1024 * 1024,
    `the fixture must be at least 4 MiB, not ${archive.length} bytes`,
  );
  const address = await server.listen({ port: 0, host: "127.0.0.1" });
  const { port } = new URL(address);

  const response = await postOverSocket(port, RESTORE_URL, archive);
  assert.equal(response.statusCode, 201, response.body);
  const body = JSON.parse(response.body);
  assert.equal(body.ret, 0);
  assert.equal(body.data.counts.media, 1, "the one oversized media record must be applied");
  assert.deepEqual(
    (await topicsOf(server)).map((each) => each.title),
    ["Restored topic"],
  );
});

test("US-007 AC-5 POST /restore with a JSON content type answers 415 and never restores", async (t) => {
  const { store, server } = await withApp(t);
  const calls = stubRestore(store, () => {
    throw new Error("restoreBackup must not be called");
  });

  const response = await postRestore(server, JSON.stringify({}), {
    "content-type": "application/json",
  });
  assert.equal(response.statusCode, 415, response.body);
  assert.deepEqual(response.json(), MEDIA_TYPE_REFUSAL);
  assert.deepEqual(calls, []);
});

test("US-007 AC-5 the media-type refusal precedes parsing a malformed or oversized body", async (t) => {
  const { store, server } = await withApp(t);
  const calls = stubRestore(store, () => {
    throw new Error("restoreBackup must not be called");
  });

  // Fastify's JSON parser answers 400 for this body and 413 for a body over
  // the default limit; the restore contract answers 415 for both.
  const malformed = await postRestore(server, '{"title":', {
    "content-type": "application/json",
  });
  assert.equal(malformed.statusCode, 415, malformed.body);
  assert.deepEqual(malformed.json(), MEDIA_TYPE_REFUSAL);

  const oversized = await postRestore(server, "x".repeat(2 * 1024 * 1024), {
    "content-type": "application/json",
  });
  assert.equal(oversized.statusCode, 415, oversized.body);
  assert.deepEqual(oversized.json(), MEDIA_TYPE_REFUSAL);

  // A media type with a parameter and one with a different case keep the
  // archive's own type accepted, so only the media type decided these.
  for (const contentType of [
    ` ${MEDIA_TYPE.toUpperCase()}; charset=utf-8`,
    MEDIA_TYPE,
  ]) {
    const accepted = await postRestore(server, Buffer.from("not an archive"), {
      "content-type": contentType,
    });
    assert.notEqual(
      accepted.statusCode,
      415,
      `${contentType} must not be refused as an unsupported media type`,
    );
  }
  assert.deepEqual(calls, [], "no restore of another media type reaches the store");
});

test("US-007 AC-6 POST /restore with an Origin header answers 403 and never restores", async (t) => {
  const { store, server } = await withApp(t);
  const calls = stubRestore(store, () => {
    throw new Error("restoreBackup must not be called");
  });
  const archive = wrongChecksumArchive(twoRecordArchive());

  for (const origin of [
    "http://localhost:3000",
    "http://127.0.0.1:3000",
    "null",
    "",
  ]) {
    const response = await postRestore(server, archive, { origin });
    assert.equal(
      response.statusCode,
      403,
      `${JSON.stringify(origin)}: ${response.body}`,
    );
  }
  assert.deepEqual(calls, []);
});

test("US-007 AC-7 POST /restore with an Origin header and a JSON content type answers 403", async (t) => {
  const { store, server } = await withApp(t);
  const calls = stubRestore(store, () => {
    throw new Error("restoreBackup must not be called");
  });

  const response = await postRestore(server, JSON.stringify({}), {
    origin: "http://localhost:3000",
    "content-type": "application/json",
  });
  assert.equal(response.statusCode, 403, response.body);
  assert.deepEqual(calls, []);
});

test("US-007 AC-6 an Origin header is refused before an unregistered media type is refused", async (t) => {
  const { store, server } = await withApp(t);
  const calls = stubRestore(store, () => {
    throw new Error("restoreBackup must not be called");
  });

  // Neither media type has a parser, and the media-type refusal answers before
  // any handler runs either way: without the early Origin refusal Fastify or
  // that hook would answer 415 before the Origin header was ever read.
  for (const contentType of ["application/octet-stream", "multipart/form-data"]) {
    const refused = await postRestore(server, Buffer.from("ignored"), {
      origin: "http://localhost:3000",
      "content-type": contentType,
    });
    assert.equal(refused.statusCode, 403, `${contentType}: ${refused.body}`);
    assert.deepEqual(refused.json(), { ret: 40003, message: "Forbidden" });
  }
  // The same upload without an Origin header answers 415 for its media type.
  const refusedMediaType = await postRestore(server, Buffer.from("ignored"), {
    "content-type": "application/octet-stream",
  });
  assert.equal(refusedMediaType.statusCode, 415, refusedMediaType.body);
  assert.deepEqual(refusedMediaType.json(), MEDIA_TYPE_REFUSAL);
  assert.deepEqual(calls, []);
});

test("US-007 AC-6 an Origin header is refused before a malformed JSON body is refused", async (t) => {
  const { store, server } = await withApp(t);
  const calls = stubRestore(store, () => {
    throw new Error("restoreBackup must not be called");
  });

  // Fastify's JSON parser rejects this body before any handler runs, so the
  // Origin check has to happen on the way in.
  const refused = await postRestore(server, '{"title":', {
    origin: "http://localhost:3000",
    "content-type": "application/json",
  });
  assert.equal(refused.statusCode, 403, refused.body);
  assert.deepEqual(refused.json(), { ret: 40003, message: "Forbidden" });

  // Without an Origin header the same body is refused for its media type,
  // not for its JSON: the media-type refusal runs before the body is parsed.
  const malformed = await postRestore(server, '{"title":', {
    "content-type": "application/json",
  });
  assert.equal(malformed.statusCode, 415, malformed.body);
  assert.deepEqual(malformed.json(), MEDIA_TYPE_REFUSAL);
  assert.deepEqual(calls, []);
});

test("US-007 supporting a studio route still accepts a request that carries an Origin header", async (t) => {
  const { server } = await withApp(t);

  // The browser sends Origin on its own same-origin writes, so the early
  // refusal may only guard the two loopback backup routes.
  const response = await server.inject({
    method: "POST",
    url: "/topics",
    payload: JSON.stringify({ title: "Studio topic", format: "Post" }),
    headers: {
      origin: "http://localhost:3000",
      "content-type": "application/json",
    },
  });
  assert.equal(response.statusCode, 201, response.body);
  assert.equal(response.json().data.title, "Studio topic");
});

test("US-007 AC-8 POST /restore into an installation holding a topic answers 409", async (t) => {
  const source = await withApp(t);
  await source.store.insert(T_A);
  const archive = await archiveOf(source.server);

  const target = await withApp(t);
  await target.store.insert(T_B);
  const response = await postRestore(target.server, archive);
  assert.equal(response.statusCode, 409, response.body);
  assert.equal(response.json().message, "Installation is not empty");
  assert.deepEqual(
    (await topicsOf(target.server)).map((each) => each.id),
    [T_B.id],
    "a refused restore leaves the installation unchanged",
  );
});

test("US-007 AC-9 a refusal of the non-empty installation precedes a checksum refusal", async (t) => {
  const target = await withApp(t);
  await target.store.insert(T_A);
  const archive = wrongChecksumArchive(twoRecordArchive());

  const response = await postRestore(target.server, archive);
  assert.equal(response.statusCode, 409, response.body);
  assert.equal(response.json().message, "Installation is not empty");
  assert.deepEqual(
    (await topicsOf(target.server)).map((each) => each.id),
    [T_A.id],
  );
});

test("US-007 AC-10 an archive whose trailer checksum is wrong answers 400 with its reason", async (t) => {
  const { server } = await withApp(t);
  const archive = wrongChecksumArchive(twoRecordArchive());

  const response = await postRestore(server, archive);
  assert.equal(response.statusCode, 400, response.body);
  assert.equal(response.json().message, "Backup archive is invalid: checksum");
});

test("US-007 AC-11 an archive refused with 400 leaves no topic behind", async (t) => {
  const { server } = await withApp(t);
  const archive = wrongChecksumArchive(twoRecordArchive());

  const response = await postRestore(server, archive);
  assert.equal(response.statusCode, 400, response.body);
  assert.deepEqual(await topicsOf(server), []);
  assert.deepEqual(await topicsOf(server, true), []);
});

test("US-007 AC-12 an upload the client cuts off mid-body leaves no topic", async (t) => {
  const { store, server } = await withApp(t);
  const calls = spyRestore(store);
  const archive = await partialUploadArchive();
  const address = await server.listen({ port: 0, host: "127.0.0.1" });
  const { port } = new URL(address);

  // Every record the archive carries arrives, the trailer and the gzip footer
  // do not: the connection dies before the archive is whole.
  await cutUploadOff(port, RESTORE_URL, archive, archive.length - 256);

  // The route did accept the upload and handed the archive to the store, which
  // applied nothing because the archive never completed.
  await waitFor(() => calls.length > 0);
  const list = await server.inject({ method: "GET", url: "/topics" });
  assert.equal(list.statusCode, 200, list.body);
  assert.deepEqual(list.json().data, []);
});

test("US-007 AC-13 a storage failure while restoring answers the existing 503 body", async (t) => {
  const { store, server } = await withApp(t);
  const calls = stubRestore(store, () =>
    Promise.reject(new TopicStorageUnavailableError()),
  );
  const archive = await archiveBytes(twoRecordArchive());

  const response = await postRestore(server, archive);
  assert.equal(calls.length, 1, "the restore must reach the store once");
  assert.equal(response.statusCode, 503, response.body);
  assert.deepEqual(response.json(), STORAGE_BODY);
});
