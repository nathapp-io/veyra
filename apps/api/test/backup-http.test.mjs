/**
 * GET /backup over the loopback HTTP API. Fastify injection against the real
 * memory store covers the archive, its headers and the two refusals that
 * happen before a byte is sent; the archive that breaks after its first record
 * needs a real loopback socket, because that case is observed through the
 * bytes the client actually received. Every fixture is synthetic.
 */
import assert from "node:assert/strict";
import { request as httpRequest } from "node:http";
import { Readable } from "node:stream";
import test, { after } from "node:test";
import { createApp } from "../dist/app-wiring.js";
import { summarizeBackup } from "../dist/modules/backup/backup-archive.js";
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

/** The one media type of a Veyra backup archive. */
const MEDIA_TYPE = "application/vnd.veyra.backup";

/** The route under test. */
const BACKUP_URL = "/backup";

/** The stable public body every failed storage call answers. */
const STORAGE_BODY = { ret: -503, message: "Topic database unavailable" };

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
 * One application on the memory store, seeded through the public store API
 * and asking GET /backup through Fastify injection. The application is closed
 * after the test.
 */
async function withBackupApp(t, { topics = [] } = {}) {
  const app = await createApp();
  t.after(() => app.close());
  await app.init();
  const store = app.get(TOPIC_STORE);
  for (const each of topics) await store.insert(each);
  const server = app.getHttpAdapter().getInstance();
  const backup = (headers = {}) =>
    server.inject({ method: "GET", url: BACKUP_URL, headers });
  return { app, store, server, backup };
}

/** Replaces exportBackup with a counted stub that records every call. */
function stubExport(store, make) {
  const calls = [];
  store.exportBackup = () => {
    calls.push("exportBackup");
    return make();
  };
  return calls;
}

/** The one topic record a breaking export yields before it fails. */
const ONE_TOPIC_RECORD = {
  type: "topic",
  row: { id: T_A.id, title: T_A.title, format: T_A.format, style: null, archived: false },
};

test("US-006 AC-1 GET /backup on a seeded app answers 200 with the backup media type", async (t) => {
  const { backup } = await withBackupApp(t, { topics: [T_A, T_B] });
  const response = await backup();
  assert.equal(response.statusCode, 200, response.body);
  assert.equal(response.headers["content-type"], MEDIA_TYPE);
});

