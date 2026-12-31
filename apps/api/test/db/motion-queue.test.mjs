/**
 * Motion admission and view in PostgreSQL, against the disposable database
 * named by VEYRA_TEST_DATABASE_URL. The shared cases are the same ones the
 * memory suite runs; the cases below add the stored rows, two independent
 * connections, reopening the store and the additive 0013 migration that only
 * PostgreSQL can assert.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { NestFactory } from "@nestjs/core";
import { TopicStorageModule } from "../../dist/modules/topics/topic-storage.module.js";
import { TOPIC_STORE } from "../../dist/modules/topics/topic-store.js";
import { saveHead } from "../decision-cases.mjs";
import {
  DIRECTION,
  motionBody,
  motionSeed,
  sharedMotionCases,
} from "../motion-queue-cases.mjs";
import { boardText } from "../narration-store-cases.mjs";
import { PNG, mediaOf } from "../preview-store-cases.mjs";
import { createClock } from "../render-store-cases.mjs";
import { conflict } from "../revision-cases.mjs";
import { cleanBrief } from "../save-revision-cases.mjs";
import { createTopicFixture, databaseSkipReason } from "./fixtures.mjs";

const databaseCase = (name, fn) => test(name, { skip: databaseSkipReason() }, fn);

const migrationSql = (name) =>
  readFile(new URL(`../../prisma/migrations/${name}/migration.sql`, import.meta.url), "utf8");

/** Every migration that exists before the motion tables. */
const MIGRATIONS_THROUGH_0012 = [
  "0001_topics",
  "0002_topic_archive",
  "0003_research",
  "0004_evidence_brief",
  "0005_output_revisions",
  "0006_editorial_decisions",
  "0007_media",
  "0008_media_slots",
  "0009_render_jobs",
  "0010_narration",
  "0011_video_previews",
  "0012_preview_decisions",
];

/** Applies exactly the named migrations, returned as the applied list. */
const migrateThrough = (names) => async (client, schema) => {
  await client.query(`SET search_path TO "${schema.replaceAll('"', '""')}"`);
  const applied = [];
  for (const name of names) {
    await client.query(await migrationSql(name));
    applied.push(name);
  }
  return applied;
};

async function context(t, fixture, clock = createClock()) {
  fixture ??= await createTopicFixture({ schema: `motion "quoted" ${randomUUID().slice(0, 8)}` });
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
  return { fixture, app, close, clock, store: app.get(TOPIC_STORE) };
}

/** One application over the fixture schema, sharing the fixture's clock. */
async function connection(t, fixture, clock) {
  const app = await NestFactory.createApplicationContext(
    TopicStorageModule.register({ databaseUrl: fixture.url }, { now: clock.now }),
    { logger: false, abortOnError: false },
  );
  t.after(() => app.close());
  return app.get(TOPIC_STORE);
}

/** A fresh schema and two independent connections over it. */
async function twoConnections(t) {
  const fixture = await createTopicFixture({ schema: `motion race ${randomUUID().slice(0, 8)}` });
  t.after(() => fixture.close());
  const clock = createClock();
  return {
    fixture,
    clock,
    first: await connection(t, fixture, clock),
    second: await connection(t, fixture, clock),
  };
}

for (const [acceptance, name, scenario] of sharedMotionCases) {
  databaseCase(`${acceptance} ${name} in PostgreSQL`, async (t) => {
    const { store, clock } = await context(t);
    await scenario(store, clock);
  });
}

/** Every stored motion row of one topic, in insertion order. */
async function motionRows(fixture, topicId) {
  const { rows } = await fixture.query(
    `SELECT "id", "revisionId", "beat", "sourceAssetId", "direction", "seed", "workflow",
            "allowTransfer", "requestId", "requestKey", "state", "assetId", "lease",
            "leaseExpiresAt"
       FROM motion_jobs WHERE "topicId" = $1::uuid ORDER BY seq`,
    [topicId],
  );
  return rows;
}

/**
 * AC-2 stored: the row keeps the exact trimmed direction, the still, the beat,
 * the seed, the pinned workflow, the consent and the request identity, and the
 * promoted asset id stays null until the clip is first used.
 */
