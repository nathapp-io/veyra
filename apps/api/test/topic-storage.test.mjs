import { prismaOptions } from "../dist/config/prisma.js";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import net from "node:net";
import test, { after } from "node:test";
import { promisify } from "node:util";
import { EventEmitter2 } from "@nestjs/event-emitter";
import pg from "pg";
import { createApp } from "../dist/app-wiring.js";
import {
  requirePostgresUrl,
  topicSchemaFromUrl,
} from "../dist/config/topics.js";
import { PrismaTopicRepository } from "../dist/modules/topics/prisma-topic.repository.js";
import { TOPIC_STORE } from "../dist/modules/topics/topic-store.js";

// Configuration and simulated failures only: this file never needs a database.
const ambientDatabaseUrl = process.env.VEYRA_DATABASE_URL;
delete process.env.VEYRA_DATABASE_URL;
after(() => {
  if (ambientDatabaseUrl === undefined) {
    delete process.env.VEYRA_DATABASE_URL;
  } else {
    process.env.VEYRA_DATABASE_URL = ambientDatabaseUrl;
  }
});

/** Loopback destination for observing connections without a database. */
async function listen(t, onConnection) {
  const server = net.createServer(onConnection);
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return `postgresql://veyra:synthetic@127.0.0.1:${server.address().port}/veyra?sslmode=disable`;
}

test("US-001 AC-13 the Fastify fixture ignores an ambient database URL", async (t) => {
  let attempts = 0;
  const url = await listen(t, (socket) => {
    attempts++;
    socket.destroy();
  });
  const env = { ...process.env, VEYRA_DATABASE_URL: url };
  delete env.NODE_TEST_CONTEXT;
  try {
    const { stdout } = await promisify(execFile)(
      process.execPath,
      ["--test", "--test-reporter=tap", "test/topics.test.mjs"],
      { cwd: new URL("..", import.meta.url), env, timeout: 15000 },
    );
    assert.match(stdout, /^ok \d+ - topic backlog via Fastify$/m);
  } finally {
    assert.equal(attempts, 0);
  }
});

/** Port nothing listens on: connections are refused immediately. */
async function closedPort() {
  const server = net.createServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return port;
}

/** Starts an application with the given database URL and returns it. */
async function openApp(t, databaseUrl) {
  if (databaseUrl === undefined) {
    delete process.env.VEYRA_DATABASE_URL;
  } else {
    process.env.VEYRA_DATABASE_URL = databaseUrl;
  }
  const app = await createApp();
  t.after(async () => {
    delete process.env.VEYRA_DATABASE_URL;
    await app.close().catch(() => undefined);
  });
  return app;
}

test("AC-1 a second memory instance starts empty after the first saved a topic", async (t) => {
  const first = await openApp(t, undefined);
  await first.init();
  const created = await first
    .getHttpAdapter()
    .getInstance()
    .inject({
      method: "POST",
      url: "/topics",
      payload: { title: "A", format: "Post" },
    });
  assert.equal(created.statusCode, 201);
  await first.close();

  const second = await openApp(t, undefined);
  await second.init();
  const listed = await second.getHttpAdapter().getInstance().inject("/topics");
  assert.equal(listed.statusCode, 200);
  assert.deepEqual(listed.json().data, []);
});

test("AC-2 a present empty or whitespace-only VEYRA_DATABASE_URL fails startup", async (t) => {
  for (const value of ["", "   ", "\t\n"]) {
    await assert.rejects(
      async () => (await openApp(t, value)).init(),
      (error) => {
        assert.equal(error.message, "Invalid topic database URL");
        return true;
      },
      `expected ${JSON.stringify(value)} to be rejected`,
    );
  }
});

