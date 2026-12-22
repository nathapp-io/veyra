import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { TRANSACTION_MANAGER } from "@nathapp/nestjs-data";
import { NestFactory } from "@nestjs/core";
import { TopicStorageModule } from "../../dist/modules/topics/topic-storage.module.js";
import { TOPIC_STORE } from "../../dist/modules/topics/topic-store.js";
import { coherentDuringStatusChange, exactEntry } from "../revision-cases.mjs";
import {
  cleanBrief,
  pendingLoss,
  saveRevisionSeed,
  sharedSaveCases,
} from "../save-revision-cases.mjs";
import { openStorage } from "../storage-context.mjs";
import { createTopicFixture, databaseSkipReason } from "./fixtures.mjs";

const databaseCase = (name, fn) => test(name, { skip: databaseSkipReason() }, fn);

/**
 * A migrated fixture plus the storage module's application, both released
 * afterwards. The schema includes spaces and quotes: the lock SQL must address
 * the configured schema rather than a search path.
 */
async function context(t) {
  const fixture = await createTopicFixture({
    schema: `save "quoted" ${randomUUID().slice(0, 8)}`,
  });
  t.after(() => fixture.close());
  const app = await NestFactory.createApplicationContext(
    TopicStorageModule.register({ databaseUrl: fixture.url }),
    { logger: false, abortOnError: false },
  );
  t.after(() => app.close());
  return { fixture, app, store: app.get(TOPIC_STORE), tx: app.get(TRANSACTION_MANAGER) };
}

for (const [acceptance, name, scenario] of sharedSaveCases) {
  databaseCase(`${acceptance} ${name} in PostgreSQL`, async (t) => {
    await scenario((await context(t)).store);
  });
}

databaseCase("US-003 the exact stored entry scenario runs over PostgreSQL saveRevision", async (t) => {
  const { store } = await context(t);
  await exactEntry(store, saveRevisionSeed(store));
});

databaseCase(
  "US-003 the read during a status change scenario runs over PostgreSQL saveRevision",
  async (t) => {
    const { store } = await context(t);
    await coherentDuringStatusChange(store, saveRevisionSeed(store));
  },
);

/** The revision rows a topic actually holds, ordered by kind and version. */
async function storedRows(fixture, topicId) {
  const { rows } = await fixture.query(
    'SELECT id::text AS id, "snapshotId"::text AS "snapshotId", kind, version, text FROM output_revisions WHERE "topicId" = $1 ORDER BY kind, version',
    [topicId],
  );
  return rows;
}

/** AC-2: the rejected kind really left no row behind. */
databaseCase("AC-2 PostgreSQL holds no row for a rejected opposite kind", async (t) => {
  const { fixture, store } = await context(t);
  const { subject, brief } = await cleanBrief(store, "Post", "Post only");
  assert.deepEqual(
    await store.saveRevision(subject.id, "Video", { snapshotId: brief.id, expectedHeadId: null, text: "Video" }),
    { conflict: true },
  );
  assert.deepEqual(await storedRows(fixture, subject.id), []);
  await store.saveRevision(subject.id, "Post", { snapshotId: brief.id, expectedHeadId: null, text: "Post" });
  assert.deepEqual(
    (await storedRows(fixture, subject.id)).map((row) => [row.kind, row.version, row.text]),
    [["Post", 1, "Post"]],
  );
});

/**
 * AC-12: saveRevision joins the enclosing Nathapp transaction, so an outer
 * rollback takes the appended row with it and frees its version.
 */
