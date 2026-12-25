/**
 * Motion choice in PostgreSQL, against the disposable database named by
 * VEYRA_TEST_DATABASE_URL. The shared cases are the same ones the memory suite
 * runs; the cases below add the stored rows, two independent connections and
 * reopening the store, which only PostgreSQL can assert.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { NestFactory } from "@nestjs/core";
import { TopicStorageModule } from "../../dist/modules/topics/topic-storage.module.js";
import { TOPIC_STORE } from "../../dist/modules/topics/topic-store.js";
import {
  chooseUse,
  perBeatStills,
  readyBeatMotion,
  sharedMotionChoiceCases,
} from "../motion-choice-cases.mjs";
import { MOTION_CLIP_BYTES } from "../motion-lease-cases.mjs";
import { PNG, mediaOf } from "../preview-store-cases.mjs";
import { syntheticMp4 } from "../preview-lease-cases.mjs";
import { createClock } from "../render-store-cases.mjs";
import { conflict } from "../revision-cases.mjs";
import { createTopicFixture, databaseSkipReason } from "./fixtures.mjs";

const databaseCase = (name, fn) => test(name, { skip: databaseSkipReason() }, fn);

/**
 * The PGlite wire stand-in has one session: a second connection blocks until
 * an open transaction commits, so a case that needs two sessions overlapping
 * cannot run against it. Real PostgreSQL runs it unchanged.
 */
async function singleSessionStandIn(fixture) {
  const { rows } = await fixture.query("SELECT version() AS version");
  return /wasm32|emscripten/i.test(String(rows[0]?.version ?? ""));
}