databaseCase("the stored motion row keeps its frozen inputs, consent and request identity", async (t) => {
  const { fixture, store } = await context(t);
  const seed = await motionSeed(store, { title: "Stored motion" });
  const body = motionBody(seed, "Hook", { direction: `  ${DIRECTION}  `, seed: 42 });
  const job = await store.queueMotion(seed.subject.id, seed.revisionId, body);
  assert.equal(job.state, "queued");
  const rows = await motionRows(fixture, seed.subject.id);
  assert.equal(rows.length, 1);
  const row = rows[0];
  assert.deepEqual(
    {
      id: row.id,
      revisionId: row.revisionId,
      beat: row.beat,
      sourceAssetId: row.sourceAssetId,
      direction: row.direction,
      seed: row.seed,
      workflow: row.workflow,
      allowTransfer: row.allowTransfer,
      requestId: row.requestId,
      state: row.state,
      assetId: row.assetId,
      lease: row.lease,
      leaseExpiresAt: row.leaseExpiresAt,
    },
    {
      id: job.id,
      revisionId: seed.revisionId,
      beat: "Hook",
      sourceAssetId: seed.visuals[0],
      direction: DIRECTION,
      seed: 42,
      workflow: "wan22-i2v-v1",
      allowTransfer: true,
      requestId: body.requestId,
      state: "queued",
      assetId: null,
      lease: null,
      leaseExpiresAt: null,
    },
  );
  // The canonical key the row carries is the one the trimmed input maps to.
  assert.equal(row.requestKey, `motion:Hook:42:wan22-i2v-v1:${seed.visuals[0]}:${DIRECTION}`);
  // The padded body replays that row, and a changed body under its id conflicts.
  assert.deepEqual(await store.queueMotion(seed.subject.id, seed.revisionId, body), job);
  assert.deepEqual(
    await store.queueMotion(seed.subject.id, seed.revisionId, { ...body, seed: 43 }),
    conflict,
  );
  assert.equal((await motionRows(fixture, seed.subject.id)).length, 1);
});

/**
 * AC-10 across connections: two independent pools queue the identical request,
 * and the topic lock plus the unique revision/request constraint keep exactly
 * one job and one answer.
 */
databaseCase("AC-10 two connections queueing one request id persist one job", async (t) => {
  const { fixture, first, second } = await twoConnections(t);
  const seed = await motionSeed(first, { title: "Same request across pools" });
  const body = motionBody(seed, "Hook");
  const results = await Promise.all([
    first.queueMotion(seed.subject.id, seed.revisionId, { ...body }),
    second.queueMotion(seed.subject.id, seed.revisionId, { ...body }),
  ]);
  for (const job of results) assert.equal(job.state, "queued");
  assert.equal(results[0].id, results[1].id, "both pools must answer one job");
  assert.deepEqual(results[0], results[1]);
  const rows = await motionRows(fixture, seed.subject.id);
  assert.deepEqual(rows.map((row) => row.id), [results[0].id]);
  // A replay from either pool still answers that same job.
  assert.deepEqual(await second.queueMotion(seed.subject.id, seed.revisionId, { ...body }), results[0]);
  assert.deepEqual(await first.readMotion(seed.subject.id, seed.revisionId), {
    revisionId: seed.revisionId,
    jobs: [results[0]],
  });
});

/**
 * AC-11 across connections: two distinct deliberate requests for one beat
 * serialize on the topic row, so exactly one job is admitted and stored while
 * the other conflicts.
 */
databaseCase("AC-11 two connections queueing distinct requests for one beat admit one job", async (t) => {
  const { fixture, first, second } = await twoConnections(t);
  const seed = await motionSeed(first, { title: "One live motion job across pools" });
  const results = await Promise.all([
    first.queueMotion(seed.subject.id, seed.revisionId, motionBody(seed, "Hook")),
    second.queueMotion(seed.subject.id, seed.revisionId, motionBody(seed, "Hook")),
  ]);
  const admitted = results.filter((result) => result !== null && result.conflict !== true);
  const refused = results.filter((result) => result.conflict === true);
  assert.equal(admitted.length, 1, "one connection must admit the beat");
  assert.deepEqual(refused, [conflict], "the other connection must conflict");
  const rows = await motionRows(fixture, seed.subject.id);
  assert.deepEqual(rows.map((row) => row.id), [admitted[0].id]);
  assert.equal(rows[0].state, "queued");
  // Neither pool admits a further request for that beat while it is live.
  for (const store of [first, second]) {
    assert.deepEqual(
      await store.queueMotion(seed.subject.id, seed.revisionId, motionBody(seed, "Hook")),
      conflict,
    );
    assert.deepEqual(await store.readMotion(seed.subject.id, seed.revisionId), {
      revisionId: seed.revisionId,
      jobs: [admitted[0]],
    });
  }
});

