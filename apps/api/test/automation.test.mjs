import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { dayStart, endOf } from "../dist/modules/automation/standing.js";
import { createApp } from "../dist/app-wiring.js";
import { TOPIC_STORE } from "../dist/modules/topics/topic-store.js";
import { AUTOMATIC_INPUTS } from "../dist/modules/automation/automation.service.js";
import { MORNING, sharedAutomationCases, studio } from "./automation-cases.mjs";
import { newBrand } from "./brand-store-cases.mjs";
import { openStorage } from "./storage-context.mjs";

export const clockAt = (time) => ({ now: () => new Date(time), advance: (ms) => { time += ms; } });
for (const [rule, name, scenario] of sharedAutomationCases)
  test(`${rule} ${name} in memory`, async (t) => {
    const clock = clockAt(MORNING), store = await openStorage(null, { defer: (fn) => t.after(fn) }, { now: clock.now });
    await scenario(studio(store, clock), studio(store, clock));
  });

test("R3 the day starts at midnight in Malaysia", () => {
  assert.equal(new Date(dayStart(Date.parse("2026-01-04T15:59:59Z"))).toISOString(), "2026-01-03T16:00:00.000Z");
  assert.equal(new Date(dayStart(Date.parse("2026-01-04T16:00:00Z"))).toISOString(), "2026-01-04T16:00:00.000Z");
  assert.equal(new Date(endOf("2026-01-05", MORNING)).toISOString(), "2026-01-05T16:00:00.000Z");
});
test("R3 runs started by hand keep the one hour limit", async (t) => {
  const clock = clockAt(MORNING), h = studio(await openStorage(null, { defer: (fn) => t.after(fn) }, { now: clock.now }), clock);
  const input = { requestId: randomUUID(), topicId: null, topic: { title: "By hand", format: "Post" }, expectedHeads: { Post: null, Video: null }, expectedScopeDigest: null, consent: { inputDigest: "x", expiresAt: MORNING + 3_600_001 } };
  assert.deepEqual(await h.store.startRun(input), { conflict: true });
  const run = await h.store.startRun({ ...input, consent: { inputDigest: "x", expiresAt: MORNING + 3_600_000 } });
  assert.equal("auto" in run, false); assert.deepEqual(await h.store.listAutomaticRuns(0), []);
});
test("the routes check their input and answer with the state", async (t) => {
  delete process.env.VEYRA_DATABASE_URL; const pairs = process.env.VEYRA_AI_PAIRS; process.env.VEYRA_AI_PAIRS = JSON.stringify([{ provider: "fixture", modelId: "one" }]);
  const app = await createApp(); await app.init(); t.after(async () => { await app.close(); if (pairs === undefined) delete process.env.VEYRA_AI_PAIRS; else process.env.VEYRA_AI_PAIRS = pairs; });
  const call = async (method, url, payload) => { const r = await app.getHttpAdapter().getInstance().inject({ method, url, payload }); return [r.statusCode, r.json().data]; };
  const store = app.get(TOPIC_STORE), brand = (await store.createBrand(newBrand())).id, topic = randomUUID(); await store.insert({ id: topic, title: "Synthetic", format: "Post", brandId: brand });
  assert.deepEqual(await call("GET", "/automation"), [200, []]);
  const [, terms] = await call("GET", "/automation/terms"); assert.deepEqual(terms.inputs, AUTOMATIC_INPUTS); assert.ok(terms.provider);
  const until = new Date(Date.now() + 10 * 86_400_000).toISOString().slice(0, 10);
  const [status, rows] = await call("PUT", `/brands/${brand}/automation`, { confirmed: true, perDay: 1, until, provider: terms.provider, inputs: terms.inputs });
  assert.equal(status, 200); assert.equal(rows[0].state, "on");
  assert.deepEqual(await call("GET", `/topics/${topic}/automation`), [200, { available: true, picked: false, waits: null }]);
  assert.deepEqual(await call("PUT", `/topics/${topic}/automation`, { picked: true }), [200, { available: true, picked: true, waits: "source" }]);
  for (const [method, url, body, want] of [["PUT", `/topics/${topic}/automation`, { picked: "yes" }, 400], ["PUT", `/topics/${topic}/automation`, { picked: true, more: 1 }, 400], ["GET", "/topics/nope/automation", undefined, 400],
    ["GET", `/topics/${randomUUID()}/automation`, undefined, 404], ["PUT", "/brands/nope/automation", {}, 400], ["PUT", `/brands/${brand}/automation`, {}, 400], ["POST", `/brands/${randomUUID()}/automation/continue`, undefined, 409]])
    assert.equal((await call(method, url, body))[0], want, method + url);
  assert.deepEqual(await call("DELETE", `/brands/${brand}/automation`), [200, []]); assert.deepEqual(await call("DELETE", "/automation"), [200, []]);
  const rules = await (await import("../../web/next.config.mjs")).default.rewrites();
  for (const path of ["/api/automation", "/api/automation/terms", "/api/brands/:id/automation", "/api/brands/:id/automation/continue", "/api/topics/:id/automation"]) assert.ok(rules.some((r) => r.source === path), path);
});