/** Wait until the store connection is blocked on a row or table lock. */
async function waitForStoreLock(fixture) {
  const observer = await fixture.connectObserver();
  try {
    for (let attempt = 0; attempt < 300; attempt += 1) {
      const { rows } = await observer.query(
        "SELECT 1 FROM pg_stat_activity WHERE application_name = $1 AND wait_event_type = 'Lock' AND cardinality(pg_blocking_pids(pid)) > 0",
        [`veyra-topic-store-${fixture.schema}`],
      );
      if (rows.length > 0) return;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.fail("the playback read never waited on the candidate table lock");
  } finally {
    await observer.end();
  }
}

async function context(t, fixture, clock = createClock()) {
  fixture ??= await createTopicFixture({ schema: `motion choice "quoted" ${randomUUID().slice(0, 8)}` });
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
  const fixture = await createTopicFixture({ schema: `motion choice race ${randomUUID().slice(0, 8)}` });
  t.after(() => fixture.close());
  const clock = createClock();
  return {
    fixture,
    clock,
    first: await connection(t, fixture, clock),
    second: await connection(t, fixture, clock),
  };
}

for (const [acceptance, name, scenario] of sharedMotionChoiceCases) {
  databaseCase(`${acceptance} ${name} in PostgreSQL`, async (t) => {
    const { store } = await context(t);
    await scenario(store);
  });
}

/** The promoted asset reference of one job, or null when nothing was promoted. */
async function promotedAssetId(fixture, jobId) {
  const { rows } = await fixture.query(
    'SELECT "assetId" FROM motion_jobs WHERE "id" = $1::uuid',
    [jobId],
  );
  assert.equal(rows.length, 1, "the motion job row must exist");
  return rows[0].assetId;
}

/** The stored metadata of one asset row, bytes never selected. */
async function assetRow(fixture, assetId) {
  const { rows } = await fixture.query(
    `SELECT "id", "name", "mime", "size", "rights", octet_length(bytes) AS stored
       FROM media_assets WHERE "id" = $1::uuid`,
    [assetId],
  );
  return rows.length === 0 ? null : rows[0];
}

/** How many candidate rows one job still holds: a promotion moves the bytes. */
async function candidateRows(fixture, jobId) {
  const { rows } = await fixture.query(
    'SELECT count(*)::int AS rows FROM motion_candidates WHERE "jobId" = $1::uuid',
    [jobId],
  );
  return rows[0].rows;
}

/** The saved slot value of one revision, or null when the slot is unset. */
async function slotAssetId(fixture, revisionId, slot) {
  const { rows } = await fixture.query(
    'SELECT "assetId" FROM media_slots WHERE "revisionId" = $1::uuid AND "slot" = $2',
    [revisionId, slot],
  );
  return rows.length === 0 ? null : rows[0].assetId;
}

/** One topic, one ready job and one confirmed use, with its exact clip. */
async function promoted(store, title) {
  const seed = await perBeatStills(store, { title });
  const clip = syntheticMp4({ payloads: { mdat: Buffer.from(`${title} clip`, "latin1") } });
  const { job } = await readyBeatMotion(store, seed, "Hook", {
    clip: clip.toString("base64"),
  });
  const used = await store.chooseMotion(
    seed.subject.id,
    seed.revisionId,
    job.id,
    chooseUse(seed.stills.Hook),
  );
  assert.ok(used !== null && used.conflict !== true, "the use must succeed");
  const generatedId = used.slots.Hook;
  return { seed, job, clip, used, generatedId };
}

/**
 * AC-1 stored: the promotion writes one generated asset row holding exactly
 * the clip, moves the job's reference to it, keeps a single copy of the bytes
 * and remembers no provenance column of its own.
 */
databaseCase("AC-1 a promotion stores one generated asset, one copy of the clip and no stored provenance", async (t) => {
  const { fixture, store } = await context(t);
  const { seed, job, clip, generatedId } = await promoted(store, "Stored promotion");
  const row = await assetRow(fixture, generatedId);
  assert.deepEqual(row, {
    id: generatedId,
    name: "hook-motion.mp4",
    mime: "video/mp4",
    size: clip.length,
    rights: "Original work",
    stored: clip.length,
  });
  assert.equal(await promotedAssetId(fixture, job.id), generatedId);
  assert.equal(await candidateRows(fixture, job.id), 0, "the candidate row moved, not copied");
  assert.equal(await slotAssetId(fixture, seed.revisionId, "Hook"), generatedId);
  // The provenance the choice reported is derived from that relation only.
  const { rows } = await fixture.query(
    `SELECT column_name FROM information_schema.columns
      WHERE table_schema = current_schema() AND table_name = 'media_assets'`,
  );
  assert.deepEqual(
    rows.map((row) => row.column_name).sort(),
    ["bytes", "id", "mime", "name", "rights", "seq", "size", "topicId"],
    "no provenance column is stored on an asset",
  );
});

/**
 * AC-12 durable: after a promotion the clip, its promoted bytes and the slot
 * survive reopening PostgreSQL, and the candidate row stays gone.
 */
databaseCase("AC-12 a promoted clip and its saved slot survive reopening PostgreSQL", async (t) => {
  const { fixture, store, clock, close } = await context(t);
  const { seed, job, clip, generatedId } = await promoted(store, "Reopened promotion");
  const media = await store.readMedia(seed.subject.id, seed.revisionId);
  await close();

  const reopened = (await context(t, fixture, clock)).store;
  assert.deepEqual(await reopened.readMedia(seed.subject.id, seed.revisionId), media);
  assert.equal(media.slots.Hook, generatedId);
  const promotedAsset = media.assets.find((asset) => asset.id === generatedId);
  assert.deepEqual(promotedAsset.generated, {
    jobId: job.id,
    sourceAssetId: seed.stills.Hook,
    revisionId: seed.revisionId,
    beat: "Hook",
    workflow: "wan22-i2v-v1",
  });
  assert.equal(
    (await reopened.readMotionBytes(seed.subject.id, seed.revisionId, job.id, "clip"))?.equals(
      clip,
    ),
    true,
    "the reopened store serves the promoted bytes",
  );
  assert.equal(
    (await reopened.readMotionBytes(seed.subject.id, seed.revisionId, job.id, "source"))?.equals(
      Buffer.from(mediaOf(PNG).base64, "base64"),
    ),
    true,
    "the reopened store still serves the original still",
  );
  assert.equal(await candidateRows(fixture, job.id), 0, "one copy of the clip is kept");
  assert.equal(await promotedAssetId(fixture, job.id), generatedId);
});

/**
 * B4: playback racing first promotion never transiently answers 404. A read
 * that already saw the job before promotion can miss the candidate after
 * promotion deletes it in the same commit that points the job at the promoted
 * asset; the promoted reference is re-read after the miss instead of
 * concluding no clip exists.
 */
databaseCase("B4 a clip read racing promotion never misses the promoted bytes", async (t) => {
  const fixture = await createTopicFixture({
    schema: `motion playback ${randomUUID().slice(0, 8)}`,
  });
  t.after(() => fixture.close());
  if (await singleSessionStandIn(fixture)) {
    t.skip("needs two overlapping PostgreSQL sessions; the PGlite stand-in serializes sessions");
    return;
  }
  const clock = createClock();
  const store = await connection(t, fixture, clock);
  const seed = await perBeatStills(store, { title: "Playback during promotion" });
  const clip = syntheticMp4({ payloads: { mdat: Buffer.from("playback clip", "latin1") } });
  const { job } = await readyBeatMotion(store, seed, "Hook", {
    clip: clip.toString("base64"),
  });

  // Hold the candidate table exclusively: the playback read finishes its job
  // read (which still sees assetId null) and then stops before the candidate
  // query. The promotion commits inside this same fixture transaction.
  await fixture.query("BEGIN");
  await fixture.query("LOCK TABLE motion_candidates IN ACCESS EXCLUSIVE MODE");
  let reading;
  try {
    reading = store.readMotionBytes(seed.subject.id, seed.revisionId, job.id, "clip");
    await waitForStoreLock(fixture);
    const promotedId = randomUUID();
    await fixture.query(
      `INSERT INTO media_assets ("id", "topicId", "name", "mime", "size", "rights", "bytes")
       VALUES ($1::uuid, $2::uuid, $3, $4, $5, $6, $7)`,
      [promotedId, seed.subject.id, "hook-motion.mp4", "video/mp4", clip.length, "Original work", clip],
    );
    await fixture.query(
      'UPDATE motion_jobs SET "assetId" = $1::uuid WHERE "id" = $2::uuid',
      [promotedId, job.id],
    );
    await fixture.query('DELETE FROM motion_candidates WHERE "jobId" = $1::uuid', [job.id]);
    await fixture.query("COMMIT");
  } catch (error) {
    await fixture.query("ROLLBACK").catch(() => {});
    if (reading) await reading.catch(() => {});
    throw error;
  }
  const bytes = await reading;
  assert.equal(
    bytes?.equals(clip),
    true,
    "a playback racing promotion must still serve the promoted clip",
  );
  assert.equal(
    (await store.readMotionBytes(seed.subject.id, seed.revisionId, job.id, "clip"))?.equals(clip),
    true,
  );
});

/**
 * AC-3 stored: a restore moves the slot back to the original photo and keeps
 * the promoted asset, its bytes and the job's reference.
 */
databaseCase("AC-3 a restore moves the slot back and keeps the promoted asset row", async (t) => {
  const { fixture, store } = await context(t);
  const { seed, job, clip, generatedId } = await promoted(store, "Stored restore");
  const restored = await store.chooseMotion(
    seed.subject.id,
    seed.revisionId,
    job.id,
    { action: "restore", expectedAssetId: generatedId },
  );
  assert.equal(restored.slots.Hook, seed.stills.Hook);
  assert.equal(await slotAssetId(fixture, seed.revisionId, "Hook"), seed.stills.Hook);
  assert.equal(await promotedAssetId(fixture, job.id), generatedId, "the job keeps its clip");
  assert.equal((await assetRow(fixture, generatedId)).stored, clip.length);
  assert.equal(
    (await store.readMotionBytes(seed.subject.id, seed.revisionId, job.id, "clip"))?.equals(clip),
    true,
  );
  // The promoted asset still lists with its derived provenance after the
  // restore, beside the original source row which is untouched.
  const library = await store.listMedia(seed.subject.id);
  const promotedAsset = library.find((asset) => asset.id === generatedId);
  assert.deepEqual(promotedAsset.generated, {
    jobId: job.id,
    sourceAssetId: seed.stills.Hook,
    revisionId: seed.revisionId,
    beat: "Hook",
    workflow: "wan22-i2v-v1",
  });
  assert.equal("generated" in library.find((asset) => asset.id === seed.stills.Hook), false);
});

/**
 * AC-9 across connections: two independent pools racing one use serialize on
 * the topic row, so exactly one promotes and only one derived asset is stored.
 */
databaseCase("AC-9 two connections racing one use promote exactly once", async (t) => {
  const { fixture, first, second } = await twoConnections(t);
  const seed = await perBeatStills(first, { title: "Racing promotion across pools" });
  const { job } = await readyBeatMotion(first, seed, "Hook");
  const [one, two] = await Promise.all([
    first.chooseMotion(seed.subject.id, seed.revisionId, job.id, chooseUse(seed.stills.Hook)),
    second.chooseMotion(seed.subject.id, seed.revisionId, job.id, chooseUse(seed.stills.Hook)),
  ]);
  const winners = [one, two].filter((result) => result !== null && result.conflict !== true);
  assert.equal(winners.length, 1, "one connection must promote the clip");
  assert.deepEqual([one, two].filter((result) => result?.conflict === true), [conflict]);
  const generatedId = winners[0].slots.Hook;
  // One derived asset row exists for the topic, one job holds it and one slot
  // names it.
  const { rows } = await fixture.query(
    `SELECT a."id" FROM media_assets a
       JOIN motion_jobs j ON j."assetId" = a."id"
      WHERE a."topicId" = $1::uuid`,
    [seed.subject.id],
  );
  assert.deepEqual(rows, [{ id: generatedId }]);
  assert.equal(await promotedAssetId(fixture, job.id), generatedId);
  assert.equal(await slotAssetId(fixture, seed.revisionId, "Hook"), generatedId);
  // Both pools agree on the one promotion and serve the same clip.
  for (const store of [first, second]) {
    const library = await store.listMedia(seed.subject.id);
    assert.equal(library.filter((asset) => asset.generated !== undefined).length, 1);
    assert.equal(
      (await store.readMotionBytes(seed.subject.id, seed.revisionId, job.id, "clip"))?.equals(
        MOTION_CLIP_BYTES,
      ),
      true,
    );
  }
});

/**
 * AC-10 stored: no revision of the topic, the archived-free Color head or a
 * Documentary board included, ever holds the derived asset in a slot.
 */
databaseCase("AC-10 no generic setMedia ever stores a derived asset in a slot", async (t) => {
  const { fixture, store } = await context(t);
  const { seed, generatedId } = await promoted(store, "Guarded slots");
  const refusals = [
    [seed.revisionId, "Hook"],
    [seed.revisionId, "Change"],
    [seed.revisionId, "Audio"],
  ];
  for (const [revisionId, slot] of refusals) {
    assert.deepEqual(
      await store.setMedia(seed.subject.id, revisionId, { slot, assetId: generatedId }),
      conflict,
    );
  }
  const { rows } = await fixture.query(
    'SELECT "revisionId", "slot" FROM media_slots WHERE "assetId" = $1::uuid',
    [generatedId],
  );
  assert.deepEqual(
    rows,
    [{ revisionId: seed.revisionId, slot: "Hook" }],
    "only the confirmed choice ever assigned the derived clip",
  );
});