/**
 * AC-12 across connections: a second beat of the same revision admits on its
 * own while the first beat's job is queued, whichever pool asks.
 */
databaseCase("AC-12 two connections queue different beats of one revision", async (t) => {
  const { fixture, first, second } = await twoConnections(t);
  const seed = await motionSeed(first, { title: "Two beats across pools" });
  const results = await Promise.all([
    first.queueMotion(seed.subject.id, seed.revisionId, motionBody(seed, "Hook")),
    second.queueMotion(seed.subject.id, seed.revisionId, motionBody(seed, "Setup")),
  ]);
  for (const job of results) assert.equal(job.state, "queued");
  assert.notEqual(results[0].id, results[1].id);
  const rows = await motionRows(fixture, seed.subject.id);
  assert.deepEqual(rows.map((row) => row.beat).sort(), ["Hook", "Setup"]);
  assert.deepEqual(
    // Either connection may be admitted first, so only the pair is fixed.
    (await second.readMotion(seed.subject.id, seed.revisionId)).jobs.map((job) => job.beat).sort(),
    ["Hook", "Setup"],
  );
});

/** AC-14 durable: the job and its request identity survive reopening the store. */
databaseCase("AC-14 a queued motion job and its request identity survive reopening PostgreSQL", async (t) => {
  const { fixture, store, clock, close } = await context(t);
  const seed = await motionSeed(store, { title: "Reopened motion" });
  const body = motionBody(seed, "Hook");
  const job = await store.queueMotion(seed.subject.id, seed.revisionId, body);
  const view = await store.readMotion(seed.subject.id, seed.revisionId);
  assert.deepEqual(view, { revisionId: seed.revisionId, jobs: [job] });
  await close();

  const reopened = (await context(t, fixture, clock)).store;
  assert.deepEqual(await reopened.readMotion(seed.subject.id, seed.revisionId), view);
  // The original request still resolves to its stored job.
  assert.deepEqual(await reopened.queueMotion(seed.subject.id, seed.revisionId, { ...body }), job);
  // And that stored job still refuses a changed body under its used id.
  assert.deepEqual(
    await reopened.queueMotion(seed.subject.id, seed.revisionId, {
      ...body,
      direction: "Move slowly away from the subject.",
    }),
    conflict,
  );
});

/**
 * The schema is a backstop: rows the stores would never write cannot be stored
 * directly either, and the live-beat index is what keeps one live job per beat.
 */
