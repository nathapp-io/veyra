/**
 * Preview leases and artifacts in PostgreSQL, against the disposable database
 * named by VEYRA_TEST_DATABASE_URL. The shared cases are the same ones the
 * memory suite runs; the cases below add independent connections, a rolled
 * back outer transaction, the stored rows and reopening the store.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { NestFactory } from "@nestjs/core";
import { TRANSACTION_MANAGER } from "@nathapp/nestjs-data";
import { TopicStorageModule } from "../../dist/modules/topics/topic-storage.module.js";
import { TOPIC_STORE } from "../../dist/modules/topics/topic-store.js";
import { createClock } from "../render-store-cases.mjs";
import { conflict } from "../revision-cases.mjs";
import {
  PREVIEW_LEASE_MS,
  artifactPair,
  queuedPreview,
  sharedPreviewLeaseCases,
} from "../preview-lease-cases.mjs";
import { createTopicFixture, databaseSkipReason } from "./fixtures.mjs";

const databaseCase = (name, fn) => test(name, { skip: databaseSkipReason() }, fn);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** One application over the fixture's schema: its own pool, the shared clock. */
async function openConnection(t, fixture, clock) {
  const app = await NestFactory.createApplicationContext(
    TopicStorageModule.register({ databaseUrl: fixture.url }, { now: clock.now }),
    { logger: false, abortOnError: false },
  );
  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    await app.close();
  };
  t.after(close);
  return { store: app.get(TOPIC_STORE), close };
}

/** A fresh schema and one connection, as the shared cases need. */
async function singleConnection(t) {
  const fixture = await createTopicFixture({ schema: `preview lease ${randomUUID().slice(0, 8)}` });
  t.after(() => fixture.close());
  const clock = createClock();
  const connection = await openConnection(t, fixture, clock);
  return { fixture, clock, store: connection.store, connection };
}

/** A fresh schema, one controllable clock and two independent connections. */
async function twoConnections(t) {
  const fixture = await createTopicFixture({ schema: `preview race ${randomUUID().slice(0, 8)}` });
  t.after(() => fixture.close());
  const clock = createClock();
  const first = await openConnection(t, fixture, clock);
  const second = await openConnection(t, fixture, clock);
  return { fixture, clock, first: first.store, second: second.store };
}

/** One connection whose transaction manager a case can join and roll back. */
async function context(t) {
  const fixture = await createTopicFixture({ schema: `preview tx ${randomUUID().slice(0, 8)}` });
  t.after(() => fixture.close());
  const clock = createClock();
  const app = await NestFactory.createApplicationContext(
    TopicStorageModule.register({ databaseUrl: fixture.url }, { now: clock.now }),
    { logger: false, abortOnError: false },
  );
  t.after(() => app.close());
  return { fixture, clock, store: app.get(TOPIC_STORE), tx: app.get(TRANSACTION_MANAGER) };
}

for (const [acceptance, name, scenario] of sharedPreviewLeaseCases) {
  databaseCase(`${acceptance} ${name} in PostgreSQL`, async (t) => {
    const { store, clock } = await singleConnection(t);
    await scenario(store, clock);
  });
}

/** The stored preview job row, without its frozen inputs or its artifacts. */
async function jobRow(fixture, jobId) {
  const { rows } = await fixture.query(
    `SELECT "id", "state", "error", "lease", "leaseExpiresAt"
       FROM preview_jobs WHERE "id" = $1::uuid`,
    [jobId],
  );
  return rows.length === 0 ? null : rows[0];
}

/** The stored artifact rows of one job, keyed by kind, without their bytes. */
async function artifactRows(fixture, jobId) {
  const { rows } = await fixture.query(
    `SELECT "kind", octet_length("bytes") AS bytes, encode("bytes", 'hex') AS hex
       FROM preview_artifacts WHERE "jobId" = $1::uuid`,
    [jobId],
  );
  return new Map(rows.map((row) => [row.kind, row]));
}

