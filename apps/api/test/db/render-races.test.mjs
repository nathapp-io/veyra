/**
 * Render job claim and report races across independent PostgreSQL connections,
 * against the disposable database named by VEYRA_TEST_DATABASE_URL. Every case
 * opens two applications over one fresh schema, so the two stores hold separate
 * pools and none of the serialization asserted below happens in one process
 * state. The fixture's own session stands in for a third connection.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { NestFactory } from "@nestjs/core";
import { TopicStorageModule } from "../../dist/modules/topics/topic-storage.module.js";
import { TOPIC_STORE } from "../../dist/modules/topics/topic-store.js";
import { RENDER_CLAIM_SELECTION_KEY } from "../../dist/modules/topics/prisma-topic.repository.js";
import { LEASE_MS, createClock, renderSeed } from "../render-store-cases.mjs";
import { createTopicFixture, databaseSkipReason } from "./fixtures.mjs";

const databaseCase = (name, fn) => test(name, { skip: databaseSkipReason() }, fn);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** One application over the fixture's schema: its own pool, the shared clock. */
async function connection(t, fixture, clock) {
  const app = await NestFactory.createApplicationContext(
    TopicStorageModule.register({ databaseUrl: fixture.url }, { now: clock.now }),
    { logger: false, abortOnError: false },
  );
  t.after(() => app.close());
  return app.get(TOPIC_STORE);
}

/** A fresh schema, one controllable clock and two independent connections. */
async function twoConnections(t) {
  const fixture = await createTopicFixture({ schema: `render race ${randomUUID().slice(0, 8)}` });
  t.after(() => fixture.close());
  const clock = createClock();
  return {
    fixture,
    clock,
    first: await connection(t, fixture, clock),
    second: await connection(t, fixture, clock),
  };
}

/** One queued job of a freshly seeded topic. */
async function queuedJob(store, { title }) {
  const seed = await renderSeed(store, { title });
  const job = await store.queueRender(seed.subject.id, seed.revisionId, seed.slots);
  assert.equal(job.state, "queued");
  return { seed, job };
}

/** The stored row of one job exactly as PostgreSQL holds it. */
async function jobRow(fixture, jobId) {
  const { rows } = await fixture.query(
    'SELECT "state", "progress", "lease", "leaseExpiresAt", "receiptVersion" FROM render_jobs WHERE "id" = $1::uuid',
    [jobId],
  );
  assert.equal(rows.length, 1, "the reported job row must exist");
  return rows[0];
}

/**
 * How long after the row was admitted its stored lease deadline falls. This is
 * the interval the two timestamptz columns differ by, so it holds whatever the
 * session time zone of the stand-in database is, and it still pins the exact
 * 60 second lease the serialized transition wrote.
 */
async function deadlineOffsetMs(fixture, jobId) {
  const { rows } = await fixture.query(
    'SELECT extract(epoch from ("leaseExpiresAt" - "createdAt")) * 1000 AS offset FROM render_jobs WHERE "id" = $1::uuid',
    [jobId],
  );
  assert.equal(rows.length, 1, "the reported job row must exist");
  return Number(rows[0].offset);
}

/** Holds one job row locked on the fixture session until `release` commits. */
async function lockJobRow(fixture, jobId) {
  await fixture.query("BEGIN");
  await fixture.query('SELECT "id" FROM render_jobs WHERE "id" = $1::uuid FOR UPDATE', [jobId]);
  return {
    release: () => fixture.query("COMMIT"),
    abort: () => fixture.query("ROLLBACK").catch(() => {}),
  };
}

/**
 * AC-3 with independent connections: the row lock, not a shared event loop,
 * decides which of the two callers receives the one claim.
 */
