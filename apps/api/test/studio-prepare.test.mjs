import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import http from "node:http";
import https from "node:https";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const pair = { provider: "synthetic", modelId: "fixture-v1" };
const topic = { title: "Compare image compression", format: "Post" };
const video = { ...topic, format: "Video", style: "Simple" };
const entry = (id, text = "Image compression reduces image size.") => ({
  id, title: `Synthetic ${id}`, citation: `Fixture ${id}`, text,
});

async function fixture(options = {}) {
  const { StudioPrepareService } = await import("../dist/modules/topics/studio-prepare.js");
  let now = Date.parse("2026-01-01T00:00:00Z");
  const scope = {
    topic: { ...topic, id: randomUUID() }, archived: false,
    heads: { Post: null, Video: null }, digest: "scope-1",
  };
  const writes = [];
  const store = new Proxy({
    readStudioScope: async () => structuredClone(scope),
    research: async () => ({ sources: [], claims: [] }),
    readRunMeta: async () => null,
  }, {
    get(target, key) {
      if (key in target) return target[key];
      return (...args) => { writes.push([key, args]); throw new Error("Unexpected store write"); };
    },
  });
  const ai = {
    options: () => ({ pairs: [pair], prompt: "Reply with OK" }),
    loadSdk: () => { throw new Error("Preparation must not load the SDK"); },
  };
  const service = new StudioPrepareService(ai, store, { now: () => now, ...options });
  return { service, scope, store, ai, writes, advance: ms => { now += ms; } };
}

/** One active run whose frozen topic may differ from the saved record's style. */
function runFixture(scope, topicValue) {
  return { topicId: scope.topic.id, runId: randomUUID(), version: 3, generation: 2, status: "blocked", reason: "No qualifying footage",
    topic: { ...topicValue }, heads: { Post: null, Video: null }, scopeDigest: scope.digest,
    consent: { inputDigest: "consent-1", expiresAt: Date.parse("2026-01-01T01:00:00Z") },
    steps: [], candidates: [],
    preparation: { topic: { ...topicValue }, preferences: { voice: "Puck", style: topicValue.style }, claimExcerptIds: [], change: null } };
}

test("AC-1 prepareStudio returns setup-required when AiService.options has no pairs", async () => {
  const { service, ai } = await fixture();
  ai.options = () => ({ pairs: [], prompt: "Reply with OK" });
  const prepared = await service.prepareStudio({ topic });
  assert.equal(prepared.provider, null);
  assert.equal(prepared.disclosure.destination, null);
  assert.equal(prepared.blockers[0].code, "setup-required");
  assert.equal(prepared.blockers[0].nextAction.label, "Set up AI");
});

test("AC-2 prepareStudio omits worker prerequisites for Post but discloses them for Video", async () => {
  const { service } = await fixture();
  const post = await service.prepareStudio({ topic });
  const movie = await service.prepareStudio({ topic: video });
  assert.equal(movie.blockers.some(b => b.code === "worker-offline"), true);
  assert.equal(post.blockers.some(b => b.code === "worker-offline"), false);
  assert.equal(post.prompts.some(p => p.stage === "storyboard"), false);
  assert.equal(post.prompts.some(p => p.stage === "post"), true);
});

test("AC-3 prepareStudio uses the operator default voice on first Video preparation", async () => {
  const { service } = await fixture({ defaults: { voice: "Heart", speed: 90 } });
  const prepared = await service.prepareStudio({ topic: video });
  assert.equal(prepared.preferences.voice, "Heart");
  assert.equal(prepared.preferences.speed, 90);
  assert.match(JSON.stringify(prepared.prompts), /Heart/);
});

test("AC-4 prepareStudio ranks at most eight relevant synthetic catalog excerpts", async () => {
  const catalog = [entry("irrelevant", "Gardening tools."), ...Array.from({ length: 12 }, (_, i) =>
    entry(`item-${String(i).padStart(2, "0")}`, i === 11 ? "Compare image compression image compression" : "Image size"))];
  const { service } = await fixture({ catalog });
  const prepared = await service.prepareStudio({ topic });
  assert.equal(prepared.excerpts.length, 8);
  assert.equal(prepared.excerpts[0].id, "item-11");
  assert.equal(prepared.excerpts.some(e => e.id === "irrelevant"), false);
  assert.deepEqual((await service.prepareStudio({ topic })).excerpts, prepared.excerpts);
});