databaseCase(
  "AC-12 rolling back an enclosing transaction leaves the PostgreSQL history unchanged",
  async (t) => {
    const { fixture, store, tx } = await context(t);
    const { subject, brief } = await cleanBrief(store, "Post", "Rollback");
    const marker = new Error("rollback save");
    let rolledBackId;
    await assert.rejects(
      tx.run(async () => {
        const inside = await store.saveRevision(subject.id, "Post", {
          snapshotId: brief.id,
          expectedHeadId: null,
          text: "Rolled back",
        });
        assert.deepEqual(inside.history.map((entry) => entry.revision.version), [1]);
        rolledBackId = inside.history[0].revision.id;
        // Inside the transaction the append is visible to its own reads.
        assert.deepEqual(await store.readRevisions(subject.id, "Post"), inside);
        throw marker;
      }),
      (error) => error === marker,
    );
    assert.deepEqual(await store.readRevisions(subject.id, "Post"), {
      topicId: subject.id,
      kind: "Post",
      history: [],
      choices: [{ snapshotId: brief.id, briefVersion: 1 }],
    });
    assert.deepEqual(await storedRows(fixture, subject.id), []);

    // The rolled back attempt did not consume version one.
    const committed = await store.saveRevision(subject.id, "Post", {
      snapshotId: brief.id,
      expectedHeadId: null,
      text: "Committed",
    });
    assert.deepEqual(committed.history.map((entry) => entry.revision.version), [1]);
    assert.notEqual(committed.history[0].revision.id, rolledBackId);
    assert.deepEqual(
      (await storedRows(fixture, subject.id)).map((row) => row.id),
      [committed.history[0].revision.id],
    );
  },
);

/**
 * AC-13: a revision saved while the topic is archived is durable, and a fresh
 * connection to the same database reads it back unchanged.
 */
databaseCase(
  "AC-13 after reconnection readRevisions on an archived topic returns the revision saved while archived",
  async (t) => {
    const { fixture, app, store } = await context(t);
    const { subject, brief } = await cleanBrief(store, "Post", "Archived");
    await store.patchTopic(subject.id, { archived: true });
    const saved = await store.saveRevision(subject.id, "Post", {
      snapshotId: brief.id,
      expectedHeadId: null,
      text: "While archived",
    });
    assert.deepEqual(
      saved.history.map((entry) => [entry.revision.version, entry.revision.text]),
      [[1, "While archived"]],
    );

    await app.close();
    const reopened = await openStorage(fixture.url, { defer: (fn) => t.after(fn) });
    assert.deepEqual(await reopened.readRevisions(subject.id, "Post"), saved);
    assert.deepEqual((await reopened.list(true)).map((row) => row.id), [subject.id]);
    assert.deepEqual(await reopened.list(), []);
  },
);

/**
 * AC-9 in PostgreSQL with two independent clients: the fixture's admin session
 * holds the topic row lock while a second store's save waits on it. The append
 * committed by the lock holder is the one the waiter finds, so the waiter
 * conflicts instead of appending a second version one.
 */
databaseCase(
  "AC-9 a save waiting on the topic lock conflicts with the append committed first",
  async (t) => {
    const { fixture, store } = await context(t);
    const { subject, brief } = await cleanBrief(store, "Post", "Locked save");
    let waiting;
    let winnerId;
    try {
      await fixture.query("BEGIN");
      await fixture.query('SELECT "id" FROM topics WHERE "id" = $1::uuid FOR UPDATE', [subject.id]);
      waiting = store.saveRevision(subject.id, "Post", {
        snapshotId: brief.id,
        expectedHeadId: null,
        text: "Waiter",
      });
      winnerId = randomUUID();
      await fixture.query(
        'INSERT INTO output_revisions (id, "topicId", "snapshotId", kind, version, text) VALUES ($1,$2,$3,$4,1,$5)',
        [winnerId, subject.id, brief.id, "Post", "Winner"],
      );
      await fixture.query("COMMIT");
    } catch (error) {
      await fixture.query("ROLLBACK").catch(() => {});
      throw error;
    } finally {
      if (waiting) await waiting;
    }
    const result = await waiting;
    assert.deepEqual(result, { conflict: true });
    const view = await store.readRevisions(subject.id, "Post");
    assert.deepEqual(
      view.history.map((entry) => [entry.revision.id, entry.revision.version, entry.revision.text]),
      [[winnerId, 1, "Winner"]],
    );
    assert.deepEqual(
      (await storedRows(fixture, subject.id)).map((row) => row.id),
      [winnerId],
    );
  },
);

/**
 * AC-11 in PostgreSQL with two independent clients: the lock holder commits the
 * verification loss while the save waits, so the save must see the flagged
 * snapshot and append nothing.
 */
