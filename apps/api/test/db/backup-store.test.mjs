/**
 * Backup and restore in PostgreSQL, against the disposable database named by
 * VEYRA_TEST_DATABASE_URL. Every scenario opens a fresh schema per store, so
 * the two sides of a round trip never share rows; the shared case lists are
 * the same ones the memory suite runs, and the cases after them add the
 * cross-store round trips, the second connection, the overlap and the storage
 * failures.
 */
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import test from "node:test";
import { NestFactory } from "@nestjs/core";
import { TopicStorageModule } from "../../dist/modules/topics/topic-storage.module.js";
import { TOPIC_STORE } from "../../dist/modules/topics/topic-store.js";
import { TopicStorageUnavailableError } from "../../dist/modules/topics/topic-store.js";
import { TOPIC_DATABASE_UNAVAILABLE_MESSAGE } from "../../dist/config/topics.js";
import { BackupInvalidError } from "../../dist/modules/backup/backup-records.js";
import { BACKUP_RESTORE_LOCK_KEY } from "../../dist/modules/backup/prisma-backup.js";
import {
  editorialSeed,
  exportRecords,
  isConflict,
  sharedBackupCases,
  zeroCounts,
} from "../backup-store-cases.mjs";
import { sharedBackupJobCases } from "../backup-jobs-cases.mjs";
import { openStorage } from "../storage-context.mjs";
import { markerPair } from "../cut-export-cases.mjs";
import { approvedDecision, eligibleCut } from "../cut-review-cases.mjs";
import { motionBody, motionSeed } from "../motion-queue-cases.mjs";
import { PNG, mediaOf, previewSeed, queueBody } from "../preview-store-cases.mjs";
import { renderSeed } from "../render-store-cases.mjs";
import { createTopicFixture, databaseSkipReason } from "./fixtures.mjs";

const databaseCase = (name, fn) => test(name, { skip: databaseSkipReason() }, fn);

/** Yields the given records in order, as a restore consumes them. */
async function* iterate(records) {
  for (const record of records) yield record;
}

/** Yields the given records slowly, so a competing restore can overlap. */
function slowIterable(records) {
  return {
    async *[Symbol.asyncIterator]() {
      for (const record of records) {
        await new Promise((resolve) => setTimeout(resolve, 2));
        yield record;
      }
    },
  };
}

/** One application connection over a fixture's schema and its store. */
async function connect(t, fixture) {
  const app = await NestFactory.createApplicationContext(
    TopicStorageModule.register({ databaseUrl: fixture.url }),
    { logger: false, abortOnError: false },
  );
  t.after(() => app.close());
  return app.get(TOPIC_STORE);
}

/** A fresh empty PostgreSQL store on a disposable schema of its own. */
async function open(t) {
  const fixture = await createTopicFixture();
  t.after(() => fixture.close());
  return { store: await connect(t, fixture), fixture };
}

/** A fresh empty memory store, closed with the case. */
function openMemory(t) {
  return openStorage(null, { defer: (fn) => t.after(fn) });
}

/** The rows of the topics table, counted by a separate connection. */
async function topicRowCount(fixture) {
  const client = await fixture.connectObserver();
  try {
    await client.query(`SET search_path TO "${fixture.schema.replaceAll('"', '""')}"`);
    const { rows } = await client.query('SELECT count(*)::int AS topics FROM "topics"');
    return rows[0].topics;
  } finally {
    await client.end();
  }
}

/** Copies one store's whole archive into another, refusing a conflict. */
async function restoreFrom(source, target) {
  const records = await exportRecords(source);
  const result = await target.restoreBackup(iterate(records));
  assert.equal(isConflict(result), false, "restoring into an empty store must not conflict");
  return records;
}

for (const [acceptance, name, scenario] of sharedBackupCases) {
  databaseCase(`AC-1 ${acceptance} ${name} in PostgreSQL`, async (t) => {
    await scenario(async () => (await open(t)).store);
  });
}

for (const [acceptance, name, scenario] of sharedBackupJobCases) {
  databaseCase(`AC-2 ${acceptance} ${name} in PostgreSQL`, async (t) => {
    await scenario(async () => (await open(t)).store);
  });
}

