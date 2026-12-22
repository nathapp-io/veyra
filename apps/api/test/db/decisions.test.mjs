import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { TRANSACTION_MANAGER } from "@nathapp/nestjs-data";
import { NestFactory } from "@nestjs/core";
import { TopicStorageModule } from "../../dist/modules/topics/topic-storage.module.js";
import { TOPIC_STORE } from "../../dist/modules/topics/topic-store.js";
import { conflict } from "../revision-cases.mjs";
import { cleanBrief, pendingLoss } from "../save-revision-cases.mjs";
import { IN_REVIEW, APPROVED, saveHead, sharedDecisionCases } from "../decision-cases.mjs";
import { createTopicFixture, databaseSkipReason } from "./fixtures.mjs";

const databaseCase = (name, fn) => test(name, { skip: databaseSkipReason() }, fn);

async function context(t) {
  const fixture = await createTopicFixture({
    schema: `decide "quoted" ${randomUUID().slice(0, 8)}`,
  });
  t.after(() => fixture.close());
  const app = await NestFactory.createApplicationContext(
    TopicStorageModule.register({ databaseUrl: fixture.url }),
    { logger: false, abortOnError: false },
  );
  t.after(() => app.close());
  return { fixture, app, store: app.get(TOPIC_STORE), tx: app.get(TRANSACTION_MANAGER) };
}

for (const [acceptance, name, scenario] of sharedDecisionCases) {
  databaseCase(`${acceptance} ${name} in PostgreSQL`, async (t) => {
    await scenario((await context(t)).store);
  });
}

/** Runs `during` while the admin session holds the topic row lock, then commits. */
async function whileLocked(fixture, topicId, start, during) {
  let waiting;
  try {
    await fixture.query("BEGIN");
    await fixture.query('SELECT "id" FROM topics WHERE "id" = $1::uuid FOR UPDATE', [topicId]);
    waiting = start();
    await during();
    await fixture.query("COMMIT");
  } catch (error) {
    await fixture.query("ROLLBACK").catch(() => {});
    throw error;
  }
  return waiting;
}

databaseCase("AC-13 a submission waiting behind a committed same-kind save conflicts", async (t) => {
  const { fixture, store } = await context(t);
  const { subject, brief } = await cleanBrief(store, "Post", "Wait save");
  const first = await saveHead(store, subject, "Post", brief, "One");
  const former = first.history[0].revision.id;
  const result = await whileLocked(
    fixture,
    subject.id,
    () => store.recordDecision(subject.id, "Post", { revisionId: former, status: IN_REVIEW }),
    () =>
      fixture.query(
        'INSERT INTO output_revisions (id, "topicId", "snapshotId", kind, version, text) VALUES ($1,$2,$3,$4,2,$5)',
        [randomUUID(), subject.id, brief.id, "Post", "Newer"],
      ),
  );
  assert.deepEqual(result, conflict);
  const rows = await fixture.query("SELECT count(*)::int AS n FROM editorial_decisions");
  assert.equal(rows.rows[0].n, 0);
});

databaseCase("AC-14 an approval waiting behind committed verification loss conflicts", async (t) => {
  const { fixture, store } = await context(t);
  const { subject, added, brief2 } = await pendingLoss(store);
  const saved = await saveHead(store, subject, "Post", brief2, "Needs added claim");
  const head = saved.history[0].revision.id;
  await store.recordDecision(subject.id, "Post", { revisionId: head, status: IN_REVIEW });
  const result = await whileLocked(
    fixture,
    subject.id,
    () => store.recordDecision(subject.id, "Post", { revisionId: head, status: APPROVED }),
    () =>
      fixture.query(
        'UPDATE claims SET status = $2, "verificationLosses" = "verificationLosses" + 1 WHERE "topicId" = $1 AND id = $3',
        [subject.id, "open", added.id],
      ),
  );
  assert.deepEqual(result, conflict);
  const view = await store.readRevisions(subject.id, "Post");
  assert.deepEqual(view.history[0].editorial, { status: IN_REVIEW });
  assert.equal(view.history[0].needsReview, true);
});

databaseCase("AC-15 rolling back an outer transaction restores the prior view", async (t) => {
  const { store, tx } = await context(t);
  const { subject, brief } = await cleanBrief(store, "Post", "Rollback");
  const saved = await saveHead(store, subject, "Post", brief, "Draft");
  const head = saved.history[0].revision.id;
  const before = await store.readRevisions(subject.id, "Post");
  const marker = new Error("rollback decision");
  await assert.rejects(
    tx.run(async () => {
      const inside = await store.recordDecision(subject.id, "Post", {
        revisionId: head,
        status: IN_REVIEW,
      });
      assert.deepEqual(inside.history[0].editorial, { status: IN_REVIEW });
      assert.deepEqual(await store.readRevisions(subject.id, "Post"), inside);
      throw marker;
    }),
    (error) => error === marker,
  );
  assert.deepEqual(await store.readRevisions(subject.id, "Post"), before);
  // The transition is available again afterwards.
  const again = await store.recordDecision(subject.id, "Post", { revisionId: head, status: IN_REVIEW });
  assert.deepEqual(again.history[0].editorial, { status: IN_REVIEW });
});
