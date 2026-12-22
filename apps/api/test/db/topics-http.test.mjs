import { PrismaService } from "@nathapp/nestjs-prisma";
import assert from "node:assert/strict";
import test, { after } from "node:test";
import { EventEmitter2 } from "@nestjs/event-emitter";
import { createApp } from "../../dist/app-wiring.js";
import { PrismaTopicRepository } from "../../dist/modules/topics/prisma-topic.repository.js";
import { TOPIC_STORE } from "../../dist/modules/topics/topic-store.js";
import { createTopicFixture, databaseSkipReason } from "./fixtures.mjs";

// Cases need the disposable database: a database-free runner reports them as
// skipped, while `bun run test:db` refuses to start without the URL.
const databaseCase = (name, fn) =>
  test(name, { skip: databaseSkipReason() }, fn);

// The application is pointed at one fixture schema at a time; a developer's
// ambient VEYRA_DATABASE_URL is never used and is restored when this file ends.
const ambientDatabaseUrl = process.env.VEYRA_DATABASE_URL;
delete process.env.VEYRA_DATABASE_URL;
after(() => {
  if (ambientDatabaseUrl === undefined) {
    delete process.env.VEYRA_DATABASE_URL;
  } else {
    process.env.VEYRA_DATABASE_URL = ambientDatabaseUrl;
  }
});

/** Opens a fresh migrated schema and points the application at it. */
async function openFixture(t) {
  const fixture = await createTopicFixture();
  t.after(() => fixture.close());
  return fixture;
}

/** Initializes an application configured for one database URL. */
async function openApp(t, databaseUrl) {
  process.env.VEYRA_DATABASE_URL = databaseUrl;
  const app = await createApp();
  t.after(async () => {
    delete process.env.VEYRA_DATABASE_URL;
    await app.close().catch(() => undefined);
  });
  await app.init();
  return app;
}

/** Replaces the selected store's method with a spy that records its calls. */
function spyOn(app, method) {
  const store = app.get(TOPIC_STORE);
  assert.ok(
    store instanceof PrismaTopicRepository,
    "database mode must select the PostgreSQL store",
  );
  const calls = [];
  const original = store[method].bind(store);
  store[method] = async (...args) => {
    calls.push(args);
    return original(...args);
  };
  return { store, calls };
}

async function waitFor(predicate, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (await predicate()) {
      return;
    }
    if (Date.now() > deadline) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

const server = (app) => app.getHttpAdapter().getInstance();
const post = (app, payload) =>
  server(app).inject({ method: "POST", url: "/topics", payload });

databaseCase(
  "AC-4 initialization fails when the topic table is missing",
  async (t) => {
    const fixture = await openFixture(t);
    await fixture.query("ALTER TABLE topics RENAME TO unavailable_topics");
    await assert.rejects(openApp(t, fixture.url), {
      message: "Topic database unavailable",
    });
  },
);

databaseCase(
  "AC-6 POST /topics passes the normalized topic to insert",
  async (t) => {
    const fixture = await openFixture(t);
    const app = await openApp(t, fixture.url);
    const { calls } = spyOn(app, "insert");

    const response = await post(app, {
      title: " A ",
      format: "Post",
      style: "Color",
    });

    assert.equal(response.statusCode, 201);
    const created = response.json().data;
    assert.equal(calls.length, 1);
    const [topic] = calls[0];
    assert.equal(topic.id, created.id);
    assert.equal(topic.title, "A");
    assert.equal(topic.format, "Post");
    assert.equal("style" in topic, false, "a Post carries no style");
    assert.deepEqual(topic, created);
    assert.deepEqual(Object.keys(created).sort(), ["format", "id", "title"]);
    assert.match(
      created.id,
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
    );
  },
);

databaseCase(
  "AC-7 GET /topics calls list once with no arguments",
  async (t) => {
    const fixture = await openFixture(t);
    const app = await openApp(t, fixture.url);
    const { calls } = spyOn(app, "list");

    const response = await server(app).inject("/topics");

    assert.equal(response.statusCode, 200);
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0], []);
  },
);

databaseCase(
  "AC-8 three topics survive a restart in reverse order for both URL schemes",
  async (t) => {
    for (const scheme of ["postgres", "postgresql"]) {
      const fixture = await openFixture(t);
      const url = fixture.url.replace(/^postgres(ql)?:/, `${scheme}:`);

      const first = await openApp(t, url);
      const created = [];
      for (const payload of [
        { title: "Post topic", format: "Post" },
        { title: "Video topic", format: "Video", style: "Simple" },
        { title: "Both topic", format: "Both", style: "Color" },
      ]) {
        const response = await post(first, payload);
        assert.equal(response.statusCode, 201, `${scheme} ${payload.format}`);
        created.push(response.json().data);
      }
      await first.close();

      const second = await openApp(t, url);
      const listed = await server(second).inject("/topics");

      assert.equal(listed.statusCode, 200);
      assert.deepEqual(
        listed.json(),
        { ret: 0, data: [...created].reverse() },
        `${scheme} must return the stored topics newest first`,
      );
    }
  },
);

