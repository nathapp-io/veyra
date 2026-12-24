/**
 * Motion lease, finish and candidate bytes in PostgreSQL, against the
 * disposable database named by VEYRA_TEST_DATABASE_URL. The shared cases are
 * the same ones the memory suite runs; the cases below add the stored rows,
 * two independent connections and reopening the store, which only PostgreSQL
 * can assert.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { NestFactory } from "@nestjs/core";
import { TopicStorageModule } from "../../dist/modules/topics/topic-storage.module.js";
import { TOPIC_STORE } from "../../dist/modules/topics/topic-store.js";
import {
  MOTION_CLIP,
  MOTION_CLIP_BYTES,
  MOTION_LEASE_MS,
  claimedMotion,
  sharedMotionLeaseCases,
} from "../motion-lease-cases.mjs";
import { motionBody, motionSeed } from "../motion-queue-cases.mjs";
import { JPEG, PNG, mediaOf } from "../preview-store-cases.mjs";
import { createClock } from "../render-store-cases.mjs";
import { conflict } from "../revision-cases.mjs";
import { createTopicFixture, databaseSkipReason } from "./fixtures.mjs";

const databaseCase = (name, fn) => test(name, { skip: databaseSkipReason() }, fn);

async function context(t, fixture, clock = createClock()) {
  fixture ??= await createTopicFixture({ schema: `motion lease "quoted" ${randomUUID().slice(0, 8)}` });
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
  const fixture = await createTopicFixture({ schema: `motion lease race ${randomUUID().slice(0, 8)}` });
  t.after(() => fixture.close());
  const clock = createClock();
  return {
    fixture,
    clock,
    first: await connection(t, fixture, clock),
    second: await connection(t, fixture, clock),
  };
}

for (const [acceptance, name, scenario] of sharedMotionLeaseCases) {
  databaseCase(`${acceptance} ${name} in PostgreSQL`, async (t) => {
    const { store, clock } = await context(t);
    await scenario(store, clock);
  });
}

/** Every stored motion job of one topic, in insertion order, without bytes. */
async function motionRows(fixture, topicId) {
  const { rows } = await fixture.query(
    `SELECT "id", "revisionId", "beat", "sourceAssetId", "direction", "seed", "workflow",
            "requestId", "state", "assetId", "lease", "leaseExpiresAt"
       FROM motion_jobs WHERE "topicId" = $1::uuid ORDER BY seq`,
    [topicId],
  );
  return rows;
}

/** The stored candidate row of one job as a hex string, or null for none. */
async function candidateHex(fixture, jobId) {
  const { rows } = await fixture.query(
    `SELECT encode(bytes, 'hex') AS hex, octet_length(bytes) AS bytes
       FROM motion_candidates WHERE "jobId" = $1::uuid`,
    [jobId],
  );
  return rows.length === 0 ? null : rows[0];
}

/** How long after it was queued a job's stored lease deadline falls, in ms. */
async function leaseOffsetMs(fixture, jobId) {
  const { rows } = await fixture.query(
    `SELECT extract(epoch from ("leaseExpiresAt" - "createdAt")) * 1000 AS offset
       FROM motion_jobs WHERE "id" = $1::uuid`,
    [jobId],
  );
  assert.equal(rows.length, 1, "the reported motion job row must exist");
  return Number(rows[0].offset);
}

/**
 * AC-3 across connections: the advisory selection lock, the topic row and the
 * job row decide which of two independent pools receives the one lease of a
 * queued job.
 */
databaseCase("AC-3 two connections claiming one queued job grant one lease", async (t) => {
  const { fixture, first, second } = await twoConnections(t);
  const seed = await motionSeed(first, { title: "One lease across pools" });
  const queued = await first.queueMotion(seed.subject.id, seed.revisionId, motionBody(seed, "Hook"));
  const [one, two] = await Promise.all([first.claimMotion(), second.claimMotion()]);
  const granted = [one, two].filter((claim) => claim !== null);
  assert.equal(granted.length, 1, "one connection must receive the only lease");
  assert.equal(granted[0].id, queued.id);
  assert.deepEqual(granted[0].image, { mime: PNG, base64: mediaOf(PNG).base64 });
  // The stored attempt is running under that lease for a full twenty minutes.
  const row = (await motionRows(fixture, seed.subject.id))[0];
  assert.equal(row.state, "running");
  assert.equal(row.lease, granted[0].lease);
  assert.equal(await leaseOffsetMs(fixture, queued.id), MOTION_LEASE_MS);
  // Both connections see the one running job and neither has anything to claim.
  for (const store of [first, second]) {
    assert.deepEqual((await store.readMotion(seed.subject.id, seed.revisionId)).jobs, [
      { ...queued, state: "running" },
    ]);
    assert.equal(await store.claimMotion(), null);
  }
});

