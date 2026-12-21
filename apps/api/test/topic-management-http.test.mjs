import assert from "node:assert/strict";
import test from "node:test";
import { EventEmitter2 } from "@nestjs/event-emitter";
import { createApp } from "../dist/app-wiring.js";
import { TOPIC_STORE } from "../dist/modules/topics/topic-store.js";

const id = "5a377351-ae29-4951-8656-570e22935f24";
const topic = { id, title: "Topic A", format: "Both", style: "Color" };

async function setup(t) {
  delete process.env.VEYRA_DATABASE_URL;
  const app = await createApp();
  t.after(async () => { delete process.env.VEYRA_DATABASE_URL; await app.close(); });
  await app.init();
  const store = app.get(TOPIC_STORE);
  await store.insert(topic);
  const calls = { list: [], patchTopic: [] };
  const list = store.list.bind(store);
  const patch = store.patchTopic.bind(store);
  store.list = async (...args) => { calls.list.push(args); return list(...args); };
  store.patchTopic = async (...args) => { calls.patchTopic.push(args); return patch(...args); };
  return { app, calls, store };
}
const inject = (app, method, url, payload) => app.getHttpAdapter().getInstance().inject({ method, url, payload });

test("GET collection selection: exact archived selector and argument-free active mode", async (t) => {
  const { app, calls } = await setup(t);
  const archived = await inject(app, "GET", "/topics?archived=true");
  assert.equal(archived.statusCode, 200);
  assert.deepEqual(calls.list, [[true]]);
  calls.list.length = 0;
  const active = await inject(app, "GET", "/topics");
  const explicitActive = await inject(app, "GET", "/topics?archived=false");
  assert.deepEqual(explicitActive.json(), active.json());
  assert.deepEqual(calls.list, [[], [false]]);
});

test("PATCH accepts normalized single fields, supports archived title edits, and emits no event", async (t) => {
  const { app, calls } = await setup(t);
  const events = [];
  app.get(EventEmitter2).on("topic.created", (event) => events.push(event));
  const title = await inject(app, "PATCH", `/topics/${id}`, { title: "  Sunset  " });
  assert.equal(title.statusCode, 200);
  assert.deepEqual(title.json(), { ret: 0, data: { ...topic, title: "Sunset" } });
  assert.deepEqual(calls.patchTopic[0], [id, { title: "Sunset" }]);
  const renamed = { ...topic, title: "Sunset" };
  for (const archived of [true, false]) {
    const response = await inject(app, "PATCH", `/topics/${id}`, { archived });
    assert.equal(response.statusCode, 200);
    assert.deepEqual(response.json(), { ret: 0, data: renamed });
  }
  assert.deepEqual(calls.patchTopic.slice(1), [[id, { archived: true }], [id, { archived: false }]]);
  assert.deepEqual(events, []);
  const archiveResponse = await inject(app, "GET", "/topics?archived=true");
  assert.deepEqual(archiveResponse.json(), { ret: 0, data: [] });
  const activeResponse = await inject(app, "GET", "/topics");
  assert.deepEqual(activeResponse.json(), { ret: 0, data: [renamed] });
  const archive = await inject(app, "PATCH", `/topics/${id}`, { archived: true });
  assert.equal(archive.statusCode, 200);
  const titleArchived = await inject(app, "PATCH", `/topics/${id}`, { title: "  Sunset again  " });
  assert.equal(titleArchived.statusCode, 200);
  assert.deepEqual((await inject(app, "GET", "/topics?archived=true")).json(), {
    ret: 0, data: [{ ...topic, title: "Sunset again" }],
  });
  await inject(app, "PATCH", `/topics/${id}`, { archived: false });
  assert.deepEqual((await inject(app, "GET", "/topics")).json(), {
    ret: 0, data: [{ ...topic, title: "Sunset again" }],
  });
});

test("invalid selectors and patch bodies reject before store access", async (t) => {
  const { app, calls } = await setup(t);
  for (const url of ["/topics?archived=", "/topics?archived=1", "/topics?archived=true&archived=false"]) {
    assert.equal((await inject(app, "GET", url)).statusCode, 400);
  }
  for (const [path, payload] of [
    ["bad-id", { archived: true }], [id, {}], [id, []], [id, { title: "x", archived: true }],
    [id, { unknown: true }], [id, { archived: "true" }], [id, { title: 1 }],
    [id, { title: "" }], [id, { title: "  " }], [id, { title: "a\0b" }], [id, { title: "\ud800" }],
    [id, { title: `${"a".repeat(159)}  ` }],
  ]) assert.equal((await inject(app, "PATCH", `/topics/${path}`, payload)).statusCode, 400, JSON.stringify(payload));
  assert.deepEqual(calls.list, []);
  assert.deepEqual(calls.patchTopic, []);
});

test("missing topic and store failures map to 404 and stable 503", async (t) => {
  const { app, store } = await setup(t);
  const missing = await inject(app, "PATCH", "/topics/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", { archived: true });
  assert.equal(missing.statusCode, 404);
  const missingTitle = await inject(app, "PATCH", "/topics/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", { title: "Sunset" });
  assert.equal(missingTitle.statusCode, 404);
  const list = store.list;
  store.list = async () => { throw new Error("secret connection detail"); };
  const unavailable = await inject(app, "GET", "/topics?archived=true");
  assert.equal(unavailable.statusCode, 503);
  assert.deepEqual(unavailable.json(), { ret: -503, message: "Topic database unavailable" });
  store.list = list;
  const patch = store.patchTopic;
  store.patchTopic = async () => { throw new Error("secret connection detail"); };
  const writeUnavailable = await inject(app, "PATCH", `/topics/${id}`, { archived: true });
  assert.equal(writeUnavailable.statusCode, 503);
  assert.deepEqual(writeUnavailable.json(), { ret: -503, message: "Topic database unavailable" });
  store.patchTopic = patch;
});