/**
 * How long after it was admitted a preview job's stored lease deadline falls.
 * This is the interval between two timestamptz columns, so it holds whatever
 * the session time zone of the database is, and it still pins the exact
 * deadline the serialized transition wrote.
 */
async function leaseOffsetMs(fixture, jobId) {
  const { rows } = await fixture.query(
    `SELECT extract(epoch from ("leaseExpiresAt" - "createdAt")) * 1000 AS offset
       FROM preview_jobs WHERE "id" = $1::uuid`,
    [jobId],
  );
  assert.equal(rows.length, 1, "the reported preview job row must exist");
  return Number(rows[0].offset);
}

/** Holds one preview job row locked on the fixture session until `release`. */
async function lockPreviewJobRow(fixture, jobId) {
  await fixture.query("BEGIN");
  await fixture.query('SELECT "id" FROM preview_jobs WHERE "id" = $1::uuid FOR UPDATE', [jobId]);
  return {
    release: () => fixture.query("COMMIT"),
    abort: () => fixture.query("ROLLBACK").catch(() => {}),
  };
}

/**
 * AC-1 with independent connections: the advisory selection lock and the row
 * lock, not a shared event loop, decide which of the two callers receives the
 * one lease of a queued preview job.
 */
databaseCase("AC-1 two connections claiming one queued preview grant one lease", async (t) => {
  const { fixture, clock, first, second } = await twoConnections(t);
  clock.set(Date.UTC(2024, 6, 1, 8));
  const { seed, job } = await queuedPreview(first, { title: "Claimed once" });
  const [one, two] = await Promise.all([first.claimPreview(), second.claimPreview()]);
  const granted = [one, two].filter((claim) => claim !== null);
  assert.equal(granted.length, 1, "one connection must receive the only lease");
  assert.deepEqual(Object.keys(granted[0]).sort(), [
    "board",
    "id",
    "inputs",
    "lease",
    "revisionId",
    "soundtrack",
    "topicId",
    "version",
    "visuals",
  ]);
  assert.deepEqual([granted[0].version, granted[0].id], [1, job.id]);
  // The one stored attempt is the claimed one, holding a full lease term.
  const row = await jobRow(fixture, job.id);
  assert.equal(row.state, "running");
  assert.equal(row.lease, granted[0].lease);
  assert.equal(row.error, null);
  assert.equal(await leaseOffsetMs(fixture, job.id), PREVIEW_LEASE_MS);
  // Both connections see the same single running attempt, and neither has
  // anything left to claim.
  for (const store of [first, second]) {
    const view = await store.readPreview(seed.subject.id, seed.revisionId);
    assert.deepEqual(view.latest, { ...job, state: "running" });
    assert.equal(view.lastReady, null);
    assert.equal(await store.claimPreview(), null);
  }
  // The lease the one winner holds serves the frozen inputs to either pool.
  for (const store of [first, second]) {
    const bytes = await store.readPreviewInput(job.id, granted[0].lease, 0);
    assert.equal(Buffer.isBuffer(bytes), true, "the leased snapshot must serve its input");
    assert.equal(bytes.length, granted[0].inputs[0].bytes);
  }
});

/**
 * A claim that waited for the job row issues its lease from the time it
 * sampled after the wait, so a worker never receives an attempt whose lease
 * already ran down while the claim was blocked.
 */