/** AC-3 */
databaseCase("AC-3 a memory export restores into PostgreSQL with the same revisions", async (t) => {
  const memory = await openMemory(t);
  const seed = await editorialSeed(memory);
  const records = await exportRecords(memory);
  const { store } = await open(t);
  const result = await store.restoreBackup(iterate(records));
  assert.equal(isConflict(result), false, "restoring into an empty database must not conflict");

  for (const kind of ["Post", "Video"]) {
    const expected = await memory.readRevisions(seed.first.id, kind);
    assert.ok(expected.history.length > 0, `the seed must hold a ${kind} history`);
    assert.deepEqual(
      await store.readRevisions(seed.first.id, kind),
      expected,
      `the restored ${kind} history must equal the memory store's`,
    );
  }
  // The archived topic of the memory seed travels too.
  assert.deepEqual(await store.list(true), await memory.list(true));
});

/** AC-4 */
databaseCase("AC-4 a database export restores into a memory store with the same cut bytes", async (t) => {
  const { store: database } = await open(t);
  const pair = markerPair("A");
  const { seed, job } = await eligibleCut(database, "Approved cut backup", { pair });
  const approved = await database.decideCut(
    seed.subject.id,
    seed.revisionId,
    job.id,
    approvedDecision,
  );
  assert.equal(approved?.canExport, true, "the seeded cut must be approved");

  const records = await exportRecords(database);
  const memory = await openMemory(t);
  const result = await memory.restoreBackup(iterate(records));
  assert.equal(isConflict(result), false, "restoring into an empty memory store must not conflict");

  const ids = [seed.subject.id, seed.revisionId, job.id];
  const expected = await database.exportCut(...ids, "video");
  assert.deepEqual(expected, pair.mp4Bytes, "the database exports its own approved MP4");
  const restored = await memory.exportCut(...ids, "video");
  assert.equal(Buffer.isBuffer(restored), true, "a restored export is the artifact's raw bytes");
  assert.deepEqual(restored, expected);
  assert.deepEqual(await memory.exportCut(...ids, "captions"), pair.vttBytes);
  assert.equal((await memory.readCutReview(...ids)).canExport, true);
});

/** AC-5 */
databaseCase("AC-5 a record iterable that throws leaves the topics table empty", async (t) => {
  const { store: source } = await open(t);
  await editorialSeed(source);
  const records = await exportRecords(source);
  const { store: target, fixture } = await open(t);

  const failure = new Error("archive read failed");
  async function* failing() {
    for (const record of records.slice(0, 6)) yield record;
    throw failure;
  }
  let caught = null;
  try {
    await target.restoreBackup(failing());
  } catch (error) {
    caught = error;
  }
  assert.equal(caught, failure, "restoreBackup must reject with the iterable's own error");
  assert.equal(await topicRowCount(fixture), 0, "a new connection counts no topic row");
  // A new application over the same schema sees the same empty installation.
  const fresh = await connect(t, fixture);
  assert.deepEqual(await fresh.list(), []);
  assert.deepEqual(await fresh.list(true), []);
});

/** AC-6 */
databaseCase("AC-6 two overlapping restores end with one count map and one conflict", async (t) => {
  const first = await openMemory(t);
  await editorialSeed(first);
  const recordsA = await exportRecords(first);
  const second = await openMemory(t);
  await second.insert({ id: randomUUID(), title: "Other installation", format: "Post" });
  const recordsB = await exportRecords(second);

  const { store } = await open(t);
  const outcomes = await Promise.all([
    store.restoreBackup(slowIterable(recordsA)),
    store.restoreBackup(slowIterable(recordsB)),
  ]);
  const conflicts = outcomes.filter(isConflict);
  const counted = outcomes.filter((result) => !isConflict(result));
  assert.equal(conflicts.length, 1, "exactly one restore must conflict");
  assert.equal(counted.length, 1, "exactly one restore must resolve to a count map");
  // The counted restore is the one whose whole archive the store now holds.
  const won = outcomes.findIndex((result) => !isConflict(result));
  assert.deepEqual(counted[0], tally(won === 0 ? recordsA : recordsB));
  assert.deepEqual(await store.list(), await (won === 0 ? first : second).list());
});

/**
 * AC-14: a restore holds the advisory lock for its whole transaction, so a
 * second restore that overlaps it conflicts even when the archive it competes
 * with carries no record at all and leaves the installation empty. Both this
 * case and AC-15 below need two sessions at once, which a single-session
 * stand-in cannot offer: run them against a real PostgreSQL database.
 */
