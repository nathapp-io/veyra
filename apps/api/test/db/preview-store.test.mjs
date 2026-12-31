/**
 * Preview admission and view in PostgreSQL, against the disposable database
 * named by VEYRA_TEST_DATABASE_URL. The shared cases are the same ones the
 * memory suite runs; the cases below add the stored rows, reopening the store
 * and the additive 0011 migration that only PostgreSQL can assert.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { NestFactory } from "@nestjs/core";
import { TopicStorageModule } from "../../dist/modules/topics/topic-storage.module.js";
import { TOPIC_STORE } from "../../dist/modules/topics/topic-store.js";
import { saveHead } from "../decision-cases.mjs";
import { EXAMPLE_LINES, boardText } from "../narration-store-cases.mjs";
import {
  BEATS,
  PNG,
  mediaOf,
  previewSeed,
  queueBody,
  sharedPreviewCases,
} from "../preview-store-cases.mjs";
import { approveHead, createClock } from "../render-store-cases.mjs";
import { conflict } from "../revision-cases.mjs";
import { cleanBrief } from "../save-revision-cases.mjs";
import { createTopicFixture, databaseSkipReason } from "./fixtures.mjs";

const databaseCase = (name, fn) => test(name, { skip: databaseSkipReason() }, fn);

const migrationSql = (name) =>
  readFile(new URL(`../../prisma/migrations/${name}/migration.sql`, import.meta.url), "utf8");

/** Every migration that exists before the preview tables. */
const MIGRATIONS_THROUGH_0010 = [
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
  fixture ??= await createTopicFixture({ schema: `preview "quoted" ${randomUUID().slice(0, 8)}` });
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
  const fixture = await createTopicFixture({ schema: `preview race ${randomUUID().slice(0, 8)}` });
  t.after(() => fixture.close());
  const clock = createClock();
  return {
    fixture,
    clock,
    first: await connection(t, fixture, clock),
    second: await connection(t, fixture, clock),
  };
}

for (const [acceptance, name, scenario] of sharedPreviewCases) {
  databaseCase(`${acceptance} ${name} in PostgreSQL`, async (t) => {
    const { store, clock } = await context(t);
    await scenario(store, clock);
  });
}

/**
 * The schema is a backstop: rows the stores would never write cannot be stored
 * directly either, and an artifact obeys its documented decoded limit.
 */
databaseCase("the preview schema refuses a Color job with an empty beat and an empty artifact", async (t) => {
  const { fixture, store } = await context(t);
  const seed = await previewSeed(store, { title: "Schema backstop" });
  // Each statement runs on its own session: a refused statement must never
  // decide what the next one observes.
  const raw = async (sql, params) => {
    const client = await fixture.connectObserver();
    try {
      await client.query(`SET search_path TO "${fixture.schema.replaceAll('"', '""')}"`);
      return await client.query(sql, params);
    } finally {
      await client.end();
    }
  };
  const board = JSON.stringify({
    style: "Color",
    scenes: Array.from({ length: 5 }, () => ({
      seconds: 4,
      line: "Line",
      caption: "Caption",
      note: "",
    })),
  });
  const insertJob = (id, visuals) => raw(
    `INSERT INTO preview_jobs (id, "topicId", "revisionId", "dedupeKey", board,
       "hookVisualId", "setupVisualId", "changeVisualId", "resultVisualId", "takeawayVisualId",
       "soundtrackKind", "audioAssetId")
     VALUES ($1,$2,$3,$4,$5::jsonb,$6,$7,$8,$9,$10,'silent',NULL)`,
    [id, seed.subject.id, seed.revisionId, `schema-backstop-${id}`, board, ...visuals],
  );
  const missing = randomUUID();
  await assert.rejects(
    insertJob(missing, [seed.visuals[0], seed.visuals[1], seed.visuals[2], null, seed.visuals[4]]),
    (error) => error.code === "23514" && /preview_jobs_visuals_required_check/.test(error.message),
  );
  // A complete Color row inserts, and only a non-empty artifact inside its
  // limit may follow it.
  const stored = randomUUID();
  await insertJob(stored, seed.visuals);
  const insertArtifact = (kind, bytes) => raw(
    'INSERT INTO preview_artifacts ("topicId", "jobId", kind, bytes) VALUES ($1,$2,$3,$4)',
    [seed.subject.id, stored, kind, bytes],
  );
  await assert.rejects(
    insertArtifact("video", Buffer.alloc(0)),
    (error) => /preview_artifacts_bytes_check/.test(error.message),
  );
  await assert.rejects(
    insertArtifact("captions", Buffer.alloc(65537, 0x61)),
    (error) => /preview_artifacts_bytes_check/.test(error.message),
  );
  await assert.rejects(
    insertArtifact("poster", Buffer.from("synthetic")),
    (error) => error.code === "23514",
  );
  await insertArtifact("captions", Buffer.alloc(65536, 0x61));
  const { rows } = await raw(
    'SELECT kind, octet_length(bytes) AS bytes FROM preview_artifacts WHERE "jobId" = $1',
    [stored],
  );
  assert.deepEqual(rows, [{ kind: "captions", bytes: 65536 }]);
});

