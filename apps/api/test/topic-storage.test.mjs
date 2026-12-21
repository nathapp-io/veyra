import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import net from "node:net";
import test, { after } from "node:test";
import { EventEmitter2 } from "@nestjs/event-emitter";
import { createApp } from "../dist/app-wiring.js";
import { TopicStoreProvider } from "../dist/modules/topics/topic-store.provider.js";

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
    const app = await openApp(t, value);
    await assert.rejects(
      () => app.init(),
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
  ]) {
    const app = await openApp(t, value);
    await assert.rejects(
      () => app.init(),
      (error) => {
        assert.equal(error.message, "Invalid topic database URL");
        return true;
      },
      `expected ${JSON.stringify(value)} to be rejected`,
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

test("AC-5 startup diagnostics for a failing connection exclude the password", async () => {
  const password = "distinctive-startup-secret-9f3a";
  const port = await closedPort();
  const wiring = new URL("../dist/app-wiring.js", import.meta.url).href;
  const script = `
    import { createApp } from ${JSON.stringify(wiring)};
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
    VEYRA_DATABASE_URL: `postgresql://veyra:${password}@127.0.0.1:${port}/veyra`,
  };
  delete env.NODE_TEST_CONTEXT;

  const output = await new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      ["--input-type=module", "-e", script],
      {
        cwd: new URL("..", import.meta.url).pathname,
        env,
      },
    );
    let text = "";
    child.stdout.on("data", (chunk) => {
      text += chunk;
    });
    child.stderr.on("data", (chunk) => {
      text += chunk;
    });
    child.on("error", reject);
    child.on("close", () => resolve(text));
  });

  assert.match(output, /Topic database unavailable/);
  assert.doesNotMatch(
    output,
    new RegExp(password),
    "the configured password must not appear in startup diagnostics",
  );
});

test("the memory store is per application, not a process-wide singleton", async (t) => {
  const first = await openApp(t, undefined);
  await first.init();
  const second = await openApp(t, undefined);
  await second.init();
  assert.notEqual(
    first.get(TopicStoreProvider).store,
    second.get(TopicStoreProvider).store,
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
  const store = app.get(TopicStoreProvider).store;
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
  const store = app.get(TopicStoreProvider).store;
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

test("a title containing U+0000 is rejected in memory mode before storage", async (t) => {
  const app = await openApp(t, undefined);
  await app.init();
  const store = app.get(TopicStoreProvider).store;
  const calls = [];
  const original = store.insert.bind(store);
  store.insert = async (topic) => {
    calls.push(topic);
    return original(topic);
  };

  const response = await app
    .getHttpAdapter()
    .getInstance()
    .inject({
      method: "POST",
      url: "/topics",
      payload: { title: "A\u0000B", format: "Post" },
    });

  assert.equal(response.statusCode, 400);
  assert.equal(calls.length, 0, "invalid input must not reach the store");
  assert.deepEqual(
    (await app.getHttpAdapter().getInstance().inject("/topics")).json().data,
    [],
  );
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