test("AC-3 a malformed, non-PostgreSQL, hostless or databaseless URL fails startup", async (t) => {
  for (const value of [
    "not a database url",
    "mysql://veyra:secret@127.0.0.1:5432/veyra",
    "postgresql:///veyra",
    "postgresql://veyra:secret@127.0.0.1:5432",
    "postgres://veyra:secret@127.0.0.1:5432/",
    "postgresql://user:synthetic@127.0.0.1:1/%",
    "postgres://user:%GG@127.0.0.1:1/veyra",
    "postgresql://%C3@127.0.0.1:1/veyra",
    "postgresql://127.0.0.1:1/veyra?schema=%FF",
    "postgresql://127.0.0.1:1/vey\nra",
    "postgresql://127.0.0.1:1/vey\tra",
    "postgresql://127.0.0.1:1/vey\rra",
  ]) {
    await assert.rejects(
      async () => (await openApp(t, value)).init(),
      (error) => {
        assert.equal(error.message, "Invalid topic database URL");
        return true;
      },
      `expected ${JSON.stringify(value)} to be rejected`,
    );
  }
});

test("AC-3 invalid port overrides fail startup before a readiness probe", async (t) => {
  const ready = t.mock.method(PrismaTopicRepository.prototype, "ready", async () => {});
  const base = "postgresql://user:synthetic@127.0.0.1:1/veyra";
  for (const query of ["port=nope", "port=0", "port=65536", "port=-1", "port=5432&port=1.5"]) {
    await assert.rejects(openApp(t, `${base}?${query}`), { message: "Invalid topic database URL" }, query);
  }
  assert.equal(ready.mock.callCount(), 0);
  for (const port of [1, 5432, 65535]) {
    const url = `${base}?port=${port}`;
    // The accepted override resolves into the authority the Prisma CLI reads.
    assert.equal(
      requirePostgresUrl(url),
      `postgresql://user:synthetic@127.0.0.1:${port}/veyra`,
    );
  }
});

test("AC-4 initialization fails when the configured port refuses connections", async (t) => {
  const port = await closedPort();
  const app = await openApp(
    t,
    `postgresql://veyra:secret@127.0.0.1:${port}/veyra`,
  );
  await assert.rejects(
    () => app.init(),
    (error) => {
      assert.equal(error.message, "Topic database unavailable");
      return true;
    },
  );
});

test("AC-4 a failed readiness probe ends its pool before initialization rejects", async (t) => {
  const app = await openApp(t, `postgresql://127.0.0.1:${await closedPort()}/veyra`);
  const end = pg.Pool.prototype.end;
  let ended = false;
  t.mock.method(pg.Pool.prototype, "end", async function () {
    await new Promise((resolve) => setImmediate(resolve));
    await end.call(this);
    ended = true;
  });

  await assert.rejects(app.init(), { message: "Topic database unavailable" });
  assert.equal(ended, true);
});

/** Keep the peer silent, but break the stall if the driver deadline regresses. */
async function stalledDatabase(t, acceptStartup) {
  let stalled = false;
  let watchdogFired = false;
  const url = await listen(t, (socket) => {
    socket.setTimeout(8000, () => {
      watchdogFired = true;
      socket.destroy();
    });
    socket.once("data", () => {
      if (!acceptStartup) {
        stalled = true;
        return;
      }
      // AuthenticationOk and ReadyForQuery: let pg send its first query.
      socket.write(Buffer.from("5200000008000000005a0000000549", "hex"));
      socket.once("data", () => {
        stalled = true;
      });
    });
  });
  t.after(() => {
    assert.ok(stalled, "the driver reached the intended stall");
    assert.equal(watchdogFired, false, "the driver must time out before the peer closes");
  });
  return url;
}

test("a stalled PostgreSQL handshake fails startup with the public error", async (t) => {
  const app = await openApp(t, await stalledDatabase(t, false));
  await assert.rejects(app.init(), { message: "Topic database unavailable" });
});

test("an unanswered PostgreSQL query returns a sanitized 503 without an event", async (t) => {
  // Skip only the readiness read; use the actual store, pool and query for POST.
  t.mock.method(PrismaTopicRepository.prototype, "ready", async () => {});
  const app = await openApp(t, await stalledDatabase(t, true));
  await app.init();
  const events = [];
  app.get(EventEmitter2).on("topic.created", (event) => events.push(event));
  const response = await app.getHttpAdapter().getInstance().inject({
    method: "POST",
    url: "/topics",
    payload: { title: "A", format: "Post" },
  });
  assert.equal(response.statusCode, 503);
  assert.equal(response.body, UNAVAILABLE_BODY);
  assert.deepEqual(events, []);
});