test("US-006 AC-2 the body of GET /backup decodes to one topic record per seeded topic", async (t) => {
  const { store, backup } = await withBackupApp(t, {
    topics: [T_A, T_B, T_ARCHIVED],
  });
  // An archived topic is part of the installation, and the editorial records
  // beside the topics travel in the same archive.
  await store.patchTopic(T_ARCHIVED.id, { archived: true });
  const source = { id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", kind: "url", value: "https://example.test/a" };
  await store.addSource(T_B.id, source);

  const response = await backup();
  assert.equal(response.statusCode, 200, response.body);

  const summary = await summarizeBackup(Readable.from(response.rawPayload));
  assert.equal(summary.format, "VeyraBackup/1");
  assert.equal(summary.counts.topic, 3);
  assert.equal(summary.counts.source, 1);
  assert.equal(summary.records, 4);
});

test("US-006 AC-3 GET /backup on an installation with no topic answers an archive of zero records", async (t) => {
  const { backup } = await withBackupApp(t);
  const response = await backup();
  assert.equal(response.statusCode, 200, response.body);
  assert.equal(response.headers["content-type"], MEDIA_TYPE);

  const summary = await summarizeBackup(Readable.from(response.rawPayload));
  assert.equal(summary.records, 0);
  assert.equal(summary.counts.topic, 0);
  assert.equal(summary.format, "VeyraBackup/1");
});

test("US-006 AC-4 GET /backup answers Cache-Control no-store", async (t) => {
  const { backup } = await withBackupApp(t, { topics: [T_A] });
  const response = await backup();
  assert.equal(response.statusCode, 200, response.body);
  assert.equal(response.headers["cache-control"], "no-store");
});

test("US-006 AC-5 GET /backup names the attachment from the server clock", async (t) => {
  const { backup } = await withBackupApp(t, { topics: [T_A] });
  const before = Date.now();
  const response = await backup();
  const after = Date.now();
  assert.equal(response.statusCode, 200, response.body);

  const disposition = response.headers["content-disposition"];
  assert.match(
    disposition,
    /^attachment; filename="veyra-\d{8}T\d{6}Z\.veyra-backup"$/,
  );
  const stamp = /filename="veyra-(\d{8}T\d{6}Z)\.veyra-backup"/.exec(disposition)[1];
  const takenAt = Date.parse(
    stamp.replace(
      /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/,
      "$1-$2-$3T$4:$5:$6.000Z",
    ),
  );
  // The name carries whole seconds, so the window round-trips at that grain.
  assert.ok(
    takenAt >= Math.floor(before / 1000) * 1000,
    `${stamp} is not from this request`,
  );
  assert.ok(takenAt <= Math.ceil(after / 1000) * 1000, `${stamp} is in the future`);
  // The instant that names the file is the one the archive itself carries,
  // to the second the name resolves.
  const summary = await summarizeBackup(Readable.from(response.rawPayload));
  assert.equal(summary.createdAt.slice(0, 19), new Date(takenAt).toISOString().slice(0, 19));
});

test("US-006 AC-6 GET /backup with an Origin header answers 403 and never reads the store", async (t) => {
  const { store, backup } = await withBackupApp(t, { topics: [T_A] });
  const calls = stubExport(store, () => {
    throw new Error("exportBackup must not be called");
  });

  for (const origin of [
    "http://localhost:3000",
    "http://127.0.0.1:3000",
    "null",
    "",
  ]) {
    const response = await backup({ origin });
    assert.equal(response.statusCode, 403, `${JSON.stringify(origin)}: ${response.body}`);
  }
  assert.deepEqual(calls, []);
});

test("US-006 AC-7 a first pull that fails answers the existing 503 storage body", async (t) => {
  const { store, backup } = await withBackupApp(t, { topics: [T_A] });
  const calls = stubExport(store, () => ({
    async *[Symbol.asyncIterator]() {
      throw new TopicStorageUnavailableError();
    },
  }));

  const response = await backup();
  assert.equal(calls.length, 1);
  assert.equal(response.statusCode, 503, response.body);
  assert.deepEqual(response.json(), STORAGE_BODY);
  // The refusal is the plain JSON error: no archive header was sent first.
  assert.equal(response.headers["content-disposition"], undefined);
  assert.equal(response.headers["cache-control"], undefined);
});

test("US-006 AC-8 a failure after the first record ends the connection with unusable bytes", async (t) => {
  const app = await createApp();
  t.after(() => app.close());
  await app.init();
  const store = app.get(TOPIC_STORE);
  await store.insert(T_A);
  stubExport(store, () => ({
    async *[Symbol.asyncIterator]() {
      yield ONE_TOPIC_RECORD;
      throw new TopicStorageUnavailableError();
    },
  }));
  // A real socket: the truncated body is what the client above the store sees.
  const server = app.getHttpAdapter().getInstance();
  const address = await server.listen({ port: 0, host: "127.0.0.1" });
  const { port } = new URL(address);

  const { statusCode, headers, received, endedEarly } = await get(port, BACKUP_URL);
  assert.equal(statusCode, 200);
  assert.equal(headers["content-type"], MEDIA_TYPE);
  assert.equal(endedEarly, true);
  // The archive started: the header and the first record arrived before the
  // connection ended, and what arrived is not a whole archive.
  assert.ok(received.length > 0, "no bytes arrived before the connection ended");
  await assert.rejects(
    () => summarizeBackup(Readable.from(received)),
    (error) => error.name === "BackupInvalidError",
  );
});

test("GET /backup started by another page answers 403 and never reads the store", async (t) => {
  const { store, backup } = await withBackupApp(t, { topics: [T_A] });
  // An image or a link carries no Origin header, but a browser names its site.
  for (const site of ["cross-site", "same-site", "same-origin"]) {
    const calls = stubExport(store, () => {
      throw new Error("exportBackup must not be called");
    });
    const response = await backup({ "sec-fetch-site": site });
    assert.equal(response.statusCode, 403, site);
    assert.deepEqual(calls, []);
  }
});

test("a client that leaves before the first record releases the export", async (t) => {
  const app = await createApp();
  t.after(() => app.close());
  await app.init();
  const store = app.get(TOPIC_STORE);
  const pulled = Promise.withResolvers();
  const gone = Promise.withResolvers();
  const released = Promise.withResolvers();
  stubExport(store, () => ({
    async *[Symbol.asyncIterator]() {
      try {
        pulled.resolve();
        await gone.promise;
        yield ONE_TOPIC_RECORD;
        yield ONE_TOPIC_RECORD;
      } finally {
        released.resolve("released");
      }
    },
  }));
  const server = app.getHttpAdapter().getInstance();
  const port = Number(new URL(await server.listen({ port: 0, host: "127.0.0.1" })).port);
  const closed = Promise.withResolvers();
  server.server.on("connection", (socket) => socket.once("close", closed.resolve));
  const request = httpRequest({ host: "127.0.0.1", port, path: BACKUP_URL });
  request.on("error", () => undefined);
  request.end();
  await pulled.promise;
  request.destroy();
  await closed.promise;
  gone.resolve();
  let timer;
  const outcome = await Promise.race([
    released.promise,
    new Promise((resolve) => {
      timer = setTimeout(() => resolve("still held"), 3000);
    }),
  ]);
  clearTimeout(timer);
  assert.equal(outcome, "released");
});

/**
 * One GET over a real loopback socket, collecting the bytes that arrived
 * before the connection ended and whether the response completed. The promise
 * settles once, whatever ends it: a complete body, an aborted message or a
 * reset socket.
 */
function get(port, path) {
  return new Promise((resolve, reject) => {
    const received = [];
    let settled = false;
    let statusCode;
    let headers = {};
    let endedEarly = true;
    const settle = (failure) => {
      if (settled) return;
      settled = true;
      if (failure !== undefined && statusCode === undefined) reject(failure);
      else
        resolve({
          statusCode,
          headers,
          received: Buffer.concat(received),
          endedEarly,
        });
    };
    const req = httpRequest({ host: "127.0.0.1", port, path, method: "GET" }, (res) => {
      statusCode = res.statusCode;
      headers = res.headers;
      res.on("data", (chunk) => received.push(chunk));
      res.on("error", () => undefined);
      res.on("close", () => {
        endedEarly = !res.complete;
        settle();
      });
    });
    req.on("error", (error) => settle(error));
    req.end();
  });
}
