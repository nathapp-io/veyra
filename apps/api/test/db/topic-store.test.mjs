import { TRANSACTION_MANAGER } from "@nathapp/nestjs-data";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test from "node:test";
import { openStorage } from "../storage-context.mjs";
import { TopicStorageModule } from "../../dist/modules/topics/topic-storage.module.js";
import { PrismaService } from "@nathapp/nestjs-prisma";
import { NestFactory } from "@nestjs/core";
import {
  PrismaTopicRepository,
  TopicConflictError,
} from "../../dist/modules/topics/prisma-topic.repository.js";
import { createTopicFixture, databaseSkipReason } from "./fixtures.mjs";

// Cases need the disposable database: a database-free runner reports them as
// skipped, while `bun run test:db` refuses to start without the URL.
const databaseCase = (name, fn) =>
  test(name, { skip: databaseSkipReason() }, fn);

const POST_TOPIC = {
  id: "7f3d3a5c-1f4e-4a6e-9d3d-6b6f9f4c1a01",
  title: "A",
  format: "Post",
};
const VIDEO_TOPIC = {
  id: "7f3d3a5c-1f4e-4a6e-9d3d-6b6f9f4c1a02",
  title: "Explain the build",
  format: "Video",
  style: "Simple",
};
const BOTH_TOPIC = {
  id: "7f3d3a5c-1f4e-4a6e-9d3d-6b6f9f4c1a03",
  title: "Documentary short",
  format: "Both",
  style: "Documentary",
};

async function openFixture(t) {
  const fixture = await createTopicFixture();
  const cleanup = new AsyncDisposableStack();
  t.after(() => cleanup.disposeAsync());
  cleanup.defer(() => fixture.close());
  return {
    fixture,
    cleanup,
    openStore() {
      return openStorage(fixture.url, cleanup);
    },
  };
}

databaseCase("AC-1 list() is empty after the initial migration", async (t) => {
  const { fixture, openStore } = await openFixture(t);
  assert.ok(
    fixture.migrations.includes("0001_topics"),
    `expected 0001_topics to be applied, got ${fixture.migrations.join(", ")}`,
  );
  assert.deepEqual(await (await openStore()).list(), []);
});

databaseCase("AC-2 insert returns the original public Post topic", async (t) => {
  const { openStore } = await openFixture(t);
  const saved = await (await openStore()).insert(POST_TOPIC);
  assert.deepEqual(saved, POST_TOPIC);
  assert.deepEqual(Object.keys(saved).sort(), ["format", "id", "title"]);
});

databaseCase("AC-3 a second store instance reads the stored topic", async (t) => {
  const { openStore } = await openFixture(t);
  await (await openStore()).insert(POST_TOPIC);
  const listed = await (await openStore()).list();
  assert.deepEqual(listed, [
    { id: POST_TOPIC.id, title: "A", format: "Post" },
  ]);
  assert.deepEqual(Object.keys(listed[0]).sort(), ["format", "id", "title"]);
});

databaseCase("AC-4 a Video with style Simple round-trips", async (t) => {
  const { openStore } = await openFixture(t);
  const store = await openStore();
  assert.deepEqual(await store.insert(VIDEO_TOPIC), VIDEO_TOPIC);
  assert.deepEqual(await store.list(), [VIDEO_TOPIC]);
});

databaseCase("AC-5 a Both topic with style Documentary round-trips", async (t) => {
  const { openStore } = await openFixture(t);
  const store = await openStore();
  assert.deepEqual(await store.insert(BOTH_TOPIC), BOTH_TOPIC);
  assert.deepEqual(await store.list(), [BOTH_TOPIC]);
});

