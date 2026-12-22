import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { TRANSACTION_MANAGER } from "@nathapp/nestjs-data";
import { NestFactory } from "@nestjs/core";
import { TopicStorageModule } from "../../dist/modules/topics/topic-storage.module.js";
import { TOPIC_STORE } from "../../dist/modules/topics/topic-store.js";
import { sharedFreezeCases, conflict, freezeFixture, freezeFresh } from "../freeze-cases.mjs";
import { openStorage } from "../storage-context.mjs";
import { createTopicFixture, databaseSkipReason } from "./fixtures.mjs";

const databaseCase = (name, fn) => test(name, { skip: databaseSkipReason() }, fn);
async function context(t) {
  // Include spaces and quotes: lock SQL must use the configured schema.
  const fixture = await createTopicFixture({ schema: `freeze "quoted" ${randomUUID().slice(0, 8)}` });
  t.after(() => fixture.close());
  const app = await NestFactory.createApplicationContext(TopicStorageModule.register({ databaseUrl: fixture.url }), { logger: false, abortOnError: false });
  t.after(() => app.close());
  return { fixture, app, store: app.get(TOPIC_STORE), tx: app.get(TRANSACTION_MANAGER) };
}

for (const [ac, name, scenario] of sharedFreezeCases) {
  databaseCase(`${ac} ${name} in PostgreSQL`, async t => scenario((await context(t)).store));
}

databaseCase("AC-14 outer rollback restores history token and version availability", async t => {
  const { store, tx } = await context(t);
  const { topic } = await freezeFixture(store);
  const first = await freezeFresh(store, topic.id);
  const marker = new Error("rollback freeze");
  let rolledBackId;
  await assert.rejects(tx.run(async () => {
    const inside = await store.freezeBrief(topic.id, { direction: "Rollback", previewToken: first.previewToken });
    assert.deepEqual(inside.history.map(entry => entry.snapshot.version), [2, 1]);
    rolledBackId = inside.history[0].snapshot.id;
    assert.deepEqual(await store.readBrief(topic.id), inside);
    throw marker;
  }), error => error === marker);
  assert.deepEqual(await store.readBrief(topic.id), first);
  const committed = await store.freezeBrief(topic.id, { direction: "Commit", previewToken: first.previewToken });
  assert.deepEqual(committed.history.map(entry => entry.snapshot.version), [2, 1]);
  assert.notEqual(committed.history[0].snapshot.id, rolledBackId);
  assert.deepEqual(committed.history[1], first.history[0]);
});

databaseCase("AC-15 reopening PostgreSQL retains IDs citation copies and review flags", async t => {
  const { fixture, app, store } = await context(t);
  const { topic, claims } = await freezeFixture(store);
  await freezeFresh(store, topic.id);
  await store.setClaimStatus(topic.id, claims[2].id, "disputed");
  await store.setClaimStatus(topic.id, claims[2].id, "verified");
  const expected = await freezeFresh(store, topic.id);
  assert.deepEqual(expected.history.map(entry => entry.needsReview), [false, true]);
  await app.close();
  const reopened = await openStorage(fixture.url, { defer: fn => t.after(fn) });
  assert.deepEqual(await reopened.readBrief(topic.id), expected);
});

/** Wait for a real PostgreSQL lock waiter, not a timing-only Promise race. */
async function waitForLock(fixture) {
  const observer = await fixture.connectObserver();
  try {
    for (let attempt = 0; attempt < 200; attempt++) {
      const { rows } = await observer.query(
        "SELECT 1 FROM pg_stat_activity WHERE application_name = $1 AND wait_event_type = 'Lock' AND cardinality(pg_blocking_pids(pid)) > 0",
        [`veyra-topic-store-${fixture.schema}`],
      );
      if (rows.length) return;
      await delay(10);
    }
    assert.fail("competing operation never waited on the topic lock");
  } finally {
    await observer.end();
  }
}

for (const winner of ["freeze", "loss", "another freeze"]) {
  databaseCase(`${winner === "another freeze" ? "AC-12" : "AC-13"} PostgreSQL holds topic lock when ${winner} wins`, async t => {
    const { fixture, store, tx } = await context(t);
    const competitor = await openStorage(fixture.url, { defer: fn => t.after(fn) });
    const { topic, claims } = await freezeFixture(store);
    const { previewToken } = await store.readBrief(topic.id);
    const input = { direction: "Controlled race", previewToken };
    let pending;
    let winnerResult;
    try {
      await tx.run(async () => {
        winnerResult = winner === "loss"
          ? await store.setClaimStatus(topic.id, claims[0].id, "open")
          : await store.freezeBrief(topic.id, input);
        // A second app/connection cannot join this active transaction.
        pending = winner === "freeze"
          ? competitor.setClaimStatus(topic.id, claims[0].id, "disputed")
          : competitor.freezeBrief(topic.id, input);
        await waitForLock(fixture);
      });
    } finally {
      // Always finish the waiter before its app is closed, even on assertion failure.
      if (pending) await pending;
    }
    const result = await pending;
    const next = await store.readBrief(topic.id);
    if (winner === "freeze") {
      assert.equal(next.history.length, 1);
      assert.equal(next.history[0].needsReview, true);
      assert.deepEqual(next.history[0].snapshot, winnerResult.history[0].snapshot);
    } else {
      assert.deepEqual(result, conflict);
      assert.equal(next.history.length, winner === "loss" ? 0 : 1);
    }
  });
}

databaseCase("failed PostgreSQL insert leaves no partial snapshot or consumed version", async t => {
  const { fixture, store } = await context(t);
  const { topic } = await freezeFixture(store);
  const before = await store.readBrief(topic.id);
  await fixture.query(`CREATE FUNCTION reject_freeze() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic failure'; END $$`);
  await fixture.query('CREATE TRIGGER reject_freeze BEFORE INSERT ON brief_snapshots FOR EACH ROW EXECUTE FUNCTION reject_freeze()');
  await assert.rejects(store.freezeBrief(topic.id, { direction: "Fail", previewToken: before.previewToken }));
  assert.deepEqual(await store.readBrief(topic.id), before);
  await fixture.query('DROP TRIGGER reject_freeze ON brief_snapshots');
  assert.equal((await freezeFresh(store, topic.id)).history[0].snapshot.version, 1);
});