for (const driverFailure of [false, true]) {
  test(`AC-5 startup diagnostics exclude the password (driver error: ${driverFailure})`, async () => {
    const password = "distinctive-startup-secret-9f3a";
    const port = await closedPort();
    const wiring = new URL("../dist/app-wiring.js", import.meta.url).href;
    const script = `
      import { createApp } from ${JSON.stringify(wiring)};
      import pg from "pg";
      if (${driverFailure}) {
        pg.Pool.prototype.query = async () => {
          const error = new pg.DatabaseError("synthetic failure", 0, "error");
          error.detail = process.env.VEYRA_DATABASE_URL;
          console.error("driver error injected");
          throw error;
        };
      }
      try {
        const app = await createApp();
        await app.init();
        console.error("startup unexpectedly succeeded");
      } catch (error) {
        console.error("startup failed: " + error.message);
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
    `;
    const env = {
      ...process.env,
      DEBUG: "prisma:*",
      VEYRA_DATABASE_URL: `postgresql://veyra:${password}@127.0.0.1:${port}/veyra`,
    };
    delete env.NODE_TEST_CONTEXT;

    const { stdout, stderr } = await promisify(execFile)(
      process.execPath,
      ["--input-type=module", "-e", script],
      { cwd: new URL("..", import.meta.url), env, timeout: 15000 },
    );
    const output = stdout + stderr;
    if (driverFailure) assert.match(output, /driver error injected/);
    assert.match(output, /prisma:client/);
    assert.match(output, /Topic database unavailable/);
    assert.doesNotMatch(
      output,
      new RegExp(password),
      "the configured password must not appear in startup diagnostics",
    );
  });
}

test("Prisma debug diagnostics exclude private media even on driver rejection", async () => {
  const rights = "synthetic-rights-marker-71ae";
  const base64 = Buffer.concat([
    Buffer.from("89504e470d0a1a0a", "hex"), Buffer.from("synthetic-media-marker"),
  ]).toString("base64");
  const script = `
    import assert from "node:assert/strict";
    import "./dist/app-wiring.js";
    import { prismaOptions } from "./dist/config/prisma.js";
    import pg from "pg";
    pg.Pool.prototype.query = async ({ text }) => {
      if (text.includes('INSERT INTO') && text.includes('media_assets')) console.error('media insert reached pg');
      throw new Error('synthetic rejection');
    };
    const options = prismaOptions('postgresql://127.0.0.1:1/veyra');
    const client = new options.client(options.clientOptions);
    const bytes = Buffer.from(${JSON.stringify(base64)}, 'base64');
    try {
      await assert.rejects(async () => client.mediaAsset.create({ data: {
        topicId: crypto.randomUUID(), name: 'private.png', mime: 'image/png',
        size: bytes.length, rights: ${JSON.stringify(rights)}, bytes,
      }}));
    } finally {
      await client.$disconnect();
    }
  `;
  const env = { ...process.env, DEBUG: "prisma:*" };
  delete env.NODE_TEST_CONTEXT;
  const { stdout, stderr } = await promisify(execFile)(
    process.execPath, ["--input-type=module", "-e", script],
    { cwd: new URL("..", import.meta.url), env, timeout: 15000 },
  );
  const output = stdout + stderr;
  assert.match(output, /media insert reached pg/);
  assert.match(output, /prisma:client/);
  for (const marker of [rights, base64, "synthetic-media-marker", "private.png"]) {
    assert.equal(output.includes(marker), false, `diagnostics exposed ${marker}`);
  }
});

test("direct Prisma setup rejects schema truncation and deadline overrides", () => {
  for (const query of ["schema=" + "x".repeat(64), "query_timeout=600000", "query_timeout="]) {
    assert.throws(() => prismaOptions("postgresql://localhost/veyra?" + query), /Invalid topic database URL/);
  }
});