/**
 * AC-5 stored: claimMotion reconciles an expired attempt without any read in
 * between, so the row itself is interrupted with no lease left.
 */
databaseCase("AC-5 claimMotion stores an expired attempt interrupted without a prior read", async (t) => {
  const { fixture, store, clock } = await context(t);
  clock.set(Date.UTC(2024, 6, 1, 8));
  const { seed, job, claim } = await claimedMotion(store, { title: "Reconciled in storage" });
  assert.equal((await motionRows(fixture, seed.subject.id))[0].state, "running");
  clock.advance(MOTION_LEASE_MS);
  // No readMotion has happened: the claim itself reconciles the expired row.
  assert.equal(await store.claimMotion(), null);
  const row = (await motionRows(fixture, seed.subject.id))[0];
  assert.deepEqual(
    { state: row.state, lease: row.lease, leaseExpiresAt: row.leaseExpiresAt },
    { state: "interrupted", lease: null, leaseExpiresAt: null },
  );
  // The expired lease can never finish the stored interrupted row.
  assert.deepEqual(
    await store.finishMotion(job.id, { lease: claim.lease, clipBase64: MOTION_CLIP }),
    conflict,
  );
  assert.equal(await candidateHex(fixture, job.id), null);
});

/**
 * B3: expiry reconciliation racing queue admission. A queue admission holds
 * the topic row and then the expired attempt row; the claim's reconciliation
 * must take the topic row first as well, or one transaction waits on the
 * topic while the other waits on the attempt row and PostgreSQL aborts one as
 * a deadlock.
 */
databaseCase("B3 expiry reconciliation and queue admission never deadlock", async (t) => {
  const { fixture, store, clock } = await context(t);
  clock.set(Date.UTC(2024, 6, 30, 9));
  const seed = await motionSeed(store, { title: "Reconciliation lock order" });
  const hook = await store.queueMotion(seed.subject.id, seed.revisionId, motionBody(seed, "Hook"));
  const setup = await store.queueMotion(seed.subject.id, seed.revisionId, motionBody(seed, "Setup"));
  const first = await store.claimMotion();
  assert.equal(first.id, hook.id);
  // The Hook attempt reaches its deadline while the Setup job stays queued.
  clock.advance(MOTION_LEASE_MS);

  // A concurrent admission takes the topic row, then locks the expired attempt
  // row the way queueMotion's reconciliation does.
  await fixture.query("BEGIN");
  await fixture.query('SELECT "id" FROM topics WHERE "id" = $1::uuid FOR UPDATE', [
    seed.subject.id,
  ]);
  let waiting;
  try {
    waiting = store.claimMotion();
    // Let the claim reach the topic lock (real PostgreSQL) or the stand-in's
    // serialized transaction (PGlite) before the admission locks the row.
    await new Promise((resolve) => setTimeout(resolve, 100));
    await fixture.query(
      'UPDATE motion_jobs SET "state" = \'running\' WHERE "id" = $1::uuid',
      [hook.id],
    );
    await fixture.query("COMMIT");
  } catch (error) {
    await fixture.query("ROLLBACK").catch(() => {});
    if (waiting) await waiting.catch(() => {});
    throw error;
  }
  const claim = await waiting;
  assert.ok(claim !== null, "the queued Setup job is claimable after the wait");
  assert.equal(claim.id, setup.id);
  const rows = await motionRows(fixture, seed.subject.id);
  assert.deepEqual(
    rows.map((row) => [row.id, row.state]),
    [
      [hook.id, "interrupted"],
      [setup.id, "running"],
    ],
  );
});

/**
 * AC-2 stored: a stale queued job is stored as failed before its bytes are
 * exposed, and the next eligible job is leased instead.
 */
databaseCase("AC-2 a stale queued job is stored failed and the eligible one leased", async (t) => {
  const { fixture, store } = await context(t);
  const seed = await motionSeed(store, {
    title: "Stale stored motion",
    visuals: [PNG, JPEG, PNG, JPEG, PNG],
  });
  const staleBody = motionBody(seed, "Hook");
  const eligibleBody = motionBody(seed, "Setup");
  const stale = await store.queueMotion(seed.subject.id, seed.revisionId, staleBody);
  const eligible = await store.queueMotion(seed.subject.id, seed.revisionId, eligibleBody);
  // The Hook still is replaced after admission, so its queued job is stale.
  const replacement = await store.importMedia(seed.subject.id, mediaOf(PNG, "replaced.png"));
  await store.setMedia(seed.subject.id, seed.revisionId, { slot: "Hook", assetId: replacement.id });

  const claim = await store.claimMotion();
  assert.equal(claim.id, eligible.id);
  assert.deepEqual(claim.image, { mime: JPEG, base64: mediaOf(JPEG).base64 });
  const rows = await motionRows(fixture, seed.subject.id);
  assert.deepEqual(
    rows.map((row) => [row.id, row.state, row.lease === null, row.leaseExpiresAt === null]),
    [
      [stale.id, "failed", true, true],
      [eligible.id, "running", false, false],
    ],
  );
  // The leased row keeps every frozen input of its admission.
  const leased = rows[1];
  assert.deepEqual(
    {
      beat: leased.beat,
      sourceAssetId: leased.sourceAssetId,
      direction: leased.direction,
      seed: leased.seed,
      workflow: leased.workflow,
      requestId: leased.requestId,
    },
    {
      beat: "Setup",
      sourceAssetId: seed.visuals[1],
      direction: eligible.direction,
      seed: eligible.seed,
      workflow: "wan22-i2v-v1",
      requestId: eligibleBody.requestId,
    },
  );
});