databaseCase("AC-14 two overlapping restores of empty archives conflict", async (t) => {
  const { store } = await open(t);
  // A restore pulls its first record only after it holds the lock, so the
  // competing restore below runs while the first one is still in its
  // transaction.
  let reachedRecords;
  const holdingLock = new Promise((resolve) => {
    reachedRecords = resolve;
  });
  let openGate;
  const gate = new Promise((resolve) => {
    openGate = resolve;
  });
  const heldEmpty = {
    async *[Symbol.asyncIterator]() {
      reachedRecords();
      await gate;
    },
  };
  const first = store.restoreBackup(heldEmpty);
  await holdingLock;
  const second = store.restoreBackup(iterate([]));
  const stillWaiting = Symbol("still waiting");
  let timer;
  const answered = await Promise.race([
    second,
    new Promise((resolve) => {
      timer = setTimeout(() => resolve(stillWaiting), 2_000);
    }),
  ]);
  clearTimeout(timer);
  // The first restore is released whichever way the race went, so a stand-in
  // that serializes connections fails the case instead of hanging the suite.
  openGate();
  const firstOutcome = await first;
  const secondOutcome = answered === stillWaiting ? await second : answered;
  assert.notEqual(
    answered,
    stillWaiting,
    "an overlapping restore must answer conflict while the lock is held",
  );
  assert.deepEqual(secondOutcome, { conflict: true });
  assert.equal(isConflict(firstOutcome), false, "the first restore must resolve its counts");
  assert.deepEqual(firstOutcome, zeroCounts());
  assert.deepEqual(await store.list(), []);
});

/**
 * AC-15: a restore that cannot take the restore lock conflicts at once, even
 * when the installation is empty, and never waits for the lock to be released.
 */
databaseCase("AC-15 a restore finding the restore lock held answers conflict", async (t) => {
  const { store, fixture } = await open(t);
  const holder = await fixture.connectObserver();
  try {
    await holder.query("BEGIN");
    await holder.query("SELECT pg_advisory_xact_lock($1::bigint)", [BACKUP_RESTORE_LOCK_KEY]);
    const pending = store.restoreBackup(iterate([]));
    const stillWaiting = Symbol("still waiting");
    let timer;
    const answered = await Promise.race([
      pending,
      new Promise((resolve) => {
        timer = setTimeout(() => resolve(stillWaiting), 2_000);
      }),
    ]);
    clearTimeout(timer);
    // Releasing the holder whichever way the race went keeps a stand-in that
    // serializes connections from hanging the suite.
    await holder.query("ROLLBACK");
    const outcome = answered === stillWaiting ? await pending : answered;
    assert.notEqual(
      answered,
      stillWaiting,
      "a restore must not wait for a held restore lock",
    );
    assert.deepEqual(outcome, { conflict: true });
    assert.deepEqual(await store.list(), [], "the refused restore installed nothing");
  } finally {
    await holder.end();
  }
});

/** AC-7 */
databaseCase("AC-7 a topic inserted after a restore is listed ahead of every restored topic", async (t) => {
  const memory = await openMemory(t);
  await editorialSeed(memory);
  const { store } = await open(t);
  await restoreFrom(memory, store);

  const fresh = { id: randomUUID(), title: "Inserted after restore", format: "Post" };
  const saved = await store.insert(fresh);
  assert.equal(saved.id, fresh.id, "the insert after a restore must succeed");
  const listed = await store.list();
  assert.equal(listed[0].id, fresh.id, "the new topic must head the list");
  assert.deepEqual(listed.slice(1), await memory.list());
});

/** AC-8 */
databaseCase("AC-8 an asset imported after a restore lists after every restored asset", async (t) => {
  const memory = await openMemory(t);
  const seed = await previewSeed(memory, { title: "Media after restore" });
  const restored = await memory.listMedia(seed.subject.id);
  const { store } = await open(t);
  await restoreFrom(memory, store);

  const added = await store.importMedia(seed.subject.id, mediaOf(PNG, "added.png"));
  assert.ok(added !== null, "the import after a restore must succeed");
  const listed = await store.listMedia(seed.subject.id);
  assert.deepEqual(listed.slice(0, restored.length), restored);
  assert.equal(listed[listed.length - 1].id, added.id, "the new asset must list last");
  assert.equal(listed.length, restored.length + 1);
});