databaseCase(
  "AC-11 a loss committed while a save waits on the topic lock leaves the history empty",
  async (t) => {
    const { fixture, store } = await context(t);
    const { subject, added, brief1, brief2 } = await pendingLoss(store);

    let waiting;
    try {
      await fixture.query("BEGIN");
      await fixture.query('SELECT "id" FROM topics WHERE "id" = $1::uuid FOR UPDATE', [subject.id]);
      waiting = store.saveRevision(subject.id, "Post", {
        snapshotId: brief2.id,
        expectedHeadId: null,
        text: "Race",
      });
      // The loss moves the live counter the frozen evidence was copied with.
      await fixture.query(
        'UPDATE claims SET status = $2, "verificationLosses" = "verificationLosses" + 1 WHERE "topicId" = $1 AND id = $3',
        [subject.id, "open", added.id],
      );
      await fixture.query("COMMIT");
    } catch (error) {
      await fixture.query("ROLLBACK").catch(() => {});
      throw error;
    } finally {
      if (waiting) await waiting;
    }
    assert.deepEqual(await waiting, { conflict: true });
    const after = await store.readRevisions(subject.id, "Post");
    assert.deepEqual(after.history, []);
    // Brief 2 is flagged now; brief 1 never captured the lost claim.
    assert.deepEqual(after.choices, [{ snapshotId: brief1.id, briefVersion: 1 }]);
    assert.deepEqual(await storedRows(fixture, subject.id), []);
  },
);

/**
 * AC-11 the other way round: a save that commits before the loss is stored and
 * the next read flags it.
 */
databaseCase(
  "AC-11 a save committed before the verification loss is flagged on reread",
  async (t) => {
    const { fixture, store } = await context(t);
    const { subject, added, brief1, brief2 } = await pendingLoss(store);
    const saved = await store.saveRevision(subject.id, "Post", {
      snapshotId: brief2.id,
      expectedHeadId: null,
      text: "Saved first",
    });
    assert.deepEqual(saved.history.map((entry) => entry.needsReview), [false]);

    await store.setClaimStatus(subject.id, added.id, "open");
    const reread = await store.readRevisions(subject.id, "Post");
    assert.deepEqual(
      reread.history.map((entry) => [entry.revision.id, entry.needsReview]),
      [[saved.history[0].revision.id, true]],
    );
    assert.deepEqual(reread.choices, [{ snapshotId: brief1.id, briefVersion: 1 }]);
    // The stored row is unchanged: the flag comes from the live claim counter.
    assert.deepEqual(
      (await storedRows(fixture, subject.id)).map((row) => [row.id, row.text]),
      [[saved.history[0].revision.id, "Saved first"]],
    );
  },
);

/**
 * The verification example: when storage rejects the revision insert,
 * saveRevision leaves the revision history unchanged.
 */
databaseCase(
  "a rejected PostgreSQL revision insert leaves the history unchanged and version one available",
  async (t) => {
    const { fixture, store } = await context(t);
    const { subject, brief } = await cleanBrief(store, "Post", "Rejected insert");
    const before = await store.readRevisions(subject.id, "Post");
    await fixture.query(
      "CREATE FUNCTION reject_revision() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic failure'; END $$",
    );
    await fixture.query(
      "CREATE TRIGGER reject_revision BEFORE INSERT ON output_revisions FOR EACH ROW EXECUTE FUNCTION reject_revision()",
    );
    await assert.rejects(
      store.saveRevision(subject.id, "Post", {
        snapshotId: brief.id,
        expectedHeadId: null,
        text: "Rejected",
      }),
    );
    assert.deepEqual(await store.readRevisions(subject.id, "Post"), before);
    await fixture.query("DROP TRIGGER reject_revision ON output_revisions");
    const committed = await store.saveRevision(subject.id, "Post", {
      snapshotId: brief.id,
      expectedHeadId: null,
      text: "Accepted",
    });
    assert.deepEqual(committed.history.map((entry) => entry.revision.version), [1]);
  },
);