/**
 * AC-7 across connections: two finishes of one lease serialize on the job row,
 * so exactly one stores the terminal outcome and the other conflicts.
 */
databaseCase("AC-7 two connections finishing one lease store one terminal outcome", async (t) => {
  const { fixture, first, second } = await twoConnections(t);
  const seed = await motionSeed(first, { title: "Finished once across pools" });
  const queued = await first.queueMotion(seed.subject.id, seed.revisionId, motionBody(seed, "Hook"));
  const claim = await first.claimMotion();
  assert.equal(claim.id, queued.id);
  const [one, two] = await Promise.all([
    first.finishMotion(queued.id, { lease: claim.lease, clipBase64: MOTION_CLIP }),
    second.finishMotion(queued.id, { lease: claim.lease, clipBase64: null }),
  ]);
  const finished = [one, two].filter((result) => result.conflict !== true);
  assert.equal(finished.length, 1, "one connection must store the terminal outcome");
  assert.deepEqual([one, two].filter((result) => result.conflict === true), [conflict]);
  const terminal = finished[0].state;
  assert.ok(terminal === "ready" || terminal === "failed", `unexpected state ${terminal}`);
  // One row holds that outcome with no lease, and candidate bytes only exist
  // for a ready job.
  const row = (await motionRows(fixture, seed.subject.id))[0];
  assert.equal(row.state, terminal);
  assert.equal(row.lease, null);
  assert.equal(row.leaseExpiresAt, null);
  const stored = await candidateHex(fixture, queued.id);
  if (terminal === "ready") {
    assert.deepEqual(stored, {
      hex: MOTION_CLIP_BYTES.toString("hex"),
      bytes: MOTION_CLIP_BYTES.length,
    });
    assert.equal((await second.readMotionBytes(seed.subject.id, seed.revisionId, queued.id, "clip"))?.equals(MOTION_CLIP_BYTES), true);
  } else {
    assert.equal(stored, null, "a failed finish stores no candidate");
    assert.equal(await second.readMotionBytes(seed.subject.id, seed.revisionId, queued.id, "clip"), null);
  }
  // Neither pool can finish the job again, and its metadata never carries bytes.
  assert.deepEqual(await first.finishMotion(queued.id, { lease: claim.lease, clipBase64: MOTION_CLIP }), conflict);
  assert.deepEqual(await second.finishMotion(queued.id, { lease: claim.lease, clipBase64: null }), conflict);
  const view = await first.readMotion(seed.subject.id, seed.revisionId);
  assert.deepEqual(Object.keys(view.jobs[0]).sort(), [
    "assetId",
    "beat",
    "direction",
    "id",
    "revisionId",
    "seed",
    "sourceAssetId",
    "state",
    "workflow",
  ]);
});

/**
 * AC-11 stored: the candidate clip is written with the ready state, the
 * metadata read never selects it, and both kinds read back byte for byte.
 */
databaseCase("AC-11 a ready finish stores the exact clip and leaves the metadata read without it", async (t) => {
  const { fixture, store } = await context(t);
  const { seed, job, claim } = await claimedMotion(store, { title: "Stored clip" });
  const finished = await store.finishMotion(job.id, { lease: claim.lease, clipBase64: MOTION_CLIP });
  assert.deepEqual(finished, { ...job, state: "ready" });
  const stored = await candidateHex(fixture, job.id);
  assert.deepEqual(stored, {
    hex: MOTION_CLIP_BYTES.toString("hex"),
    bytes: MOTION_CLIP_BYTES.length,
  });
  // No metadata read selects the candidate bytes: the projection carries the
  // nine job fields and nothing else.
  const view = await store.readMotion(seed.subject.id, seed.revisionId);
  assert.equal(JSON.stringify(view).includes("bytes"), false, "no metadata read carries bytes");
  assert.deepEqual(view.jobs, [finished]);
  // The source still and the candidate clip read back exactly.
  assert.equal(
    (await store.readMotionBytes(seed.subject.id, seed.revisionId, job.id, "source"))?.equals(
      Buffer.from(mediaOf(PNG).base64, "base64"),
    ),
    true,
  );
  assert.equal(
    (await store.readMotionBytes(seed.subject.id, seed.revisionId, job.id, "clip"))?.equals(
      MOTION_CLIP_BYTES,
    ),
    true,
  );
});