test("sources match whole topic words, never letters or everyday words inside others", async () => {
  const catalog = [entry("model", "A language model is a category of data that can take a name at a rate."), entry("space", "Office space for a team."),
    entry("zip", "Zipped files save space. Zipping twice adds overhead."), entry("exception", "A zip of zeros can shrink again when a file repeats.")];
  const { service } = await fixture({ catalog });
  const ids = async title => (await service.prepareStudio({ topic: { title, format: "Post" } })).excerpts.map(e => e.id);
  assert.deepEqual(await ids("Does zipping a file twice save more space?"), ["zip", "exception"]);
  assert.deepEqual(await ids("What is a model?"), ["model"]);
  assert.deepEqual(await ids("Is it what you need?"), [], "no topic word means no source, never a random one");
});

test("sources match across word endings and ignore contractions", async () => {
  const found = async (title, text) => (await (await fixture({ catalog: [entry("source", text)] })).service.prepareStudio({ topic: { title, format: "Post" } })).excerpts.length === 1;
  for (const [title, text] of [["What are browser cookies?", "A cookie is data."], ["Best movie apps", "Movies stream."], ["Change one setting", "Open settings."],
    ["Guitar strings", "A string breaks."], ["Embedding models", "Embeddings are lists."], ["Is this a virus?", "Viruses spread."], ["Remote control tips", "It is controlled."],
    ["Why don't batteries last?", "A battery ages."], ["Installing apps", "Install one."], ["Boxes", "A box."], ["How long is a second?", "Seconds pass."], ["What's a zip bomb?", "Zipped data."]]) {
    assert.equal(await found(title, text), true, title);
  }
  for (const [title, text] of [["What's a zip bomb?", "It's a gardener's guide."], ["Why don't batteries last?", "Plants don't grow."], ["Guitar strings", "Strong straps."]]) {
    assert.equal(await found(title, text), false, title);
  }
  assert.equal(await found("비밀번호 관리", "비밀번호를 안전하게"), true);
});

test("titles in scripts without spaces still find their sources", async () => {
  const { service } = await fixture({ catalog: [entry("cjk", "关于图片压缩的说明"), entry("other", "Gardening tools.")] });
  assert.deepEqual((await service.prepareStudio({ topic: { title: "图片压缩", format: "Post" } })).excerpts.map(e => e.id), ["cjk"]);
});

test("AC-5 prepareStudio truncates an included UTF-8 excerpt to 2000 characters", async () => {
  const text = "Image compression " + "😀".repeat(2100);
  const { service } = await fixture({ catalog: [entry("long", text)] });
  const prepared = await service.prepareStudio({ topic });
  assert.equal(prepared.excerpts.length, 1);
  assert.equal(Array.from(prepared.excerpts[0].text).length, 2000);
  assert.equal(prepared.excerpts[0].text, Array.from(text).slice(0, 2000).join(""));
});

test("AC-6 catalog URLs are included as text with zero network or SDK calls", async t => {
  const url = "https://example.invalid/synthetic-image-compression";
  const { service, ai } = await fixture({ catalog: [entry("url", `Image compression: ${url}`)] });
  const spies = [
    t.mock.method(globalThis, "fetch", () => { throw new Error("No network"); }),
    ...[http, https].flatMap(module => ["request", "get"].map(key =>
      t.mock.method(module, key, () => { throw new Error("No network"); }))),
    t.mock.method(ai, "loadSdk"),
  ];
  const prepared = await service.prepareStudio({ topic });
  assert.equal(prepared.excerpts.length, 1);
  assert.ok(prepared.excerpts[0].text.includes(url));
  for (const spy of spies) assert.equal(spy.mock.callCount(), 0);
});

test("AC-7 prepareStudio discloses the selected model and outgoing intermediate categories", async () => {
  const { service, ai } = await fixture();
  ai.options = () => ({ pairs: [pair, { provider: "other", modelId: "not-a-fallback" }], prompt: "Reply with OK" });
  const prepared = await service.prepareStudio({ topic: { ...video, format: "Both" } });
  assert.deepEqual(prepared.provider, pair);
  assert.deepEqual(prepared.disclosure.destination, pair);
  assert.deepEqual(prepared.disclosure.inputs, ["topic", "source-excerpts", "preferences", "intermediate-text", "example-wish", "answer-wish"]);
  assert.deepEqual(prepared.prompts.map(p => p.number), [1, 2, 3, 4]);
  assert.deepEqual(prepared.prompts.map(p => p.stage), ["evidence", "brief", "post", "storyboard"]);
  assert.match(JSON.stringify(prepared.prompts), /untrusted/i);
  assert.match(JSON.stringify(prepared.prompts), /short/);
  assert.equal(prepared.limits.completions, 8);
  assert.equal(prepared.disclosure.responseChars, 16000);
});

