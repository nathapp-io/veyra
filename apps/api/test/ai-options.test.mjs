import assert from "node:assert/strict";
import test, { after } from "node:test";
import { createApp } from "../dist/app-wiring.js";
import { AiService } from "../dist/modules/ai/ai.service.js";

// The ordinary database-free suite must stay isolated from a developer's
// ambient database configuration: remove it before any application is created
// and put it back when this file is done.
const ambientDatabaseUrl = process.env.VEYRA_DATABASE_URL;
delete process.env.VEYRA_DATABASE_URL;
after(() => {
  if (ambientDatabaseUrl === undefined) delete process.env.VEYRA_DATABASE_URL;
  else process.env.VEYRA_DATABASE_URL = ambientDatabaseUrl;
});

const ambient = process.env.VEYRA_AI_PAIRS;
after(() => {
  if (ambient === undefined) delete process.env.VEYRA_AI_PAIRS;
  else process.env.VEYRA_AI_PAIRS = ambient;
});

async function withApp(raw, run) {
  if (raw === undefined) delete process.env.VEYRA_AI_PAIRS;
  else process.env.VEYRA_AI_PAIRS = raw;
  const app = await createApp();
  try {
    await app.init();
    await run(app.getHttpAdapter().getInstance(), app);
  } finally {
    await app.close();
  }
}

const get = async (server) => server.inject("/ai/options");
const pair = (provider, modelId) => ({ provider, modelId });

test("GET /ai/options serves empty default and exact configured options", async () => {
  await withApp(undefined, async (server) => {
    const res = await get(server);
    assert.equal(res.statusCode, 200);
    assert.equal(res.json().ret, 0);
    assert.deepEqual(res.json().data, { pairs: [], prompt: "Reply with OK" });
  });
  const expected = [pair("alpha", "one"), pair("beta", "two")];
  await withApp(JSON.stringify(expected), async (server) => {
    const res = await get(server);
    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.json().data, { pairs: expected, prompt: "Reply with OK" });
  });
});

test("GET calls options once with no arguments and snapshots startup configuration", async () => {
  await withApp(JSON.stringify([pair("alpha", "one")]), async (server, app) => {
    const service = app.get(AiService);
    const original = service.options.bind(service);
    const calls = [];
    service.options = (...args) => { calls.push(args); return original(); };
    process.env.VEYRA_AI_PAIRS = JSON.stringify([pair("beta", "two")]);
    assert.deepEqual((await get(server)).json().data.pairs, [pair("alpha", "one")]);
    assert.deepEqual(calls, [[]]);
  });
});

test("invalid configurations fail closed as whole arrays", async () => {
  const invalid = ["{bad", "{}", "[]", JSON.stringify([pair("alpha", "one"), null]),
    JSON.stringify([pair("alpha", "one"), []]), JSON.stringify([pair("alpha", "one"), 7]),
    JSON.stringify([pair("alpha", "one"), { provider: "beta", modelId: "two", extra: true }]),
    JSON.stringify([pair("alpha", "one"), { provider: "beta" }])];
  for (const raw of invalid) await withApp(raw, async server => {
    assert.deepEqual((await get(server)).json().data.pairs, []);
  });
});

test("identifier validation is exact ASCII, and valid spelling is preserved", async () => {
  const invalid = ["", "-alpha", ".alpha", "a b", "alpha\n", "é", "a?", "a\\b"];
  for (const bad of [false, null, 12, ...invalid]) {
    for (const side of ["provider", "modelId"]) {
      const entry = { provider: "alpha", modelId: "one", [side]: bad };
      await withApp(JSON.stringify([pair("valid", "pair"), entry]), async server => {
        assert.deepEqual((await get(server)).json().data.pairs, []);
      });
    }
  }
  const preserved = pair("a-B", "m_2.1/x:y");
  await withApp(JSON.stringify([preserved]), async server => {
    assert.deepEqual((await get(server)).json().data.pairs, [preserved]);
  });
});

test("pairs are deduplicated by exact case-sensitive identity in first-seen order", async () => {
  const pairs = [pair("alpha", "one"), pair("Alpha", "one"), pair("alpha", "two"), pair("alpha", "one")];
  await withApp(JSON.stringify(pairs), async server => {
    assert.deepEqual((await get(server)).json().data.pairs, pairs.slice(0, 3));
  });
});

test("malformed entries and secret-bearing fields are never logged; topics remain registered", async () => {
  const secret = "synthetic-secret-marker";
  await withApp(JSON.stringify([pair("alpha", "one"), { provider: "beta", modelId: "two", apiKey: secret }]), async server => {
    let captured = "";
    const originalWrite = process.stdout.write;
    process.stdout.write = function (chunk, ...args) {
      captured += String(chunk);
      return originalWrite.call(this, chunk, ...args);
    };
    let response;
    try {
      response = await get(server);
    } finally {
      process.stdout.write = originalWrite;
    }
    assert.equal(captured.includes(secret), false);
    assert.deepEqual(response.json().data.pairs, []);
    assert.equal(response.statusCode, 200);
    const topics = await server.inject("/topics");
    assert.equal(topics.statusCode, 200);
    assert.equal(topics.json().ret, 0);
    assert.deepEqual(topics.json().data, []);
  });
});
