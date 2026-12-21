import assert from "node:assert/strict";
import test from "node:test";
import { createApp } from "../../dist/app-wiring.js";
import { PrismaTopicRepository } from "../../dist/modules/topics/prisma-topic.repository.js";
import { TOPIC_STORE } from "../../dist/modules/topics/topic-store.js";
import { createTopicFixture, databaseSkipReason } from "./fixtures.mjs";

const databaseCase = (name, fn) => test(name, { skip: databaseSkipReason() }, fn);
const id = "5a377351-ae29-4951-8656-570e22935f24";
const server = (app) => app.getHttpAdapter().getInstance();
const inject = (app, method, url, payload) => server(app).inject({ method, url, payload });

async function setup(t) {
  const fixture = await createTopicFixture();
  t.after(() => fixture.close());
  process.env.VEYRA_DATABASE_URL = fixture.url;
  const app = await createApp();
  t.after(async () => { delete process.env.VEYRA_DATABASE_URL; await app.close().catch(() => undefined); });
  await app.init();
  const store = app.get(TOPIC_STORE);
  assert.ok(store instanceof PrismaTopicRepository);
  return { app, store };
}

databaseCase("AC-1 and AC-2 PostgreSQL selector preserves active envelope and passes exact arguments", async (t) => {
  const { app, store } = await setup(t);
  const calls = [];
  const list = store.list.bind(store);
  store.list = async (...args) => { calls.push(args); return list(...args); };
  const created = await inject(app, "POST", "/topics", { title: "A", format: "Both", style: "Color" });
  assert.equal(created.statusCode, 201);
  const implicit = await inject(app, "GET", "/topics");
  const explicit = await inject(app, "GET", "/topics?archived=false");
  assert.deepEqual(explicit.json(), implicit.json());
  const archive = await inject(app, "GET", "/topics?archived=true");
  assert.deepEqual(archive.json(), { ret: 0, data: [] });
  assert.deepEqual(calls, [[], [false], [true]]);
});

databaseCase("AC-3, AC-7, AC-8 and AC-9 PostgreSQL PATCH responses and collection transitions", async (t) => {
  const { app, store } = await setup(t);
  const calls = [];
  const patchTopic = store.patchTopic.bind(store);
  store.patchTopic = async (...args) => { calls.push(args); return patchTopic(...args); };
  const created = await inject(app, "POST", "/topics", { title: "Topic A", format: "Both", style: "Color" });
  assert.equal(created.statusCode, 201);
  const original = { ...created.json().data };
  const renamed = { ...original, title: "Sunset" };

  const title = await inject(app, "PATCH", `/topics/${original.id}`, { title: "  Sunset  " });
  assert.deepEqual([title.statusCode, title.json()], [200, { ret: 0, data: renamed }]);
  assert.deepEqual(calls[0], [original.id, { title: "Sunset" }]);
  for (const archived of [true, false]) {
    const response = await inject(app, "PATCH", `/topics/${original.id}`, { archived });
    assert.deepEqual([response.statusCode, response.json()], [200, { ret: 0, data: renamed }]);
    assert.deepEqual(calls.at(-1), [original.id, { archived }]);
  }
  await inject(app, "PATCH", `/topics/${original.id}`, { archived: true });
  assert.deepEqual((await inject(app, "GET", "/topics?archived=true")).json(), { ret: 0, data: [renamed] });
  await inject(app, "PATCH", `/topics/${original.id}`, { title: "Sunset again" });
  const archivedRenamed = { ...original, title: "Sunset again" };
  assert.deepEqual((await inject(app, "GET", "/topics?archived=true")).json(), { ret: 0, data: [archivedRenamed] });
  await inject(app, "PATCH", `/topics/${original.id}`, { archived: false });
  assert.deepEqual((await inject(app, "GET", "/topics")).json(), { ret: 0, data: [archivedRenamed] });
});
