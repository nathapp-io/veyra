/**
 * Render job admission and lookup in PostgreSQL, against the disposable
 * database named by VEYRA_TEST_DATABASE_URL. The shared cases are the same ones
 * the memory suite runs; the cases below add reopening the store and assertions
 * on the stored rows that only PostgreSQL can make.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { NestFactory } from "@nestjs/core";
import { TRANSACTION_MANAGER } from "@nathapp/nestjs-data";
import { TopicStorageModule } from "../../dist/modules/topics/topic-storage.module.js";
import { TOPIC_STORE } from "../../dist/modules/topics/topic-store.js";
import { renderSeed, createClock, sharedRenderCases } from "../render-store-cases.mjs";
import { createTopicFixture, databaseSkipReason } from "./fixtures.mjs";

const databaseCase = (name, fn) => test(name, { skip: databaseSkipReason() }, fn);

const migrationSql = (name) =>
  readFile(new URL(`../../prisma/migrations/${name}/migration.sql`, import.meta.url), "utf8");

async function context(t, fixture, clock = createClock()) {
  fixture ??= await createTopicFixture({ schema: `render "quoted" ${randomUUID().slice(0, 8)}` });
  if (!fixture.registered) {
    fixture.registered = true;
    t.after(() => fixture.close());
  }
  const app = await NestFactory.createApplicationContext(
    TopicStorageModule.register({ databaseUrl: fixture.url }, { now: clock.now }),
    { logger: false, abortOnError: false },
  );
  let closed = false;
  const close = async () => { if (!closed) { closed = true; await app.close(); } };
  t.after(close);
  return {
    fixture,
    app,
    close,
    clock,
    store: app.get(TOPIC_STORE),
    tx: app.get(TRANSACTION_MANAGER),
  };
}

const jobRows = async (fixture, topicId) => {
  const { rows } = await fixture.query(
    'SELECT id, state, progress FROM render_jobs WHERE "topicId" = $1 ORDER BY "createdAt", id',
    [topicId],
  );
  return rows;
};

for (const [acceptance, name, scenario] of sharedRenderCases) {
  databaseCase(`${acceptance} ${name} in PostgreSQL`, async (t) => {
    const { store, clock } = await context(t);
    await scenario(store, clock);
  });
}

databaseCase("AC-13 readRender reports the admitted job after reopening PostgreSQL", async (t) => {
  const { fixture, store, close } = await context(t);
  const seed = await renderSeed(store);
  const job = await store.queueRender(seed.subject.id, seed.revisionId, seed.slots);
  await close();
  const reopened = (await context(t, fixture)).store;
  assert.deepEqual(await reopened.readRender(seed.subject.id, seed.revisionId), { job });
  assert.deepEqual(await jobRows(fixture, seed.subject.id), [
    { id: job.id, state: "queued", progress: 0 },
  ]);
});

databaseCase("AC-9 simultaneous admissions with shuffled keys store one row", async (t) => {
  const { fixture, store } = await context(t);
  const seed = await renderSeed(store);
  const { Audio, Takeaway, Result, Change, Setup, Hook } = seed.slots;
  const [first, second] = await Promise.all([
    store.queueRender(seed.subject.id, seed.revisionId, seed.slots),
    store.queueRender(seed.subject.id, seed.revisionId, { Audio, Takeaway, Result, Change, Setup, Hook }),
  ]);
  assert.equal(first.id, second.id);
  assert.deepEqual(await jobRows(fixture, seed.subject.id), [
    { id: first.id, state: "queued", progress: 0 },
  ]);
});

/**
 * AC-8 with two independent clients: the fixture's admin session holds the
 * topic row lock a slot write already won and commits the new Hook, so the
 * admission waiting on that same lock must observe the committed selection.
 */
