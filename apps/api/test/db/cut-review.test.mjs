/**
 * Cut review and decisions in PostgreSQL, against the disposable database
 * named by VEYRA_TEST_DATABASE_URL. The shared cases are the same ones the
 * memory suite runs; the cases below add the stored rows, the additive 0012
 * migration, reopening the store and independent connections.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { NestFactory } from "@nestjs/core";
import { TopicStorageModule } from "../../dist/modules/topics/topic-storage.module.js";
import { TOPIC_STORE } from "../../dist/modules/topics/topic-store.js";
import {
  approvedDecision,
  cutPair,
  eligibleCut,
  feedback,
  queueCut,
  setScript,
  sharedCutReviewCases,
} from "../cut-review-cases.mjs";
import { previewSeed } from "../preview-store-cases.mjs";
import { createClock } from "../render-store-cases.mjs";
import { conflict } from "../revision-cases.mjs";
import { createTopicFixture, databaseSkipReason } from "./fixtures.mjs";

const databaseCase = (name, fn) => test(name, { skip: databaseSkipReason() }, fn);

const migrationSql = (name) =>
  readFile(new URL(`../../prisma/migrations/${name}/migration.sql`, import.meta.url), "utf8");

/** Every migration that exists before the preview decision table. */
const MIGRATIONS_THROUGH_0011 = [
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

/** One application connection over the fixture's schema and shared clock. */
async function connection(t, fixture, clock, options = {}) {
  const app = await NestFactory.createApplicationContext(
    TopicStorageModule.register(
      { databaseUrl: fixture.url },
      { now: clock.now, ...options },
    ),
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

/**
 * The PGlite wire stand-in has one session: a second connection blocks until
 * an open transaction commits, so a case that needs two sessions overlapping
 * cannot run against it. Real PostgreSQL runs it unchanged.
 */
async function singleSessionStandIn(fixture) {
  const { rows } = await fixture.query("SELECT version() AS version");
  return /wasm32|emscripten/i.test(String(rows[0]?.version ?? ""));
}

async function context(t, fixture, clock = createClock()) {
  fixture ??= await createTopicFixture({
    schema: `cut review "${randomUUID().slice(0, 8)}"`,
  });
  if (!fixture.registered) {
    fixture.registered = true;
    t.after(() => fixture.close());
  }
  const connectionHandle = await connection(t, fixture, clock);
  return {
    fixture,
    clock,
    store: connectionHandle.store,
    close: connectionHandle.close,
  };
}

for (const [acceptance, name, scenario] of sharedCutReviewCases) {
  databaseCase(`${acceptance} ${name} in PostgreSQL`, async (t) => {
    const { store, clock } = await context(t);
    await scenario(store, clock);
  });
}

/**
 * 0012 is additive: a preview job and its artifact pair stored before it
 * exists keep their rows, and the preserved ready cut starts undecided and can
 * be decided once the table is applied.
 */
databaseCase("0012 preview decisions is additive and existing jobs start undecided", async (t) => {
  // Today's store also reads the attempt count 0014 adds to the job rows.
  const fixture = await createTopicFixture({
    // Today's store reads the topic columns, so the later brand column comes along.
    migrate: migrateThrough([...MIGRATIONS_THROUGH_0011, "0014_preview_attempts", "0025_brand_profiles"]),
  });
  t.after(() => fixture.close());
  const { store } = await context(t, fixture);
  const seed = await previewSeed(store, { title: "Existing ready cut" });
  await setScript(store, seed, "Approved");
  const queued = await queueCut(store, seed, { kind: "silent" });
  const claim = await store.claimPreview();
  assert.equal(claim?.id, queued.id);
  const pair = cutPair();
  const ready = await store.finishPreview(queued.id, {
    lease: claim.lease,
    mp4: pair.mp4,
    vtt: pair.vtt,
  });
  assert.equal(ready?.state, "ready");
  const videoBefore = await store.readRevisions(seed.subject.id, "Video");
  const postBefore = await store.readRevisions(seed.subject.id, "Post");

  // The decision table exists only from 0012.
  await assert.rejects(fixture.query('SELECT "jobId" FROM preview_decisions'), {
    code: "42P01",
  });

  await fixture.query(await migrationSql("0012_preview_decisions"));

  // The existing job and its artifacts survive, and it starts undecided.
  const storedJob = await fixture.query(
    'SELECT id::text AS id, state, error, lease, "leaseExpiresAt" FROM preview_jobs WHERE id = $1::uuid',
    [queued.id],
  );
  assert.deepEqual(storedJob.rows, [
    { id: queued.id, state: "ready", error: null, lease: null, leaseExpiresAt: null },
  ]);
  const artifacts = await fixture.query(
    'SELECT kind, octet_length(bytes)::int AS bytes FROM preview_artifacts WHERE "jobId" = $1::uuid ORDER BY kind',
    [queued.id],
  );
  assert.deepEqual(artifacts.rows, [
    { kind: "captions", bytes: pair.vttBytes.length },
    { kind: "video", bytes: pair.mp4Bytes.length },
  ]);
  assert.deepEqual(await store.readCutReview(seed.subject.id, seed.revisionId, queued.id), {
    topicId: seed.subject.id,
    revisionId: seed.revisionId,
    jobId: queued.id,
    decision: null,
    canDecide: true,
    canExport: false,
    blockedBy: null,
  });

  const written = await store.decideCut(
    seed.subject.id,
    seed.revisionId,
    queued.id,
    approvedDecision,
  );
  assert.equal(written?.decision?.status, "Approved");
  assert.deepEqual(await store.readRevisions(seed.subject.id, "Video"), videoBefore);
  assert.deepEqual(await store.readRevisions(seed.subject.id, "Post"), postBefore);
});

/** The stored decision row and reopening the store keep the exact decision. */
databaseCase("stored cut decisions keep their normalized payload and survive reopening", async (t) => {
  const { fixture, store, clock, close } = await context(t);
  const { seed, job } = await eligibleCut(store, "Stored decision");
  const written = await store.decideCut(seed.subject.id, seed.revisionId, job.id, {
    status: "Changes requested",
    positionMs: 12_340,
    note: "  Hold the result longer  ",
  });
  assert.deepEqual(written?.decision, {
    status: "Changes requested",
    positionMs: 12_340,
    note: "Hold the result longer",
  });
  const rows = await fixture.query(
    'SELECT "jobId"::text AS "jobId", status, note, "positionMs" FROM preview_decisions WHERE "jobId" = $1::uuid',
    [job.id],
  );
  assert.deepEqual(rows.rows, [
    {
      jobId: job.id,
      status: "Changes requested",
      note: "Hold the result longer",
      positionMs: 12_340,
    },
  ]);

  await close();
  const reopened = (await context(t, fixture, clock)).store;
  assert.deepEqual(
    await reopened.readCutReview(seed.subject.id, seed.revisionId, job.id),
    written,
  );

  // Approval stores no note and no position, exactly as the contract omits them.
  const second = await eligibleCut(reopened, "Stored approval");
  await reopened.decideCut(
    second.seed.subject.id,
    second.seed.revisionId,
    second.job.id,
    approvedDecision,
  );
  const approvedRow = await fixture.query(
    'SELECT status, note, "positionMs" FROM preview_decisions WHERE "jobId" = $1::uuid',
    [second.job.id],
  );
  assert.deepEqual(approvedRow.rows, [
    { status: "Approved", note: null, positionMs: null },
  ]);
});

/** 0012 schema backstop: impossible decision rows are refused by PostgreSQL. */
databaseCase("0012 refuses malformed preview decisions", async (t) => {
  const { fixture, store } = await context(t);
  const { seed, job } = await eligibleCut(store, "Schema backstop decision");
  // Each statement runs on its own session: a refused statement must never
  // decide what the next one observes.
  const insert = async (status, note, positionMs) => {
    const client = await fixture.connectObserver();
    try {
      await client.query(`SET search_path TO "${fixture.schema.replaceAll('"', '""')}"`);
      return await client.query(
        'INSERT INTO preview_decisions ("jobId", status, note, "positionMs") VALUES ($1::uuid, $2, $3, $4)',
        [job.id, status, note, positionMs],
      );
    } finally {
      await client.end();
    }
  };
  const invalid = [
    ["In review", null, null],
    ["Approved", "note", null],
    ["Approved", null, 123],
    ["Changes requested", null, 100],
    ["Changes requested", "note", null],
    ["Changes requested", "note", -1],
    ["Changes requested", "note", 2_147_483_648],
    ["Changes requested", "x".repeat(501), 100],
  ];
  for (const [status, note, positionMs] of invalid) {
    await assert.rejects(
      insert(status, note, positionMs),
      (error) => error.code === "23514" || error.code === "22003",
      `${status} ${note} ${positionMs} must be refused`,
    );
  }
  // The valid row is accepted and projected by the store.
  await insert("Changes requested", "Hold the result longer", 12_340);
  const review = await store.readCutReview(seed.subject.id, seed.revisionId, job.id);
  assert.deepEqual(review.decision, {
    status: "Changes requested",
    note: "Hold the result longer",
    positionMs: 12_340,
  });
  assert.equal(review.canDecide, false);
  assert.equal(review.canExport, false);
  assert.equal(review.blockedBy, null);
});

/**
 * AC-11 across connections: two independent pools race one cut, the topic
 * lock serializes them and exactly one decision is stored.
 */
databaseCase("AC-11 two connections deciding one cut store exactly one decision", async (t) => {
  const fixture = await createTopicFixture({
    schema: `cut race ${randomUUID().slice(0, 8)}`,
  });
  t.after(() => fixture.close());
  const clock = createClock();
  const first = (await connection(t, fixture, clock)).store;
  const second = (await connection(t, fixture, clock)).store;
  const { seed, job } = await eligibleCut(first, "Concurrent database decisions");
  const results = await Promise.all([
    first.decideCut(seed.subject.id, seed.revisionId, job.id, approvedDecision),
    second.decideCut(seed.subject.id, seed.revisionId, job.id, feedback(12_340)),
  ]);
  const winners = results.filter(
    (result) => result !== null && result.conflict !== true && result.invalidPosition !== true,
  );
  assert.equal(winners.length, 1, "one connection must store the decision");
  assert.deepEqual(results.filter((result) => result?.conflict === true), [conflict]);
  const rows = await fixture.query(
    'SELECT status, note, "positionMs" FROM preview_decisions WHERE "jobId" = $1::uuid',
    [job.id],
  );
  assert.equal(rows.rows.length, 1, "only one decision row may exist");
  for (const store of [first, second]) {
    assert.deepEqual(
      await store.readCutReview(seed.subject.id, seed.revisionId, job.id),
      winners[0],
    );
  }
});

/**
 * AC-14 across connections, finish before the eligibility query: the second
 * session commits B ready and the later decision of A conflicts.
 */
databaseCase("AC-14 a finish committed before the eligibility query supersedes A", async (t) => {
  const fixture = await createTopicFixture({
    schema: `cut order ${randomUUID().slice(0, 8)}`,
  });
  t.after(() => fixture.close());
  const clock = createClock();
  const first = (await connection(t, fixture, clock)).store;
  const second = (await connection(t, fixture, clock)).store;
  const { seed, job } = await eligibleCut(first, "Finish before query");
  const queuedB = await queueCut(first, seed, { kind: "silent" });
  const claim = await first.claimPreview();
  assert.equal(claim?.id, queuedB.id);
  const pair = cutPair();
  const readyB = await second.finishPreview(queuedB.id, {
    lease: claim.lease,
    mp4: pair.mp4,
    vtt: pair.vtt,
  });
  assert.equal(readyB?.state, "ready");
  assert.deepEqual(
    await first.decideCut(seed.subject.id, seed.revisionId, job.id, approvedDecision),
    conflict,
  );
  const reviewA = await first.readCutReview(seed.subject.id, seed.revisionId, job.id);
  assert.equal(reviewA.blockedBy, "superseded");
  assert.equal(reviewA.decision, null);
  assert.equal(reviewA.canDecide, false);
  assert.equal(reviewA.canExport, false);
  const reviewB = await second.readCutReview(seed.subject.id, seed.revisionId, readyB.id);
  assert.equal(reviewB.blockedBy, null);
  assert.equal(reviewB.canDecide, true);
  assert.equal(reviewB.decision, null);
});

/**
 * AC-14 across connections, finish after the eligibility query: A pauses right
 * after its ordered eligibility query while the second session publishes B
 * ready and commits; A then resumes and its decision must still be accepted.
 * A later reader sees B as the newer ready cut and A superseded.
 */
databaseCase("AC-14 a finish committed after the eligibility query retains A's decision", async (t) => {
  const fixture = await createTopicFixture({
    schema: `cut later ${randomUUID().slice(0, 8)}`,
  });
  t.after(() => fixture.close());
  if (await singleSessionStandIn(fixture)) {
    t.skip("needs two overlapping PostgreSQL sessions; the PGlite stand-in serializes sessions");
    return;
  }
  const clock = createClock();
  const reached = Promise.withResolvers();
  const resume = Promise.withResolvers();
  let pauseAtQuery = false;
  const first = (
    await connection(t, fixture, clock, {
      afterCutEligibilityQuery: async () => {
        if (!pauseAtQuery) return;
        reached.resolve();
        await resume.promise;
      },
    })
  ).store;
  const second = (await connection(t, fixture, clock)).store;
  const { seed, job } = await eligibleCut(first, "Finish after query");
  const queuedB = await queueCut(first, seed, { kind: "silent" });
  const claim = await first.claimPreview();
  assert.equal(claim?.id, queuedB.id);
  const pair = cutPair();

  // A's decision reaches its ordered eligibility query and pauses there.
  pauseAtQuery = true;
  const deciding = first.decideCut(
    seed.subject.id,
    seed.revisionId,
    job.id,
    approvedDecision,
  );
  await reached.promise;
  // The second session publishes B while A's transaction is still open.
  const readyB = await second.finishPreview(queuedB.id, {
    lease: claim.lease,
    mp4: pair.mp4,
    vtt: pair.vtt,
  });
  assert.equal(readyB?.state, "ready");
  assert.equal(readyB?.id, queuedB.id);
  resume.resolve();
  const accepted = await deciding;
  assert.equal(accepted?.decision?.status, "Approved");
  assert.equal(accepted?.blockedBy, null);
  assert.equal(accepted?.canDecide, false);
  assert.equal(accepted?.canExport, true);

  // Every later read observes the accepted decision on superseded A and the
  // newer ready cut B still undecided.
  for (const store of [first, second]) {
    assert.deepEqual(
      await store.readCutReview(seed.subject.id, seed.revisionId, job.id),
      {
        topicId: seed.subject.id,
        revisionId: seed.revisionId,
        jobId: job.id,
        decision: approvedDecision,
        canDecide: false,
        canExport: false,
        blockedBy: "superseded",
      },
    );
    const reviewB = await store.readCutReview(seed.subject.id, seed.revisionId, readyB.id);
    assert.equal(reviewB.blockedBy, null);
    assert.equal(reviewB.decision, null);
    assert.equal(reviewB.canDecide, true);
    assert.equal(reviewB.canExport, false);
  }
});

/**
 * AC-14 with the topic lock as the barrier around the query: the finish of B
 * commits on the fixture session while the store waits for the topic lock, so
 * the eligibility query runs after that commit and sees B ready.
 */
databaseCase("AC-14 the eligibility query counts a finish committed behind the barrier", async (t) => {
  const { fixture, store } = await context(t);
  const { seed, job } = await eligibleCut(store, "Barrier finish before query");
  const queuedB = await queueCut(store, seed, { kind: "silent" });
  const claim = await store.claimPreview();
  assert.equal(claim?.id, queuedB.id);
  const pair = cutPair();
  let deciding;
  try {
    await fixture.query("BEGIN");
    await fixture.query(
      'SELECT "id" FROM topics WHERE "id" = $1::uuid FOR UPDATE',
      [seed.subject.id],
    );
    deciding = store.decideCut(
      seed.subject.id,
      seed.revisionId,
      job.id,
      approvedDecision,
    );
    // The second session commits the ready state and both artifacts.
    await fixture.query(
      'UPDATE preview_jobs SET state = $2, error = NULL, lease = NULL, "leaseExpiresAt" = NULL WHERE id = $1::uuid',
      [queuedB.id, "ready"],
    );
    await fixture.query(
      'INSERT INTO preview_artifacts ("topicId", "jobId", kind, bytes) VALUES ($1::uuid, $2::uuid, $3, $4), ($1::uuid, $2::uuid, $5, $6)',
      [seed.subject.id, queuedB.id, "video", pair.mp4Bytes, "captions", pair.vttBytes],
    );
    await fixture.query("COMMIT");
  } catch (error) {
    await fixture.query("ROLLBACK").catch(() => {});
    if (deciding) await deciding.catch(() => {});
    throw error;
  }
  assert.deepEqual(await deciding, conflict);
  const review = await store.readCutReview(seed.subject.id, seed.revisionId, job.id);
  assert.equal(review.blockedBy, "superseded");
  assert.equal(review.decision, null);
});