/** AC-9 */
databaseCase("AC-9 a topic committed by a second connection after the first record is absent", async (t) => {
  const { store, fixture } = await open(t);
  await editorialSeed(store);
  const second = await connect(t, fixture);

  const iterator = store.exportBackup()[Symbol.asyncIterator]();
  const first = await iterator.next();
  assert.equal(first.done, false);
  assert.equal(first.value.type, "topic", "the first record is a topic");

  const late = { id: randomUUID(), title: "Late arrival", format: "Post" };
  const committed = await second.insert(late);
  assert.equal(committed.id, late.id, "the second connection must commit its topic");

  const rest = [];
  for (;;) {
    const next = await iterator.next();
    if (next.done) break;
    rest.push(next.value);
  }
  const records = [first.value, ...rest];
  assert.equal(
    records.some((record) => record.type === "topic" && record.row.id === late.id),
    false,
    "a topic committed after iteration started must not appear in that export",
  );
  assert.equal(records.filter((record) => record.type === "topic").length, 4);
  // The next export of the same store carries the late topic.
  const after = await exportRecords(store);
  assert.equal(after.some((record) => record.type === "topic" && record.row.id === late.id), true);
});

/** AC-10 */
databaseCase("AC-10 two renderJob records sharing one dedupeKey fail the restore", async (t) => {
  const memory = await openMemory(t);
  const seed = await renderSeed(memory, { title: "Duplicate key backup" });
  const job = await memory.queueRender(seed.subject.id, seed.revisionId, seed.slots);
  assert.equal(job.state, "queued");
  const records = await exportRecords(memory);
  const renderJobs = records.filter((record) => record.type === "renderJob");
  assert.equal(renderJobs.length, 1, "one admitted job is one renderJob record");

  // The codec accepts both records: distinct ids, the same dedupe key.
  const duplicate = { type: "renderJob", row: { ...renderJobs[0].row, id: randomUUID() } };
  const tampered = records.flatMap((record) =>
    record === renderJobs[0] ? [record, duplicate] : [record],
  );

  const { store, fixture } = await open(t);
  let caught = null;
  try {
    await store.restoreBackup(iterate(tampered));
  } catch (error) {
    caught = error;
  }
  assert.ok(caught instanceof BackupInvalidError, "the restore must reject with the archive error");
  assert.equal(caught.reason, "reference", "the fixed reason names the broken identity");
  assert.equal(await topicRowCount(fixture), 0, "the topics table stays empty");
  assert.deepEqual(await store.list(), []);
});

/** AC-11 */
databaseCase("AC-11 readMotion returns a motion job restored with its transfer consent", async (t) => {
  const memory = await openMemory(t);
  const seed = await motionSeed(memory, { title: "Motion after restore" });
  const job = await memory.queueMotion(seed.subject.id, seed.revisionId, motionBody(seed, "Hook"));
  assert.equal(job.state, "queued");
  assert.equal((await memory.claimMotion())?.id, job.id, "the queued motion job must be claimed");

  const { store, fixture } = await open(t);
  await restoreFrom(memory, store);

  const view = await store.readMotion(seed.subject.id, seed.revisionId);
  assert.deepEqual(
    view.jobs.map((entry) => [entry.id, entry.state, entry.beat]),
    [[job.id, "interrupted", "Hook"]],
  );
  // The row exists only because it was stored under the literal consent.
  const rows = await fixture.query(
    'SELECT "allowTransfer", state FROM motion_jobs WHERE id = $1::uuid',
    [job.id],
  );
  assert.deepEqual(rows.rows, [{ allowTransfer: true, state: "interrupted" }]);
  assert.equal(await store.claimMotion(), null, "a restored interrupted motion job is never claimed");
});

/** AC-12 */
databaseCase("AC-12 a database failure during export rejects with the storage error", async (t) => {
  const { store, fixture } = await open(t);
  const seed = await previewSeed(store, { title: "Broken export" });
  await store.queuePreview(seed.subject.id, seed.revisionId, queueBody(seed, { kind: "silent" }));
  // The export reads every table of the archive, media assets included.
  await fixture.query('ALTER TABLE "media_assets" RENAME TO "media_assets_unavailable"');

  let caught = null;
  let yielded = 0;
  try {
    for await (const _record of store.exportBackup()) yielded += 1;
  } catch (error) {
    caught = error;
  }
  assert.ok(
    caught instanceof TopicStorageUnavailableError,
    `the export must reject with the storage error, not ${String(caught)}`,
  );
  assert.equal(yielded, 0, "no record is yielded once the read fails");
  assert.equal(caught.message, TOPIC_DATABASE_UNAVAILABLE_MESSAGE);
  assert.equal(
    /media_assets|relation|postgres|schema|select/i.test(caught.message),
    false,
    "no driver detail reaches the message",
  );
});