databaseCase(
  "AC-9 a Video without a style is rejected in database mode",
  async (t) => {
    const fixture = await openFixture(t);
    const app = await openApp(t, fixture.url);

    const response = await post(app, { title: "A", format: "Video" });

    assert.equal(response.statusCode, 400);
    assert.deepEqual((await server(app).inject("/topics")).json().data, []);
  },
);

databaseCase(
  "AC-10 a whitespace-only title never reaches the store",
  async (t) => {
    const fixture = await openFixture(t);
    const app = await openApp(t, fixture.url);
    const { calls } = spyOn(app, "insert");

    const response = await post(app, { title: "   ", format: "Post" });

    assert.equal(response.statusCode, 400);
    assert.equal(calls.length, 0);
  },
);

databaseCase(
  "AC-11 no creation event arrives while the insert is pending",
  async (t) => {
    const fixture = await openFixture(t);
    const app = await openApp(t, fixture.url);
    const { store } = spyOn(app, "insert");
    const insert = store.insert.bind(store);
    let release;
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    let started = 0;
    store.insert = async (topic) => {
      started += 1;
      await gate;
      return insert(topic);
    };
    const events = [];
    app.get(EventEmitter2).on("topic.created", (event) => events.push(event));

    const pending = post(app, { title: "A", format: "Post" });
    await waitFor(() => started === 1);

    assert.equal(started, 1, "the request reached the store");
    assert.deepEqual(
      events,
      [],
      "no event may arrive before the write resolves",
    );

    release();
    const response = await pending;
    assert.equal(response.statusCode, 201);
    assert.deepEqual(events, [{ id: response.json().data.id }]);
  },
);

databaseCase(
  "supplementary Unicode characters round-trip through PostgreSQL",
  async (t) => {
    const fixture = await openFixture(t);
    const app = await openApp(t, fixture.url);
    const title = "A🚀B";
    const created = await post(app, { title, format: "Post" });
    assert.equal(created.statusCode, 201);
    assert.equal(created.json().data.title, title);
    const listed = await server(app).inject("/topics");
    assert.deepEqual(listed.json().data, [created.json().data]);
  },
);

databaseCase(
  "a title containing U+0000 is rejected in database mode before storage",
  async (t) => {
    const fixture = await openFixture(t);
    const app = await openApp(t, fixture.url);
    const { calls } = spyOn(app, "insert");

    const response = await post(app, { title: "A\u0000B", format: "Post" });

    assert.equal(response.statusCode, 400);
    assert.equal(calls.length, 0, "invalid input must not reach the store");
    assert.deepEqual((await server(app).inject("/topics")).json().data, []);
  },
);

databaseCase(
  "AC-13 and AC-14 a real storage failure answers 503 with the stable public body",
  async (t) => {
    const fixture = await openFixture(t);
    const app = await openApp(t, fixture.url);
    const events = [];
    app.get(EventEmitter2).on("topic.created", (event) => events.push(event));
    // The application is already serving; the table disappearing afterwards is
    // exactly the post-startup failure the routes have to answer for.
    await fixture.query("ALTER TABLE topics RENAME TO unavailable_topics");

    const created = await post(app, { title: "A", format: "Post" });

    assert.equal(created.statusCode, 503);
    assert.equal(
      created.body,
      '{"ret":-503,"message":"Topic database unavailable"}',
    );
    assert.deepEqual(
      events,
      [],
      "an unconfirmed write emits no creation event",
    );

    const listed = await server(app).inject("/topics");

    assert.equal(listed.statusCode, 503);
    assert.equal(
      listed.body,
      '{"ret":-503,"message":"Topic database unavailable"}',
    );
  },
);

databaseCase(
  "closing the application releases the selected store",
  async (t) => {
    const fixture = await openFixture(t);
    const app = await openApp(t, fixture.url);
    const store = app.get(PrismaService);
    let releases = 0;
    const release = store.onModuleDestroy.bind(store);
    store.onModuleDestroy = async () => {
      releases += 1;
      await release();
    };

    await app.close();

    assert.equal(releases, 1);
  },
);

databaseCase(
  "AC-12 a confirmed insert delivers exactly one creation event",
  async (t) => {
    const fixture = await openFixture(t);
    const app = await openApp(t, fixture.url);
    const events = [];
    app.get(EventEmitter2).on("topic.created", (event) => events.push(event));

    const response = await post(app, {
      title: "A",
      format: "Both",
      style: "Color",
    });

    assert.equal(response.statusCode, 201);
    const created = response.json().data;
    assert.equal(events.length, 1);
    assert.deepEqual(Object.keys(events[0]), ["id"]);
    assert.equal(events[0].id, created.id);
    assert.deepEqual(events, [{ id: created.id }]);
  },
);