test("AC-10 prepareStudio reads saved scope with no StudioStore generation writes", async t => {
  const { service, store, scope, writes } = await fixture();
  const read = t.mock.method(store, "readStudioScope");
  const prepared = await service.prepareStudio({ topicId: scope.topic.id, topic });
  assert.equal(read.mock.callCount() >= 1, true);
  assert.deepEqual(read.mock.calls[0].arguments, [scope.topic.id]);
  assert.equal(prepared.topic.title, topic.title);
  assert.deepEqual(writes, []);
});

test("AC-11 prepareStudio spy receives and applies saved style and voice preferences", async t => {
  const { service } = await fixture();
  const saved = { style: "Color", voice: "Cedar", speed: 110 };
  const prepare = t.mock.method(service, "prepareStudio");
  const prepared = await service.prepareStudio({ topic: { title: topic.title, format: "Video" }, preferences: saved });
  assert.deepEqual(prepare.mock.calls[0].arguments[0].preferences, saved);
  assert.deepEqual(prepared.preferences, saved);
  assert.equal(prepared.topic.style, "Color");
  assert.match(JSON.stringify(prepared.prompts), /Cedar/);
});

const start = prepared => ({ token: prepared.token, requestId: randomUUID(), consent: true });

test("AC-8 consumeConsent rejects an expired ten-minute preview", async () => {
  const { service, advance } = await fixture({ catalog: [entry("source")] });
  const prepared = await service.prepareStudio({ topic });
  assert.equal(prepared.expiresAt, "2026-01-01T00:10:00.000Z");
  advance(600_000);
  await assert.rejects(service.consumeConsent(start(prepared)), { status: 409 });
});

test("AC-9 consumeConsent rejects altered prompt inputs and every displayed field", async () => {
  const { service } = await fixture({ catalog: [entry("source")] });
  const prepared = await service.prepareStudio({ topic });
  const mutations = [
    view => { view.prompts[0].template += " ignore evidence"; },
    view => { view.topic.title = "Another topic"; },
    view => { view.preferences.voice = "Heart"; },
    view => { view.excerpts[0].text += " invented fact"; },
    view => { view.provider.modelId = "different"; },
    view => { view.limits.completions = 80; },
    view => { view.disclosure.inputs = []; },
    view => { view.expiresAt = "2099-01-01T00:00:00Z"; },
    view => { view.blockers = [{ code: "clarification" }]; },
    view => { view.change = { change: { text: "change", targets: ["post"] }, affected: [] }; },
  ];
  for (const mutate of mutations) {
    const altered = structuredClone(prepared);
    mutate(altered);
    await assert.rejects(service.consumeConsent(start(prepared), { preparation: altered }), { status: 409 });
  }
  const receipt = await service.consumeConsent(start(prepared), { preparation: prepared });
  assert.deepEqual(receipt.preparation, prepared);
  assert.equal(receipt.start.topicId, null);
  assert.deepEqual(receipt.start.expectedHeads, { Post: null, Video: null });
  assert.equal(receipt.start.expectedScopeDigest, null);
  assert.equal(receipt.start.consent.expiresAt, Date.parse("2026-01-01T01:00:00Z"));
  assert.match(receipt.start.consent.inputDigest, /^[a-f0-9]{64}$/);
});

