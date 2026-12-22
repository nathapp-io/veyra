import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { TRANSACTION_MANAGER } from "@nathapp/nestjs-data";
import { NestFactory } from "@nestjs/core";
import { TopicStorageModule } from "../../dist/modules/topics/topic-storage.module.js";
import { TOPIC_STORE } from "../../dist/modules/topics/topic-store.js";
import { openStorage } from "../storage-context.mjs";
import { createTopicFixture, databaseSkipReason } from "./fixtures.mjs";

const databaseCase = (name, fn) => test(name, { skip: databaseSkipReason() }, fn);
const migration2 = fileURLToPath(new URL("../../prisma/migrations/0002_topic_archive/migration.sql", import.meta.url));

 databaseCase("US-001 AC-1 and AC-2 upgrade preserves the fixture identity and defaults active", async (t) => {
  const fixture = await createTopicFixture({ migrate: async (client, schema) => {
    await client.query(`SET search_path TO "${schema}"`);
    await client.query(await readFile(new URL("../../prisma/migrations/0001_topics/migration.sql", import.meta.url), "utf8"));
    await client.query("INSERT INTO topics (id, title, format, style) VALUES ($1, $2, $3, $4)", ["11111111-1111-4111-8111-111111111111", "Sunset", "Both", "Color"]);
    const before = (await client.query("SELECT id::text, seq FROM topics")).rows[0];
    await client.query(await readFile(migration2, "utf8"));
    const after = (await client.query("SELECT id::text, seq, archived FROM topics")).rows[0];
    assert.equal(after.archived, false);
    assert.deepEqual({ id: after.id, seq: after.seq }, before);
    return ["0001_topics", "0002_topic_archive"];
  }});
  t.after(() => fixture.close());
  assert.deepEqual(fixture.migrations, ["0001_topics", "0002_topic_archive"]);
 });

databaseCase("US-001 AC-3..13 PostgreSQL store patches atomic fields and survives restart", async (t) => {
  const fixture = await createTopicFixture();
  t.after(() => fixture.close());
  const cleanup = new AsyncDisposableStack();
  t.after(() => cleanup.disposeAsync());
  const store = await openStorage(fixture.url, cleanup);
  const a = { id: "11111111-1111-4111-8111-111111111111", title: "A", format: "Both", style: "Color" };
  const b = { id: "22222222-2222-4222-8222-222222222222", title: "B", format: "Post" };
  await store.insert(a); await store.insert(b);
  assert.deepEqual(await store.patchTopic(a.id, { title: "Sunset" }), { ...a, title: "Sunset" });
  assert.deepEqual(await store.patchTopic(b.id, { archived: true }), b);
  assert.deepEqual(await store.list(), [{ ...a, title: "Sunset" }]);
  await store.patchTopic(a.id, { archived: true });
  await store.patchTopic(b.id, { archived: true });
  assert.deepEqual(await store.list(true), [b, { ...a, title: "Sunset" }]);
  await store.patchTopic(a.id, { archived: false });
  await store.patchTopic(a.id, { archived: false });
  await store.patchTopic(b.id, { archived: false });
  assert.deepEqual(await store.list(), [b, { ...a, title: "Sunset" }]);
  assert.equal(await store.patchTopic("33333333-3333-4333-8333-333333333333", { archived: true }), null);
  assert.equal(await store.patchTopic("33333333-3333-4333-8333-333333333333", { title: "missing" }), null);
  await store.patchTopic(a.id, { title: "First" });
  await store.patchTopic(a.id, { title: "Final" });
  assert.equal((await store.list())[1].title, "Final");
 });

databaseCase("US-001 AC-10 overlapping title and archive changes compose", async (t) => {
  const fixture = await createTopicFixture();
  t.after(() => fixture.close());
  const cleanup = new AsyncDisposableStack();
  t.after(() => cleanup.disposeAsync());
  const store = await openStorage(fixture.url, cleanup);
  const fresh = {
    id: "44444444-4444-4444-8444-444444444444",
    title: "Later",
    format: "Both",
    style: "Color",
  };
  await store.insert(fresh);
  const titleWrite = store.patchTopic(fresh.id, { title: "Sunset" });
  const archiveWrite = store.patchTopic(fresh.id, { archived: true });
  await Promise.all([titleWrite, archiveWrite]);
  assert.deepEqual(await store.list(true), [{ ...fresh, title: "Sunset" }]);
});

databaseCase("US-001 AC-12 rollback leaves an archive patch active", async (t) => {
  const fixture = await createTopicFixture();
  t.after(() => fixture.close());
  const app = await NestFactory.createApplicationContext(TopicStorageModule.register({ databaseUrl: fixture.url }), { logger: false });
  t.after(() => app.close());
  const store = app.get(TOPIC_STORE);
  const topic = { id: "44444444-4444-4444-8444-444444444444", title: "A", format: "Post" };
  await store.insert(topic);
  const marker = new Error("rollback marker");
  await assert.rejects(app.get(TRANSACTION_MANAGER).run(async () => {
    await store.patchTopic(topic.id, { archived: true });
    throw marker;
  }), (error) => error === marker);
  assert.deepEqual(await store.list(), [topic]);
  assert.deepEqual(await store.list(true), []);
 });

databaseCase("US-001 AC-13 retitled archived topic is visible after application restart", async (t) => {
  const fixture = await createTopicFixture();
  t.after(() => fixture.close());
  const first = await NestFactory.createApplicationContext(TopicStorageModule.register({ databaseUrl: fixture.url }), { logger: false });
  const store = first.get(TOPIC_STORE);
  const topic = { id: "55555555-5555-4555-8555-555555555555", title: "A", format: "Both", style: "Color" };
  await store.insert(topic);
  await store.patchTopic(topic.id, { title: "Sunset" });
  await store.patchTopic(topic.id, { archived: true });
  await first.close();
  const secondCleanup = new AsyncDisposableStack();
  t.after(() => secondCleanup.disposeAsync());
  const secondStore = await openStorage(fixture.url, secondCleanup);
  assert.deepEqual(await secondStore.list(true), [{ ...topic, title: "Sunset" }]);
 });