databaseCase("AC-6 sequential inserts with equal titles list newest first", async (t) => {
  const { openStore } = await openFixture(t);
  const store = await openStore();
  const first = {
    id: "7f3d3a5c-1f4e-4a6e-9d3d-6b6f9f4c1a04",
    title: "Same title",
    format: "Post",
  };
  const second = {
    id: "7f3d3a5c-1f4e-4a6e-9d3d-6b6f9f4c1a05",
    title: "Same title",
    format: "Post",
  };
  await store.insert(first);
  await store.insert(second);
  assert.deepEqual(
    (await store.list()).map(({ id }) => id),
    [second.id, first.id],
  );
});

databaseCase("AC-7 simultaneous inserts store exactly one row per id", async (t) => {
  const { fixture, openStore } = await openFixture(t);
  const store = await openStore();
  const first = {
    id: "7f3d3a5c-1f4e-4a6e-9d3d-6b6f9f4c1a06",
    title: "Concurrent one",
    format: "Post",
  };
  const second = {
    id: "7f3d3a5c-1f4e-4a6e-9d3d-6b6f9f4c1a07",
    title: "Concurrent two",
    format: "Video",
    style: "Color",
  };
  await Promise.all([store.insert(first), store.insert(second)]);
  const { rows } = await fixture.query(
    "SELECT id::text AS id, count(*)::int AS rows FROM topics GROUP BY id ORDER BY id",
  );
  assert.deepEqual(
    rows
      .map(({ id, rows: count }) => ({ id, count }))
      .sort((a, b) => a.id.localeCompare(b.id)),
    [
      { id: first.id, count: 1 },
      { id: second.id, count: 1 },
    ].sort((a, b) => a.id.localeCompare(b.id)),
  );
  assert.deepEqual(
    (await (await openStore()).list()).map(({ id }) => id).sort(),
    [first.id, second.id].sort(),
  );
});

databaseCase("AC-8 re-inserting an existing id rejects as a conflict", async (t) => {
  const { openStore } = await openFixture(t);
  const store = await openStore();
  await store.insert(POST_TOPIC);
  await assert.rejects(
    () =>
      store.insert({
        id: POST_TOPIC.id,
        title: "Changed text",
        format: "Video",
        style: "Color",
      }),
    (error) => {
      assert.ok(error instanceof TopicConflictError, error?.message);
      assert.equal(error.topicId, POST_TOPIC.id);
      return true;
    },
  );
});

databaseCase("AC-9 a rejected duplicate leaves the original record", async (t) => {
  const { openStore } = await openFixture(t);
  const store = await openStore();
  await store.insert(POST_TOPIC);
  await assert.rejects(() =>
    store.insert({ ...POST_TOPIC, title: "Changed text" }),
  );
  assert.deepEqual(await store.list(), [POST_TOPIC]);
});

databaseCase("direct inserts reject malformed Unicode without changing the backlog", async (t) => {
  const { openStore } = await openFixture(t);
  const store = await openStore();
  await store.insert(POST_TOPIC);
  for (const title of ["A\ud800B", "A\udc00B"]) {
    await assert.rejects(
      store.insert({ ...VIDEO_TOPIC, title }),
      /well-formed Unicode/,
    );
  }
  assert.deepEqual(await store.list(), [POST_TOPIC]);
});

databaseCase("AC-10 closing the Nest application releases the store connections", async (t) => {
  const { fixture, cleanup } = await openFixture(t);
  const applicationName = new URL(fixture.url).searchParams.get("application_name");
  const observer = await fixture.connectObserver();
  cleanup.defer(() => observer.end());
  const sessions = async () =>
    (
      await observer.query(
        `SELECT count(*)::int AS sessions FROM pg_stat_activity
         WHERE datname = current_database() AND application_name = $1`,
        [applicationName],
      )
    ).rows[0].sessions;

  const app = await NestFactory.createApplicationContext(TopicStorageModule.register({ databaseUrl: fixture.url }), {
    logger: false,
  });
  cleanup.defer(() => app.close());
  const store = app.get(PrismaTopicRepository);
  await store.insert(POST_TOPIC);

  assert.ok(
    (await sessions()) > 0,
    "the store holds a database session while the application is open",
  );

  await app.close();
  await t.waitFor(async () => assert.equal(await sessions(), 0), { timeout: 5000 });
});

