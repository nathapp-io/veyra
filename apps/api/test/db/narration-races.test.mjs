/**
 * Narration claim and finish races across independent PostgreSQL connections,
 * against the disposable database named by VEYRA_TEST_DATABASE_URL. Every case
 * opens two applications over one fresh schema, so the two stores hold separate
 * pools and none of the serialization asserted below happens in one process
 * state. The fixture's own session stands in for a third connection.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { NestFactory } from "@nestjs/core";
import { TRANSACTION_MANAGER } from "@nathapp/nestjs-data";
import { TopicStorageModule } from "../../dist/modules/topics/topic-storage.module.js";
import { TOPIC_STORE } from "../../dist/modules/topics/topic-store.js";
import {
  EXAMPLE_LINES,
  NARRATION_LEASE_MS,
  TINY_AUDIO,
  allUnselected,
  narrationSeed,
  queueRequest,
  readyTake,
} from "../narration-store-cases.mjs";
import { MAX_AUDIO_BYTES, paddedFlac, tinyFlac, tinyFlacBase64 } from "../narration-flac.mjs";
import { createClock } from "../render-store-cases.mjs";
import { conflict } from "../revision-cases.mjs";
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

/** A fresh schema, one controllable clock and two independent connections. */
async function twoConnections(t) {
  const fixture = await createTopicFixture({ schema: `narration race ${randomUUID().slice(0, 8)}` });
  t.after(() => fixture.close());
  const clock = createClock();
  const first = await openConnection(t, fixture, clock);
  const second = await openConnection(t, fixture, clock);
  return { fixture, clock, first: first.store, second: second.store };
}

/** One connection whose transaction manager a case can join and roll back. */
async function context(t) {
  const fixture = await createTopicFixture({ schema: `narration tx ${randomUUID().slice(0, 8)}` });
  t.after(() => fixture.close());
  const clock = createClock();
  const app = await NestFactory.createApplicationContext(
    TopicStorageModule.register({ databaseUrl: fixture.url }, { now: clock.now }),
    { logger: false, abortOnError: false },
  );
  t.after(() => app.close());
  return { fixture, clock, store: app.get(TOPIC_STORE), tx: app.get(TRANSACTION_MANAGER) };
}

/** The stored rows of the named takes, keyed by id, without the recording. */
async function takeRows(fixture, ids) {
  const { rows } = await fixture.query(
    `SELECT "id", "beat", "line", "voice", "seed", "state", "lease", "leaseExpiresAt",
            octet_length(audio) AS bytes
       FROM narration_takes WHERE "id" = ANY($1::uuid[])`,
    [ids],
  );
  return new Map(rows.map((row) => [row.id, row]));
}

/**
 * How long after it was queued a take's stored lease deadline falls. This is
 * the interval between two timestamptz columns, so it holds whatever the
 * session time zone of the database is, and it still pins the exact lease the
 * serialized transition wrote.
 */
async function leaseOffsetMs(fixture, takeId) {
  const { rows } = await fixture.query(
    `SELECT extract(epoch from ("leaseExpiresAt" - "queuedAt")) * 1000 AS offset
       FROM narration_takes WHERE "id" = $1::uuid`,
    [takeId],
  );
  assert.equal(rows.length, 1, "the reported take row must exist");
  return Number(rows[0].offset);
}

/** Holds one take row locked on the fixture session until `release` commits. */
async function lockTakeRow(fixture, takeId) {
  await fixture.query("BEGIN");
  await fixture.query('SELECT "id" FROM narration_takes WHERE "id" = $1::uuid FOR UPDATE', [takeId]);
  return {
    release: () => fixture.query("COMMIT"),
    abort: () => fixture.query("ROLLBACK").catch(() => {}),
  };
}

/** One queued take of a freshly seeded topic, with its request. */
async function queuedTake(store, clock, { title, beat = "Hook" }) {
  const seed = await narrationSeed(store, { title });
  const request = queueRequest(seed, beat);
  const view = await store.queueTake(seed.subject.id, seed.revisionId, request);
  assert.deepEqual(view.takes.map((take) => take.id), [request.id]);
  return { seed, request };
}

/**
 * AC-3 with independent connections: the advisory selection lock and the row
 * lock, not a shared event loop, decide which of the two callers receives the
 * one lease of a queued take.
 */