/**
 * AC-10 stored: the row keeps the frozen board, the five visual ids, the
 * soundtrack and the renderer version, and the request mapping remembers the
 * exact body it answered.
 */
databaseCase("AC-10 the stored job row keeps its frozen board, visuals and soundtrack", async (t) => {
  const { fixture, store } = await context(t);
  const seed = await previewSeed(store, { title: "Stored preview" });
  const takes = [];
  for (const beat of BEATS) {
    const take = await store.seedReadyTake(seed.subject.id, seed.revisionId, {
      id: randomUUID(),
      beat,
      line: EXAMPLE_LINES[beat],
      voice: "River",
      seed: 42,
      audio: Buffer.from("synthetic-narration-bytes").toString("base64"),
    });
    assert.equal(take?.state, "ready");
    const selected = await store.selectTake(seed.subject.id, seed.revisionId, {
      beat,
      takeId: take.id,
      expected: null,
    });
    assert.equal(selected.selected[beat], take.id);
    takes.push(take.id);
  }

  const silentBody = queueBody(seed, { kind: "silent" });
  const silent = await store.queuePreview(seed.subject.id, seed.revisionId, silentBody);
  const narrationBody = queueBody(seed, { kind: "narration", takeIds: takes });
  const narration = await store.queuePreview(seed.subject.id, seed.revisionId, narrationBody);

  const { rows } = await fixture.query(
    `SELECT id, state, error, "rendererVersion", "soundtrackKind", "audioAssetId",
            "hookVisualId", "setupVisualId", "changeVisualId", "resultVisualId", "takeawayVisualId",
            "hookTakeId", "setupTakeId", "changeTakeId", "resultTakeId", "takeawayTakeId",
            board->>'style' AS style, jsonb_array_length(board->'scenes') AS scenes,
            lease, "leaseExpiresAt"
       FROM preview_jobs WHERE "topicId" = $1 ORDER BY seq`,
    [seed.subject.id],
  );
  assert.deepEqual(rows.map((row) => row.id), [silent.id, narration.id]);

  const visuals = {
    hookVisualId: seed.visuals[0],
    setupVisualId: seed.visuals[1],
    changeVisualId: seed.visuals[2],
    resultVisualId: seed.visuals[3],
    takeawayVisualId: seed.visuals[4],
  };
  const noTakes = {
    hookTakeId: null,
    setupTakeId: null,
    changeTakeId: null,
    resultTakeId: null,
    takeawayTakeId: null,
  };
  assert.deepEqual(rows[0], {
    id: silent.id,
    state: "queued",
    error: null,
    rendererVersion: 2,
    soundtrackKind: "silent",
    audioAssetId: null,
    ...visuals,
    ...noTakes,
    style: "Color",
    scenes: 5,
    lease: null,
    leaseExpiresAt: null,
  });
  assert.deepEqual(rows[1], {
    id: narration.id,
    state: "queued",
    error: null,
    rendererVersion: 2,
    soundtrackKind: "narration",
    audioAssetId: null,
    ...visuals,
    hookTakeId: takes[0],
    setupTakeId: takes[1],
    changeTakeId: takes[2],
    resultTakeId: takes[3],
    takeawayTakeId: takes[4],
    style: "Color",
    scenes: 5,
    lease: null,
    leaseExpiresAt: null,
  });

  // Every request mapping points at the job it answered, and carries the key
  // of the body it accepted, so a changed body under that id conflicts.
  const requests = await fixture.query(
    'SELECT "requestId", "payloadKey", "jobId" FROM preview_requests WHERE "topicId" = $1 ORDER BY "requestId"',
    [seed.subject.id],
  );
  assert.deepEqual(
    requests.rows.map((row) => [row.requestId, row.jobId]),
    [
      [silentBody.requestId, silent.id],
      [narrationBody.requestId, narration.id],
    ].sort((left, right) => (left[0] < right[0] ? -1 : 1)),
  );
  for (const row of requests.rows) {
    assert.match(row.payloadKey, new RegExp(seed.subject.id));
    assert.equal(row.payloadKey.includes("silent"), row.jobId === silent.id);
  }
});

