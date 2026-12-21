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
  const previousDatabaseUrl = process.env.VEYRA_DATABASE_URL;
  const fixture = await createTopicFixture();
  t.after(() => fixture.close());
  process.env.VEYRA_DATABASE_URL = fixture.url;
  const app = await createApp();
  t.after(async () => {
    try {
      await app.close().catch(() => undefined);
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

for (const example of [
  { name: "title", change: { title: "  Sunset  " }, expectedTitle: "Sunset" },
  { name: "archived true", change: { archived: true }, expectedTitle: "Fresh topic" },
  { name: "archived false", change: { archived: false }, expectedTitle: "Fresh topic" },
]) {
  databaseCase(`AC-7 fresh Both/Color PATCH ${example.name} returns the complete Result`, async (t) => {
    const { app, store } = await setup(t);
    const calls = [];
    const patchTopic = store.patchTopic.bind(store);
    store.patchTopic = async (...args) => { calls.push(args); return patchTopic(...args); };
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
    assert.deepEqual(calls, [
      [
        original.id,
        "title" in example.change
          ? { title: example.expectedTitle }
          : example.change,
      ],
    ]);
  });
}

databaseCase("AC-8 archiving and restoring a fresh Both topic returns the original record through GET", async (t) => {
  const { app } = await setup(t);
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

databaseCase("AC-11 PATCH counts supplementary characters as single title characters", async (t) => {
  const { app } = await setup(t);
  const created = await inject(app, "POST", "/topics", {
    title: "Fresh topic",
    format: "Both",
    style: "Color",
  });
  const original = created.json().data;
  for (const characters of [81, 160]) {
    const title = "🚀".repeat(characters);
    const response = await inject(app, "PATCH", `/topics/${original.id}`, { title });
    assert.equal(response.statusCode, 200, `${characters} supplementary characters`);
    assert.deepEqual(response.json(), {
      ret: 0,
      data: { ...original, title },
    });
  }
  const rejected = await inject(app, "PATCH", `/topics/${original.id}`, {
    title: "🚀".repeat(161),
  });
  assert.equal(rejected.statusCode, 400);
  assert.deepEqual((await inject(app, "GET", "/topics")).json(), {
    ret: 0,
    data: [{ ...original, title: "🚀".repeat(160) }],
  });
});

databaseCase("AC-11 PATCH counts presentation sequences like the creation validator", async (t) => {
  const { app } = await setup(t);
  const created = await inject(app, "POST", "/topics", {
    title: "Sequence topic",
    format: "Both",
    style: "Color",
  });
  const original = created.json().data;
  let lastTitle = original.title;
  for (const sequence of ["\u2764\uFE0F", "\u2764\uFE0E"]) {
    for (const characters of [81, 160]) {
      const title = sequence.repeat(characters);
      const response = await inject(app, "PATCH", `/topics/${original.id}`, { title });
      assert.equal(response.statusCode, 200, `${characters} presentation sequences`);
      assert.deepEqual(response.json(), {
        ret: 0,
        data: { ...original, title },
      });
      lastTitle = title;
    }
    const atLimit = `${sequence}${"a".repeat(159)}`;
    const boundary = await inject(app, "PATCH", `/topics/${original.id}`, { title: atLimit });
    assert.equal(boundary.statusCode, 200, "one presentation sequence and 159 ASCII");
    assert.deepEqual(boundary.json(), {
      ret: 0,
      data: { ...original, title: atLimit },
    });
    lastTitle = atLimit;
    for (const title of [sequence.repeat(161), `${sequence}${"a".repeat(160)}`]) {
      const rejected = await inject(app, "PATCH", `/topics/${original.id}`, { title });
      assert.equal(rejected.statusCode, 400, "over-limit presentation sequence");
    }
  }
  assert.deepEqual((await inject(app, "GET", "/topics")).json(), {
    ret: 0,
    data: [{ ...original, title: lastTitle }],
  });
  const createdBoundary = await inject(app, "POST", "/topics", {
    title: "\u2764\uFE0F".repeat(160),
    format: "Post",
  });
  assert.equal(createdBoundary.statusCode, 201, "creation agrees with the PATCH length predicate");
});

databaseCase("AC-7 PATCH resolves uppercase and mixed-case UUIDs like the canonical form", async (t) => {
  const { app, store } = await setup(t);
  const calls = [];
  const patchTopic = store.patchTopic.bind(store);
  store.patchTopic = async (...args) => { calls.push(args); return patchTopic(...args); };
  const created = await inject(app, "POST", "/topics", {
    title: "Fresh topic",
    format: "Both",
    style: "Color",
  });
  const original = created.json().data;
  const uppercase = original.id.toUpperCase();
  const mixed = `${original.id.slice(0, 8).toUpperCase()}${original.id.slice(8)}`;
  const renamed = await inject(app, "PATCH", `/topics/${uppercase}`, { title: "Upper" });
  assert.deepEqual([renamed.statusCode, renamed.json()], [
    200,
    { ret: 0, data: { ...original, title: "Upper" } },
  ]);
  const archived = await inject(app, "PATCH", `/topics/${mixed}`, { archived: true });
  assert.deepEqual([archived.statusCode, archived.json()], [
    200,
    { ret: 0, data: { ...original, title: "Upper" } },
  ]);
  assert.deepEqual(calls, [
    [original.id, { title: "Upper" }],
    [original.id, { archived: true }],
  ]);
});