databaseCase("AC-3 two connections claiming one queued take grant one lease", async (t) => {
  const { fixture, clock, first, second } = await twoConnections(t);
  const { seed, request } = await queuedTake(first, clock, { title: "Claimed once" });
  const [one, two] = await Promise.all([first.claimTake(), second.claimTake()]);
  const granted = [one, two].filter((claim) => claim !== null);
  assert.equal(granted.length, 1, "one connection must receive the only lease");
  assert.deepEqual(Object.keys(granted[0]).sort(), ["id", "lease", "line", "seed", "version", "voice"]);
  assert.deepEqual(granted[0], {
    version: 1,
    id: request.id,
    lease: granted[0].lease,
    line: EXAMPLE_LINES.Hook,
    voice: request.voice,
    seed: request.seed,
  });
  // The one stored attempt is the claimed one, holding a twenty minute lease.
  const row = (await takeRows(fixture, [request.id])).get(request.id);
  assert.equal(row.state, "running");
  assert.equal(row.lease, granted[0].lease);
  assert.equal(row.bytes, null);
  assert.equal(await leaseOffsetMs(fixture, request.id), NARRATION_LEASE_MS);
  // Both connections see the same single running attempt, and neither has
  // anything left to claim.
  for (const store of [first, second]) {
    const view = await store.readNarration(seed.subject.id, seed.revisionId);
    assert.deepEqual(view.takes, [
      {
        id: request.id,
        revisionId: seed.revisionId,
        beat: "Hook",
        voice: request.voice,
        seed: request.seed,
        state: "running",
      },
    ]);
    assert.deepEqual(view.selected, allUnselected());
    assert.equal(await store.claimTake(), null);
  }
});

/**
 * A claim that waited for the take row issues its lease from the time it
 * sampled after the wait, so a worker never receives an attempt whose twenty
 * minutes already ran out while the claim was blocked.
 */
databaseCase("a claim issues its 20 minute lease from the time sampled after the row wait", async (t) => {
  const { fixture, clock, first, second } = await twoConnections(t);
  clock.set(Date.UTC(2024, 6, 1, 8));
  const { request } = await queuedTake(first, clock, { title: "Late claim" });
  let waiting;
  let held;
  try {
    held = await lockTakeRow(fixture, request.id);
    // Five minutes pass while the claim waits for the row this session holds.
    clock.advance(5 * 60_000);
    waiting = second.claimTake();
    await sleep(50);
    await held.release();
  } catch (error) {
    if (held) await held.abort();
    if (waiting) await waiting.catch(() => {});
    throw error;
  }
  const claim = await waiting;
  assert.ok(claim, "the queued take must be claimed once the row is free");
  assert.equal(claim.id, request.id);
  const row = (await takeRows(fixture, [request.id])).get(request.id);
  assert.equal(row.state, "running");
  assert.equal(row.lease, claim.lease);
  // Twenty minutes from the time after the wait, five minutes after admission.
  assert.equal(await leaseOffsetMs(fixture, request.id), 5 * 60_000 + NARRATION_LEASE_MS);
});

/**
 * AC-7 across pools: a lease minted for one take never finishes another, and
 * the refused finishes leave both stored attempts exactly as they were.
 */
databaseCase("AC-7 a lease minted for one take never finishes another", async (t) => {
  const { fixture, clock, first, second } = await twoConnections(t);
  const seed = await narrationSeed(first, { title: "Foreign lease across pools" });
  const hook = queueRequest(seed, "Hook");
  await first.queueTake(seed.subject.id, seed.revisionId, hook);
  clock.advance(1000);
  const setup = queueRequest(seed, "Setup");
  await first.queueTake(seed.subject.id, seed.revisionId, setup);
  const hookClaim = await first.claimTake();
  const setupClaim = await first.claimTake();
  assert.equal(hookClaim.id, hook.id);
  assert.equal(setupClaim.id, setup.id);

  assert.deepEqual(
    await second.finishTake(hook.id, { lease: setupClaim.lease, audio: tinyFlacBase64() }),
    conflict,
  );
  assert.deepEqual(
    await second.finishTake(setup.id, { lease: hookClaim.lease, audio: null }),
    conflict,
  );
  const rows = await takeRows(fixture, [hook.id, setup.id]);
  for (const [id, lease] of [[hook.id, hookClaim.lease], [setup.id, setupClaim.lease]]) {
    assert.equal(rows.get(id).state, "running");
    assert.equal(rows.get(id).lease, lease);
    assert.equal(rows.get(id).leaseExpiresAt === null, false);
    assert.equal(rows.get(id).bytes, null);
  }
  assert.equal(await second.readTakeAudio(seed.subject.id, seed.revisionId, hook.id), null);
  // Each owning lease still finishes its own take, from the other pool.
  assert.equal(
    (await second.finishTake(hook.id, { lease: hookClaim.lease, audio: tinyFlacBase64() })).state,
    "ready",
  );
  assert.equal(
    (await second.finishTake(setup.id, { lease: setupClaim.lease, audio: null })).state,
    "failed",
  );
});