/** AC-13 */
databaseCase("AC-13 a database failure during restore rejects with the storage error", async (t) => {
  const memory = await openMemory(t);
  await previewSeed(memory, { title: "Broken restore" });
  const records = await exportRecords(memory);
  const { store, fixture } = await open(t);
  // The archive carries slot records, so the restore fails after it applied
  // the topics and the media of that archive.
  assert.equal(records.some((record) => record.type === "slot"), true);
  await fixture.query('ALTER TABLE "media_slots" RENAME TO "media_slots_unavailable"');

  let caught = null;
  try {
    await store.restoreBackup(iterate(records));
  } catch (error) {
    caught = error;
  }
  assert.ok(
    caught instanceof TopicStorageUnavailableError,
    `the restore must reject with the storage error, not ${String(caught)}`,
  );
  assert.equal(caught.message, TOPIC_DATABASE_UNAVAILABLE_MESSAGE);
  assert.equal(
    /media_slots|relation|postgres|schema|select/i.test(caught.message),
    false,
    "no driver detail reaches the message",
  );
  // The failed restore applied nothing at all.
  assert.equal(await topicRowCount(fixture), 0);
  assert.deepEqual(await store.list(), []);
});

/** Sessions of one fixture's store that hold a transaction open. */
async function openTransactions(observer, fixture) {
  const { rows } = await observer.query(
    `SELECT count(*)::int AS open FROM pg_stat_activity
      WHERE application_name = left($1, 63) AND xact_start IS NOT NULL`,
    [`veyra-topic-store-${fixture.schema}`],
  );
  return rows[0].open;
}

/** Waits for the store to close every transaction it opened. */
async function settledTransactions(observer, fixture) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if ((await openTransactions(observer, fixture)) === 0) return 0;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  return openTransactions(observer, fixture);
}

databaseCase("an export reads files while it is consumed and releases its transaction when abandoned", async (t) => {
  const { store, fixture } = await open(t);
  await previewSeed(store, { title: "Streamed export" });
  const observer = await fixture.connectObserver();
  t.after(() => observer.end());

  const iterator = store.exportBackup()[Symbol.asyncIterator]();
  const first = await iterator.next();
  assert.equal(first.value.type, "topic");
  // The files are still to be read, so the snapshot is still open: an export
  // that had collected the installation would already have finished.
  assert.equal(await openTransactions(observer, fixture), 1, "the snapshot stays open");

  await iterator.return();
  assert.equal(await settledTransactions(observer, fixture), 0, "an abandoned export ends");
  // The store is still usable after an abandoned export.
  assert.ok((await exportRecords(store)).length > 1);
  assert.equal(await settledTransactions(observer, fixture), 0, "a finished export ends");
});

databaseCase("an export carries files larger than one read exactly", async (t) => {
  const { store, fixture } = await open(t);
  const { seed, job } = await eligibleCut(store, "Large files", { pair: markerPair("A") });
  // 20 MiB crosses two read boundaries and ends inside a third read. The bytes
  // are written by the database, which no route limit applies to.
  await fixture.query(
    `UPDATE "preview_artifacts" SET "bytes" = decode(
       (SELECT string_agg(md5(n::text), '') FROM generate_series(1, 1310720) AS n), 'hex')
      WHERE "jobId" = $1::uuid AND "kind" = 'video'`,
    [job.id],
  );
  const { rows } = await fixture.query(
    `SELECT md5("bytes") AS digest, octet_length("bytes") AS size
       FROM "preview_artifacts" WHERE "jobId" = $1::uuid AND "kind" = 'video'`,
    [job.id],
  );
  assert.equal(rows[0].size, 20 * 1024 * 1024);

  const records = await exportRecords(store);
  const video = records.find(
    (record) => record.type === "previewArtifact" && record.row.kind === "video",
  );
  const bytes = Buffer.from(video.row.bytesBase64, "base64");
  assert.equal(bytes.length, rows[0].size);
  assert.equal(createHash("md5").update(bytes).digest("hex"), rows[0].digest);

  const { store: target } = await open(t);
  assert.equal(isConflict(await target.restoreBackup(iterate(records))), false);
  const restored = await target.readPreviewMedia(seed.subject.id, seed.revisionId, job.id, "video");
  assert.equal(createHash("md5").update(restored).digest("hex"), rows[0].digest);
});

/** The count of records of every type in one export, zeroes included. */
function tally(records) {
  const counts = zeroCounts();
  for (const record of records) counts[record.type] += 1;
  return counts;
}