databaseCase("AC-8 an admission waiting on the topic lock freezes the committed slot write", async (t) => {
  const { fixture, store } = await context(t);
  const seed = await renderSeed(store);
  const next = { ...seed.slots, Hook: seed.other.id };
  let waiting;
  try {
    await fixture.query("BEGIN");
    await fixture.query('SELECT "id" FROM topics WHERE "id" = $1::uuid FOR UPDATE', [seed.subject.id]);
    waiting = store.queueRender(seed.subject.id, seed.revisionId, next);
    await fixture.query(
      'UPDATE media_slots SET "assetId" = $1 WHERE "topicId" = $2 AND "revisionId" = $3 AND slot = \'Hook\'',
      [seed.other.id, seed.subject.id, seed.revisionId],
    );
    await fixture.query("COMMIT");
  } catch (error) {
    await fixture.query("ROLLBACK").catch(() => {});
    if (waiting) await waiting.catch(() => {});
    throw error;
  }
  const job = await waiting;
  assert.deepEqual(job.slots, next);
  assert.deepEqual(await store.readRender(seed.subject.id, seed.revisionId), { job });
});

/**
 * The render tables stay on their own topic and revision: the composite
 * foreign keys reject a frozen id pair that no revision of the topic owns.
 */

databaseCase("render_jobs composite foreign keys keep a job on its own revision", async (t) => {
  const { fixture, store } = await context(t);
  const mine = await renderSeed(store, { title: "Mine" });
  const other = await renderSeed(store, { title: "Other" });
  const insert = (topicId, revisionId, key) => fixture.query(
    `INSERT INTO render_jobs ("topicId", "revisionId", "dedupeKey", "hookAssetId", "setupAssetId",
       "changeAssetId", "resultAssetId", "takeawayAssetId")
     VALUES ($1,$2,$3,$4,$4,$4,$4,$4)`,
    [topicId, revisionId, key, mine.visual.id],
  );
  await assert.rejects(
    insert(mine.subject.id, other.revisionId, "foreign-revision"),
    (error) => error.code === "23503" && /render_jobs_topicId_revisionId_fkey/.test(error.message),
  );
  await assert.rejects(
    insert(other.subject.id, mine.revisionId, "wrong-topic"),
    (error) => error.code === "23503" && /render_jobs_topicId_revisionId_fkey/.test(error.message),
  );
});

/**
 * An admission joins the active Nathapp transaction, so a rollback leaves no
 * row behind and frees its canonical key for the next attempt.
 */
databaseCase("AC-1 rolling back an admission transaction leaves no job row", async (t) => {
  const { fixture, store, tx } = await context(t);
  const seed = await renderSeed(store);
  const marker = new Error("rollback admission");
  let id;
  await assert.rejects(
    tx.run(async () => {
      const job = await store.queueRender(seed.subject.id, seed.revisionId, seed.slots);
      id = job.id;
      // The same transaction's own lookup sees the row it just inserted.
      assert.deepEqual(await store.readRender(seed.subject.id, seed.revisionId), { job });
      throw marker;
    }),
    (error) => error === marker,
  );
  assert.deepEqual(await jobRows(fixture, seed.subject.id), []);
  assert.deepEqual(await store.readRender(seed.subject.id, seed.revisionId), { job: null });
  // The rolled back input admits once, under a fresh job id.
  const admitted = await store.queueRender(seed.subject.id, seed.revisionId, seed.slots);
  assert.notEqual(admitted.id, id);
  assert.deepEqual(admitted.slots, seed.slots);
});

/**
 * 0009 is additive: a database populated through 0008 keeps its media
 * selection, its revision view and its decisions exactly as they were, and a
 * job can be admitted for the preserved selection once the table exists.
 */