/**
 * AC-8 across connections: the finish is requested one millisecond before the
 * deadline, waits for the take row another session holds, and the deadline
 * passes while it waits. The lease check runs against the time sampled after
 * the wait, so the finish conflicts and stores nothing.
 */
databaseCase("AC-8 a finish waiting on the take row rechecks the deadline after the wait", async (t) => {
  const { fixture, clock, first, second } = await twoConnections(t);
  const { seed, request } = await queuedTake(first, clock, { title: "Late finish" });
  const claim = await first.claimTake();
  let waiting;
  let held;
  try {
    held = await lockTakeRow(fixture, request.id);
    clock.advance(NARRATION_LEASE_MS - 1);
    waiting = second.finishTake(request.id, { lease: claim.lease, audio: tinyFlacBase64() });
    await sleep(50);
    clock.advance(1);
    await held.release();
  } catch (error) {
    if (held) await held.abort();
    if (waiting) await waiting.catch(() => {});
    throw error;
  }
  assert.deepEqual(await waiting, conflict);
  // The rejected finish stored nothing: the attempt keeps its lease and holds
  // no bytes, and its deadline has now passed.
  const row = (await takeRows(fixture, [request.id])).get(request.id);
  assert.equal(row.state, "running");
  assert.equal(row.lease, claim.lease);
  assert.equal(row.bytes, null);
  assert.equal(await first.readTakeAudio(seed.subject.id, seed.revisionId, request.id), null);
  assert.equal((await first.readNarration(seed.subject.id, seed.revisionId)).takes[0].state, "interrupted");
  // The attempt is interrupted, so it is not claimable again either.
  assert.equal(await first.claimTake(), null);
});

/**
 * AC-9 across connections: two finishes of one lease serialize on the take
 * row, so exactly one stores the terminal outcome and the other conflicts.
 */
databaseCase("AC-9 two connections finishing one lease store one terminal outcome", async (t) => {
  const { fixture, clock, first, second } = await twoConnections(t);
  const { request } = await queuedTake(first, clock, { title: "Finished once" });
  const claim = await first.claimTake();
  const recording = tinyFlacBase64();
  const [one, two] = await Promise.all([
    first.finishTake(request.id, { lease: claim.lease, audio: recording }),
    second.finishTake(request.id, { lease: claim.lease, audio: null }),
  ]);
  const finished = [one, two].filter((result) => result.conflict !== true);
  assert.equal(finished.length, 1, "one connection must store the terminal outcome");
  assert.deepEqual([one, two].filter((result) => result.conflict === true), [conflict]);
  const terminal = finished[0].state;
  assert.ok(terminal === "ready" || terminal === "failed", `unexpected terminal state ${terminal}`);
  // One row holds that outcome, no lease, and bytes only for a ready take.
  const row = (await takeRows(fixture, [request.id])).get(request.id);
  assert.equal(row.state, terminal);
  assert.equal(row.lease, null);
  assert.equal(row.leaseExpiresAt, null);
  assert.equal(row.bytes, terminal === "ready" ? tinyFlac().length : null);
  // Neither connection can finish the take again.
  assert.deepEqual(await first.finishTake(request.id, { lease: claim.lease, audio: recording }), conflict);
  assert.deepEqual(await second.finishTake(request.id, { lease: claim.lease, audio: null }), conflict);
});

/**
 * AC-10 with stored rows asserted: a failure report leaves the take failed
 * with no bytes and no lease, and the beat's previous choice and the supplied
 * Audio slot are untouched.
 */
