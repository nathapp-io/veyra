import assert from "node:assert/strict";
import test from "node:test";
import { createApp } from "../dist/app-wiring.js";
import { TOPIC_STORE } from "../dist/modules/topics/topic-store.js";

const topic = (id, title, format = "Both", style = "Color") => ({ id, title, format, ...(style ? { style } : {}) });
const A = topic("11111111-1111-4111-8111-111111111111", "A");
const B = topic("22222222-2222-4222-8222-222222222222", "B", "Post", undefined);

 test("US-001 AC-3..11 memory store management keeps fields, order and explicit membership", async (t) => {
  delete process.env.VEYRA_DATABASE_URL;
  const app = await createApp();
  t.after(() => app.close());
  await app.init();
  const store = app.get(TOPIC_STORE);
  await store.insert(A);
  await store.insert(B);
  assert.deepEqual(await store.patchTopic(A.id, { archived: true }), A);
  assert.deepEqual(await store.list(), [B]);
  await store.patchTopic(A.id, { archived: false });
  assert.deepEqual(await store.patchTopic(A.id, { title: "Sunset" }), { ...A, title: "Sunset" });
  assert.deepEqual(await store.patchTopic(B.id, { archived: true }), B);
  assert.deepEqual(await store.list(), [{ ...A, title: "Sunset" }]);
  await store.patchTopic(A.id, { archived: true });
  await store.patchTopic(B.id, { archived: true });
  assert.deepEqual(await store.list(true), [B, { ...A, title: "Sunset" }]);
  await store.patchTopic(A.id, { archived: true });
  assert.deepEqual(await store.list(true), [B, { ...A, title: "Sunset" }]);
  await store.patchTopic(A.id, { archived: false });
  await store.patchTopic(A.id, { archived: false });
  await store.patchTopic(B.id, { archived: false });
  assert.deepEqual(await store.list(), [B, { ...A, title: "Sunset" }]);
  assert.equal(await store.patchTopic("33333333-3333-4333-8333-333333333333", { title: "missing" }), null);
  assert.equal(await store.patchTopic("33333333-3333-4333-8333-333333333333", { archived: true }), null);
  await store.patchTopic(A.id, { title: "First" });
  await store.patchTopic(A.id, { title: "Second" });
  assert.equal((await store.list())[1].title, "Second");
 });

test("US-001 AC-14 a fresh memory store has no archived members", async (t) => {
  delete process.env.VEYRA_DATABASE_URL;
  const first = await createApp();
  t.after(() => first.close());
  await first.init();
  const store = first.get(TOPIC_STORE);
  await store.insert(A);
  await store.patchTopic(A.id, { archived: true });
  const second = await createApp();
  t.after(() => second.close());
  await second.init();
  assert.deepEqual(await second.get(TOPIC_STORE).list(true), []);
 });

test("US-001 AC-10 overlapping title and archive changes compose in memory", async (t) => {
  delete process.env.VEYRA_DATABASE_URL;
  const app = await createApp();
  t.after(() => app.close());
  await app.init();
  const store = app.get(TOPIC_STORE);
  const fresh = { ...A, id: "44444444-4444-4444-8444-444444444444", title: "Later" };
  await store.insert(fresh);
  const titleWrite = store.patchTopic(fresh.id, { title: "Sunset" });
  const archiveWrite = store.patchTopic(fresh.id, { archived: true });
  await Promise.all([titleWrite, archiveWrite]);
  assert.deepEqual(await store.list(true), [{ ...fresh, title: "Sunset" }]);
});
