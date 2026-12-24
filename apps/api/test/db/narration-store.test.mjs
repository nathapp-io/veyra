/**
 * Narration auditions and choices in PostgreSQL, against the disposable
 * database named by VEYRA_TEST_DATABASE_URL. The shared cases are the same
 * ones the memory suite runs; the cases below add reopening the store, stored
 * rows that only PostgreSQL can assert and races across independent
 * connections.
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
  TINY_AUDIO,
  allUnselected,
  narrationSeed,
  queueRequest,
  readyTake,
  saveNewVideoHead,
  sharedNarrationCases,
} from "../narration-store-cases.mjs";
import { createClock } from "../render-store-cases.mjs";
import { conflict } from "../revision-cases.mjs";
import { createTopicFixture, databaseSkipReason } from "./fixtures.mjs";

const databaseCase = (name, fn) => test(name, { skip: databaseSkipReason() }, fn);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** One application over a fixture schema: its own pool and the shared clock. */
async function connection(t, fixture, clock) {
  const app = await NestFactory.createApplicationContext(
    TopicStorageModule.register({ databaseUrl: fixture.url }, { now: clock.now }),
    { logger: false, abortOnError: false },
  );
  t.after(() => app.close());
  return app.get(TOPIC_STORE);
}

async function context(t, fixture, clock = createClock()) {
  fixture ??= await createTopicFixture({ schema: `narration "quoted" ${randomUUID().slice(0, 8)}` });
  if (!fixture.registered) {
    fixture.registered = true;
    t.after(() => fixture.close());
  }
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
  return { fixture, app, close, clock, store: app.get(TOPIC_STORE), tx: app.get(TRANSACTION_MANAGER) };
}

/** A fresh schema, one clock and two independent connections. */
async function twoConnections(t) {
  const fixture = await createTopicFixture({ schema: `narration race ${randomUUID().slice(0, 8)}` });
  t.after(() => fixture.close());
  const clock = createClock();
  return {
    fixture,
    clock,
    first: await connection(t, fixture, clock),
    second: await connection(t, fixture, clock),
  };
}

/** The stored rows of one topic's takes, keyed by id, without the recording. */
async function takeRows(fixture, topicId) {
  const { rows } = await fixture.query(
    `SELECT id, beat, line, voice, seed, state, lease, "leaseExpiresAt",
            octet_length(audio) AS bytes
       FROM narration_takes WHERE "topicId" = $1::uuid`,
    [topicId],
  );
  return new Map(rows.map((row) => [row.id, row]));
}

for (const [acceptance, name, scenario] of sharedNarrationCases) {
  databaseCase(`${acceptance} ${name} in PostgreSQL`, async (t) => {
    const { store, clock } = await context(t);
    await scenario(store, clock);
  });
}

/**
 * AC-8 over a real reconnect: the seeded revision is superseded before the
 * store closes, and the reopened store still reads its ordered visible set,
 * with the frozen line kept in the stored row.
 */
databaseCase("AC-8 readNarration orders a historical revision's takes after reopening PostgreSQL", async (t) => {
  const { fixture, store, clock, close } = await context(t);
  const seed = await narrationSeed(store, { title: "Reconnect narration" });
  clock.set(Date.UTC(2024, 3, 1, 12));
  const own = await readyTake(store, seed, "Takeaway");
  clock.advance(1000);
  const hook = queueRequest(seed, "Hook");
  const queued = await store.queueTake(seed.subject.id, seed.revisionId, hook);
  assert.deepEqual(queued.takes.map((take) => take.id).sort(), [own.id, hook.id].sort());
  clock.advance(1000);
  // Two takes admitted in one instant order by their ids.
  const twins = [queueRequest(seed, "Setup"), queueRequest(seed, "Change")]
    .sort((left, right) => (left.id < right.id ? -1 : 1));
  for (const twin of twins) await store.queueTake(seed.subject.id, seed.revisionId, twin);
  // A newer Video head makes the seeded revision historical.
  const head = await saveNewVideoHead(store, seed);
  assert.notEqual(head, seed.revisionId);
  const before = await store.readNarration(seed.subject.id, seed.revisionId);

  await close();
  const reopened = (await context(t, fixture, clock)).store;
  const after = await reopened.readNarration(seed.subject.id, seed.revisionId);
  assert.deepEqual(after, before);
  assert.deepEqual(
    after.takes.map((take) => take.id),
    [own.id, hook.id, ...twins.map((twin) => twin.id)],
  );
  assert.deepEqual(after.takes.map((take) => take.state), ["ready", "queued", "queued", "queued"]);
  assert.deepEqual(after.selected, allUnselected());

  // The rows keep the frozen input, and only the ready take carries bytes.
  const rows = await takeRows(fixture, seed.subject.id);
  assert.equal(rows.size, 4);
  assert.deepEqual(rows.get(own.id), {
    id: own.id,
    beat: "Takeaway",
    line: EXAMPLE_LINES.Takeaway,
    voice: "River",
    seed: 42,
    state: "ready",
    lease: null,
    leaseExpiresAt: null,
    bytes: Buffer.from(TINY_AUDIO, "base64").length,
  });
  for (const request of [hook, ...twins]) {
    assert.deepEqual(rows.get(request.id), {
      id: request.id,
      beat: request.beat,
      line: request.line,
      voice: request.voice,
      seed: request.seed,
      state: "queued",
      lease: null,
      leaseExpiresAt: null,
      bytes: null,
    });
  }
});