for (const command of ["db:generate", "db:migrate"]) {
  test(`AC-5 ${command} loads Prisma config without logging credentials`, async () => {
    const password = "distinctive-cli-secret-71ae";
    // --help loads the real config without writing files or running migrations.
    const { stdout, stderr } = await promisify(execFile)(
      "bun",
      ["run", command, "--help"],
      {
        cwd: new URL("..", import.meta.url),
        env: {
          ...process.env,
          DEBUG: "prisma:*",
          VEYRA_DATABASE_URL: `postgresql://veyra:${password}@127.0.0.1:1/veyra`,
        },
        timeout: 15000,
      },
    );
    assert.match(stdout + stderr, /Loaded Prisma config/);
    assert.doesNotMatch(stdout + stderr, new RegExp(password));
  });
}

test("the memory store is per application, not a process-wide singleton", async (t) => {
  const first = await openApp(t, undefined);
  await first.init();
  const second = await openApp(t, undefined);
  await second.init();
  assert.notEqual(
    first.get(TOPIC_STORE),
    second.get(TOPIC_STORE),
  );
});

/** A driver error carrying credentials, as a real connection failure might. */
function credentialError() {
  return new Error(
    "connect ECONNREFUSED postgresql://veyra:request-secret-7c1d@127.0.0.1:5432/veyra",
  );
}

/** Replaces one store method with a call that fails with credentials. */
function failStore(app, method) {
  const store = app.get(TOPIC_STORE);
  store[method] = async () => {
    throw credentialError();
  };
  return store;
}

const UNAVAILABLE_BODY = '{"ret":-503,"message":"Topic database unavailable"}';

test("AC-13 and AC-14 a rejecting insert answers 503 with the stable public body", async (t) => {
  const app = await openApp(t, undefined);
  await app.init();
  failStore(app, "insert");
  const events = [];
  app.get(EventEmitter2).on("topic.created", (event) => events.push(event));

  const response = await app
    .getHttpAdapter()
    .getInstance()
    .inject({
      method: "POST",
      url: "/topics",
      payload: { title: "A", format: "Post" },
    });

  assert.equal(response.statusCode, 503);
  assert.equal(response.body, UNAVAILABLE_BODY);
  assert.doesNotMatch(response.body, /request-secret-7c1d/);
  assert.deepEqual(events, []);
});

test("AC-13 and AC-14 a rejecting list answers 503 with the stable public body", async (t) => {
  const app = await openApp(t, undefined);
  await app.init();
  failStore(app, "list");

  const response = await app.getHttpAdapter().getInstance().inject("/topics");

  assert.equal(response.statusCode, 503);
  assert.equal(response.body, UNAVAILABLE_BODY);
  assert.doesNotMatch(response.body, /request-secret-7c1d/);
});

test("AC-15 a failed insert leaves the topic.created listener with no events", async (t) => {
  const app = await openApp(t, undefined);
  await app.init();
  const store = app.get(TOPIC_STORE);
  const calls = [];
  store.insert = async (topic) => {
    calls.push(topic);
    throw credentialError();
  };
  const events = [];
  app.get(EventEmitter2).on("topic.created", (event) => events.push(event));

  const response = await app
    .getHttpAdapter()
    .getInstance()
    .inject({
      method: "POST",
      url: "/topics",
      payload: { title: "A", format: "Video", style: "Simple" },
    });

  assert.equal(response.statusCode, 503);
  assert.equal(calls.length, 1, "the insert was attempted once");
  assert.deepEqual(events, []);
});

test("a listener failure is not reported as a database failure", async (t) => {
  const app = await openApp(t, undefined);
  await app.init();
  const events = [];
  app.get(EventEmitter2).on("topic.created", (event) => {
    events.push(event);
    throw new Error("listener exploded");
  });

  const response = await app
    .getHttpAdapter()
    .getInstance()
    .inject({
      method: "POST",
      url: "/topics",
      payload: { title: "A", format: "Post" },
    });

  assert.notEqual(response.statusCode, 503);
  assert.equal(response.statusCode, 500);
  assert.equal(
    events.length,
    1,
    "the confirmed insert still delivered its event",
  );
});

