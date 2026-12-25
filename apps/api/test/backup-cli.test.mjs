/**
 * The backup command over the compiled cli module: `create` downloads an
 * archive from a listening API into a file, `verify` reads one offline. Every
 * case drives the exported `run` with captured streams and, where a case needs
 * an API, an ephemeral loopback listener. Every fixture is synthetic.
 */
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createReadStream } from "node:fs";
import {
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  unlink,
  writeFile,
} from "node:fs/promises";
import { createServer as createHttpServer } from "node:http";
import { createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";
import { promisify } from "node:util";
import { gzipSync } from "node:zlib";
import { createApp } from "../dist/app-wiring.js";
import {
  encodeBackup,
  summarizeBackup,
} from "../dist/modules/backup/backup-archive.js";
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

/** One source row of the seeded topic: the second record of the archive. */
const SOURCE = {
  id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  kind: "url",
  value: "https://example.test/a",
};

/** A writable directory that is removed with the test. */
async function workdir(t) {
  const directory = await mkdtemp(join(tmpdir(), "veyra-backup-cli-"));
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

/** One raw HTTP listener on an ephemeral loopback port, closed after the test. */
async function listen(t, onRequest) {
  const requests = [];
  const server = createHttpServer((req, res) => {
    requests.push({ method: req.method, url: req.url });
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

/** Resolves once the check holds, and fails the case when it never does. */
async function waitFor(check, { attempts = 300, delayMs = 10 } = {}) {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, delayMs));
  }
  throw new Error("the expected state never arrived");
}

/** The `.partial` names in a directory, sorted for a stable comparison. */
async function partialsIn(directory) {
  return (await readdir(directory)).filter((name) => name.endsWith(".partial")).sort();
}

/** Whether a path is present, following no symlink guesswork. */
async function present(path) {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

/** One promise a test resolves by hand. */
function deferred() {
  let resolve;
  const promise = new Promise((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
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

/** Seeds a listening API with one topic and one source of it. */
async function seededApp(t) {
  const listening = await listeningApp(t, { topics: [T_A] });
  await listening.store.addSource(T_A.id, SOURCE);
  return listening;
}

test("US-008 AC-1 create against a seeded API writes a file summarizeBackup accepts", async (t) => {
  const { origin } = await seededApp(t);
  const target = join(await workdir(t), "veyra.veyra-backup");

  const result = await runCli(["create", target], { origin });
  assert.equal(result.code, 0, result.stderr);

  const summary = await summarizeBackup(createReadStream(target));
  assert.equal(summary.format, "VeyraBackup/1");
  assert.equal(summary.records, 2, "the archive must carry the topic and its source");
  assert.equal(summary.counts.topic, 1);
  assert.equal(summary.counts.source, 1);
});

test("US-008 AC-2 create prints the written path, record count and topic count", async (t) => {
  const { origin } = await seededApp(t);
  const target = join(await workdir(t), "veyra.veyra-backup");

  const result = await runCli(["create", target], { origin });
  assert.equal(result.code, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, `Backup written to ${target} (2 records, 1 topics)\n`);
});

test("US-008 AC-4 create writes through a sibling .partial file created with mode 0600", async (t) => {
  const archive = await archiveBytes(seededRecords());
  const gate = deferred();
  const { origin } = await listen(t, (_req, res) => {
    res.writeHead(200, { "content-type": MEDIA_TYPE });
    res.write(archive.subarray(0, 40));
    gate.promise.then(() => res.end(archive.subarray(40)));
  });
  const target = join(await workdir(t), "veyra.veyra-backup");
  const partial = `${target}.partial`;

  const running = runCli(["create", target], { origin });
  await waitFor(() => present(partial));
  // The archives is half delivered: what the operator sees on disk is the
  // partial file, created private to the operator.
  assert.equal((await stat(partial)).mode & 0o777, 0o600);
  assert.equal(await present(target), false, "the requested path must not exist yet");

  gate.resolve();
  const result = await running;
  assert.equal(result.code, 0, result.stderr);
});

test("US-008 AC-5 create leaves no .partial file after success", async (t) => {
  const { origin } = await seededApp(t);
  const directory = await workdir(t);
  const target = join(directory, "veyra.veyra-backup");

  const result = await runCli(["create", target], { origin });
  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(await readdir(directory), ["veyra.veyra-backup"]);
  assert.equal((await stat(target)).mode & 0o777, 0o600);
});

test("US-008 AC-3 create refuses a path that already exists and makes no request", async (t) => {
  const directory = await workdir(t);
  const target = join(directory, "veyra.veyra-backup");
  await writeFile(target, "keep me");
  const listener = await listen(t, (_req, res) => {
    res.writeHead(500).end();
  });

  const result = await runCli(["create", target], { origin: listener.origin });
  assert.equal(result.code, 1);
  assert.equal(result.stderr, "File already exists\n");
  assert.equal(result.stdout, "");
  assert.deepEqual(listener.requests, [], "the command must ask the API nothing");
  assert.equal(await readFile(target, "utf8"), "keep me");
});

test("US-008 AC-6 create removes the partial and leaves the path absent when the download ends early", async (t) => {
  const archive = await archiveBytes(seededRecords());
  const { origin } = await listen(t, (_req, res) => {
    res.writeHead(200, { "content-type": MEDIA_TYPE });
    // Every record line may arrive; the trailer and the gzip footer do not.
    res.end(archive.subarray(0, archive.length - 32));
  });
  const directory = await workdir(t);
  const target = join(directory, "veyra.veyra-backup");

  const result = await runCli(["create", target], { origin });
  assert.equal(result.code, 1);
  assert.equal(result.stderr, "Backup archive is invalid: checksum\n");
  assert.equal(result.stdout, "");
  assert.deepEqual(await readdir(directory), []);
});

test("US-008 AC-7 create prints File could not be written when the target directory is absent", async (t) => {
  const { origin } = await seededApp(t);
  const directory = await workdir(t);
  const target = join(directory, "absent", "veyra.veyra-backup");

  const result = await runCli(["create", target], { origin });
  assert.equal(result.code, 1);
  assert.equal(result.stderr, "File could not be written\n");
  assert.equal(result.stdout, "");
  assert.deepEqual(await readdir(directory), []);
});

test("US-008 AC-8 create prints the unreachable line when the connection is refused", async (t) => {
  const origin = await closedOrigin();
  const directory = await workdir(t);
  const target = join(directory, "veyra.veyra-backup");

  const result = await runCli(["create", target], { origin });
  assert.equal(result.code, 1);
  assert.equal(result.stderr, `${UNREACHABLE_LINE}\n`);
  assert.equal(result.stdout, "");
  assert.deepEqual(await readdir(directory), []);
});

test("US-008 AC-9 create refuses a redirect without following it", async (t) => {
  const elsewhere = await listen(t, (_req, res) => {
    res.writeHead(200, { "content-type": MEDIA_TYPE }).end("not an archive");
  });
  const redirect = await listen(t, (_req, res) => {
    res.writeHead(302, { location: `${elsewhere.origin}/backup` }).end();
  });
  const directory = await workdir(t);
  const target = join(directory, "veyra.veyra-backup");

  const result = await runCli(["create", target], { origin: redirect.origin });
  assert.equal(result.code, 1);
  assert.equal(result.stderr, `${UNREACHABLE_LINE}\n`);
  assert.equal(result.stdout, "");
  assert.equal(redirect.requests.length, 1);
  assert.deepEqual(elsewhere.requests, [], "the redirect must not be followed");
  assert.deepEqual(await readdir(directory), []);
});

test("US-008 AC-14 a bad invocation prints the usage line without touching a file or the API", async (t) => {
  const listener = await listen(t, (_req, res) => {
    res.writeHead(500).end();
  });
  const directory = await workdir(t);
  const target = join(directory, "veyra.veyra-backup");

  for (const args of [
    [],
    ["copy", target],
    ["create"],
    ["verify"],
    ["create", ""],
    ["verify", ""],
    ["create", target, "extra"],
    ["verify", target, "extra"],
  ]) {
    const result = await runCli(args, { origin: listener.origin });
    assert.equal(result.code, 2, `${JSON.stringify(args)}: ${result.stderr}`);
    assert.equal(result.stderr, `${USAGE_LINE}\n`, JSON.stringify(args));
    assert.equal(result.stdout, "");
  }
  assert.deepEqual(listener.requests, [], "no invocation may reach the API");
  assert.deepEqual(await readdir(directory), [], "no invocation may touch a file");
});

test("US-008 follow-up F2 a leftover .partial is cleared once the create succeeds", async (t) => {
  const archive = await archiveBytes(seededRecords());
  const gate = deferred();
  const { origin } = await listen(t, (_req, res) => {
    res.writeHead(200, { "content-type": MEDIA_TYPE });
    res.write(archive.subarray(0, 40));
    gate.promise.then(() => res.end(archive.subarray(40)));
  });
  const directory = await workdir(t);
  const target = join(directory, "veyra.veyra-backup");
  const leftover = `${target}.partial`;
  // What an interrupted earlier run left behind, which this run must not
  // truncate while somebody could still be writing it.
  await writeFile(leftover, "stale bytes", { mode: 0o644 });

  const running = runCli(["create", target], { origin });
  await waitFor(async () =>
    (await partialsIn(directory)).some((name) => name !== "veyra.veyra-backup.partial"),
  );
  assert.equal(await readFile(leftover, "utf8"), "stale bytes");

  gate.resolve();
  const result = await running;
  assert.equal(result.code, 0, result.stderr);
  assert.equal((await stat(target)).mode & 0o777, 0o600);
  assert.equal((await summarizeBackup(createReadStream(target))).records, 2);
  assert.deepEqual(
    await readdir(directory),
    ["veyra.veyra-backup"],
    "the leftover partial must not survive a successful create",
  );
});

test("US-008 follow-up F2 a create whose partial is gone reports the taken name", async (t) => {
  const archive = await archiveBytes(seededRecords());
  const gate = deferred();
  const { origin } = await listen(t, (_req, res) => {
    res.writeHead(200, { "content-type": MEDIA_TYPE });
    res.write(archive.subarray(0, 40));
    gate.promise.then(() => res.end(archive.subarray(40)));
  });
  const directory = await workdir(t);
  const target = join(directory, "veyra.veyra-backup");
  const partial = `${target}.partial`;

  const running = runCli(["create", target], { origin });
  await waitFor(() => present(partial));
  // Another create took the requested path and cleared the partial this run
  // was still writing through.
  await unlink(partial);
  await writeFile(target, "the winner's archive");

  gate.resolve();
  const result = await running;
  assert.equal(result.code, 1);
  assert.equal(result.stderr, "File already exists\n");
  assert.equal(result.stdout, "");
  assert.equal(await readFile(target, "utf8"), "the winner's archive");
  assert.deepEqual(await readdir(directory), ["veyra.veyra-backup"]);
});

test("US-008 follow-up F1 create refuses a target that appears while the archive downloads", async (t) => {
  const archive = await archiveBytes(seededRecords());
  const gate = deferred();
  const { origin } = await listen(t, (_req, res) => {
    res.writeHead(200, { "content-type": MEDIA_TYPE });
    res.write(archive.subarray(0, 40));
    gate.promise.then(() => res.end(archive.subarray(40)));
  });
  const directory = await workdir(t);
  const target = join(directory, "veyra.veyra-backup");

  const running = runCli(["create", target], { origin });
  await waitFor(() => present(`${target}.partial`));
  // Someone else creates the requested path while the archive is in flight.
  await writeFile(target, "another process wrote this");

  gate.resolve();
  const result = await running;
  assert.equal(result.code, 1);
  assert.equal(result.stderr, "File already exists\n");
  assert.equal(result.stdout, "");
  assert.equal(
    await readFile(target, "utf8"),
    "another process wrote this",
    "the file that appeared meanwhile must not be replaced",
  );
  assert.deepEqual(await readdir(directory), ["veyra.veyra-backup"]);
});

test("US-008 follow-up F1 concurrent creates never share a partial and one wins", async (t) => {
  const winner = await archiveBytes([topicRecord(T_A.id, "Winner")]);
  const loser = await archiveBytes([topicRecord(T_A.id, "Loser")]);
  const archives = [winner, loser];
  const gates = [deferred(), deferred()];
  const listener = await listen(t, (_req, res, count) => {
    const index = count - 1;
    res.writeHead(200, { "content-type": MEDIA_TYPE });
    res.write(archives[index].subarray(0, 40));
    gates[index].promise.then(() => res.end(archives[index].subarray(40)));
  });
  const directory = await workdir(t);
  const target = join(directory, "veyra.veyra-backup");

  const first = runCli(["create", target], { origin: listener.origin });
  await waitFor(() => present(`${target}.partial`));
  const second = runCli(["create", target], { origin: listener.origin });
  await waitFor(() => listener.requests.length === 2);
  // Both runs are mid-download over the same requested path; the first one to
  // finish wins and the other must refuse instead of overwriting its archive.
  gates[0].resolve();
  const firstResult = await first;
  gates[1].resolve();
  const secondResult = await second;

  assert.equal(firstResult.code, 0, firstResult.stderr);
  assert.equal(secondResult.code, 1);
  assert.equal(secondResult.stderr, "File already exists\n");
  assert.equal(secondResult.stdout, "");
  assert.deepEqual(
    await readFile(target),
    winner,
    "the requested path must hold the winner's archive, whole and unmixed",
  );
  assert.equal((await stat(target)).mode & 0o777, 0o600);
  assert.deepEqual(await readdir(directory), ["veyra.veyra-backup"]);
});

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

test("US-008 AC-10 verify prints the record count, topic count and creation time", async (t) => {
  const target = await archiveFile(t, await archiveBytes(seededRecords()));

  const result = await runCli(["verify", target]);
  assert.equal(result.code, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(
    result.stdout,
    `Backup is valid (2 records, 1 topics, created ${CREATED_AT.toISOString()})\n`,
  );
});

test("US-008 AC-11 verify makes no request", async (t) => {
  const listener = await listen(t, (_req, res) => {
    res.writeHead(500).end();
  });
  const target = await archiveFile(t, await archiveBytes(seededRecords()));

  const result = await runCli(["verify", target], { origin: listener.origin });
  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(listener.requests, [], "verify must not contact the API");
});

test("US-008 AC-12 verify refuses a file whose checksum is wrong", async (t) => {
  const target = await archiveFile(t, wrongChecksumArchive(seededRecords()));

  const result = await runCli(["verify", target]);
  assert.equal(result.code, 1);
  assert.equal(result.stderr, "Backup archive is invalid: checksum\n");
  assert.equal(result.stdout, "");
});

test("US-008 AC-13 verify prints File could not be read for a missing file", async (t) => {
  const directory = await workdir(t);
  const target = join(directory, "absent.veyra-backup");

  const result = await runCli(["verify", target]);
  assert.equal(result.code, 1);
  assert.equal(result.stderr, "File could not be read\n");
  assert.equal(result.stdout, "");
});

test("US-008 AC-15 the compiled cli module run as a process verifies a file", async (t) => {
  const target = await archiveFile(t, await archiveBytes(seededRecords()));

  const { stdout, stderr } = await promisify(execFile)(
    process.execPath,
    ["dist/modules/backup/cli.js", "verify", target],
    { cwd: new URL("..", import.meta.url), timeout: 15000 },
  );
  assert.equal(stderr, "");
  assert.equal(
    stdout,
    `Backup is valid (2 records, 1 topics, created ${CREATED_AT.toISOString()})\n`,
  );
});

test("US-008 supporting the command defaults to the loopback API origin", () => {
  assert.equal(DEFAULT_API_ORIGIN, "http://127.0.0.1:8080");
});

test("US-008 supporting the backup script runs the compiled command", async (t) => {
  const target = await archiveFile(t, await archiveBytes(seededRecords()));

  const { stdout } = await promisify(execFile)(
    "bun",
    ["run", "backup", "verify", target],
    { cwd: new URL("..", import.meta.url), timeout: 20000 },
  );
  assert.match(stdout, /^Backup is valid \(2 records, 1 topics, created /m);
});
