import assert from "node:assert/strict";
import test from "node:test";
import { EventEmitter2 } from "@nestjs/event-emitter";
import { createApp } from "../dist/app-wiring.js";
import { TOPIC_STORE } from "../dist/modules/topics/topic-store.js";

const id = "5a377351-ae29-4951-8656-570e22935f24";
const topic = { id, title: "Topic A", format: "Both", style: "Color" };

async function setup(t, { seed = topic } = {}) {
  const previousDatabaseUrl = process.env.VEYRA_DATABASE_URL;
  delete process.env.VEYRA_DATABASE_URL;
  const app = await createApp();
  t.after(async () => {
    try {
      await app.close();
    } finally {
      if (previousDatabaseUrl === undefined) {
        delete process.env.VEYRA_DATABASE_URL;
      } else {
        process.env.VEYRA_DATABASE_URL = previousDatabaseUrl;
      }
    }
  });
  await app.init();
  const store = app.get(TOPIC_STORE);
  if (seed !== null) await store.insert(seed);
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

for (const example of [
  { name: "title", change: { title: "  Sunset  " }, expectedTitle: "Sunset" },
  { name: "archived true", change: { archived: true }, expectedTitle: "Fresh topic" },
  { name: "archived false", change: { archived: false }, expectedTitle: "Fresh topic" },
]) {
  test(`AC-7 fresh Both/Color PATCH ${example.name} returns the complete Result`, async (t) => {
    const { app, calls } = await setup(t, { seed: null });
    const created = await inject(app, "POST", "/topics", {
      title: "Fresh topic",
      format: "Both",
      style: "Color",
    });
    assert.equal(created.statusCode, 201);
    const original = created.json().data;
    assert.deepEqual(original, {
      id: original.id,
      title: "Fresh topic",
      format: "Both",
      style: "Color",
    });
    const response = await inject(app, "PATCH", `/topics/${original.id}`, example.change);
    assert.deepEqual([response.statusCode, response.json()], [
      200,
      { ret: 0, data: { ...original, title: example.expectedTitle } },
    ]);
    assert.deepEqual(calls.patchTopic, [
      [
        original.id,
        "title" in example.change
          ? { title: example.expectedTitle }
          : example.change,
      ],
    ]);
  });
}

test("AC-8 archiving and restoring a fresh Both topic returns the original record through GET", async (t) => {
  const { app } = await setup(t, { seed: null });
  const created = await inject(app, "POST", "/topics", {
    title: "Fresh topic",
    format: "Both",
    style: "Color",
  });
  const original = created.json().data;
  const archived = await inject(app, "PATCH", `/topics/${original.id}`, { archived: true });
  assert.deepEqual([archived.statusCode, archived.json()], [
    200,
    { ret: 0, data: original },
  ]);
  assert.deepEqual((await inject(app, "GET", "/topics?archived=true")).json(), {
    ret: 0,
    data: [original],
  });
  assert.deepEqual((await inject(app, "GET", "/topics")).json(), {
    ret: 0,
    data: [],
  });
  const restored = await inject(app, "PATCH", `/topics/${original.id}`, { archived: false });
  assert.deepEqual([restored.statusCode, restored.json()], [
    200,
    { ret: 0, data: original },
  ]);
  assert.deepEqual((await inject(app, "GET", "/topics")).json(), {
    ret: 0,
    data: [original],
  });
  assert.deepEqual((await inject(app, "GET", "/topics?archived=true")).json(), {
    ret: 0,
    data: [],
  });
});

test("AC-11 PATCH counts supplementary characters as single title characters", async (t) => {
  const { app, calls } = await setup(t);
  for (const characters of [81, 160]) {
    const title = "🚀".repeat(characters);
    const response = await inject(app, "PATCH", `/topics/${id}`, { title });
    assert.equal(response.statusCode, 200, `${characters} supplementary characters`);
    assert.deepEqual(response.json(), {
      ret: 0,
      data: { ...topic, title },
    });
  }
  const tooLong = "🚀".repeat(161);
  const rejected = await inject(app, "PATCH", `/topics/${id}`, { title: tooLong });
  assert.equal(rejected.statusCode, 400);
  assert.equal(calls.patchTopic.length, 2);
});

test("AC-11 PATCH counts presentation sequences like the creation validator", async (t) => {
  const { app, calls } = await setup(t);
  let accepted = 0;
  for (const sequence of ["\u2764\uFE0F", "\u2764\uFE0E"]) {
    for (const characters of [81, 160]) {
      const title = sequence.repeat(characters);
      const response = await inject(app, "PATCH", `/topics/${id}`, { title });
      assert.equal(response.statusCode, 200, `${characters} presentation sequences`);
      assert.deepEqual(response.json(), {
        ret: 0,
        data: { ...topic, title },
      });
      accepted += 1;
    }
    const atLimit = `${sequence}${"a".repeat(159)}`;
    const boundary = await inject(app, "PATCH", `/topics/${id}`, { title: atLimit });
    assert.equal(boundary.statusCode, 200, "one presentation sequence and 159 ASCII");
    assert.deepEqual(boundary.json(), {
      ret: 0,
      data: { ...topic, title: atLimit },
    });
    accepted += 1;
    for (const title of [sequence.repeat(161), `${sequence}${"a".repeat(160)}`]) {
      const rejected = await inject(app, "PATCH", `/topics/${id}`, { title });
      assert.equal(rejected.statusCode, 400, `over-limit presentation sequence`);
    }
  }
  assert.equal(calls.patchTopic.length, accepted);
  const created = await inject(app, "POST", "/topics", {
    title: "\u2764\uFE0F".repeat(160),
    format: "Post",
  });
  assert.equal(created.statusCode, 201, "creation agrees with the PATCH length predicate");
});

test("AC-7 PATCH resolves uppercase and mixed-case UUIDs like the canonical form", async (t) => {
  const { app, calls } = await setup(t);
  const uppercase = id.toUpperCase();
  const mixed = "5A377351-ae29-4951-8656-570E22935F24";
  const renamed = await inject(app, "PATCH", `/topics/${uppercase}`, { title: "Upper" });
  assert.deepEqual([renamed.statusCode, renamed.json()], [
    200,
    { ret: 0, data: { ...topic, title: "Upper" } },
  ]);
  const archived = await inject(app, "PATCH", `/topics/${mixed}`, { archived: true });
  assert.deepEqual([archived.statusCode, archived.json()], [
    200,
    { ret: 0, data: { ...topic, title: "Upper" } },
  ]);
  assert.deepEqual(calls.patchTopic, [
    [id, { title: "Upper" }],
    [id, { archived: true }],
  ]);
});