databaseCase("a claim issues its lease from the time sampled after the row wait", async (t) => {
  const { fixture, clock, first, second } = await twoConnections(t);
  clock.set(Date.UTC(2024, 6, 1, 9));
  const { job } = await queuedPreview(first, { title: "Late preview claim" });
  let waiting;
  let held;
  try {
    held = await lockPreviewJobRow(fixture, job.id);
    // Half a lease term passes while the claim waits for the locked row.
    clock.advance(PREVIEW_LEASE_MS / 2);
    waiting = second.claimPreview();
    await sleep(50);
    await held.release();
  } catch (error) {
    if (held) await held.abort();
    if (waiting) await waiting.catch(() => {});
    throw error;
  }
  const claim = await waiting;
  assert.ok(claim, "the queued job must be claimed once the row is free");
  assert.equal(claim.id, job.id);
  const row = await jobRow(fixture, job.id);
  assert.equal(row.state, "running");
  assert.equal(row.lease, claim.lease);
  // A full lease term from the time after the wait, half a term after admission.
  assert.equal(await leaseOffsetMs(fixture, job.id), PREVIEW_LEASE_MS / 2 + PREVIEW_LEASE_MS);
});

/**
 * AC-6 with the stored deadline asserted: a renewal writes the deadline sixty
 * seconds from the renewal, and never rotates the lease the worker holds.
 */
databaseCase("AC-6 a renewal writes a deadline sixty seconds after the renewal", async (t) => {
  const { fixture, clock, first, second } = await twoConnections(t);
  clock.set(Date.UTC(2024, 6, 1, 10));
  const { job } = await queuedPreview(first, { title: "Renewed in PostgreSQL" });
  const claim = await first.claimPreview();
  clock.advance(PREVIEW_LEASE_MS / 2);
  // Either pool may renew the attempt the one lease owns.
  assert.equal(await second.renewPreview(job.id, claim.lease), true);
  const row = await jobRow(fixture, job.id);
  assert.equal(row.lease, claim.lease, "a renewal must not rotate the lease");
  // 30 seconds after admission plus a full 60-second term from the renewal.
  assert.equal(await leaseOffsetMs(fixture, job.id), PREVIEW_LEASE_MS / 2 + PREVIEW_LEASE_MS);
  // A lease that is not the live one renews nothing.
  assert.equal(await first.renewPreview(job.id, randomUUID()), false);
  assert.equal(await leaseOffsetMs(fixture, job.id), PREVIEW_LEASE_MS / 2 + PREVIEW_LEASE_MS);
});

/**
 * AC-10 with the stored rows asserted: the ready state and both artifacts are
 * written in one transaction, so the committed rows agree with each other, and
 * the attempt holds no lease afterwards.
 */
databaseCase("AC-10 a ready finish stores both artifacts with the ready state", async (t) => {
  const { fixture, clock, first, second } = await twoConnections(t);
  const { seed, job } = await queuedPreview(first, { title: "Stored artifacts" });
  const claim = await first.claimPreview();
  const artifacts = artifactPair();
  const finished = await second.finishPreview(job.id, { lease: claim.lease, ...artifacts });
  assert.deepEqual(finished, { ...job, state: "ready" });
  const row = await jobRow(fixture, job.id);
  assert.deepEqual(
    { state: row.state, error: row.error, lease: row.lease, leaseExpiresAt: row.leaseExpiresAt },
    { state: "ready", error: null, lease: null, leaseExpiresAt: null },
  );
  const stored = await artifactRows(fixture, job.id);
  assert.deepEqual([...stored.keys()].sort(), ["captions", "video"]);
  assert.equal(stored.get("video").hex, artifacts.mp4Bytes.toString("hex"));
  assert.equal(stored.get("captions").hex, artifacts.vttBytes.toString("hex"));
  // Both pools read both artifacts back, byte for byte.
  for (const store of [first, second]) {
    for (const [kind, bytes] of [
      ["video", artifacts.mp4Bytes],
      ["captions", artifacts.vttBytes],
    ]) {
      const served = await store.readPreviewMedia(seed.subject.id, seed.revisionId, job.id, kind);
      assert.equal(served?.equals(bytes), true, `both pools must read the stored ${kind}`);
    }
  }
  // The finished job is terminal in the stored row as well.
  assert.deepEqual(await second.finishPreview(job.id, { lease: claim.lease, ...artifacts }), conflict);
  assert.equal(await first.claimPreview(), null);
});