test("memory mode preserves titles containing U+0000", async (t) => {
  const app = await openApp(t, undefined);
  await app.init();
  const server = app.getHttpAdapter().getInstance();
  const payload = { title: "A\u0000B", format: "Post" };
  const response = await server.inject({ method: "POST", url: "/topics", payload });

  assert.equal(response.statusCode, 201);
  assert.equal(response.json().data.title, payload.title);
  assert.deepEqual((await server.inject("/topics")).json().data, [response.json().data]);
});

test("memory mode keeps the existing success envelope and event timing", async (t) => {
  const app = await openApp(t, undefined);
  await app.init();
  const server = app.getHttpAdapter().getInstance();
  const events = [];
  app.get(EventEmitter2).on("topic.created", (event) => events.push(event));

  const created = await server.inject({
    method: "POST",
    url: "/topics",
    payload: { title: "  Example  ", format: "Both", style: "Color" },
  });
  assert.equal(created.statusCode, 201);
  const topic = created.json().data;
  assert.equal(topic.title, "Example");
  assert.equal(topic.style, "Color");
  assert.deepEqual(events, [{ id: topic.id }]);
  assert.deepEqual((await server.inject("/topics")).json(), {
    ret: 0,
    data: [topic],
  });
});

test("database mode rejects unpaired surrogates before insertion", async (t) => {
  t.mock.method(PrismaTopicRepository.prototype, "ready", async () => {});
  const insert = t.mock.method(PrismaTopicRepository.prototype, "insert", async (topic) => topic);
  const app = await openApp(t, "postgresql://127.0.0.1:1/veyra");
  await app.init();
  const server = app.getHttpAdapter().getInstance();
  for (const title of ["A\ud800B", "A\udc00B"]) {
    const response = await server.inject({
      method: "POST",
      url: "/topics",
      payload: { title, format: "Post" },
    });
    assert.equal(response.statusCode, 400);
  }
  assert.equal(insert.mock.callCount(), 0);
});

test("direct store inserts reject unrepresentable titles before querying pg", async (t) => {
  const query = t.mock.method(pg.Pool.prototype, "query", async () => ({ fields: [], rows: [] }));
  t.mock.method(PrismaTopicRepository.prototype, "ready", async () => {});
  const app = await openApp(t, "postgresql://127.0.0.1:1/veyra");
  await app.init();
  const store = app.get(TOPIC_STORE);
  for (const title of ["A\ud800B", "A\udc00B", "A\u0000B"]) {
    await assert.rejects(
      store.insert({ id: "7f3d3a5c-1f4e-4a6e-9d3d-6b6f9f4c1a01", title, format: "Post" }),
      { message: store.titleValidationError(title) },
    );
  }
  assert.equal(query.mock.callCount(), 0);
});

