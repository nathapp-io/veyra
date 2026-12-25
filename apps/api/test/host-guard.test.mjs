/**
 * The loopback Host check. A page on another site can point its own name at
 * 127.0.0.1 and reach the API as a same-origin caller, so a request naming any
 * host but this machine is refused before a route, a parser or a store runs.
 */
import assert from "node:assert/strict";
import test, { after } from "node:test";
import { createApp } from "../dist/app-wiring.js";
import { isLoopbackHost } from "../dist/config/host-guard.js";
import { TOPIC_STORE } from "../dist/modules/topics/topic-store.js";

const ambientDatabaseUrl = process.env.VEYRA_DATABASE_URL;
delete process.env.VEYRA_DATABASE_URL;
after(() => {
  if (ambientDatabaseUrl === undefined) delete process.env.VEYRA_DATABASE_URL;
  else process.env.VEYRA_DATABASE_URL = ambientDatabaseUrl;
});

const FOREIGN = "attacker.example:8080";

test("isLoopbackHost accepts this machine's names with any port", () => {
  for (const host of [
    "127.0.0.1", "127.0.0.1:8080", "localhost", "localhost:3000", "LOCALHOST:80",
    "[::1]", "[::1]:8080",
  ]) {
    assert.equal(isLoopbackHost(host), true, host);
  }
});

test("isLoopbackHost refuses every other name", () => {
  for (const host of [
    undefined, "", "attacker.example", FOREIGN, "localhost.attacker.example",
    "127.0.0.1.attacker.example", "attacker.example:127.0.0.1", "0.0.0.0:8080",
    "192.168.1.2:8080", "localhost:", "localhost:80x", "user@localhost",
    "localhost, attacker.example", "::1",
  ]) {
    assert.equal(isLoopbackHost(host), false, String(host));
  }
});

test("a foreign Host answers 403 on every kind of route without reaching the store", async (t) => {
  const app = await createApp();
  t.after(() => app.close());
  await app.init();
  const store = app.get(TOPIC_STORE);
  const calls = [];
  for (const name of ["list", "insert", "exportBackup", "restoreBackup", "claimPreview"]) {
    const real = store[name].bind(store);
    store[name] = (...args) => {
      calls.push(name);
      return real(...args);
    };
  }
  const server = app.getHttpAdapter().getInstance();
  const requests = [
    { method: "GET", url: "/topics" },
    { method: "POST", url: "/topics", payload: { title: "x", format: "Post" } },
    { method: "GET", url: "/backup" },
    { method: "POST", url: "/restore", payload: "x" },
    { method: "POST", url: "/preview-jobs/claim", payload: {} },
    { method: "GET", url: "/ai/options" },
    { method: "GET", url: "/liveness" },
    { method: "GET", url: "/no-such-route" },
  ];
  for (const request of requests) {
    const response = await server.inject({ ...request, headers: { host: FOREIGN } });
    assert.equal(response.statusCode, 403, `${request.method} ${request.url}`);
    assert.equal(response.json().message, "Forbidden");
  }
  assert.deepEqual(calls, [], "no refused request reaches the store");

  const allowed = await server.inject({ method: "GET", url: "/topics", headers: { host: "127.0.0.1:8080" } });
  assert.equal(allowed.statusCode, 200);
  assert.deepEqual(calls, ["list"]);
});
