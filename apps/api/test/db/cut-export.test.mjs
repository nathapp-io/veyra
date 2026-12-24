/**
 * Cut export in PostgreSQL, against the disposable database named by
 * VEYRA_TEST_DATABASE_URL. The shared cases are the same ones the memory
 * suite runs; the cases below add the stored artifact rows, a second
 * connection, reopening the store and the deterministic finish/export race.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { NestFactory } from "@nestjs/core";
import { TopicStorageModule } from "../../dist/modules/topics/topic-storage.module.js";
import { TOPIC_STORE } from "../../dist/modules/topics/topic-store.js";
import { markerPair, sharedCutExportCases } from "../cut-export-cases.mjs";
import {
  approvedDecision,
  eligibleCut,
  queueCut,
} from "../cut-review-cases.mjs";
import { createClock } from "../render-store-cases.mjs";
import { conflict } from "../revision-cases.mjs";
import { createTopicFixture, databaseSkipReason } from "./fixtures.mjs";

const databaseCase = (name, fn) => test(name, { skip: databaseSkipReason() }, fn);

/** One application connection over the fixture's schema and shared clock. */
async function connection(t, fixture, clock) {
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

async function context(t, fixture, clock = createClock()) {
  fixture ??= await createTopicFixture({
    schema: `cut export "${randomUUID().slice(0, 8)}"`,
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

/** Approves one eligible ready cut and asserts the approval allows export. */
async function approve(store, seed, job) {
  const written = await store.decideCut(
    seed.subject.id,
    seed.revisionId,
    job.id,
    approvedDecision,
  );
  assert.equal(written?.decision?.status, "Approved");
  assert.equal(written?.canExport, true);
  return written;
}

for (const [acceptance, name, scenario] of sharedCutExportCases) {
  databaseCase(`${acceptance} ${name} in PostgreSQL`, async (t) => {
    const { store } = await context(t);
    await scenario(store);
  });
}

/**
 * AC-13 with the topic lock as the barrier around the eligibility read: the
 * finish of B commits while A's caption export waits for the lock, so that
 * request's read happens after the commit and conflicts.
 */
databaseCase("AC-13 a finish committed behind the barrier conflicts the waiting export", async (t) => {
  const { fixture, store } = await context(t);
  const pairA = markerPair("A");
  const { seed, job } = await eligibleCut(store, "Barrier finish before export", {
    pair: pairA,
  });
  await approve(store, seed, job);
  const queuedB = await queueCut(store, seed, { kind: "silent" });
  const claim = await store.claimPreview();
  assert.equal(claim?.id, queuedB.id);

  // The video request is served while A is still the last ready cut.
  assert.deepEqual(
    await store.exportCut(seed.subject.id, seed.revisionId, job.id, "video"),
    pairA.mp4Bytes,
  );

  const pairB = markerPair("B");
  let exporting;
  try {
    await fixture.query("BEGIN");
    await fixture.query('SELECT "id" FROM topics WHERE "id" = $1::uuid FOR UPDATE', [
      seed.subject.id,
    ]);
    exporting = store.exportCut(seed.subject.id, seed.revisionId, job.id, "captions");
    // The worker session publishes B and both artifacts, then releases the lock.
    await fixture.query(
      'UPDATE preview_jobs SET state = $2, error = NULL, lease = NULL, "leaseExpiresAt" = NULL WHERE id = $1::uuid',
      [queuedB.id, "ready"],
    );
    await fixture.query(
      'INSERT INTO preview_artifacts ("topicId", "jobId", kind, bytes) VALUES ($1::uuid, $2::uuid, $3, $4), ($1::uuid, $2::uuid, $5, $6)',
      [seed.subject.id, queuedB.id, "video", pairB.mp4Bytes, "captions", pairB.vttBytes],
    );
    await fixture.query("COMMIT");
  } catch (error) {
    await fixture.query("ROLLBACK").catch(() => {});
    if (exporting) await exporting.catch(() => {});
    throw error;
  }
  assert.deepEqual(await exporting, conflict, "the caption request must conflict");

  // A is superseded for both files, and its approval stays readable.
  assert.deepEqual(
    await store.exportCut(seed.subject.id, seed.revisionId, job.id, "video"),
    conflict,
  );
  const reviewA = await store.readCutReview(seed.subject.id, seed.revisionId, job.id);
  assert.equal(reviewA.blockedBy, "superseded");
  assert.equal(reviewA.decision?.status, "Approved");
  assert.equal(reviewA.canExport, false);
  // B exports nothing until it is approved itself.
  const reviewB = await store.readCutReview(seed.subject.id, seed.revisionId, queuedB.id);
  assert.equal(reviewB.decision, null);
  assert.equal(reviewB.canDecide, true);
  assert.deepEqual(
    await store.exportCut(seed.subject.id, seed.revisionId, queuedB.id, "captions"),
    conflict,
  );
  await approve(store, seed, queuedB);
  assert.deepEqual(
    await store.exportCut(seed.subject.id, seed.revisionId, queuedB.id, "captions"),
    pairB.vttBytes,
  );
  assert.deepEqual(
    await store.exportCut(seed.subject.id, seed.revisionId, queuedB.id, "video"),
    pairB.mp4Bytes,
  );
});

/**
 * AC-14 after approval: an approved cut whose stored companion artifact is
 * gone serves neither file, because eligibility is rechecked on every read.
 */
databaseCase("AC-14 a companion artifact removed after approval blocks both exports", async (t) => {
  const { fixture, store } = await context(t);
  const pair = markerPair("A");
  const { seed, job } = await eligibleCut(store, "Captions removed after approval", {
    pair,
  });
  await approve(store, seed, job);
  assert.deepEqual(
    await store.exportCut(seed.subject.id, seed.revisionId, job.id, "video"),
    pair.mp4Bytes,
  );

  const removed = await fixture.query(
    'DELETE FROM preview_artifacts WHERE "jobId" = $1::uuid AND kind = $2',
    [job.id, "captions"],
  );
  assert.equal(removed.rowCount, 1, "exactly the caption row must be removed");
  // The video that is still stored is blocked by its missing companion.
  assert.deepEqual(
    await store.exportCut(seed.subject.id, seed.revisionId, job.id, "video"),
    conflict,
  );
  assert.deepEqual(
    await store.exportCut(seed.subject.id, seed.revisionId, job.id, "captions"),
    conflict,
  );
  const review = await store.readCutReview(seed.subject.id, seed.revisionId, job.id);
  assert.equal(review.blockedBy, "artifacts");
  assert.equal(review.decision?.status, "Approved");
  assert.equal(review.canExport, false);
  assert.equal(review.canDecide, false);

  // The same holds for a video row that disappears under its captions.
  const other = await eligibleCut(store, "Approved without its video", { pair: markerPair("V") });
  await approve(store, other.seed, other.job);
  const dropped = await fixture.query(
    'DELETE FROM preview_artifacts WHERE "jobId" = $1::uuid AND kind = $2',
    [other.job.id, "video"],
  );
  assert.equal(dropped.rowCount, 1, "exactly the video row must be removed");
  assert.deepEqual(
    await store.exportCut(other.seed.subject.id, other.seed.revisionId, other.job.id, "captions"),
    conflict,
  );
  assert.equal(
    (await store.readCutReview(other.seed.subject.id, other.seed.revisionId, other.job.id))
      .blockedBy,
    "artifacts",
  );
});

/** An approved export is served to another connection and after reopening. */
databaseCase("an approved export is served to another connection and after reopening", async (t) => {
  const { fixture, clock, store, close } = await context(t);
  const pair = markerPair("A");
  const { seed, job } = await eligibleCut(store, "Approved export across connections", {
    pair,
  });
  await approve(store, seed, job);

  const second = (await connection(t, fixture, clock)).store;
  assert.deepEqual(
    await second.exportCut(seed.subject.id, seed.revisionId, job.id, "video"),
    pair.mp4Bytes,
  );
  assert.deepEqual(
    await second.exportCut(seed.subject.id, seed.revisionId, job.id, "captions"),
    pair.vttBytes,
  );

  await close();
  const reopened = (await context(t, fixture, clock)).store;
  assert.deepEqual(
    await reopened.exportCut(seed.subject.id, seed.revisionId, job.id, "video"),
    pair.mp4Bytes,
  );
  assert.deepEqual(
    await reopened.exportCut(seed.subject.id, seed.revisionId, job.id, "captions"),
    pair.vttBytes,
  );
  // Serving the artifacts changed neither stored row.
  const rows = await fixture.query(
    'SELECT kind, octet_length(bytes)::int AS bytes FROM preview_artifacts WHERE "jobId" = $1::uuid ORDER BY kind',
    [job.id],
  );
  assert.deepEqual(rows.rows, [
    { kind: "captions", bytes: pair.vttBytes.length },
    { kind: "video", bytes: pair.mp4Bytes.length },
  ]);
});

/**
 * Export never changes what the player and the review read: an exported cut
 * keeps its decision and its eligibility, and a repeated export answers the
 * same bytes.
 */
databaseCase("exportCut leaves the stored cut and its review unchanged", async (t) => {
  const { fixture, store } = await context(t);
  const pair = markerPair("A");
  const { seed, job } = await eligibleCut(store, "Export leaves state alone", { pair });
  await approve(store, seed, job);
  const reviewBefore = await store.readCutReview(seed.subject.id, seed.revisionId, job.id);
  const jobRowBefore = await fixture.query(
    'SELECT state, error, lease, "leaseExpiresAt" FROM preview_jobs WHERE id = $1::uuid',
    [job.id],
  );

  for (let round = 0; round < 2; round += 1) {
    assert.deepEqual(
      await store.exportCut(seed.subject.id, seed.revisionId, job.id, "video"),
      pair.mp4Bytes,
    );
    assert.deepEqual(
      await store.exportCut(seed.subject.id, seed.revisionId, job.id, "captions"),
      pair.vttBytes,
    );
  }
  assert.deepEqual(
    await store.readCutReview(seed.subject.id, seed.revisionId, job.id),
    reviewBefore,
  );
  const jobRowAfter = await fixture.query(
    'SELECT state, error, lease, "leaseExpiresAt" FROM preview_jobs WHERE id = $1::uuid',
    [job.id],
  );
  assert.deepEqual(jobRowAfter.rows, jobRowBefore.rows);
  const decisions = await fixture.query(
    'SELECT status, note, "positionMs" FROM preview_decisions WHERE "jobId" = $1::uuid',
    [job.id],
  );
  assert.deepEqual(decisions.rows, [
    { status: "Approved", note: null, positionMs: null },
  ]);
});