test("Prisma escapes every embedded quote in a schema identifier", async (t) => {
  const query = t.mock.method(pg.Pool.prototype, "query", async () => ({ fields: [], rows: [] }));
  const app = await openApp(t, "postgresql://127.0.0.1:1/veyra?schema=one%22%22two");
  await app.init();
  assert.match(query.mock.calls[0].arguments[0].text, /FROM "one""""two"\."topics"/);
});

test("a schema parameter keeps the decoded identifier exactly", () => {
  const base = "postgresql://user:secret@127.0.0.1:1/veyra";
  assert.equal(topicSchemaFromUrl(`${base}?schema=team%20`), "team ");
  assert.equal(topicSchemaFromUrl(`${base}?schema=%20`), " ");
  assert.equal(topicSchemaFromUrl(`${base}?schema=Team%2BMix`), "Team+Mix");
  assert.equal(topicSchemaFromUrl(base), undefined);
  assert.equal(topicSchemaFromUrl(`${base}?schema=`), undefined);
});

test("a schema name PostgreSQL cannot hold fails URL validation", () => {
  const long = "a".repeat(64);
  for (const value of [
    "postgresql://user:secret@127.0.0.1:1/veyra?schema=%00",
    `postgresql://user:secret@127.0.0.1:1/veyra?schema=${long}`,
    "postgresql://user:secret@127.0.0.1:1/vey%00ra",
    "postgresql://user:secret@127.0.0.1:1/veyra?schema=%FF",
  ]) {
    assert.throws(
      () => requirePostgresUrl(value),
      /Invalid topic database URL/,
      `expected ${JSON.stringify(value)} to be rejected`,
    );
  }
  assert.equal(
    requirePostgresUrl("postgresql://user:secret@127.0.0.1:1/veyra?schema=team%20"),
    "postgresql://user:secret@127.0.0.1:1/veyra?schema=team+",
  );
  assert.equal(
    requirePostgresUrl("postgresql://user:secret@127.0.0.1:1/veyra?schema="),
    "postgresql://user:secret@127.0.0.1:1/veyra?schema=",
  );
});

test("the URL names one authoritative port for migrations and the driver", () => {
  assert.equal(
    requirePostgresUrl("postgresql://user:secret@127.0.0.1:1/test?port=2"),
    "postgresql://user:secret@127.0.0.1:2/test",
  );
  assert.equal(
    requirePostgresUrl("postgresql://user:secret@127.0.0.1:1/test?port=2&port=3"),
    "postgresql://user:secret@127.0.0.1:3/test",
  );
  assert.equal(
    requirePostgresUrl("postgresql://user:secret@127.0.0.1:1/test?port="),
    "postgresql://user:secret@127.0.0.1:1/test",
  );
  assert.equal(
    requirePostgresUrl("postgresql://user:secret@127.0.0.1/test"),
    "postgresql://user:secret@127.0.0.1:5432/test",
  );
});

test("connection overrides the migration config would ignore fail validation", () => {
  for (const query of [
    "host=db.internal",
    "hostaddr=10.0.0.1",
    "user=other",
    "password=other",
  ]) {
    assert.throws(
      () =>
        requirePostgresUrl(
          `postgresql://user:secret@127.0.0.1:1/veyra?${query}`,
        ),
      /Invalid topic database URL/,
      query,
    );
  }
  for (const port of ["0", "65536", "abc", "5.5"]) {
    assert.throws(
      () =>
        requirePostgresUrl(
          `postgresql://user:secret@127.0.0.1:1/veyra?port=${port}`,
        ),
      /Invalid topic database URL/,
      port,
    );
  }
});

test("the migration config and the API select the same destination", async () => {
  for (const input of [
    "postgresql://user:secret@127.0.0.1:1/test?port=2",
    "postgresql://user:secret@localhost/test?schema=team%20",
    "postgres://user:secret@localhost:6543/test?sslmode=disable",
  ]) {
    const { stdout } = await promisify(execFile)(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        'const m = await import("./prisma.config.ts"); process.stdout.write(m.default.datasource?.url ?? "");',
      ],
      {
        cwd: new URL("..", import.meta.url),
        env: { ...process.env, VEYRA_DATABASE_URL: input },
        timeout: 15000,
      },
    );
    assert.equal(
      stdout,
      requirePostgresUrl(input),
      `migration target for ${input}`,
    );
  }
});

test("a database name PostgreSQL would truncate fails URL validation", () => {
  const accepted = "a".repeat(63);
  assert.equal(
    requirePostgresUrl(`postgresql://user:secret@127.0.0.1:1/${accepted}`),
    `postgresql://user:secret@127.0.0.1:1/${accepted}`,
  );
  // Bytes, not characters: 32 two-byte characters exceed the 63-byte limit.
  for (const database of ["a".repeat(64), "é".repeat(32)]) {
    assert.throws(
      () =>
        requirePostgresUrl(`postgresql://user:secret@127.0.0.1:1/${database}`),
      /Invalid topic database URL/,
      database,
    );
  }
});

test("a query parameter cannot replace the store's connect or query deadline", () => {
  for (const query of [
    "query_timeout=",
    "query_timeout=0",
    "query_timeout=600000",
    "connectionTimeoutMillis=",
    "connectionTimeoutMillis=0",
  ]) {
    assert.throws(
      () =>
        requirePostgresUrl(
          `postgresql://user:secret@127.0.0.1:1/veyra?${query}`,
        ),
      /Invalid topic database URL/,
      query,
    );
  }
});
