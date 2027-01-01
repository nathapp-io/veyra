// SPEC-031: what Veyra may start by itself. Runs against both stores.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { BadRequestException } from "@nestjs/common";
import { AUTOMATIC_INPUTS, AutomationService, standingOf } from "../dist/modules/automation/automation.service.js";
import { StudioPrepareService } from "../dist/modules/topics/studio-prepare.js";
import { StudioRunner } from "../dist/modules/topics/studio-runner.js";
import { newBrand } from "./brand-store-cases.mjs";

const HOUR = 3_600_000, DAY = 24 * HOUR;
/** 08:00 in Malaysia on 5 January 2026. */
export const MORNING = Date.parse("2026-01-05T00:00:00Z");
const catalog = [{ id: "s1", title: "Synthetic compression", citation: "https://example.com/a", text: "Synthetic compression reduces size." }];
const refused = (promise, status) => assert.rejects(promise, (error) => error.getStatus?.() === status);

/** One studio over a store, with a model that answers from memory. */
export function studio(store, clock, options = {}) {
  const h = { store, clock, pair: { provider: "fixture", modelId: "one" }, calls: [], answers: true };
  const ai = { options: () => ({ pairs: h.pair ? [h.pair] : [] }) }, now = () => clock.now().getTime();
  h.prepare = new StudioPrepareService(ai, store, { now, catalog: options.catalog ?? catalog });
  h.service = new AutomationService(store, ai, h.prepare, { now });
  const fact = [{ kind: "factual", text: "Fact.", citations: ["c1"] }], citations = [{ id: "c1", excerptId: "s1", claimId: null, title: "T", citation: "https://example.com/a", quote: "Fact." }];
  h.runner = new StudioRunner(store, { now, standing: (run) => standingOf(store, ai, run, now()), writeStage: async (input) => {
    h.calls.push(input.stage);
    if (!h.answers) return { state: "blocked", reason: "completion-unavailable", nextAction: { kind: "revise", label: "Prepare" }, citations: [] };
    const base = { ...input.metadata, citations, shape: 2 };
    return { state: "done", evidence: { assertions: fact, citations }, candidate: input.stage === "evidence" ? null
      : input.stage === "brief" ? { ...base, output: "Brief", brief: { audience: "A", question: "Q", answer: "Fact.", example: "Example", subject: "Example", evidence: fact } }
      : { ...base, output: "Post", blocks: fact, short: "Short.", shortBlocks: fact } };
  } });
  h.drive = async (n = 4) => { for (let i = 0; i < n; i++) await h.runner.tick(); };
  h.brand = async (name = "Synthetic") => (await store.createBrand(newBrand(name))).id;
  h.topic = async (brandId, title = "Synthetic compression") => { const id = randomUUID(); await store.insert({ id, title, format: "Post", ...(brandId ? { brandId } : {}) }); return id; };
  h.agree = (brandId, extra = {}) => h.service.agree(brandId, { confirmed: true, perDay: 3, until: "2026-01-31", provider: h.pair, inputs: AUTOMATIC_INPUTS, ...extra });
  h.picked = async (brandId, title) => { const id = await h.topic(brandId, title); await h.service.setPick(id, true); return id; };
  h.run = (topicId) => store.readRunMeta(topicId);
  h.accept = async (topicId) => { const run = await store.readRun(topicId); const action = { kind: "example", requestId: randomUUID(), expectedVersion: run.version, decision: "use", candidateId: run.candidates.findLast((c) => c.output === "Brief").id };
    return store.applyStudioAction({ topicId, runId: run.runId, action, payload: JSON.stringify(action) }); };
  h.stop = async (topicId) => { const run = await h.run(topicId); return store.stopRun(topicId, run.runId, run.version); };
  return h;
}

