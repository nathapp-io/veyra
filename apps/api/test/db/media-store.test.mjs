import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { NestFactory } from "@nestjs/core";
import { TRANSACTION_MANAGER } from "@nathapp/nestjs-data";
import { TopicStorageModule } from "../../dist/modules/topics/topic-storage.module.js";
import { TOPIC_STORE } from "../../dist/modules/topics/topic-store.js";
import { example, PNG_SIGNATURE, sharedMediaCases } from "../media-store-cases.mjs";
import { openStorage } from "../storage-context.mjs";
import { createTopicFixture, databaseSkipReason } from "./fixtures.mjs";

const databaseCase = (name, fn) => test(name, { skip: databaseSkipReason() }, fn);

const migrationSql = (name) =>
  readFile(new URL(`../../prisma/migrations/${name}/migration.sql`, import.meta.url), "utf8");

async function context(t, fixture) {
  fixture ??= await createTopicFixture({ schema: `media "quoted" ${randomUUID().slice(0, 8)}` });
  if (!fixture.registered) {
    fixture.registered = true;
    t.after(() => fixture.close());
  }
  const app = await NestFactory.createApplicationContext(
    TopicStorageModule.register({ databaseUrl: fixture.url }),
    { logger: false, abortOnError: false },
  );
  let closed = false;
  const close = async () => { if (!closed) { closed = true; await app.close(); } };
  t.after(close);
  return { fixture, app, close, store: app.get(TOPIC_STORE), tx: app.get(TRANSACTION_MANAGER) };
}

const newTopic = async (store, title = "Media") => {
  const subject = { id: randomUUID(), title, format: "Video", style: "Simple" };
  await store.insert(subject);
  return subject;
};

for (const [acceptance, name, scenario] of sharedMediaCases) {
  databaseCase(`${acceptance} ${name} in PostgreSQL`, async (t) => {
    await scenario((await context(t)).store);
  });
}

databaseCase("AC-3 the PostgreSQL media row holds the exact decoded bytes after reopening", async (t) => {
  const { fixture, store, close } = await context(t);
  const subject = await newTopic(store);
  const asset = await store.importMedia(subject.id, example());
  await close();
  await openStorage(fixture.url, { defer: (fn) => t.after(fn) });
  const { rows } = await fixture.query(
    'SELECT bytes, size FROM media_assets WHERE id = $1 AND "topicId" = $2',
    [asset.id, subject.id],
  );
  assert.equal(rows.length, 1);
  assert.equal(rows[0].size, 8);
  assert.deepEqual(Buffer.from(rows[0].bytes), PNG_SIGNATURE);
});

databaseCase("AC-10 rolling back an importMedia transaction leaves no asset row", async (t) => {
  const { fixture, store, tx } = await context(t);
  const subject = await newTopic(store);
  const marker = new Error("rollback import");
  let id;
  await assert.rejects(
    tx.run(async () => {
      const asset = await store.importMedia(subject.id, example());
      id = asset.id;
      assert.equal((await store.listMedia(subject.id)).length, 1);
      throw marker;
    }),
    (error) => error === marker,
  );
  const { rows } = await fixture.query("SELECT id FROM media_assets WHERE id = $1", [id]);
  assert.deepEqual(rows, []);
  assert.deepEqual(await store.listMedia(subject.id), []);
});

databaseCase("AC-11 listMedia reproduces the saved metadata after reopening the database", async (t) => {
  const { fixture, store, close } = await context(t);
  const subject = await newTopic(store);
  const first = await store.importMedia(subject.id, example());
  const second = await store.importMedia(subject.id, { ...example(), name: "b.png", rights: "Licensed" });
  await close();
  const reopened = (await context(t, fixture)).store;
  assert.deepEqual(await reopened.listMedia(subject.id), [first, second]);
});

databaseCase("AC-1 0007 preserves the populated 0006 RevisionView", async (t) => {
  const ids = {
    topic: randomUUID(), source: randomUUID(), claim: randomUUID(),
    brief: randomUUID(), revision: randomUUID(),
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
      ]) {
        await client.query(await migrationSql(name));
        applied.push(name);
      }
      await client.query("INSERT INTO topics (id, title, format) VALUES ($1,'Legacy','Both')", [ids.topic]);
      await client.query("INSERT INTO research_sources (id, \"topicId\", kind, value) VALUES ($1,$2,'citation','Lab notes')", [ids.source, ids.topic]);
      await client.query("INSERT INTO claims (id, \"topicId\", \"sourceId\", text, status) VALUES ($1,$2,$3,'Sample size','verified')", [ids.claim, ids.topic, ids.source]);
      await client.query("INSERT INTO brief_snapshots (id, \"topicId\", version, direction, evidence) VALUES ($1,$2,1,'First',$3)", [ids.brief, ids.topic, JSON.stringify(evidence)]);
      await client.query("INSERT INTO output_revisions (id, \"topicId\", \"snapshotId\", kind, version, text) VALUES ($1,$2,$3,'Post',1,'Legacy')", [ids.revision, ids.topic, ids.brief]);
      return applied;
    },
  });
  t.after(() => fixture.close());
  const { store } = await context(t, fixture);
  const before = await store.readRevisions(ids.topic, "Post");
  assert.equal(before.history.length, 1);
  await fixture.query(await migrationSql("0007_media"));
  assert.deepEqual(await store.readRevisions(ids.topic, "Post"), before);
  assert.deepEqual(before.history[0].revision, {
    id: ids.revision, topicId: ids.topic, snapshotId: ids.brief, kind: "Post", version: 1, text: "Legacy",
  });
  assert.deepEqual(await store.listMedia(ids.topic), []);
});