/**
 * AC-13 across connections: two independent pools queue equivalent bodies of
 * one revision, and the topic lock keeps exactly one job for both.
 */
databaseCase("AC-13 two connections queueing equivalent requests persist one job", async (t) => {
  const { fixture, first, second } = await twoConnections(t);
  const seed = await previewSeed(first, { title: "Preview race" });
  const one = queueBody(seed, { kind: "silent" });
  const two = queueBody(seed, { kind: "silent" });
  assert.notEqual(one.requestId, two.requestId);
  const results = await Promise.all([
    first.queuePreview(seed.subject.id, seed.revisionId, one),
    second.queuePreview(seed.subject.id, seed.revisionId, two),
  ]);
  assert.equal(results[0].id, results[1].id, "both requests must answer one job");
  const jobs = await fixture.query('SELECT id FROM preview_jobs WHERE "topicId" = $1', [seed.subject.id]);
  assert.deepEqual(jobs.rows.map((row) => row.id), [results[0].id]);
  const mappings = await fixture.query(
    'SELECT "requestId", "jobId" FROM preview_requests WHERE "topicId" = $1',
    [seed.subject.id],
  );
  assert.equal(mappings.rows.length, 2, "every request mapping is kept");
  assert.deepEqual([...new Set(mappings.rows.map((row) => row.jobId))], [results[0].id]);
  assert.deepEqual(
    mappings.rows.map((row) => row.requestId).sort(),
    [one.requestId, two.requestId].sort(),
  );
  // A replay from either pool still answers that same job.
  assert.deepEqual(await second.queuePreview(seed.subject.id, seed.revisionId, { ...one }), results[0]);
});

/**
 * AC-8 with a stored choice PostgreSQL itself can hold: a narration take that
 * has not finished is visible in the view but can never be the soundtrack of a
 * queued preview.
 */
databaseCase("AC-8 narration naming a take that has not finished conflicts", async (t) => {
  const { fixture, store } = await context(t);
  const seed = await previewSeed(store, { title: "Unfinished narration" });
  const takes = [];
  for (const beat of BEATS) {
    const request = { id: randomUUID(), beat, line: EXAMPLE_LINES[beat], voice: "River", seed: 42 };
    const view = await store.queueTake(seed.subject.id, seed.revisionId, request);
    assert.ok(Array.isArray(view.takes), `queueing the ${beat} take must succeed`);
    takes.push(request.id);
    await fixture.query(
      'INSERT INTO narration_selections ("topicId", "revisionId", beat, "takeId") VALUES ($1,$2,$3,$4)',
      [seed.subject.id, seed.revisionId, beat, request.id],
    );
  }
  const view = await store.readPreview(seed.subject.id, seed.revisionId);
  assert.deepEqual(view.selected, takes, "the stored choices are reported in beat order");
  assert.deepEqual(
    await store.queuePreview(seed.subject.id, seed.revisionId, queueBody(seed, { kind: "narration", takeIds: takes })),
    conflict,
    "a take that has not finished cannot be a narration soundtrack",
  );
  const { rows } = await fixture.query('SELECT id FROM preview_jobs WHERE "topicId" = $1', [seed.subject.id]);
  assert.deepEqual(rows, []);
});