databaseCase("topic inserts and ordered reads share the Nathapp transaction", async (t) => {
  const { fixture, cleanup } = await openFixture(t);
  const app = await NestFactory.createApplicationContext(
    TopicStorageModule.register({ databaseUrl: fixture.url }),
    { logger: false },
  );
  cleanup.defer(() => app.close());
  const repository = app.get(PrismaTopicRepository);
  const rollback = new Error("synthetic rollback");
  await assert.rejects(
    app.get(TRANSACTION_MANAGER).run(async () => {
      await repository.insert(POST_TOPIC);
      assert.deepEqual(await repository.list(), [POST_TOPIC]);
      throw rollback;
    }),
    (error) => error === rollback,
  );
  assert.deepEqual(await repository.list(), []);
});

databaseCase("closing the store more than once is safe", async (t) => {
  const { fixture, cleanup } = await openFixture(t);
  const app = await NestFactory.createApplicationContext(TopicStorageModule.register({ databaseUrl: fixture.url }), { logger: false });
  cleanup.defer(() => app.close());
  const prisma = app.get(PrismaService);
  await prisma.onModuleDestroy();
  await prisma.onModuleDestroy();
  assert.equal(prisma.isConnected, false);
});

databaseCase("ready() reads the migrated table and rejects when it is missing", async (t) => {
  const { fixture, openStore } = await openFixture(t);
  const store = await openStore();
  await store.ready();
  await fixture.query("ALTER TABLE topics RENAME TO unavailable_topics");
  await assert.rejects(() => store.ready());
});

databaseCase("embedded quotes address distinct schemas", async () => {
  await using cleanup = new AsyncDisposableStack();
  const prefix = `veyra_${randomBytes(4).toString("hex")}`;
  for (const suffix of ['one"two', 'one""two']) {
    const fixture = await createTopicFixture({ schema: prefix + suffix });
    cleanup.defer(() => fixture.close());
    const store = await openStorage(fixture.url, cleanup);
    await store.insert(POST_TOPIC);
    const { rows } = await fixture.query('SELECT title FROM "topics"');
    assert.deepEqual(rows, [{ title: POST_TOPIC.title }]);
  }
});

databaseCase("the schema parameter addresses that exact quoted identifier", async () => {
  await using cleanup = new AsyncDisposableStack();
  const name = `veyra_quoted_${randomBytes(4).toString("hex")}`;
  const trimmed = await createTopicFixture({ schema: name });
  cleanup.defer(() => trimmed.close());
  const spaced = await createTopicFixture({ schema: `${name} ` });
  cleanup.defer(() => spaced.close());

  const trimmedStore = await openStorage(trimmed.url, cleanup);
  const spacedStore = await openStorage(spaced.url, cleanup);

  const inTrimmed = {
    id: "7f3d3a5c-1f4e-4a6e-9d3d-6b6f9f4c1a21",
    title: "Trimmed schema",
    format: "Post",
  };
  const inSpaced = {
    id: "7f3d3a5c-1f4e-4a6e-9d3d-6b6f9f4c1a22",
    title: "Spaced schema",
    format: "Post",
  };
  await trimmedStore.insert(inTrimmed);
  await spacedStore.insert(inSpaced);

  // Trimming the decoded name would send these queries to the shorter schema.
  assert.deepEqual(await spacedStore.list(), [inSpaced]);
  assert.deepEqual(await trimmedStore.list(), [inTrimmed]);
  // Qualify the tables: a shared-search_path stand-in must not mask the target.
  assert.deepEqual(
    (await spaced.query(`SELECT title FROM "${name} "."topics"`)).rows,
    [{ title: "Spaced schema" }],
  );
  assert.deepEqual(
    (await trimmed.query(`SELECT title FROM "${name}"."topics"`)).rows,
    [{ title: "Trimmed schema" }],
  );
});