/**
 * AC-12 across connections: two finishes of one lease serialize on the job
 * row, so exactly one stores the terminal outcome and the other conflicts,
 * whatever the winner reported.
 */
databaseCase("AC-12 two connections finishing one lease store one terminal outcome", async (t) => {
  const { fixture, clock, first, second } = await twoConnections(t);
  const { seed, job } = await queuedPreview(first, { title: "Finished once across pools" });
  const claim = await first.claimPreview();
  const artifacts = artifactPair();
  const results = await Promise.all([
    first.finishPreview(job.id, { lease: claim.lease, ...artifacts }),
    second.finishPreview(job.id, { lease: claim.lease, error: "worker" }),
  ]);
  const terminal = results.filter((result) => result.conflict !== true);
  assert.equal(terminal.length, 1, "one connection must store the terminal outcome");
  assert.deepEqual(results.filter((result) => result.conflict === true), [conflict]);
  const state = terminal[0].state;
  assert.equal(state === "ready" || state === "failed", true, `unexpected terminal state ${state}`);
  // One row holds that outcome, and artifacts exist only for a ready job.
  const row = await jobRow(fixture, job.id);
  assert.equal(row.state, state);
  assert.equal(row.error, state === "failed" ? "worker" : null);
  assert.equal(row.lease, null);
  assert.equal(row.leaseExpiresAt, null);
  const stored = await artifactRows(fixture, job.id);
  assert.deepEqual([...stored.keys()].sort(), state === "ready" ? ["captions", "video"] : []);
  // The view of both pools agrees with the single winner.
  for (const store of [first, second]) {
    const view = await store.readPreview(seed.subject.id, seed.revisionId);
    assert.deepEqual(view.latest, terminal[0]);
    assert.deepEqual(view.lastReady, state === "ready" ? terminal[0] : null);
  }
  // Neither connection can finish the job again.
  assert.deepEqual(await first.finishPreview(job.id, { lease: claim.lease, error: "worker" }), conflict);
  assert.deepEqual(await second.finishPreview(job.id, { lease: claim.lease, ...artifacts }), conflict);
});

/**
 * AC-11: the finish joins the active transaction, so an outer rollback leaves
 * neither artifact visible, the claim running under its lease and the ready
 * state unstored. The same live lease can still finish it afterwards.
 */
databaseCase("AC-11 rolling back an outer finish transaction leaves neither artifact visible", async (t) => {
  const { fixture, store, tx } = await context(t);
  const { seed, job } = await queuedPreview(store, { title: "Rollback finish" });
  const claim = await store.claimPreview();
  const artifacts = artifactPair();
  const marker = new Error("rollback finish");
  await assert.rejects(
    tx.run(async () => {
      const finished = await store.finishPreview(job.id, { lease: claim.lease, ...artifacts });
      assert.deepEqual(finished, { ...job, state: "ready" });
      // The same transaction sees the ready job and both of its artifacts.
      for (const [kind, bytes] of [
        ["video", artifacts.mp4Bytes],
        ["captions", artifacts.vttBytes],
      ]) {
        const served = await store.readPreviewMedia(seed.subject.id, seed.revisionId, job.id, kind);
        assert.equal(served?.equals(bytes), true, `the transaction must read its own ${kind}`);
      }
      throw marker;
    }),
    (error) => error === marker,
  );
  // The rolled back finish stored nothing at all.
  const row = await jobRow(fixture, job.id);
  assert.equal(row.state, "running");
  assert.equal(row.lease, claim.lease);
  assert.equal(row.error, null);
  assert.deepEqual([...(await artifactRows(fixture, job.id)).keys()], []);
  for (const kind of ["video", "captions"]) {
    assert.equal(await store.readPreviewMedia(seed.subject.id, seed.revisionId, job.id, kind), null);
  }
  assert.deepEqual((await store.readPreview(seed.subject.id, seed.revisionId)).latest, {
    ...job,
    state: "running",
  });
  // The lease is still live, so the same attempt finishes once committed.
  const finished = await store.finishPreview(job.id, { lease: claim.lease, ...artifacts });
  assert.deepEqual(finished, { ...job, state: "ready" });
  assert.equal(
    (await store.readPreviewMedia(seed.subject.id, seed.revisionId, job.id, "video"))?.equals(
      artifacts.mp4Bytes,
    ),
    true,
  );
});