/** AC-14 durable: the job and its request mapping survive reopening the store. */
databaseCase("AC-14 a queued preview job and its request mapping survive reopening PostgreSQL", async (t) => {
  const { fixture, store, clock, close } = await context(t);
  const seed = await previewSeed(store, { title: "Reopened preview" });
  const body = queueBody(seed, { kind: "silent" });
  const job = await store.queuePreview(seed.subject.id, seed.revisionId, body);
  const view = await store.readPreview(seed.subject.id, seed.revisionId);
  assert.deepEqual(view.latest, job);
  await close();
  const reopened = (await context(t, fixture, clock)).store;
  assert.deepEqual(await reopened.readPreview(seed.subject.id, seed.revisionId), view);
  assert.deepEqual(await reopened.queuePreview(seed.subject.id, seed.revisionId, { ...body }), job);
});

/**
 * 0011 is additive: a database populated through 0010 keeps its revision, its
 * decision and its preparation receipt exactly as they were, and the preserved
 * snapshot queues a preview once the new tables exist.
 */
databaseCase("AC-15 an existing revision and its preparation receipt survive applying 0011", async (t) => {
  // Today's store reads the topic columns, so the later brand column comes along.
  const fixture = await createTopicFixture({ migrate: migrateThrough([...MIGRATIONS_THROUGH_0010, "0025_brand_profiles"]) });
  t.after(() => fixture.close());
  const { store } = await context(t, fixture);

  const seeded = await cleanBrief(store, "Both", "Migrating preview");
  const video = await saveHead(store, seeded.subject, "Video", seeded.brief, boardText());
  const revisionId = video.history[0].revision.id;
  const visual = await store.importMedia(seeded.subject.id, mediaOf(PNG));
  for (const slot of BEATS) {
    const view = await store.setMedia(seeded.subject.id, revisionId, { slot, assetId: visual.id });
    assert.equal(view.revisionId, revisionId, `assigning ${slot} must succeed`);
  }
  await approveHead(store, seeded.subject, revisionId);
  const slots = (await store.readMedia(seeded.subject.id, revisionId)).slots;
  const prepared = await store.queueRender(seeded.subject.id, revisionId, slots);
  const claim = await store.claimRender();
  assert.ok(claim, "the preparation job must be claimable");
  await store.reportRender(claim.id, claim.lease, 50);
  const receipt = await store.reportRender(claim.id, claim.lease, 100);
  assert.equal(receipt.state, "prepared");
  assert.deepEqual(receipt.receipt, { version: 1, jobId: prepared.id });

  const revisionsBefore = await store.readRevisions(seeded.subject.id, "Video");
  const renderBefore = await store.readRender(seeded.subject.id, revisionId);
  assert.equal(renderBefore.job.state, "prepared");
  // The preview tables exist only from 0011.
  await assert.rejects(fixture.query("SELECT id FROM preview_jobs"), { code: "42P01" });

  await fixture.query(await migrationSql("0011_video_previews"));

  // The revision, its decision and the receipt are exactly as they were.
  assert.deepEqual(await store.readRevisions(seeded.subject.id, "Video"), revisionsBefore);
  assert.deepEqual(await store.readRender(seeded.subject.id, revisionId), renderBefore);
  const stored = await fixture.query(
    'SELECT state, "receiptVersion" FROM render_jobs WHERE id = $1',
    [prepared.id],
  );
  assert.deepEqual(stored.rows, [{ state: "prepared", receiptVersion: 1 }]);

  // The preserved snapshot queues a preview with its own frozen inputs, once
  // the job rows also hold the attempt count today's store reads.
  await fixture.query(await migrationSql("0014_preview_attempts"));
  const body = {
    requestId: randomUUID(),
    visuals: BEATS.map(() => visual.id),
    soundtrack: { kind: "silent" },
  };
  const job = await store.queuePreview(seeded.subject.id, revisionId, body);
  assert.deepEqual(job, {
    id: job.id,
    topicId: seeded.subject.id,
    revisionId,
    visuals: body.visuals,
    soundtrack: { kind: "silent" },
    state: "queued",
    error: null,
  });
  const preview = await fixture.query(
    'SELECT "soundtrackKind", "audioAssetId" FROM preview_jobs WHERE id = $1',
    [job.id],
  );
  assert.deepEqual(preview.rows, [{ soundtrackKind: "silent", audioAssetId: null }]);
});
