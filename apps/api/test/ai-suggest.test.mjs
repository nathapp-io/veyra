import assert from "node:assert/strict";
import test, { after } from "node:test";
import { createApp } from "../dist/app-wiring.js";
import { AiService } from "../dist/modules/ai/ai.service.js";
const PAIRS = [{ provider: "alpha", modelId: "one" }, { provider: "beta", modelId: "two" }];
const VALID = { provider: "alpha", modelId: "one", kind: "topic", query: "Photography", prompt: "Suggest topic ideas as a JSON array of strings. Input: Photography" };
const MARKERS = ["query-marker", "output-marker", "credential-marker", "provider-error-marker"];
const ambientDb = process.env.VEYRA_DATABASE_URL; delete process.env.VEYRA_DATABASE_URL;
after(() => ambientDb === undefined ? delete process.env.VEYRA_DATABASE_URL : process.env.VEYRA_DATABASE_URL = ambientDb);
const ambientPairs = process.env.VEYRA_AI_PAIRS;
after(() => ambientPairs === undefined ? delete process.env.VEYRA_AI_PAIRS : process.env.VEYRA_AI_PAIRS = ambientPairs);
async function withApp(run, pairs = PAIRS) { if (pairs === null) delete process.env.VEYRA_AI_PAIRS; else process.env.VEYRA_AI_PAIRS = JSON.stringify(pairs); const app = await createApp(); try { await app.init(); await run(app.getHttpAdapter().getInstance(), app.get(AiService)); } finally { await app.close(); } }
const post = (server, body) => server.inject({ method: "POST", url: "/ai/suggest", headers: { "content-type": "application/json" }, payload: JSON.stringify(body) });
function fakeSdk(handlers = {}) { const calls = { providers: [], client: [], model: [], complete: [] }; const resolvedModel = { marker: "resolved" }; return { calls, resolvedModel, sdk: { async piProviders(ids) { calls.providers.push(ids); if (handlers.piProviders) return handlers.piProviders(ids); return [{ apiKey: MARKERS[2] }]; }, piProtocols() { return {}; }, createClient(options) { calls.client.push(options); return { async model(provider, modelId) { calls.model.push([provider, modelId]); if (handlers.model) return handlers.model(provider, modelId); return resolvedModel; }, async complete(model, request) { calls.complete.push([model, request]); if (handlers.complete) return handlers.complete(model, request); return { stopReason: "stop", text: '[" A "]' }; } }; } } }; }
function loader(service, sdk) { const calls = []; service.loadSdk = () => { calls.push(1); return Promise.resolve(sdk); }; return calls; }
const tuple = response => { const body = response.json(); return response.statusCode === 200 ? [response.statusCode, body.ret, body.data] : [response.statusCode, body.ret, body.message]; };

test("AC-1/2 and AC-6/7/8: kind bounds, envelope and exact SDK dispatch", async () => { await withApp(async (server, service) => { const fake = fakeSdk(); loader(service, fake.sdk); for (const kind of ["topic", "source", "claim"]) for (const query of ["x", "🧡".repeat(1000)]) { const prompt = `Suggest ${kind} ideas as a JSON array of strings. Input: ${query}`; const res = await post(server, { ...VALID, kind, query, prompt }); assert.equal(res.statusCode, 200); assert.equal(res.json().ret, 0); assert.deepEqual(res.json().data, { items: ["A"] }); } assert.deepEqual(fake.calls.model[0], ["alpha", "one"]); assert.equal(fake.calls.client[0].transportRetries, 0); assert.deepEqual(fake.calls.complete[0], [fake.resolvedModel, { messages: [{ role: "user", content: "Suggest topic ideas as a JSON array of strings. Input: x" }] }]); }); });

test("AC-3/4/5 strict rejection before SDK loading", async () => { await withApp(async (server, service) => { const loads = loader(service, fakeSdk().sdk); const invalid = [null, [], "x", {}, { ...VALID, extra: 1 }, { ...VALID, kind: "bad" }, { ...VALID, provider: 1 }, { ...VALID, modelId: null }, { ...VALID, kind: 1 }, { ...VALID, query: 7 }, { ...VALID, prompt: 7 }, { ...VALID, query: "  " }, { ...VALID, query: "x".repeat(1001) }, { ...VALID, query: " A ", prompt: "Suggest topic ideas as a JSON array of strings. Input: A" }, { ...VALID, prompt: VALID.prompt + " " }, { ...VALID, provider: "Alpha" }, { ...VALID, modelId: "two" }]; for (const body of invalid) assert.equal((await post(server, body)).statusCode, 400, JSON.stringify(body)); assert.deepEqual(loads, []); }); await withApp(async (server, service) => { const loads = loader(service, fakeSdk().sdk); assert.equal((await post(server, VALID)).statusCode, 400); assert.deepEqual(loads, []); }, null); });

test("AC-9 stopped completion is passed unchanged to parser", async () => { await withApp(async (server, service) => { const fake = fakeSdk({ complete: async () => ({ stopReason: "stop", text: '[" A "]' }) }); loader(service, fake.sdk); const parsed = []; service.parseSuggestion = (kind, text) => { parsed.push([kind, text]); return { items: ["A"] }; }; assert.deepEqual(tuple(await post(server, VALID)), [200, 0, { items: ["A"] }]); assert.deepEqual(parsed, [["topic", '[" A "]']]); }); });