/**
 * AC-6 across connections: one identical request from two pools serializes on
 * the topic row, so the second sees the first's take and answers with it.
 */
databaseCase("AC-6 two connections queueing one identical request persist one take", async (t) => {
  const { fixture, first, second } = await twoConnections(t);
  const seed = await narrationSeed(first, { title: "Queue once" });
  const request = queueRequest(seed, "Hook");
  const [one, two] = await Promise.all([
    first.queueTake(seed.subject.id, seed.revisionId, { ...request }),
    second.queueTake(seed.subject.id, seed.revisionId, { ...request }),
  ]);
  const expected = {
    takes: [
      {
        id: request.id,
        revisionId: seed.revisionId,
        beat: request.beat,
        voice: request.voice,
        seed: request.seed,
        state: "queued",
      },
    ],
    selected: allUnselected(),
  };
  assert.deepEqual(one, expected);
  assert.deepEqual(two, expected);
  const rows = await takeRows(fixture, seed.subject.id);
  assert.deepEqual([...rows.keys()], [request.id]);
});

/**
 * AC-7 with a take row already in flight: the store cannot see the
 * uncommitted row, so the insert itself is what refuses the reused id, both
 * for another input of the same revision and for another topic's board.
 */
databaseCase("AC-7 a take id in flight refuses a reused id from another request or topic", async (t) => {
  const { fixture, store } = await context(t);
  const seed = await narrationSeed(store, { title: "In flight" });
  const other = await narrationSeed(store, { title: "In flight elsewhere" });

  for (const [name, topicId, revisionId, voice, request] of [
    ["another input of the same revision", seed.subject.id, seed.revisionId, "Cedar", () => queueRequest(seed, "Hook")],
    ["another topic's board", other.subject.id, other.revisionId, "River", () => queueRequest(other, "Hook")],
  ]) {
    const inFlight = randomUUID();
    let waiting;
    try {
      await fixture.query("BEGIN");
      await fixture.query(
        `INSERT INTO narration_takes ("id", "topicId", "revisionId", beat, line, voice, seed)
         VALUES ($1::uuid, $2::uuid, $3::uuid, 'Hook', $4, $5, 42)`,
        [inFlight, topicId, revisionId, EXAMPLE_LINES.Hook, voice],
      );
      waiting = store.queueTake(seed.subject.id, seed.revisionId, { ...request(), id: inFlight });
      await sleep(50);
      await fixture.query("COMMIT");
    } catch (error) {
      await fixture.query("ROLLBACK").catch(() => {});
      if (waiting) await waiting.catch(() => {});
      throw error;
    }
    assert.deepEqual(await waiting, conflict, `${name} must conflict`);
    // Only the in-flight row was stored; the refused request stored nothing.
    const stored = await fixture.query("SELECT id FROM narration_takes WHERE id = $1::uuid", [inFlight]);
    assert.equal(stored.rows.length, 1);
  }
});

/**
 * AC-7 across connections: two topics queueing one id at once cannot both
 * store it. Each holds its own topic lock, so the take row's unique key is
 * what keeps one.
 */