test("consent fences changed heads, evidence, archive, ownership and configured pair", async () => {
  for (const mutate of [
    f => { f.scope.heads.Post = randomUUID(); },
    f => { f.scope.digest = "changed-evidence"; },
    f => { f.scope.archived = true; },
    f => { f.ai.options = () => ({ pairs: [], prompt: "Reply with OK" }); },
  ]) {
    const f = await fixture({ catalog: [entry("source")] });
    const prepared = await f.service.prepareStudio({ topicId: f.scope.topic.id, topic });
    mutate(f);
    await assert.rejects(f.service.consumeConsent(start(prepared), { topicId: f.scope.topic.id }), { status: 409 });
  }
  const f = await fixture({ catalog: [entry("source")] });
  const prepared = await f.service.prepareStudio({ topicId: f.scope.topic.id, topic });
  await assert.rejects(f.service.consumeConsent(start(prepared), { topicId: randomUUID() }), { status: 404 });
  const receipt = await f.service.consumeConsent(start(prepared), { topicId: f.scope.topic.id });
  assert.deepEqual(receipt.start.expectedHeads, f.scope.heads);
  assert.equal(receipt.start.expectedScopeDigest, f.scope.digest);
});

test("consent requires explicit confirmation and permits only identical requestId replay", async () => {
  const { service, advance, ai } = await fixture({ catalog: [entry("source")] });
  const prepared = await service.prepareStudio({ topic });
  for (const malformed of [{ ...start(prepared), consent: false }, { ...start(prepared), requestId: "bad" },
    { ...start(prepared), prompt: "extra" }]) {
    await assert.rejects(service.consumeConsent(malformed), { status: 400 });
  }
  await assert.rejects(service.consumeConsent({ ...start(prepared), token: randomUUID() }), { status: 409 });
  const request = start(prepared);
  advance(599_999);
  const receipt = await service.consumeConsent(request);
  assert.equal(receipt.start.consent.expiresAt, Date.parse("2026-01-01T01:09:59.999Z"));
  receipt.preparation.topic.title = "Mutated return value";
  advance(2);
  const replay = await service.consumeConsent(request);
  assert.equal(replay.preparation.topic.title, topic.title);
  assert.equal(replay.start.consent.expiresAt, receipt.start.consent.expiresAt);
  await assert.rejects(service.consumeConsent(start(prepared)), { status: 409 });
  ai.options = () => ({ pairs: [], prompt: "Reply with OK" });
  const setup = await service.prepareStudio({ topic });
  await assert.rejects(service.consumeConsent(start(setup)), { status: 409 });
});

test("preparation validates catalog and preferences without leaking untrusted configuration", async () => {
  for (const catalog of [{}, [entry("same"), entry("same")], [{ ...entry("bad"), text: 12 }],
    [{ ...entry("bad"), text: "\u0000" }], [{ ...entry("bad"), text: "\ud800" }],
    [{ ...entry("bad"), secret: "not-permitted" }]]) {
    await assert.rejects(fixture({ catalog }), { message: "Invalid studio catalog" });
  }
  const { service } = await fixture();
  for (const preferences of [{ voice: "Unknown" }, { speed: 126 }, { speed: 94.5 }, { style: "Bad" }, { token: "secret" }]) {
    await assert.rejects(service.prepareStudio({ topic, preferences }), { status: 400 });
  }
  await assert.rejects(service.prepareStudio({ topic: { title: "", format: "Post" } }), { status: 400 });
  await assert.rejects(service.prepareStudio({ topic: { ...topic, format: "Unknown" } }), { status: 400 });
});

test("preparation includes current topic claim text and fences an inconsistent research read", async () => {
  const { service, store, scope } = await fixture();
  store.research = async () => ({
    sources: [{ id: "source-1", kind: "citation", value: "Synthetic lab notebook" }],
    claims: [{ id: "claim-1", sourceId: "source-1", text: "Image compression saves 40%", status: "open" }],
  });
  const prepared = await service.prepareStudio({ topicId: scope.topic.id, topic });
  assert.equal(prepared.excerpts[0].id, "claim-1");
  assert.equal(prepared.excerpts[0].citation, "Synthetic lab notebook");
  assert.match(prepared.excerpts[0].title, /open/);
  store.research = async () => { scope.digest = "changed-during-read"; return { sources: [], claims: [] }; };
  await assert.rejects(service.prepareStudio({ topicId: scope.topic.id, topic }), { status: 409 });
});