export const sharedAutomationCases = [
  ["R1", "a brand is off until the exact terms are confirmed", async (h) => {
    const brand = await h.brand(), topic = await h.picked(brand);
    await h.service.tick();
    assert.equal(await h.run(topic), null); assert.deepEqual(await h.service.list(), []);
    assert.equal((await h.service.pick(topic)).waits, "off");
    const terms = h.service.terms();
    assert.deepEqual([terms.provider, terms.inputs, terms.completions], [h.pair, AUTOMATIC_INPUTS, 8]);
    assert.ok(terms.prompts.length >= 4); assert.match(terms.prompts.map((p) => p.template).join(), /brand/i);
    for (const bad of [{ perDay: 0 }, { perDay: 11 }, { perDay: 1.5 }, { confirmed: false }, { extra: 1 }, { until: "2026-01-04" }, { until: "2026-04-06" }, { until: "2026-02-30" }, { until: "soon" }]) await refused(h.agree(brand, bad), 400);
    await refused(h.agree(brand, { provider: { provider: "fixture", modelId: "two" } }), 409);
    await refused(h.agree(brand, { inputs: AUTOMATIC_INPUTS.slice(1) }), 409);
    await refused(h.agree(randomUUID()), 404);
    for (const until of ["2026-01-05", "2026-04-05"]) assert.equal((await h.agree(brand, { until }))[0].until, until);
    const [row] = await h.agree(brand);
    assert.deepEqual(row, { brandId: brand, state: "on", pause: null, perDay: 3, until: "2026-01-31", confirmedAt: new Date(MORNING).toISOString(), provider: h.pair, today: 0, requestsToday: 0, requestsMonth: 0 });
  }],
  ["R3", "a picked topic is drafted once, up to its example, and finishes when that is accepted", async (h, other) => {
    const brand = await h.brand(), topic = await h.picked(brand), unpicked = await h.topic(brand);
    await h.agree(brand); assert.equal((await h.service.pick(topic)).waits, "turn");
    await Promise.all([h.service.tick(), other.service.tick()]);
    const run = await h.run(topic); assert.equal(run.status, "queued"); assert.equal(run.auto.brandId, brand);
    assert.equal(run.preparation.brand.id, brand); assert.ok(run.preparation.excerpts.length > 0);
    assert.equal(await h.run(unpicked), null);
    assert.deepEqual(await h.service.pick(topic), { available: false, picked: false, waits: null });
    await h.drive(); assert.deepEqual(h.calls, ["evidence", "brief"]);
    const view = await h.runner.current(topic); assert.equal(view.nextAction.kind, "approve-example"); assert.deepEqual(view.automatic, { confirmedAt: new Date(MORNING).toISOString() });
    const row = (await other.store.progress()).find((r) => r.id === topic); assert.deepEqual([row.run.auto, row.run.example], [true, true]);
    h.clock.advance(20 * HOUR); await h.drive(); assert.equal((await h.runner.current(topic)).nextAction.kind, "approve-example", "it waits longer than an hour");
    await h.accept(topic); await h.drive(); assert.deepEqual(h.calls, ["evidence", "brief", "post"]);
    assert.equal((await h.run(topic)).status, "review");
    await h.service.tick(); await other.service.tick(); assert.equal((await h.store.listAutomaticRuns(0)).length, 1);
    assert.deepEqual((await other.service.list()).map((r) => [r.today, r.requestsToday, r.requestsMonth]), [[0, 0, 3]], "it counts on the day it started");
  }],
  ["R3", "the limit counts the Malaysian day, whatever became of a draft", async (h) => {
    const brand = await h.brand(); await h.agree(brand, { perDay: 2 });
    const topics = []; for (let i = 0; i < 4; i++) topics.push(await h.picked(brand));
    await h.service.tick(); await h.service.tick(); assert.equal(await h.run(topics[1]), null, "one is written at a time");
    assert.equal((await h.service.pick(topics[1])).waits, "turn");
    await h.stop(topics[0]); await h.service.tick(); await h.drive();
    assert.ok(await h.run(topics[1])); await h.service.tick(); assert.equal(await h.run(topics[2]), null);
    assert.equal((await h.service.pick(topics[2])).waits, "limit");
    h.clock.advance(16 * HOUR - 1000); await h.service.tick(); assert.equal(await h.run(topics[2]), null, "one second before midnight");
    h.clock.advance(1000); await h.service.tick(); assert.ok(await h.run(topics[2])); assert.equal(await h.run(topics[3]), null);
  }],
  ["R3", "five unsaved drafts hold the next one back", async (h) => {
    const brand = await h.brand(); await h.agree(brand, { perDay: 10 });
    const topics = []; for (let i = 0; i < 6; i++) topics.push(await h.picked(brand));
    for (let i = 0; i < 6; i++) { await h.service.tick(); await h.drive(); }
    assert.equal(await h.run(topics[5]), null); assert.equal((await h.service.pick(topics[5])).waits, "full");
    await h.store.patchTopic(topics[0], { archived: true }); await h.service.tick(); assert.ok(await h.run(topics[5]));
  }],
  ["R2", "a pick needs its brand, a source and an untouched topic", async (h) => {
    const brand = await h.brand(), second = await h.brand("Second"); await h.agree(brand); await h.agree(second);
    await refused(h.service.setPick(await h.topic(), true), 409); await refused(h.service.setPick(randomUUID(), true), 404);
    const bare = await h.picked(brand, "Nothing matches here"); assert.equal((await h.service.pick(bare)).waits, "source");
    const moved = await h.picked(brand); await h.store.patchTopic(moved, { brandId: second });
    assert.deepEqual(await h.service.pick(moved), { available: true, picked: false, waits: null });
    const shelved = await h.picked(brand); await h.store.patchTopic(shelved, { archived: true });
    const cleared = await h.picked(brand); assert.equal((await h.service.setPick(cleared, false)).picked, false);
    await h.service.tick();
    for (const id of [bare, moved, shelved, cleared]) assert.equal(await h.run(id), null);
    const last = await h.picked(brand); await h.service.tick(); assert.ok(await h.run(last), "an unready pick holds nobody back");
    await refused(h.service.setPick(last, true), 409);
  }],
  ["R4", "a consent that is off, ended or for another model sends nothing more", async (h) => {
    const brand = await h.brand(); await h.agree(brand, { until: "2026-01-06", perDay: 10 });
    const waiting = async () => { const id = await h.picked(brand); await h.service.tick(); await h.drive(); await h.accept(id); return id; };
    const first = await waiting(); const sent = h.calls.length;
    h.pair = { provider: "fixture", modelId: "two" }; await h.drive(); assert.equal(h.calls.length, sent);
    assert.deepEqual((await h.service.list()).map((r) => [r.state, r.pause]), [["paused", "changed"]]);
    assert.match((await h.runner.current(first)).reason, /paused/); assert.equal((await h.run(first)).status, "queued", "a pause changes no run");
    h.pair = { provider: "fixture", modelId: "one" }; await h.drive(); assert.equal(h.calls.length, sent + 1);
    const second = await waiting(); const before = h.calls.length;
    await h.service.off(brand); await h.drive(); assert.equal(h.calls.length, before);
    assert.equal((await h.run(second)).status, "blocked"); assert.match((await h.run(second)).reason, /ended/);
    await h.agree(brand, { until: "2026-01-06", perDay: 10 }); await h.drive(); assert.equal(h.calls.length, before, "a new consent does not revive it");
    const again = await waiting(); const held = h.calls.length; await h.service.off(brand); await h.agree(brand, { until: "2026-01-06", perDay: 10 }); await h.drive();
    assert.equal(h.calls.length, held, "nor when it comes before the runner looked"); assert.equal((await h.run(again)).status, "blocked");
    const third = await waiting(); const last = h.calls.length; h.clock.advance(3 * DAY); await h.drive(); assert.equal(h.calls.length, last);
    assert.equal((await h.run(third)).status, "blocked"); assert.equal((await h.service.list())[0].state, "ended");
  }],
  ["R4", "a changed limit or end date keeps waiting drafts, another model does not", async (h) => {
    const brand = await h.brand(); await h.agree(brand, { until: "2026-01-06" }); const first = await h.picked(brand); await h.service.tick(); await h.drive();
    await h.agree(brand, { perDay: 5, until: "2026-01-20" }); h.clock.advance(5 * DAY); await h.drive(); await h.accept(first); await h.drive();
    assert.equal((await h.run(first)).status, "review", "it waits until the consent ends as it is now");
    const second = await h.picked(brand); await h.service.tick(); await h.drive(); await h.accept(second); const sent = h.calls.length;
    h.pair = { provider: "fixture", modelId: "two" }; await h.agree(brand, { until: "2026-01-20" }); await h.drive(); assert.equal(h.calls.length, sent);
    assert.match((await h.run(second)).reason, /ended/); assert.equal((await h.store.listAutomaticRuns(0)).some((r) => r.unanswered), false);
    assert.equal((await h.service.list())[0].state, "on");
  }],
  ["R3", "a topic that cannot be prepared holds nobody back", async (h) => {
    const brand = await h.brand(); await h.agree(brand); const bad = await h.picked(brand), good = await h.picked(brand);
    const prepare = h.prepare.prepareStudio.bind(h.prepare); h.prepare.prepareStudio = async (input) => { if (input.topicId === bad) throw new BadRequestException(); return prepare(input); };
    await h.service.tick(); assert.equal(await h.run(bad), null); assert.ok(await h.run(good)); assert.equal((await h.service.pick(bad)).waits, "source");
    h.prepare.prepareStudio = prepare; await h.drive(); const long = await h.picked(brand, "Synthetic compression " + "\u{1F600}".repeat(130)); await h.service.tick(); await h.drive(); await h.service.tick();
    assert.ok(await h.run(long), "titles are measured as the topic form measures them");
  }],
  ["R2", "a topic that comes back to its brand needs a new pick", async (h, other) => {
    const brand = await h.brand(), second = await h.brand("Second"); await h.agree(brand); const topic = await h.picked(brand);
    await h.store.patchTopic(topic, { brandId: brand }); assert.equal((await other.store.listPicks()).length, 1, "the same brand changes nothing");
    await h.store.patchTopic(topic, { brandId: second }); await h.store.patchTopic(topic, { brandId: brand });
    assert.deepEqual(await other.store.listPicks(), []); await h.service.tick(); assert.equal(await h.run(topic), null);
  }],
  ["R5", "a restart during a request is not taken for a model that does not answer", async (h) => {
    const brand = await h.brand(); await h.agree(brand); const topic = await h.picked(brand); await h.service.tick(); const run = await h.run(topic);
    const claim = () => h.store.claimStep(topic, run.runId, { stage: "evidence", scene: null, inputDigest: "x", dependencies: [], inputs: {}, billable: true, generation: run.generation, consentDigest: run.consent.inputDigest });
    assert.ok(await claim()); h.clock.advance(60_000); await claim();
    assert.equal((await h.run(topic)).status, "blocked"); assert.equal((await h.store.listAutomaticRuns(0))[0].unanswered, false);
  }],
  ["R4", "a creator's own renewal continues a run after its brand is off", async (h) => {
    const brand = await h.brand(); await h.agree(brand); const topic = await h.picked(brand); await h.service.tick(); await h.drive();
    await h.service.off(brand); await h.drive(); const run = await h.run(topic); assert.equal(run.status, "blocked");
    const { StudioChanges } = await import("../dist/modules/topics/studio-changes.js");
    const preview = await h.prepare.prepareStudio({ topicId: topic, topic: { title: "Synthetic compression", format: "Post" }, runId: run.runId });
    await new StudioChanges(h.store, h.prepare).action(topic, run.runId, { kind: "resume", requestId: randomUUID(), expectedVersion: run.version, token: preview.token });
    await h.accept(topic); await h.drive(); assert.equal((await h.run(topic)).status, "review");
    assert.equal((await h.service.list()).length, 0); assert.equal((await h.store.listAutomaticRuns(0))[0].requests, 2, "only Veyra's own requests count");
  }],
  ["R5", "stopping everything keeps finished drafts", async (h) => {
    const brand = await h.brand(), second = await h.brand("Second"); await h.agree(brand); await h.agree(second);
    const done = await h.picked(brand); await h.service.tick(); await h.drive(); await h.accept(done); await h.drive();
    const waiting = await h.picked(second); await h.service.tick(); await h.drive(); const next = await h.picked(brand); await h.service.tick();
    assert.deepEqual(await h.service.stopAll(), []);
    assert.deepEqual([await h.run(done), await h.run(waiting), await h.run(next)].map((r) => r.status), ["review", "stopped", "stopped"]);
    const sent = h.calls.length; await h.picked(brand); await h.service.tick(); await h.drive(); assert.equal(h.calls.length, sent);
  }],
  ["R5", "two drafts without an answer pause the brand until the creator continues", async (h) => {
    const brand = await h.brand(); await h.agree(brand, { perDay: 10 }); h.answers = false;
    for (let i = 0; i < 4; i++) await h.picked(brand);
    const look = async () => { h.clock.advance(60_000); await h.service.tick(); await h.drive(2); };
    await look(); await look(); await look(); await look();
    assert.equal(h.calls.length, 2); assert.deepEqual((await h.service.list()).map((r) => [r.state, r.pause, r.today]), [["paused", "unanswered", 2]]);
    h.answers = true; await h.service.resume(brand); await look(); assert.ok(h.calls.length > 2);
    assert.equal((await h.service.list())[0].state, "on"); await refused(h.service.resume(await h.brand("Off")), 409);
  }],
  ["R7", "a deleted brand takes its consent and picks along", async (h, other) => {
    const brand = await h.brand(); await h.agree(brand); const topic = await h.picked(brand); await h.service.tick(); await h.drive(); await h.accept(topic);
    const next = await h.picked(brand); await h.store.deleteBrand(brand);
    assert.deepEqual([await other.store.listStanding(), await other.store.listPicks()], [[], []]);
    const sent = h.calls.length; await h.service.tick(); await h.drive(); assert.equal(h.calls.length, sent); assert.equal(await h.run(next), null);
  }],
  ["R3", "a turn-off between the look and the start wins", async (h) => {
    const brand = await h.brand(); await h.agree(brand); const topic = await h.picked(brand);
    const start = h.store.startAutomatic; h.store.startAutomatic = async (...args) => { await h.service.off(brand); return start(...args); };
    await h.service.tick(); h.store.startAutomatic = start; assert.equal(await h.run(topic), null); assert.equal((await h.store.listPicks()).length, 1);
  }],
];