databaseCase("the motion schema refuses impossible rows and a second live job of one beat", async (t) => {
  const { fixture, store } = await context(t);
  const seed = await motionSeed(store, { title: "Motion schema backstop" });
  const raw = async (sql, params) => {
    // Each statement runs on its own session: a refused statement must never
    // decide what the next one observes.
    const client = await fixture.connectObserver();
    try {
      await client.query(`SET search_path TO "${fixture.schema.replaceAll('"', '""')}"`);
      return await client.query(sql, params);
    } finally {
      await client.end();
    }
  };
  const insert = (overrides = {}) => {
    const row = {
      id: randomUUID(),
      beat: "Hook",
      direction: DIRECTION,
      seed: 42,
      workflow: "wan22-i2v-v1",
      allowTransfer: true,
      requestId: randomUUID(),
      requestKey: `key-${randomUUID()}`,
      state: "queued",
      lease: null,
      leaseExpiresAt: null,
      ...overrides,
    };
    return {
      row,
      run: () => raw(
        `INSERT INTO motion_jobs ("id","topicId","revisionId","beat","sourceAssetId","direction",
           "seed","workflow","allowTransfer","requestId","requestKey","state","lease","leaseExpiresAt")
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
        [
          row.id,
          seed.subject.id,
          seed.revisionId,
          row.beat,
          row.sourceAssetId ?? seed.visuals[0],
          row.direction,
          row.seed,
          row.workflow,
          row.allowTransfer,
          row.requestId,
          row.requestKey,
          row.state,
          row.lease,
          row.leaseExpiresAt,
        ],
      ),
    };
  };

  const refused = [
    ["an empty direction", { direction: "" }],
    ["a 501 code point direction", { direction: "x".repeat(501) }],
    ["a negative seed", { seed: -1 }],
    ["a seed past the 32-bit limit", { seed: 2147483648 }],
    ["another workflow", { workflow: "wan22-i2v-v2" }],
    ["refused consent", { allowTransfer: false }],
    ["an unknown beat", { beat: "Audio" }],
    ["an unknown state", { state: "prepared" }],
    ["a running row without a lease", { state: "running" }],
    // The still the beat holds is imported on another topic, so the composite
    // source reference cannot be satisfied.
    ["a still of another topic", { sourceAssetId: randomUUID() }],
  ];
  for (const [name, overrides] of refused) {
    const candidate = insert(overrides);
    // A check, a foreign key or the integer range refuses the row, whichever
    // boundary the value crosses first.
    await assert.rejects(
      candidate.run(),
      (error) => ["22003", "23503", "23514"].includes(error.code),
      `${name} must be refused`,
    );
  }

  // One row per revision and request id: a second insert of the same request
  // id is refused even when the beat differs.
  const first = insert();
  await first.run();
  const duplicate = insert({ requestId: first.row.requestId, beat: "Setup" });
  await assert.rejects(
    duplicate.run(),
    (error) => error.code === "23505" && /requestId/.test(error.message),
  );
  // One live job per revision and beat while it is queued or running.
  const secondBeat = insert({ beat: "Setup" });
  await secondBeat.run();
  const live = insert({ beat: "Setup" });
  await assert.rejects(
    live.run(),
    (error) => error.code === "23505" && /beat/.test(error.message),
  );
  // A running attempt still holds its beat, and an interrupted one releases it
  // to a new job under its own request id.
  const expiry = new Date(Date.now() + 60_000).toISOString();
  await raw(
    'UPDATE motion_jobs SET state = $2, lease = $3, "leaseExpiresAt" = $4 WHERE id = $1::uuid',
    [secondBeat.row.id, "running", randomUUID(), expiry],
  );
  const thirdBeat = insert({ beat: "Setup" });
  await assert.rejects(
    thirdBeat.run(),
    (error) => error.code === "23505" && /beat/.test(error.message),
    "a running attempt still holds its beat",
  );
  await raw(
    'UPDATE motion_jobs SET state = $2, lease = NULL, "leaseExpiresAt" = NULL WHERE id = $1::uuid',
    [secondBeat.row.id, "interrupted"],
  );
  await thirdBeat.run();

  // The private candidate bytes keep the documented decoded limit.
  const storeCandidate = (jobId, bytes) => raw(
    'INSERT INTO motion_candidates ("topicId", "jobId", bytes) VALUES ($1,$2,$3)',
    [seed.subject.id, jobId, bytes],
  );
  await assert.rejects(
    storeCandidate(first.row.id, Buffer.alloc(0)),
    (error) => /motion_candidates_bytes_check/.test(error.message),
  );
  await assert.rejects(
    storeCandidate(first.row.id, Buffer.alloc(10485761, 0)),
    (error) => /motion_candidates_bytes_check/.test(error.message),
  );
  await storeCandidate(first.row.id, Buffer.alloc(10485760, 0));
  const stored = await fixture.query(
    'SELECT octet_length(bytes) AS bytes FROM motion_candidates WHERE "jobId" = $1::uuid',
    [first.row.id],
  );
  assert.deepEqual(stored.rows, [{ bytes: 10485760 }]);
  // One candidate per job, and only for a job of its own topic.
  await assert.rejects(
    storeCandidate(first.row.id, Buffer.from("synthetic")),
    (error) => error.code === "23505",
  );
  await assert.rejects(
    raw(
      'INSERT INTO motion_candidates ("topicId", "jobId", bytes) VALUES ($1,$2,$3)',
      [seed.subject.id, randomUUID(), Buffer.from("synthetic")],
    ),
    (error) => error.code === "23503",
  );
});

/**
 * 0013 is additive: a database populated through 0012 keeps its imported still,
 * its saved assignment and its revision exactly as they were, and the
 * preserved still queues a motion job once the new tables exist.
 */
databaseCase("0013 an imported still and its saved assignment survive applying 0013", async (t) => {
  // Today's store reads the topic columns, so the later brand column comes along.
  const fixture = await createTopicFixture({ migrate: migrateThrough([...MIGRATIONS_THROUGH_0012, "0025_brand_profiles"]) });
  t.after(() => fixture.close());
  const { store } = await context(t, fixture);

  const seeded = await cleanBrief(store, "Both", "Migrating motion");
  const video = await saveHead(store, seeded.subject, "Video", seeded.brief, boardText());
  const revisionId = video.history[0].revision.id;
  const still = await store.importMedia(seeded.subject.id, mediaOf(PNG, "kept.png"));
  for (const slot of ["Hook", "Setup", "Change", "Result", "Takeaway"]) {
    const view = await store.setMedia(seeded.subject.id, revisionId, { slot, assetId: still.id });
    assert.equal(view.revisionId, revisionId, `assigning ${slot} must succeed`);
  }
  const mediaBefore = await store.readMedia(seeded.subject.id, revisionId);
  const libraryBefore = await store.listMedia(seeded.subject.id);
  const revisionsBefore = await store.readRevisions(seeded.subject.id, "Video");

  // The motion tables exist only from 0013.
  await assert.rejects(fixture.query("SELECT id FROM motion_jobs"), { code: "42P01" });
  await assert.rejects(fixture.query("SELECT bytes FROM motion_candidates"), { code: "42P01" });

  await fixture.query(await migrationSql("0013_motion_clips"));

  // The imported still, its saved assignment and the revision are unchanged.
  assert.deepEqual(await store.listMedia(seeded.subject.id), libraryBefore);
  assert.deepEqual(await store.readMedia(seeded.subject.id, revisionId), mediaBefore);
  assert.deepEqual(await store.readRevisions(seeded.subject.id, "Video"), revisionsBefore);
  const kept = await fixture.query(
    'SELECT "mime", "size", "rights" FROM media_assets WHERE "id" = $1::uuid',
    [still.id],
  );
  assert.deepEqual(kept.rows, [{ mime: PNG, size: still.size, rights: still.rights }]);

  // The preserved still queues a motion job with its own frozen inputs.
  const body = {
    requestId: randomUUID(),
    beat: "Hook",
    sourceAssetId: still.id,
    direction: DIRECTION,
    seed: 42,
    workflow: "wan22-i2v-v1",
    allowTransfer: true,
  };
  const job = await store.queueMotion(seeded.subject.id, revisionId, body);
  assert.deepEqual(job, {
    id: job.id,
    revisionId,
    beat: "Hook",
    sourceAssetId: still.id,
    direction: DIRECTION,
    seed: 42,
    workflow: "wan22-i2v-v1",
    state: "queued",
    assetId: null,
  });
  const rows = await motionRows(fixture, seeded.subject.id);
  assert.deepEqual(rows.map((row) => row.id), [job.id]);
});

databaseCase("experimental motion profiles round-trip through the database", async (t) => {
  const { store } = await context(t);
  const seed = await motionSeed(store, { title: "Motion profiles" });
  for (const [beat, workflow] of [["Hook", "wan22-5b-shift5-v1"], ["Setup", "wan22-a14b-v1"]]) {
    const job = await store.queueMotion(seed.subject.id, seed.revisionId, motionBody(seed, beat, {workflow}));
    assert.equal(job.workflow, workflow);
    const view = await store.readMotion(seed.subject.id, seed.revisionId);
    assert.equal(view.jobs.find(j => j.id === job.id).workflow, workflow);
  }
});