/**
 * 0014 is additive: a job a worker had claimed before the column existed keeps
 * its row, starts uncounted and still gets its full number of attempts.
 */
databaseCase("0014 a running preview job survives adding the attempt count", async (t) => {
  const { fixture, clock, store } = await singleConnection(t);
  const { job } = await queuedPreview(store, { title: "Before the count" });
  assert.equal((await store.claimPreview())?.id, job.id);
  await fixture.query('ALTER TABLE preview_jobs DROP COLUMN "attempts"');
  const before = await jobRow(fixture, job.id);
  await fixture.query(
    await readFile(
      new URL("../../prisma/migrations/0014_preview_attempts/migration.sql", import.meta.url),
      "utf8",
    ),
  );
  assert.deepEqual(await jobRow(fixture, job.id), before);
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    clock.advance(PREVIEW_LEASE_MS);
    assert.equal((await store.claimPreview())?.id, job.id, `attempt ${attempt}`);
  }
  clock.advance(PREVIEW_LEASE_MS);
  assert.equal(await store.claimPreview(), null);
  assert.deepEqual(await jobRow(fixture, job.id), {
    id: job.id,
    state: "failed",
    error: "worker",
    lease: null,
    leaseExpiresAt: null,
  });
});

/**
 * AC-15: the artifacts are stored with the job, so a store that reopens the
 * schema after the first connection was closed still serves the exact bytes.
 */
databaseCase("AC-15 ready preview bytes survive reopening PostgreSQL", async (t) => {
  const fixture = await createTopicFixture({ schema: `preview reopen ${randomUUID().slice(0, 8)}` });
  t.after(() => fixture.close());
  const clock = createClock();
  const original = await openConnection(t, fixture, clock);
  const { seed, job } = await queuedPreview(original.store, { title: "Reconnect media" });
  const claim = await original.store.claimPreview();
  const artifacts = artifactPair();
  const finished = await original.store.finishPreview(job.id, {
    lease: claim.lease,
    ...artifacts,
  });
  assert.deepEqual(finished, { ...job, state: "ready" });
  for (const [kind, bytes] of [
    ["video", artifacts.mp4Bytes],
    ["captions", artifacts.vttBytes],
  ]) {
    const served = await original.store.readPreviewMedia(seed.subject.id, seed.revisionId, job.id, kind);
    assert.equal(served?.equals(bytes), true, `the writing store must serve its ${kind}`);
  }

  // The store that wrote the artifacts is closed; a newly opened store over
  // the same schema still serves the original bytes.
  await original.close();
  const reopened = await openConnection(t, fixture, clock);
  for (const [kind, bytes] of [
    ["video", artifacts.mp4Bytes],
    ["captions", artifacts.vttBytes],
  ]) {
    const served = await reopened.store.readPreviewMedia(seed.subject.id, seed.revisionId, job.id, kind);
    assert.ok(served, `the ${kind} must still be readable after reopening`);
    assert.equal(served.equals(bytes), true, `the ${kind} bytes must survive the reconnect`);
  }
  // The reopened store sees the same ready job, and a second independent pool
  // reads the same bytes.
  assert.deepEqual((await reopened.store.readPreview(seed.subject.id, seed.revisionId)).latest, finished);
  const second = await openConnection(t, fixture, clock);
  assert.equal(
    (await second.store.readPreviewMedia(seed.subject.id, seed.revisionId, job.id, "video"))?.equals(
      artifacts.mp4Bytes,
    ),
    true,
  );
});