databaseCase("AC-3 two connections claim one queued job once", async (t) => {
  const { fixture, first, second } = await twoConnections(t);
  const { seed, job } = await queuedJob(first, { title: "Claimed once" });
  const [one, two] = await Promise.all([first.claimRender(), second.claimRender()]);
  const served = [one, two].filter((claim) => claim !== null);
  assert.equal(served.length, 1, "one connection must receive the only claim");
  assert.equal(served[0].id, job.id);
  assert.equal(served[0].version, 1);
  assert.deepEqual(served[0].slots, seed.slots);
  assert.match(served[0].lease, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
  // The one stored attempt is the claimed one, with a deadline 60 s out.
  const row = await jobRow(fixture, job.id);
  assert.equal(row.state, "running");
  assert.equal(row.progress, 0);
  assert.equal(row.lease, served[0].lease);
  assert.equal(await deadlineOffsetMs(fixture, job.id), LEASE_MS);
  // Both connections read the same attempt, and neither public job has a lease.
  for (const store of [first, second]) {
    const lookup = await store.readRender(seed.subject.id, seed.revisionId);
    assert.deepEqual(lookup, {
      job: {
        id: job.id,
        topicId: seed.subject.id,
        revisionId: seed.revisionId,
        slots: seed.slots,
        state: "running",
        progress: 0,
        receipt: null,
      },
    });
  }
});

/**
 * AC-3 for an expired attempt: the fresh lease replaces the expired one once,
 * so a reclaiming connection cannot be overtaken by a second claimer.
 */
databaseCase("AC-11 two connections reclaim one expired attempt once", async (t) => {
  const { fixture, clock, first, second } = await twoConnections(t);
  const { job } = await queuedJob(first, { title: "Reclaimed once" });
  const original = await first.claimRender();
  await first.reportRender(job.id, original.lease, 50);
  clock.advance(LEASE_MS);
  const [one, two] = await Promise.all([first.claimRender(), second.claimRender()]);
  const served = [one, two].filter((claim) => claim !== null);
  assert.equal(served.length, 1, "one connection must receive the fresh attempt");
  assert.equal(served[0].id, job.id);
  assert.notEqual(served[0].lease, original.lease);
  const row = await jobRow(fixture, job.id);
  assert.equal(row.state, "running");
  assert.equal(row.progress, 0, "the new attempt restarts at zero");
  assert.equal(row.lease, served[0].lease);
  // The fresh deadline is 60 s after the reclaim, two leases after admission.
  assert.equal(await deadlineOffsetMs(fixture, job.id), LEASE_MS * 2);
  // The attempt's previous lease is dead: it cannot advance the new attempt.
  assert.deepEqual(await first.reportRender(job.id, original.lease, 50), { conflict: true });
  assert.equal((await second.reportRender(job.id, served[0].lease, 50)).progress, 50);
});

/**
 * AC-13 with independent connections: two finishes of one attempt serialize on
 * the job row, so exactly one writes the receipt.
 */
databaseCase("AC-13 two connections finish one attempt once", async (t) => {
  const { fixture, first, second } = await twoConnections(t);
  const { seed, job } = await queuedJob(first, { title: "Finished once" });
  const claim = await first.claimRender();
  assert.equal((await first.reportRender(job.id, claim.lease, 50)).progress, 50);
  const [one, two] = await Promise.all([
    first.reportRender(job.id, claim.lease, 100),
    second.reportRender(job.id, claim.lease, 100),
  ]);
  const prepared = [one, two].filter((result) => result.conflict !== true);
  assert.equal(prepared.length, 1, "one connection must receive the prepared job");
  assert.deepEqual(prepared[0], {
    id: job.id,
    topicId: seed.subject.id,
    revisionId: seed.revisionId,
    slots: seed.slots,
    state: "prepared",
    progress: 100,
    receipt: { version: 1, jobId: job.id },
  });
  assert.deepEqual([one, two].filter((result) => result.conflict === true), [{ conflict: true }]);
  // One row, one receipt, and the finished attempt holds no lease any more.
  const row = await jobRow(fixture, job.id);
  assert.equal(row.state, "prepared");
  assert.equal(row.progress, 100);
  assert.equal(row.receiptVersion, 1);
  assert.equal(row.lease, null);
  assert.equal(row.leaseExpiresAt, null);
  // Replaying the finish on either connection conflicts afterwards.
  assert.deepEqual(await first.reportRender(job.id, claim.lease, 100), { conflict: true });
  assert.deepEqual(await second.reportRender(job.id, claim.lease, 100), { conflict: true });
});

/**
 * AC-10 across connections: the finish is requested one millisecond before the
 * deadline, waits for the job row another session holds, and the deadline
 * passes while it waits. The checks run against the time sampled after the
 * wait, so the finish conflicts rather than storing a receipt.
 */
databaseCase("AC-10 a finish waiting on the job row rechecks the deadline after the wait", async (t) => {
  const { fixture, clock, first, second } = await twoConnections(t);
  const { seed, job } = await queuedJob(first, { title: "Late finish" });
  const claim = await first.claimRender();
  await first.reportRender(job.id, claim.lease, 50);
  let waiting;
  let held;
  try {
    held = await lockJobRow(fixture, job.id);
    // Requested one millisecond before the deadline, then the deadline passes
    // while the report waits for the lock.
    clock.advance(LEASE_MS - 1);
    waiting = second.reportRender(job.id, claim.lease, 100);
    await sleep(50);
    clock.advance(1);
    await held.release();
  } catch (error) {
    if (held) await held.abort();
    if (waiting) await waiting.catch(() => {});
    throw error;
  }
  assert.deepEqual(await waiting, { conflict: true });
  // The rejected finish stored nothing: no receipt, last progress retained.
  const row = await jobRow(fixture, job.id);
  assert.equal(row.state, "running");
  assert.equal(row.progress, 50);
  assert.equal(row.receiptVersion, null);
  assert.equal(row.lease, claim.lease);
  // One millisecond past its deadline the attempt reads as interrupted.
  assert.equal(
    (await first.readRender(seed.subject.id, seed.revisionId)).job.state,
    "interrupted",
  );
  assert.equal(
    (await first.readRender(seed.subject.id, seed.revisionId)).job.progress,
    50,
  );
});

/**
 * A claim requested while the attempt's lease was still live, blocked on that
 * same row, must decide with the time it samples after the wait: the deadline
 * is reached during the wait, so the claim takes the mature expiry and issues
 * a fresh lease at progress zero.
 */
databaseCase("AC-8 a claim waiting on the job row takes the deadline reached during the wait", async (t) => {
  const { fixture, clock, first, second } = await twoConnections(t);
  const { job } = await queuedJob(first, { title: "Late claim" });
  const original = await first.claimRender();
  await first.reportRender(job.id, original.lease, 50);
  let waiting;
  let held;
  try {
    held = await lockJobRow(fixture, job.id);
    clock.advance(LEASE_MS - 1);
    waiting = second.claimRender();
    await sleep(50);
    // One more millisecond reaches the deadline exactly, with no renewal.
    clock.advance(1);
    await held.release();
  } catch (error) {
    if (held) await held.abort();
    if (waiting) await waiting.catch(() => {});
    throw error;
  }
  const reclaimed = await waiting;
  assert.ok(reclaimed, "the expired attempt must be claimed after the wait");
  assert.equal(reclaimed.id, job.id);
  assert.notEqual(reclaimed.lease, original.lease);
  const row = await jobRow(fixture, job.id);
  assert.equal(row.state, "running");
  assert.equal(row.progress, 0);
  assert.equal(row.lease, reclaimed.lease);
  // The deadline is 60 s after the claim that ran once the wait was over.
  assert.equal(await deadlineOffsetMs(fixture, job.id), LEASE_MS * 2);
  // The previous lease cannot advance the attempt the claim just started.
  assert.deepEqual(await first.reportRender(job.id, original.lease, 50), { conflict: true });
});

/**
 * A claim that had to wait for a newer row's lock decides again with the time
 * it samples after the wait. The older attempt's lease reaches its deadline
 * during that wait, so the older, now expired row is the oldest eligible job
 * and is claimed instead of the newer row whose lock the claim waited on.
 */
databaseCase("AC-2 a claim waiting on a newer row takes an older lease that expired during the wait", async (t) => {
  const { fixture, clock, first, second } = await twoConnections(t);
  const older = await queuedJob(first, { title: "Older attempt" });
  clock.advance(1000);
  const newer = await queuedJob(first, { title: "Newer attempt" });
  // The older job is claimed first and runs while the newer one stays queued.
  const original = await first.claimRender();
  assert.equal(original.id, older.job.id);
  assert.equal((await first.reportRender(older.job.id, original.lease, 50)).progress, 50);
  let waiting;
  let held;
  try {
    held = await lockJobRow(fixture, newer.job.id);
    // One millisecond short of the older deadline: the older row cannot be
    // claimed yet, so the claimant selects the newer queued row and waits
    // there for the lock this session holds.
    clock.advance(LEASE_MS - 1);
    waiting = second.claimRender();
    await sleep(50);
    // The older lease reaches its deadline while the claim waits for the lock.
    clock.advance(1);
    await held.release();
  } catch (error) {
    if (held) await held.abort();
    if (waiting) await waiting.catch(() => {});
    throw error;
  }
  const reclaimed = await waiting;
  assert.ok(reclaimed, "the expired attempt must be claimed");
  assert.equal(reclaimed.id, older.job.id, "the oldest eligible row is claimed after the wait");
  assert.notEqual(reclaimed.lease, original.lease);
  // The older row holds the new attempt starting at zero.
  const claimedRow = await jobRow(fixture, older.job.id);
  assert.equal(claimedRow.state, "running");
  assert.equal(claimedRow.progress, 0);
  assert.equal(claimedRow.lease, reclaimed.lease);
  // The newer admission was not claimed, so its row is untouched and queued.
  const queuedRow = await jobRow(fixture, newer.job.id);
  assert.equal(queuedRow.state, "queued");
  assert.equal(queuedRow.progress, 0);
  assert.equal(queuedRow.lease, null);
  // The attempt's previous lease cannot advance the attempt just started.
  assert.deepEqual(await first.reportRender(older.job.id, original.lease, 50), { conflict: true });
});

/**
 * A claim selects its candidates one claim at a time: while this transaction's
 * claim-selection lock is held by another session, a second claim neither
 * reads nor locks a candidate row. Because claims are serialized this way, two
 * claims can never hold each other's candidate rows — a claim that keeps a row
 * locked while it waits for another can never meet a claim waiting for the row
 * it holds — so the opposite lock acquisition orders that PostgreSQL would
 * abort as a deadlock cannot arise.
 */
databaseCase("B7 a claim waits for the serialized claim selection before locking candidates", async (t) => {
  const { fixture, first, second } = await twoConnections(t);
  const { job } = await queuedJob(first, { title: "Serialized selection" });
  let settled = false;
  let waiting;
  try {
    await fixture.query("BEGIN");
    await fixture.query("SELECT pg_advisory_xact_lock($1::bigint)", [
      RENDER_CLAIM_SELECTION_KEY,
    ]);
    waiting = second.claimRender().then((claim) => {
      settled = true;
      return claim;
    });
    await sleep(100);
    assert.equal(
      settled,
      false,
      "a claim must not select candidates while another claim selects",
    );
    await fixture.query("COMMIT");
  } catch (error) {
    await fixture.query("ROLLBACK").catch(() => {});
    if (waiting) await waiting.catch(() => {});
    throw error;
  }
  const claim = await waiting;
  assert.ok(claim, "the claim selects once the claim-selection lock is free");
  assert.equal(claim.id, job.id);
  assert.equal(claim.version, 1);
  const row = await jobRow(fixture, job.id);
  assert.equal(row.state, "running");
  assert.equal(row.progress, 0);
  assert.equal(row.lease, claim.lease);
});

/**
 * The saved selection and the job matching it are read under the topic lock
 * every slot write takes, so a lookup interleaved with a media change and the
 * completion of the earlier job never answers with a prepared job for a
 * selection the revision no longer holds: at every instant one of the two,
 * never the prepared job of the superseded selection, was the current state.
 */
databaseCase("AC-14 a lookup interleaved with a media change and an old job completion reads one state", async (t) => {
  const { fixture, first, second } = await twoConnections(t);
  const { seed, job } = await queuedJob(first, { title: "Interleaved lookup" });
  const claim = await first.claimRender();
  assert.equal(claim.id, job.id);
  assert.equal((await first.reportRender(job.id, claim.lease, 50)).progress, 50);
  let lookup;
  let held;
  try {
    // This session does what a slot write does: it takes the topic lock, then
    // replaces one saved slot and completes the job of the previous selection.
    // The job table is held too, so a lookup that reads the selection first
    // reaches its job read only after both changes are committed.
    await fixture.query("BEGIN");
    await fixture.query('SELECT "id" FROM topics WHERE "id" = $1::uuid FOR UPDATE', [seed.subject.id]);
    await fixture.query("LOCK TABLE render_jobs IN ACCESS EXCLUSIVE MODE");
    await fixture.query(
      'UPDATE media_slots SET "assetId" = $1::uuid WHERE "topicId" = $2::uuid AND "revisionId" = $3::uuid AND "slot" = $4',
      [seed.other.id, seed.subject.id, seed.revisionId, "Change"],
    );
    await fixture.query(
      `UPDATE render_jobs SET "state" = 'prepared', "progress" = 100, "receiptVersion" = 1,
        "lease" = NULL, "leaseExpiresAt" = NULL WHERE "id" = $1::uuid`,
      [job.id],
    );
    held = {
      release: () => fixture.query("COMMIT"),
      abort: () => fixture.query("ROLLBACK").catch(() => {}),
    };
    lookup = second.readRender(seed.subject.id, seed.revisionId);
    await sleep(100);
    await held.release();
  } catch (error) {
    if (held) await held.abort();
    if (lookup) await lookup.catch(() => {});
    throw error;
  }
  // The completed job is the job of the superseded selection, so the lookup of
  // the revision's current selection finds no job at all.
  assert.deepEqual(await lookup, { job: null });
  // Both later lookups agree with it: the new selection has no job, and the
  // old job still stands prepared for the input it froze.
  assert.deepEqual(await first.readRender(seed.subject.id, seed.revisionId), { job: null });
  const row = await jobRow(fixture, job.id);
  assert.equal(row.state, "prepared");
  assert.equal(row.progress, 100);
  assert.equal(row.receiptVersion, 1);
});

/**
 * A claim requested while the lease was live and serialized before the deadline
 * passes must leave the running attempt alone: nothing is stored or renewed.
 */
databaseCase("AC-8 a claim serialized before the deadline leaves the running attempt alone", async (t) => {
  const { fixture, clock, first, second } = await twoConnections(t);
  const { job } = await queuedJob(first, { title: "Live claim" });
  const original = await first.claimRender();
  await first.reportRender(job.id, original.lease, 50);
  let waiting;
  let held;
  try {
    held = await lockJobRow(fixture, job.id);
    clock.advance(LEASE_MS - 1);
    waiting = second.claimRender();
    await sleep(50);
    // Still one millisecond short of the deadline when the lock is released.
    await held.release();
  } catch (error) {
    if (held) await held.abort();
    if (waiting) await waiting.catch(() => {});
    throw error;
  }
  assert.equal(await waiting, null);
  // The one attempt keeps its lease, its deadline and its progress.
  const row = await jobRow(fixture, job.id);
  assert.equal(row.state, "running");
  assert.equal(row.progress, 50);
  assert.equal(row.lease, original.lease);
  assert.equal(await deadlineOffsetMs(fixture, job.id), LEASE_MS);
});