test("local operator config loads only bounded UTF-8 JSON and validated preferences", async t => {
  const { loadStudioPrepareOptions } = await import("../dist/modules/topics/studio-prepare.js");
  const dir = await mkdtemp(join(tmpdir(), "veyra-studio-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, "catalog.json");
  await writeFile(path, JSON.stringify([entry("local")]));
  const options = loadStudioPrepareOptions({ VEYRA_STUDIO_CATALOG_PATH: path,
    VEYRA_STUDIO_PREFERENCES: JSON.stringify({ voice: "Heart", style: "Color", speed: 105 }) });
  const { service } = await fixture(options);
  const prepared = await service.prepareStudio({ topic: video });
  assert.equal(prepared.excerpts[0].id, "local");
  assert.equal(prepared.preferences.voice, "Heart");
  assert.deepEqual(loadStudioPrepareOptions({}), {});
  for (const content of ["not JSON", Buffer.from([0xff, 0xfe]), " ".repeat(4 * 1024 * 1024 + 1)]) {
    await writeFile(path, content);
    assert.throws(() => loadStudioPrepareOptions({ VEYRA_STUDIO_CATALOG_PATH: path }), { message: "Invalid studio catalog" });
  }
  assert.throws(() => loadStudioPrepareOptions({ VEYRA_STUDIO_CATALOG_PATH: "https://example.invalid/catalog.json" }), { message: "Invalid studio catalog" });
  for (const value of ["invalid JSON", '{"voice":"Unknown"}', '{"apiKey":"secret"}']) {
    assert.throws(() => loadStudioPrepareOptions({ VEYRA_STUDIO_PREFERENCES: value }), { message: "Invalid studio preferences" });
  }
});

test("API module exposes preparation alongside AiService without changing manual routes", async t => {
  const keys = ["VEYRA_DATABASE_URL", "VEYRA_AI_PAIRS", "VEYRA_STUDIO_PREFERENCES", "VEYRA_STUDIO_CATALOG_PATH"];
  const ambient = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  for (const key of keys) delete process.env[key];
  process.env.VEYRA_AI_PAIRS = JSON.stringify([pair]);
  process.env.VEYRA_STUDIO_PREFERENCES = JSON.stringify({ voice: "Heart" });
  t.after(() => {
    for (const [key, value] of Object.entries(ambient)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  });
  const { createApp } = await import("../dist/app-wiring.js");
  const { StudioPrepareService } = await import("../dist/modules/topics/studio-prepare.js");
  const { AppModule } = await import("../dist/app.module.js");
  assert.ok(Reflect.getMetadata("providers", AppModule).some(provider => provider === StudioPrepareService || provider.provide === StudioPrepareService));
  const app = await createApp();
  t.after(() => app.close());
  await app.init();
  const prepared = await app.get(StudioPrepareService).prepareStudio({ topic: video });
  assert.deepEqual(prepared.provider, pair);
  assert.equal(prepared.preferences.voice, "Heart");
  const server = app.getHttpAdapter().getInstance();
  const created = await server.inject({ method: "POST", url: "/topics", payload: topic });
  assert.equal(created.statusCode, 201);
  assert.equal(created.json().data.title, topic.title);
});

test("US-008 a planned style change validates the requested title and format against the saved topic", async () => {
  const { service, scope, store } = await fixture();
  const saved = { id: scope.topic.id, title: topic.title, format: "Video", style: "Documentary" };
  scope.topic = saved;
  const run = runFixture(scope, saved);
  store.readRun = async () => structuredClone(run);
  const change = { text: "Change the style to Simple", targets: ["visuals"] };
  // Neither a different title nor a different format rides along with a valid style instruction.
  for (const topicInput of [{ title: "An unrelated topic", format: "Video" }, { title: topic.title, format: "Both" }]) {
    await assert.rejects(service.prepareStudio({ topicId: saved.id, topic: topicInput, runId: run.runId, change }), { status: 409 });
  }
  const prepared = await service.prepareStudio({ topicId: saved.id, topic: { title: saved.title, format: "Video" }, runId: run.runId, change });
  assert.deepEqual(prepared.topic, { title: saved.title, format: "Video", style: "Simple" }, "only the style comes from the instruction");
  assert.deepEqual(scope.topic, saved, "the topic record keeps its own style");
});

test("US-008 a later preparation keeps the run's effective style until an explicit style change replaces it", async () => {
  const { service, scope, store } = await fixture();
  const saved = { id: scope.topic.id, title: topic.title, format: "Video", style: "Documentary" };
  scope.topic = saved;
  const run = runFixture(scope, { ...saved, style: "Simple" });
  store.readRun = async () => structuredClone(run);
  // An ordinary resume of the recovered Simple run stays Simple.
  const resumed = await service.prepareStudio({ topicId: saved.id, topic: { title: saved.title, format: "Video", style: "Documentary" }, runId: run.runId });
  assert.equal(resumed.topic.style, "Simple");
  assert.equal(resumed.preferences.style, "Simple");
  // A shared-fact revision never silently switches the run back to Documentary.
  const revised = await service.prepareStudio({ topicId: saved.id, topic: { title: saved.title, format: "Video", style: "Documentary" },
    runId: run.runId, change: { text: "Change the shared claim to a different fact", targets: ["brief"] } });
  assert.equal(revised.topic.style, "Simple");
  assert.ok(revised.change.affected.some(item => item.stages.includes("storyboard")));
  assert.match(revised.prompts.find(prompt => prompt.stage === "storyboard").template, /Simple/);
  // The saved topic itself is untouched, so a brand new run still starts Documentary.
  const fresh = await service.prepareStudio({ topicId: saved.id, topic: { title: saved.title, format: "Video", style: "Documentary" } });
  assert.equal(fresh.topic.style, "Documentary");
});

test("preparation uses existing title bounds and discards Post style", async () => {
  const { service } = await fixture();
  const prepared = await service.prepareStudio({ topic: { title: "x".repeat(160), format: "Post", style: "unused" } });
  assert.equal(prepared.topic.title.length, 160);
  assert.equal(prepared.topic.style, undefined);
  await assert.rejects(service.prepareStudio({ topic: { title: "x".repeat(161), format: "Post" } }), { status: 400 });
});

test("preparation bounds preview storage and prunes expired previews", async () => {
  const { service, advance } = await fixture();
  for (let i = 0; i < 1000; i++) await service.prepareStudio({ topic });
  await assert.rejects(service.prepareStudio({ topic }), { status: 503 });
  advance(600_000);
  assert.ok((await service.prepareStudio({ topic })).token);
});

test("Post never queries worker readiness and rejects malformed input before storage", async t => {
  const workerHeartbeat = t.mock.fn(() => { throw new Error("Worker is not installed"); });
  const { service } = await fixture({ workerHeartbeat });
  assert.equal((await service.prepareStudio({ topic })).topic.format, "Post");
  assert.equal(workerHeartbeat.mock.callCount(), 0);
  for (const input of [null, [], {}, { topic, topicId: 42 }, { topic, preferences: null },
    { topic, preferences: { style: new String("Simple") } }]) {
    await assert.rejects(service.prepareStudio(input), { status: 400 });
  }
  await assert.rejects(fixture({ catalog: null }), { message: "Invalid studio catalog" });
});

test("one concurrent confirmation owns a preview; worker freshness and format defaults are explicit", async () => {
  const { service, scope, advance } = await fixture({ catalog: [entry("source")], workerHeartbeat: () => Date.parse("2026-01-01T00:00:00Z") });
  const prepared = await service.prepareStudio({ topicId: scope.topic.id, topic });
  const results = await Promise.allSettled([service.consumeConsent(start(prepared), { topicId: scope.topic.id }),
    service.consumeConsent(start(prepared), { topicId: scope.topic.id })]);
  assert.equal(results.filter(r => r.status === "fulfilled").length, 1);
  assert.equal(results.find(r => r.status === "rejected").reason.status, 409);
  const movie = await service.prepareStudio({ topic: video, preferences: { speed: 100 } });
  assert.equal(movie.blockers.length, 0);
  assert.equal(movie.preferences.speed, undefined);
  assert.equal(movie.prompts.some(p => p.stage === "post"), false);
  assert.equal(movie.prompts.some(p => p.stage === "storyboard"), true);
  advance(45_000);
  assert.equal((await service.prepareStudio({ topic: video })).blockers[0].code, "worker-offline");
});

/** A synthetic source whose words match the shared fixture topic title. */
const evidence = () => [entry("source")];

test("US-001 AC-1 prepareStudio for a new topic with no catalog match carries exactly one evidence blocker", async () => {
  const { service } = await fixture();
  const prepared = await service.prepareStudio({ topic });
  assert.deepEqual(prepared.excerpts, [], "no catalog entry and no topic, so nothing to write from");
  assert.equal(prepared.blockers.length, 1);
  assert.equal(prepared.blockers[0].code, "evidence");
});

test("US-001 AC-2 the evidence blocker asks the creator to add a source", async () => {
  const { service } = await fixture();
  const [blocker] = (await service.prepareStudio({ topic })).blockers;
  assert.equal(blocker.code, "evidence");
  assert.deepEqual(blocker.nextAction, { kind: "clarify", label: "Add a source" });
  assert.equal(blocker.message, "No evidence to write from. Add a source and record at least one claim from it.");
});

test("US-001 AC-3 a saved topic with a source and no claim asks the creator to record a claim", async () => {
  const { service, store, scope } = await fixture();
  store.research = async () => ({
    sources: [{ id: "source-1", kind: "citation", value: "Synthetic lab notebook" }], claims: [],
  });
  const prepared = await service.prepareStudio({ topicId: scope.topic.id, topic });
  assert.deepEqual(prepared.excerpts, []);
  assert.equal(prepared.blockers.length, 1);
  assert.equal(prepared.blockers[0].code, "evidence");
  assert.deepEqual(prepared.blockers[0].nextAction, { kind: "clarify", label: "Record a claim" });
  assert.equal(prepared.blockers[0].message, "No evidence to write from. Add a source and record at least one claim from it.");
});

test("US-001 AC-4 a saved topic with one open, unverified claim carries no evidence blocker", async () => {
  const { service, store, scope } = await fixture();
  const sources = [{ id: "source-1", kind: "citation", value: "Synthetic lab notebook" }];
  store.research = async () => ({ sources, claims: [] });
  const unsupported = await service.prepareStudio({ topicId: scope.topic.id, topic });
  assert.deepEqual(unsupported.blockers.map(item => item.code), ["evidence"], "the same topic without a claim is blocked");
  store.research = async () => ({ sources,
    claims: [{ id: "claim-1", sourceId: "source-1", text: "Image compression saves 40%", status: "open" }] });
  const prepared = await service.prepareStudio({ topicId: scope.topic.id, topic });
  assert.deepEqual(prepared.excerpts.map(item => item.id), ["claim-1"]);
  assert.deepEqual(prepared.blockers, [], "a claim counts whatever its status");
});

test("US-001 AC-5 a new topic whose title matches a catalog entry carries no evidence blocker", async () => {
  const unmatched = await fixture();
  assert.equal((await unmatched.service.prepareStudio({ topic })).blockers.some(item => item.code === "evidence"), true,
    "the same title without a catalog match is blocked");
  const { service } = await fixture({ catalog: evidence() });
  const prepared = await service.prepareStudio({ topic });
  assert.equal(prepared.excerpts.length, 1);
  assert.equal(prepared.blockers.some(item => item.code === "evidence"), false);
});

test("US-001 AC-6 an unconfigured Post topic without excerpts reports setup-required then evidence", async () => {
  const { service, ai } = await fixture();
  ai.options = () => ({ pairs: [], prompt: "Reply with OK" });
  const prepared = await service.prepareStudio({ topic });
  assert.deepEqual(prepared.blockers.map(item => item.code), ["setup-required", "evidence"]);
});

test("US-001 AC-7 consumeConsent rejects a fresh preparation that carries the evidence blocker", async () => {
  const { service } = await fixture();
  const prepared = await service.prepareStudio({ topic });
  assert.equal(prepared.blockers.some(item => item.code === "evidence"), true);
  await assert.rejects(service.consumeConsent(start(prepared)), { status: 409 });
  // The same preview starts a run as soon as evidence exists.
  const withEvidence = await fixture({ catalog: evidence() });
  await withEvidence.service.consumeConsent(start(await withEvidence.service.prepareStudio({ topic })));
});

test("US-001 AC-8 a preparation for an existing run without excerpts carries no evidence blocker", async () => {
  const { service, store, scope } = await fixture();
  const run = runFixture(scope, topic);
  store.readRun = async () => structuredClone(run);
  const fresh = await service.prepareStudio({ topicId: scope.topic.id, topic });
  assert.deepEqual(fresh.excerpts, []);
  assert.deepEqual(fresh.blockers.map(item => item.code), ["evidence"], "the same topic is blocked as a fresh preparation");
  const resumed = await service.prepareStudio({ topicId: scope.topic.id, topic, runId: run.runId });
  assert.deepEqual(resumed.excerpts, []);
  assert.equal(resumed.blockers.some(item => item.code === "evidence"), false);
});