databaseCase("AC-1 0009 preserves a populated 0008 media selection", async (t) => {
  const ids = {
    topic: randomUUID(), source: randomUUID(), claim: randomUUID(),
    brief: randomUUID(), revision: randomUUID(),
    visual: randomUUID(), audio: randomUUID(),
  };
  const evidence = [{
    claimId: ids.claim, text: "Sample size", sourceId: ids.source,
    kind: "citation", value: "Lab notes", verificationLosses: 0,
  }];
  const fixture = await createTopicFixture({
    migrate: async (client, schema) => {
      await client.query(`SET search_path TO "${schema}"`);
      const applied = [];
      for (const name of [
        "0001_topics", "0002_topic_archive", "0003_research",
        "0004_evidence_brief", "0005_output_revisions", "0006_editorial_decisions",
        "0007_media", "0008_media_slots",
      ]) {
        await client.query(await migrationSql(name));
        applied.push(name);
      }
      await client.query("INSERT INTO topics (id, title, format) VALUES ($1,'Legacy','Both')", [ids.topic]);
      await client.query("INSERT INTO research_sources (id, \"topicId\", kind, value) VALUES ($1,$2,'citation','Lab notes')", [ids.source, ids.topic]);
      await client.query("INSERT INTO claims (id, \"topicId\", \"sourceId\", text, status) VALUES ($1,$2,$3,'Sample size','verified')", [ids.claim, ids.topic, ids.source]);
      await client.query("INSERT INTO brief_snapshots (id, \"topicId\", version, direction, evidence) VALUES ($1,$2,1,'First',$3)", [ids.brief, ids.topic, JSON.stringify(evidence)]);
      await client.query("INSERT INTO output_revisions (id, \"topicId\", \"snapshotId\", kind, version, text) VALUES ($1,$2,$3,'Video',1,'Legacy')", [ids.revision, ids.topic, ids.brief]);
      await client.query("INSERT INTO editorial_decisions (\"revisionId\", status) VALUES ($1,'Approved')", [ids.revision]);
      for (const [id, name, mime] of [
        [ids.visual, "legacy.png", "image/png"],
        [ids.audio, "legacy.wav", "audio/wav"],
      ]) {
        await client.query(
          'INSERT INTO media_assets (id, "topicId", name, mime, size, rights, bytes) VALUES ($1,$2,$3,$4,8,$5,$6)',
          [id, ids.topic, name, mime, "Original work", Buffer.from("synthetic")],
        );
      }
      for (const [slot, assetId] of [
        ["Hook", ids.visual], ["Setup", ids.visual], ["Change", ids.visual],
        ["Result", ids.visual], ["Takeaway", ids.visual], ["Audio", ids.audio],
      ]) {
        await client.query(
          'INSERT INTO media_slots ("topicId", "revisionId", slot, "assetId") VALUES ($1,$2,$3,$4)',
          [ids.topic, ids.revision, slot, assetId],
        );
      }
      return applied;
    },
  });
  t.after(() => fixture.close());
  const { store } = await context(t, fixture);
  const slots = {
    Hook: ids.visual, Setup: ids.visual, Change: ids.visual,
    Result: ids.visual, Takeaway: ids.visual, Audio: ids.audio,
  };
  // The render table exists only from 0009; the 0008 state is intact without it.
  await assert.rejects(fixture.query("SELECT id FROM render_jobs"), { code: "42P01" });
  const media = await store.readMedia(ids.topic, ids.revision);
  const video = await store.readRevisions(ids.topic, "Video");
  assert.deepEqual(media.slots, slots);
  assert.equal(video.history[0].editorial.status, "Approved");
  await fixture.query(await migrationSql("0009_render_jobs"));
  assert.deepEqual(await store.readMedia(ids.topic, ids.revision), media);
  assert.deepEqual(await store.readRevisions(ids.topic, "Video"), video);
  // The preserved selection admits a job with its own revision and ids.
  const job = await store.queueRender(ids.topic, ids.revision, slots);
  assert.deepEqual(job, {
    id: job.id,
    topicId: ids.topic,
    revisionId: ids.revision,
    slots,
    state: "queued",
    progress: 0,
    receipt: null,
  });
});