/**
 * AC-11 durable: the ready clip, its still and the state survive reopening
 * PostgreSQL, so a second store serves the same bytes the finish stored.
 */
databaseCase("AC-11 a ready clip and its source still survive reopening PostgreSQL", async (t) => {
  const { fixture, store, clock, close } = await context(t);
  const { seed, job, claim } = await claimedMotion(store, { title: "Reopened clip" });
  const finished = await store.finishMotion(job.id, { lease: claim.lease, clipBase64: MOTION_CLIP });
  assert.equal(finished.state, "ready");
  const view = await store.readMotion(seed.subject.id, seed.revisionId);
  assert.deepEqual(view.jobs, [finished]);
  await close();

  const reopened = (await context(t, fixture, clock)).store;
  assert.deepEqual(await reopened.readMotion(seed.subject.id, seed.revisionId), view);
  assert.equal(
    (await reopened.readMotionBytes(seed.subject.id, seed.revisionId, job.id, "clip"))?.equals(
      MOTION_CLIP_BYTES,
    ),
    true,
    "the reopened store must serve the exact clip",
  );
  assert.equal(
    (await reopened.readMotionBytes(seed.subject.id, seed.revisionId, job.id, "source"))?.equals(
      Buffer.from(mediaOf(PNG).base64, "base64"),
    ),
    true,
  );
  // The finished job holds no lease in storage, so its old lease never finishes
  // it again after the reopen.
  const rows = await motionRows(fixture, seed.subject.id);
  assert.deepEqual(
    { state: rows[0].state, lease: rows[0].lease, leaseExpiresAt: rows[0].leaseExpiresAt },
    { state: "ready", lease: null, leaseExpiresAt: null },
  );
  assert.deepEqual(
    await reopened.finishMotion(job.id, { lease: claim.lease, clipBase64: null }),
    conflict,
  );
});

/**
 * AC-14 across connections: a source change committed while a worker renders
 * is never replaced by its successful finish, in storage or in the saved view.
 */
databaseCase("AC-14 a successful finish across pools never replaces the new slot", async (t) => {
  const { fixture, first, second } = await twoConnections(t);
  const seed = await motionSeed(first, { title: "Changed source across pools" });
  const queued = await first.queueMotion(seed.subject.id, seed.revisionId, motionBody(seed, "Hook"));
  const claim = await first.claimMotion();
  assert.equal(claim.id, queued.id);
  // A second pool assigns another still to the beat while the attempt runs.
  const replacement = await second.importMedia(seed.subject.id, mediaOf(JPEG, "replacement.jpg"));
  const moved = await second.setMedia(seed.subject.id, seed.revisionId, {
    slot: "Hook",
    assetId: replacement.id,
  });
  assert.equal(moved.slots.Hook, replacement.id);
  // The finish stores its clip and leaves the saved slot and the library alone.
  const finished = await first.finishMotion(queued.id, {
    lease: claim.lease,
    clipBase64: MOTION_CLIP,
  });
  assert.deepEqual(finished, { ...queued, state: "ready" });
  assert.equal(finished.assetId, null);
  assert.equal(finished.sourceAssetId, queued.sourceAssetId);
  const slot = await fixture.query(
    'SELECT "assetId" FROM media_slots WHERE "revisionId" = $1::uuid AND "slot" = $2',
    [seed.revisionId, "Hook"],
  );
  assert.deepEqual(slot.rows, [{ assetId: replacement.id }]);
  for (const store of [first, second]) {
    const media = await store.readMedia(seed.subject.id, seed.revisionId);
    assert.equal(media.slots.Hook, replacement.id, "the new selection is never replaced");
    assert.deepEqual(media.assets, moved.assets);
    assert.equal(media.assets.some((asset) => "generated" in asset), false);
  }
  // The frozen still of the job is still its own, and its clip serves from the
  // job, not from the reassigned beat.
  assert.equal(
    (await first.readMotionBytes(seed.subject.id, seed.revisionId, queued.id, "source"))?.equals(
      Buffer.from(mediaOf(PNG).base64, "base64"),
    ),
    true,
  );
  assert.equal(
    (await second.readMotionBytes(seed.subject.id, seed.revisionId, queued.id, "clip"))?.equals(
      MOTION_CLIP_BYTES,
    ),
    true,
  );
});
