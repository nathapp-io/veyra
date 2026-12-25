/**
 * The backup command's `restore` subcommand over the compiled cli module:
 * validates one archive file offline, uploads it to POST /restore on a
 * listening API and reports the fixed line its outcome maps to. Every case
 * drives the exported `run` with captured streams and, where a case needs an
 * API, an ephemeral loopback listener. Every fixture is synthetic.
 */
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, readdir, rm, stat, writeFile } from "node:fs/promises";
import { createServer as createHttpServer } from "node:http";
import { createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { gzipSync } from "node:zlib";
import { createApp } from "../dist/app-wiring.js";
import { encodeBackup } from "../dist/modules/backup/backup-archive.js";
import { DEFAULT_API_ORIGIN, run } from "../dist/modules/backup/cli.js";
import { TOPIC_STORE } from "../dist/modules/topics/topic-store.js";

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

/** The fixed lines this command answers with. */
const USAGE_LINE = "Usage: bun run backup create|verify|restore <file>";
const UNREACHABLE_LINE = "API is not reachable on 127.0.0.1:8080";

/** The fixed export time every archive these cases build carries. */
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

/** One source row of the seeded topic: the second record of the archive. */
const SOURCE = {
  id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  kind: "url",
  value: "https://example.test/a",
};

/** A writable directory that is removed with the test. */
async function workdir(t) {
  const directory = await mkdtemp(join(tmpdir(), "veyra-restore-cli-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

/** A stream the command writes into, capturing every line. */
function capture() {
  const chunks = [];
  return {
    write(text) {
      chunks.push(text);
      return true;
    },
    get text() {
      return chunks.join("");
    },
  };
}

/** Runs the command with captured streams and the given API origin. */
async function runCli(args, { origin } = {}) {
  const stdout = capture();
  const stderr = capture();
  const code = await run(args, { origin, stdout, stderr });
  return { code, stdout: stdout.text, stderr: stderr.text };
}

/** One application on the memory store, listening on an ephemeral port. */
async function listeningApp(t, { topics = [] } = {}) {
  const app = await createApp();
  t.after(() => app.close());
  await app.init();
  const store = app.get(TOPIC_STORE);
  for (const each of topics) await store.insert(each);
  const server = app.getHttpAdapter().getInstance();
  const address = await server.listen({ port: 0, host: "127.0.0.1" });
  const { origin, port } = new URL(address);
  return { app, store, server, origin, port };
}

/** One application holding one topic and its source. */
async function seededApp(t) {
  const listening = await listeningApp(t, { topics: [T_A] });
  await listening.store.addSource(T_A.id, SOURCE);
  return listening;
}

/** One raw HTTP listener on an ephemeral loopback port, closed after the test. */
async function listen(t, onRequest) {
  const requests = [];
  const server = createHttpServer((req, res) => {
    requests.push({ method: req.method, url: req.url, headers: req.headers });
    onRequest(req, res, requests.length);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(
    () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(resolve);
      }),
  );
  const { port } = server.address();
  return { server, port, origin: `http://127.0.0.1:${port}`, requests };
}

/** A loopback origin where nothing listens, so connections are refused. */
async function closedOrigin() {
  const server = createNetServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return `http://127.0.0.1:${port}`;
}

/** The list body GET /topics answers, archived topics included or not. */
async function topicsOf(server, archived) {
  const url = archived === undefined ? "/topics" : `/topics?archived=${archived}`;
  const response = await server.inject({ method: "GET", url });
  assert.equal(response.statusCode, 200, response.body);
  return response.json().data;
}

/** Yields the given records in order, as an archive consumes them. */
async function* iterate(records) {
  for (const record of records) yield record;
}

/** The bytes of one archive written from these records. */
async function archiveBytes(records, createdAt = CREATED_AT) {
  const chunks = [];
  for await (const chunk of encodeBackup(iterate(records), createdAt)) {
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

/** One topic record as an archive carries it. */
function topicRecord(id, title = "Topic 1") {
  return {
    type: "topic",
    row: { id, title, format: "Post", style: null, archived: false },
  };
}

/** One source record of a topic. */
function sourceRecord(id, topicId) {
  return { type: "source", row: { id, topicId, kind: "url", value: SOURCE.value } };
}

/** The two records a seeded topic exports: the topic and its source. */
function seededRecords() {
  return [topicRecord(T_A.id), sourceRecord(SOURCE.id, T_A.id)];
}

/** One archive whose trailer names a wrong SHA-256: only the checksum fails. */
function wrongChecksumArchive(records) {
  const lines = [
    JSON.stringify({ format: "VeyraBackup/1", createdAt: CREATED_AT.toISOString() }),
    ...records.map((record) => JSON.stringify(record)),
    JSON.stringify({ type: "end", records: records.length, sha256: "0".repeat(64) }),
  ];
  return gzipSync(Buffer.from(`${lines.join("\n")}\n`, "utf8"));
}

/** Writes an archive file into a fresh directory and answers its path. */
async function archiveFile(t, bytes) {
  const target = join(await workdir(t), "veyra.veyra-backup");
  await writeFile(target, bytes);
  return target;
}

/**
 * One archive whose media record holds incompressible bytes, so the upload is
 * several chunks and can be cut off while it is still on its way.
 */
async function largeArchive() {
  const topicId = randomUUID();
  const bytes = randomBytes(128 * 1024);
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

test("US-009 AC-1 restore of an archive created from one API restores into another", async (t) => {
  const source = await seededApp(t);
  await source.store.insert(T_B);
  await source.store.insert(T_ARCHIVED);
  await source.store.patchTopic(T_ARCHIVED.id, { archived: true });
  const target = await listeningApp(t);
  const file = join(await workdir(t), "veyra.veyra-backup");

  const created = await runCli(["create", file], { origin: source.origin });
  assert.equal(created.code, 0, created.stderr);

  const restored = await runCli(["restore", file], { origin: target.origin });
  assert.equal(restored.code, 0, restored.stderr);
  assert.equal(restored.stderr, "");
  assert.deepEqual(
    await topicsOf(target.server),
    await topicsOf(source.server),
    "the restored installation must list the same topics",
  );
  assert.deepEqual(
    await topicsOf(target.server, true),
    await topicsOf(source.server, true),
    "the archived topic must be restored as it was",
  );
});

test("US-009 AC-2 restore prints the record count and topic count to stdout", async (t) => {
  const source = await seededApp(t);
  const target = await listeningApp(t);
  const file = join(await workdir(t), "veyra.veyra-backup");
  const created = await runCli(["create", file], { origin: source.origin });
  assert.equal(created.code, 0, created.stderr);

  const result = await runCli(["restore", file], { origin: target.origin });
  assert.equal(result.code, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "Restored 2 records, 1 topics\n");
});

test("US-009 AC-3 restore refuses an archive whose checksum is wrong without a request", async (t) => {
  const listener = await listen(t, (_req, res) => {
    res.writeHead(201).end();
  });
  const file = await archiveFile(t, wrongChecksumArchive(seededRecords()));

  const result = await runCli(["restore", file], { origin: listener.origin });
  assert.equal(result.code, 1);
  assert.equal(result.stderr, "Backup archive is invalid: checksum\n");
  assert.equal(result.stdout, "");
  assert.deepEqual(listener.requests, [], "an invalid file must never reach the API");
});

test("US-009 AC-4 restore of a missing file reports it could not be read", async (t) => {
  const listener = await listen(t, (_req, res) => {
    res.writeHead(201).end();
  });
  const file = join(await workdir(t), "absent.veyra-backup");

  const result = await runCli(["restore", file], { origin: listener.origin });
  assert.equal(result.code, 1);
  assert.equal(result.stderr, "File could not be read\n");
  assert.equal(result.stdout, "");
  assert.deepEqual(listener.requests, [], "a missing file must never reach the API");
});

test("US-009 AC-5 restore into an installation holding a topic reports it is not empty", async (t) => {
  const target = await listeningApp(t, { topics: [T_B] });
  const file = await archiveFile(t, await archiveBytes(seededRecords()));

  const result = await runCli(["restore", file], { origin: target.origin });
  assert.equal(result.code, 1);
  assert.equal(result.stderr, "Installation is not empty\n");
  assert.equal(result.stdout, "");
  assert.deepEqual(
    (await topicsOf(target.server)).map((each) => each.id),
    [T_B.id],
    "a refused restore leaves the installation unchanged",
  );
});

test("US-009 AC-6 restore reports the unreachable line when the connection is refused", async (t) => {
  const origin = await closedOrigin();
  const file = await archiveFile(t, await archiveBytes(seededRecords()));

  const result = await runCli(["restore", file], { origin });
  assert.equal(result.code, 1);
  assert.equal(result.stderr, `${UNREACHABLE_LINE}\n`);
  assert.equal(result.stdout, "");
});

test("US-009 AC-7 restore reports the request failed line when the API answers 503", async (t) => {
  const listener = await listen(t, (req, res) => {
    req.on("data", () => undefined);
    req.on("end", () => {
      res.writeHead(503, { "content-type": "application/json" });
      res.end(JSON.stringify({ ret: -503, message: "Topic database unavailable" }));
    });
  });
  const file = await archiveFile(t, await archiveBytes(seededRecords()));

  const result = await runCli(["restore", file], { origin: listener.origin });
  assert.equal(result.code, 1);
  assert.equal(result.stderr, "Backup request failed\n");
  assert.equal(result.stdout, "");
  assert.equal(listener.requests.length, 1, "the archive must reach the API once");
});

test("US-009 AC-8 the module exports the loopback origin and starts nothing when imported", async () => {
  assert.equal(DEFAULT_API_ORIGIN, "http://127.0.0.1:8080");

  const cliPath = fileURLToPath(new URL("../dist/modules/backup/cli.js", import.meta.url));
  const script = [
    'const http = require("node:http");',
    'const https = require("node:https");',
    "let requests = 0;",
    'http.request = () => { requests += 1; throw new Error("no request on import"); };',
    'https.request = () => { requests += 1; throw new Error("no request on import"); };',
    `const cli = require(${JSON.stringify(cliPath)});`,
    'process.stdout.write(cli.DEFAULT_API_ORIGIN + " " + typeof cli.run + " " + requests);',
  ].join("\n");
  const { stdout, stderr } = await promisify(execFile)(
    process.execPath,
    ["-e", script],
    { cwd: new URL("..", import.meta.url), timeout: 15000 },
  );
  assert.equal(stderr, "", "importing the module must write nothing to stderr");
  assert.equal(stdout, `${DEFAULT_API_ORIGIN} function 0`);
});

test("US-009 supporting restore posts the whole archive to POST /restore", async (t) => {
  const received = [];
  const listener = await listen(t, (req, res) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      received.push({
        method: req.method,
        url: req.url,
        contentType: req.headers["content-type"],
        body: Buffer.concat(chunks),
      });
      res.writeHead(201, { "content-type": "application/json" });
      res.end(JSON.stringify({ ret: 0, data: { format: "VeyraBackup/1" } }));
    });
  });
  const archive = await archiveBytes(seededRecords());
  const file = await archiveFile(t, archive);

  const result = await runCli(["restore", file], { origin: listener.origin });
  assert.equal(result.code, 0, result.stderr);
  assert.equal(result.stdout, "Restored 2 records, 1 topics\n");
  assert.equal(received.length, 1);
  assert.equal(received[0].method, "POST");
  assert.equal(received[0].url, "/restore");
  assert.equal(received[0].contentType, MEDIA_TYPE);
  assert.deepEqual(received[0].body, archive, "the uploaded bytes must be the file");
});

test("US-009 supporting a bad restore invocation prints the usage line without touching anything", async (t) => {
  const listener = await listen(t, (_req, res) => {
    res.writeHead(500).end();
  });
  const directory = await workdir(t);
  const target = join(directory, "veyra.veyra-backup");

  for (const args of [["restore"], ["restore", ""], ["restore", target, "extra"]]) {
    const result = await runCli(args, { origin: listener.origin });
    assert.equal(result.code, 2, `${JSON.stringify(args)}: ${result.stderr}`);
    assert.equal(result.stderr, `${USAGE_LINE}\n`, JSON.stringify(args));
    assert.equal(result.stdout, "");
  }
  assert.deepEqual(listener.requests, [], "no invocation may reach the API");
  assert.deepEqual(await readdir(directory), [], "no invocation may touch a file");
});

test("US-009 supporting restore refuses a redirect without following it", async (t) => {
  const elsewhere = await listen(t, (req, res) => {
    req.on("data", () => undefined);
    req.on("end", () => res.writeHead(201).end());
  });
  const redirect = await listen(t, (req, res) => {
    req.on("data", () => undefined);
    req.on("end", () => {
      res.writeHead(302, { location: `${elsewhere.origin}/restore` }).end();
    });
  });
  const file = await archiveFile(t, await archiveBytes(seededRecords()));

  const result = await runCli(["restore", file], { origin: redirect.origin });
  assert.equal(result.code, 1);
  assert.equal(result.stderr, `${UNREACHABLE_LINE}\n`);
  assert.equal(result.stdout, "");
  assert.equal(redirect.requests.length, 1);
  assert.deepEqual(elsewhere.requests, [], "the redirect must not be followed");
});

test("US-009 supporting restore reports the unreachable line when the connection resets mid-upload", async (t) => {
  const resetting = await listen(t, (req) => {
    req.once("data", () => req.socket.destroy());
  });
  const file = await archiveFile(t, await largeArchive());

  const result = await runCli(["restore", file], { origin: resetting.origin });
  assert.equal(result.code, 1);
  assert.equal(result.stderr, `${UNREACHABLE_LINE}\n`);
  assert.equal(result.stdout, "");
});

test("US-009 supporting restore of a directory reports the file could not be read", async (t) => {
  const directory = await workdir(t);
  const listener = await listen(t, (_req, res) => {
    res.writeHead(201).end();
  });

  const result = await runCli(["restore", directory], { origin: listener.origin });
  assert.equal(result.code, 1);
  assert.equal(result.stderr, "File could not be read\n");
  assert.equal(result.stdout, "");
  assert.deepEqual(listener.requests, []);
  assert.equal((await stat(directory)).isDirectory(), true, "the directory stays");
});