databaseCase("AC-7 two connections queueing one take id for two topics conflict", async (t) => {
  const { fixture, first, second } = await twoConnections(t);
  const left = await narrationSeed(first, { title: "Left race" });
  const right = await narrationSeed(first, { title: "Right race" });
  const shared = { id: randomUUID(), beat: "Hook", line: EXAMPLE_LINES.Hook, voice: "River", seed: 9 };
  const results = await Promise.all([
    first.queueTake(left.subject.id, left.revisionId, { ...shared }),
    second.queueTake(right.subject.id, right.revisionId, { ...shared }),
  ]);
  const winners = results.filter((result) => result.conflict !== true);
  assert.equal(winners.length, 1, "one topic must admit the shared take id");
  assert.deepEqual(results.filter((result) => result.conflict === true), [conflict]);
  const admitted = results[0] === winners[0] ? left : right;
  const refused = admitted === left ? right : left;
  assert.deepEqual(winners[0].takes.map((take) => take.id), [shared.id]);
  assert.deepEqual((await first.readNarration(admitted.subject.id, admitted.revisionId)).takes.map((take) => take.id), [shared.id]);
  assert.deepEqual((await second.readNarration(refused.subject.id, refused.revisionId)).takes, []);
  const { rows } = await fixture.query("SELECT id FROM narration_takes WHERE id = $1::uuid", [shared.id]);
  assert.equal(rows.length, 1);
  // The refused topic can still queue its own take under a fresh id.
  const fresh = queueRequest(refused, "Hook");
  assert.equal(
    (await second.queueTake(refused.subject.id, refused.revisionId, fresh)).takes[0].id,
    fresh.id,
  );
});

/**
 * AC-14 across connections: the expected choice is compared under the topic
 * lock, so two pools choosing different ready takes of one unselected beat
 * produce exactly one switch.
 */
databaseCase("AC-14 two connections selecting different takes of one beat yield one winner", async (t) => {
  const { fixture, first, second } = await twoConnections(t);
  const seed = await narrationSeed(first, { title: "Selection race" });
  const one = await readyTake(first, seed, "Hook");
  const two = await readyTake(first, seed, "Hook", { seed: 43 });
  const head = await saveNewVideoHead(first, seed);
  const results = await Promise.all([
    first.selectTake(seed.subject.id, head, { beat: "Hook", takeId: one.id, expected: null }),
    second.selectTake(seed.subject.id, head, { beat: "Hook", takeId: two.id, expected: null }),
  ]);
  const winners = results.filter((result) => result.conflict !== true);
  assert.equal(winners.length, 1, "one connection must win the beat");
  assert.deepEqual(results.filter((result) => result.conflict === true), [conflict]);
  const winner = winners[0];
  assert.deepEqual(winner.selected, { ...allUnselected(), Hook: winner.selected.Hook });
  assert.equal((await second.readNarration(seed.subject.id, head)).selected.Hook, winner.selected.Hook);
  // One row per revision and beat, and the stored selection is the winner.
  const { rows } = await fixture.query(
    'SELECT beat, "takeId" FROM narration_selections WHERE "revisionId" = $1::uuid',
    [head],
  );
  assert.deepEqual(rows, [{ beat: "Hook", takeId: winner.selected.Hook }]);
});

/**
 * A queue request joins the active transaction, so a rollback leaves no take
 * behind and frees its id for the next attempt.
 */
databaseCase("AC-1 rolling back a queue transaction leaves no take row", async (t) => {
  const { fixture, store, tx } = await context(t);
  const seed = await narrationSeed(store, { title: "Rollback queue" });
  const request = queueRequest(seed, "Hook");
  const marker = new Error("rollback queue");
  await assert.rejects(
    tx.run(async () => {
      const view = await store.queueTake(seed.subject.id, seed.revisionId, request);
      assert.deepEqual(view.takes.map((take) => take.id), [request.id]);
      // The same transaction's own read sees the row it just inserted.
      assert.deepEqual(
        (await store.readNarration(seed.subject.id, seed.revisionId)).takes.map((take) => take.id),
        [request.id],
      );
      throw marker;
    }),
    (error) => error === marker,
  );
  assert.equal((await takeRows(fixture, seed.subject.id)).size, 0);
  assert.deepEqual((await store.readNarration(seed.subject.id, seed.revisionId)).takes, []);
  // The rolled back id is free again.
  const queued = await store.queueTake(seed.subject.id, seed.revisionId, request);
  assert.deepEqual(queued.takes.map((take) => take.id), [request.id]);
  assert.equal((await takeRows(fixture, seed.subject.id)).size, 1);
});