test("AC-10/11 maps admitted SDK and parser failures to generic envelope", async () => { const failures = [service => { service.loadSdk = () => Promise.reject(new Error(MARKERS[3])); }, (_, sdk) => { sdk.piProviders = async () => { throw new Error(MARKERS[3]); }; }, (_, sdk) => { sdk.piProviders = async () => []; sdk.createClient = () => ({ model: async () => { throw new Error(MARKERS[3]); } }); }, (_, sdk) => { sdk.piProviders = async () => []; sdk.createClient = () => ({ model: async () => ({}), complete: async () => { throw new Error(MARKERS[3]); } }); }, (_, sdk) => { sdk.piProviders = async () => []; sdk.createClient = () => ({ model: async () => ({}), complete: async () => ({ stopReason: "length", text: MARKERS[1] }) }); }, (_, sdk) => { sdk.piProviders = async () => []; sdk.createClient = () => ({ model: async () => ({}), complete: async () => ({ stopReason: "stop", text: "null" }) }); }]; for (const setup of failures) await withApp(async (server, service) => { const fake = fakeSdk(); loader(service, fake.sdk); setup(service, fake.sdk); assert.deepEqual(tuple(await post(server, VALID)), [503, -503, "Suggestions unavailable"]); }); });

test("AC-12/13 one 30000 ms deadline fails stalled SDK load and blocks late setup", async () => { await withApp(async (server, service) => { let fire; let delay; let resolveLoad; service.scheduleDeadline = (ms, callback) => { delay = ms; fire = callback; return () => {}; }; service.loadSdk = () => new Promise(resolve => { resolveLoad = resolve; }); const pending = post(server, VALID); while (!resolveLoad) await new Promise(resolve => setImmediate(resolve)); assert.equal(delay, 30000); fire(); assert.deepEqual(tuple(await pending), [503, -503, "Suggestions unavailable"]); const fake = fakeSdk(); resolveLoad(fake.sdk); await new Promise(resolve => setImmediate(resolve)); assert.equal(fake.calls.providers.length, 0); assert.equal(fake.calls.complete.length, 0); }); });

test("AC-15 failure response omits query, output and provider diagnostics", async () => { await withApp(async (server, service) => { const fake = fakeSdk({ complete: async () => { throw new Error(MARKERS.join(" ")); } }); loader(service, fake.sdk); const res = await post(server, { ...VALID, query: MARKERS[0], prompt: `Suggest topic ideas as a JSON array of strings. Input: ${MARKERS[0]}` }); assert.equal(res.statusCode, 503); for (const marker of MARKERS) assert.equal(res.body.includes(marker), false); }); });

test("AC-14 captured application output omits synthetic query, output, credentials and errors", async () => {
  await withApp(async (server, service) => {
    const fake = fakeSdk({ complete: async () => ({ stopReason: "stop", text: JSON.stringify([MARKERS[1]]) }) });
    loader(service, fake.sdk);
    const request = { ...VALID, query: MARKERS[0], prompt: `Suggest topic ideas as a JSON array of strings. Input: ${MARKERS[0]}` };
    const chunks = [];
    const stdout = process.stdout.write;
    const stderr = process.stderr.write;
    process.stdout.write = chunk => { chunks.push(String(chunk)); return true; };
    process.stderr.write = chunk => { chunks.push(String(chunk)); return true; };
    try {
      const success = await post(server, request);
      assert.deepEqual(tuple(success), [200, 0, { items: [MARKERS[1]] }]);
      for (const marker of MARKERS) assert.equal(chunks.join("").includes(marker), false, `success logs omit ${marker}`);
      fake.sdk.createClient = () => ({ model: async () => ({}), complete: async () => { throw new Error(MARKERS.join(" ")); } });
      const failure = await post(server, request);
      assert.equal(failure.statusCode, 503);
      for (const marker of MARKERS) assert.equal(chunks.join("").includes(marker), false, `failure logs omit ${marker}`);
    } finally {
      process.stdout.write = stdout;
      process.stderr.write = stderr;
    }
  });
});

test("AC-12 controlled 30000 ms stalls at provider, model, and completion each return sanitized 503", async () => {
  const deferred = () => { let resolve; let reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };
  for (const stage of ["providers", "model", "complete"]) await withApp(async (server, service) => {
    let fire; let delay;
    service.scheduleDeadline = (ms, callback) => { delay = ms; fire = callback; return () => {}; };
    const reached = deferred(); const gate = deferred(); const fake = fakeSdk();
    if (stage === "providers") fake.sdk.piProviders = () => { reached.resolve(); return gate.promise; };
    if (stage === "model") fake.sdk.createClient = () => ({ model: () => { reached.resolve(); return gate.promise; }, complete: async () => ({ stopReason: "stop", text: '["ok"]' }) });
    if (stage === "complete") fake.sdk.createClient = () => ({ model: async () => ({}), complete: () => { reached.resolve(); return gate.promise; } });
    loader(service, fake.sdk);
    const pending = post(server, VALID); await reached.promise;
    assert.equal(delay, 30000, `${stage} deadline`); fire();
    assert.deepEqual(tuple(await pending), [503, -503, "Suggestions unavailable"], stage);
    gate.resolve(stage === "complete" ? { stopReason: "stop", text: '["late"]' } : stage === "model" ? {} : []);
  });
});