databaseCase("AC-10 a failed finish stores no bytes and keeps the previous choice", async (t) => {
  const { fixture, clock, first, second } = await twoConnections(t);
  const seed = await narrationSeed(first, { title: "Failed keeps choice" });
  const chosen = await readyTake(first, seed, "Hook");
  await first.selectTake(seed.subject.id, seed.revisionId, {
    beat: "Hook",
    takeId: chosen.id,
    expected: null,
  });
  clock.advance(1000);
  const retry = queueRequest(seed, "Hook", { seed: 43 });
  await first.queueTake(seed.subject.id, seed.revisionId, retry);
  const claim = await first.claimTake();
  assert.equal(claim.id, retry.id);
  const failed = await second.finishTake(retry.id, { lease: claim.lease, audio: null });
  assert.equal(failed.state, "failed");
  const row = (await takeRows(fixture, [retry.id])).get(retry.id);
  assert.deepEqual(
    { state: row.state, lease: row.lease, leaseExpiresAt: row.leaseExpiresAt, bytes: row.bytes },
    { state: "failed", lease: null, leaseExpiresAt: null, bytes: null },
  );
  // The stored choice of the beat still names the ready take, whose recording
  // is unchanged, and the supplied Audio slot is still empty.
  const selections = await fixture.query(
    'SELECT "takeId" FROM narration_selections WHERE "revisionId" = $1::uuid AND "beat" = $2',
    [seed.revisionId, "Hook"],
  );
  assert.deepEqual(selections.rows, [{ takeId: chosen.id }]);
  assert.deepEqual(
    await first.readTakeAudio(seed.subject.id, seed.revisionId, chosen.id),
    Buffer.from(TINY_AUDIO, "base64"),
  );
  assert.equal(await second.readTakeAudio(seed.subject.id, seed.revisionId, retry.id), null);
  assert.equal((await first.readMedia(seed.subject.id, seed.revisionId)).slots.Audio, null);
});

/**
 * AC-11 with stored rows asserted: the recording is written with the ready
 * state in one statement, and the finished attempt holds no lease.
 */
databaseCase("AC-11 a ready finish stores the exact recording and clears the lease", async (t) => {
  const { fixture, clock, first, second } = await twoConnections(t);
  const { seed, request } = await queuedTake(first, clock, { title: "Stored recording" });
  const claim = await first.claimTake();
  const flac = tinyFlac();
  const finished = await second.finishTake(request.id, {
    lease: claim.lease,
    audio: flac.toString("base64"),
  });
  assert.deepEqual(finished, {
    id: request.id,
    revisionId: finished.revisionId,
    beat: "Hook",
    voice: request.voice,
    seed: request.seed,
    state: "ready",
  });
  const row = (await takeRows(fixture, [request.id])).get(request.id);
  assert.deepEqual(
    { state: row.state, lease: row.lease, leaseExpiresAt: row.leaseExpiresAt, bytes: row.bytes },
    { state: "ready", lease: null, leaseExpiresAt: null, bytes: flac.length },
  );
  // The stored bytes are the recording the finish carried, byte for byte.
  const stored = await fixture.query(
    `SELECT encode(audio, 'hex') AS hex FROM narration_takes WHERE "id" = $1::uuid`,
    [request.id],
  );
  assert.equal(stored.rows[0].hex, flac.toString("hex"));
  // Both connections read the recording back, and the finished attempt can no
  // longer be finished again.
  for (const store of [first, second]) {
    const bytes = await store.readTakeAudio(seed.subject.id, seed.revisionId, request.id);
    assert.equal(bytes?.equals(flac), true, "both connections must read the recording");
  }
  assert.deepEqual(await second.finishTake(request.id, { lease: claim.lease, audio: null }), conflict);
});

/**
 * AC-11 at the limit: a 4 MiB FLAC is accepted and plays back unchanged, while
 * one byte more decoded audio is refused and stores nothing.
 */
databaseCase("AC-11 a ready finish accepts a 4 MiB FLAC and refuses one byte more", async (t) => {
  const { fixture, clock, first, second } = await twoConnections(t);
  const boundary = paddedFlac(MAX_AUDIO_BYTES);
  assert.equal(boundary.length, MAX_AUDIO_BYTES);
  const { seed, request } = await queuedTake(first, clock, { title: "Boundary recording", beat: "Takeaway" });
  const claim = await first.claimTake();

  // One byte over the decoded limit is refused and leaves the attempt running.
  assert.deepEqual(
    await second.finishTake(request.id, {
      lease: claim.lease,
      audio: paddedFlac(MAX_AUDIO_BYTES + 1).toString("base64"),
    }),
    { invalid: true },
  );
  let row = (await takeRows(fixture, [request.id])).get(request.id);
  assert.equal(row.state, "running");
  assert.equal(row.lease, claim.lease);
  assert.equal(row.bytes, null);

  // Exactly 4 MiB is stored and reads back byte for byte.
  const finished = await second.finishTake(request.id, {
    lease: claim.lease,
    audio: boundary.toString("base64"),
  });
  assert.equal(finished.state, "ready");
  row = (await takeRows(fixture, [request.id])).get(request.id);
  assert.equal(row.state, "ready");
  assert.equal(row.bytes, MAX_AUDIO_BYTES);
  const stored = await first.readTakeAudio(seed.subject.id, seed.revisionId, request.id);
  assert.equal(stored?.length, MAX_AUDIO_BYTES);
  assert.equal(stored.equals(boundary), true, "the stored boundary recording must be exact");
});

/**
 * AC-12: the finish joins the active transaction, so an outer rollback leaves
 * the claim running under its lease and stores no bytes; the same live lease
 * can still finish it afterwards.
 */
databaseCase("AC-12 rolling back an outer finish transaction leaves the claim running", async (t) => {
  const { fixture, store, tx } = await context(t);
  const seed = await narrationSeed(store, { title: "Rollback finish" });
  const request = queueRequest(seed, "Hook");
  await store.queueTake(seed.subject.id, seed.revisionId, request);
  const claim = await store.claimTake();
  const recording = tinyFlacBase64();
  const marker = new Error("rollback finish");
  await assert.rejects(
    tx.run(async () => {
      const finished = await store.finishTake(request.id, { lease: claim.lease, audio: recording });
      assert.equal(finished.state, "ready");
      // The same transaction sees the ready take and its recording.
      assert.equal(
        (await store.readNarration(seed.subject.id, seed.revisionId)).takes[0].state,
        "ready",
      );
      const read = await store.readTakeAudio(seed.subject.id, seed.revisionId, request.id);
      assert.equal(read?.equals(tinyFlac()), true);
      throw marker;
    }),
    (error) => error === marker,
  );
  // The rolled back finish stored nothing at all.
  const row = (await takeRows(fixture, [request.id])).get(request.id);
  assert.equal(row.state, "running");
  assert.equal(row.lease, claim.lease);
  assert.equal(row.leaseExpiresAt === null, false);
  assert.equal(row.bytes, null);
  assert.equal(await store.readTakeAudio(seed.subject.id, seed.revisionId, request.id), null);
  assert.equal((await store.readNarration(seed.subject.id, seed.revisionId)).takes[0].state, "running");
  // The lease is still live, so the same attempt finishes once committed.
  const finished = await store.finishTake(request.id, { lease: claim.lease, audio: recording });
  assert.equal(finished.state, "ready");
  assert.equal((await takeRows(fixture, [request.id])).get(request.id).bytes, tinyFlac().length);
  assert.equal(
    (await store.readTakeAudio(seed.subject.id, seed.revisionId, request.id))?.equals(tinyFlac()),
    true,
  );
});

/**
 * AC-13: the recording is stored with the take, so a store that reopens the
 * schema after the first connection was closed still returns the original
 * bytes.
 */
databaseCase("AC-13 readTakeAudio returns the original bytes after reopening PostgreSQL", async (t) => {
  const fixture = await createTopicFixture({ schema: `narration reopen ${randomUUID().slice(0, 8)}` });
  t.after(() => fixture.close());
  const clock = createClock();
  const original = await openConnection(t, fixture, clock);
  const seed = await narrationSeed(original.store, { title: "Reconnect audio" });
  const request = queueRequest(seed, "Takeaway");
  await original.store.queueTake(seed.subject.id, seed.revisionId, request);
  const claim = await original.store.claimTake();
  const flac = tinyFlac();
  const finished = await original.store.finishTake(request.id, {
    lease: claim.lease,
    audio: flac.toString("base64"),
  });
  assert.equal(finished.state, "ready");
  assert.equal(
    (await original.store.readTakeAudio(seed.subject.id, seed.revisionId, request.id))?.equals(flac),
    true,
  );

  // The store that wrote the recording is closed; a newly opened store over
  // the same schema still reads the original bytes.
  await original.close();
  const reopened = await openConnection(t, fixture, clock);
  const stored = await reopened.store.readTakeAudio(seed.subject.id, seed.revisionId, request.id);
  assert.ok(stored, "the ready take must still be readable after reopening");
  assert.equal(stored.equals(flac), true, "the bytes must survive the reconnect");
  // The reopened store sees the same ready take in the revision's view, and a
  // second independent pool reads the same bytes.
  assert.deepEqual(
    (await reopened.store.readNarration(seed.subject.id, seed.revisionId)).takes,
    [finished],
  );
  const second = await openConnection(t, fixture, clock);
  assert.equal(
    (await second.store.readTakeAudio(seed.subject.id, seed.revisionId, request.id))?.equals(flac),
    true,
  );
});
