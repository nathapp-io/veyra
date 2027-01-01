// The approved example is told, and one that was turned down stays away. Synthetic text modelled on a real run.
import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { tellsExample } from "../dist/modules/topics/studio-terms.js";
import { writeStage } from "../dist/modules/ai/studio-writing.js";
import { promptTemplates, StudioPrepareService } from "../dist/modules/topics/studio-prepare.js";
import { StudioRunner } from "../dist/modules/topics/studio-runner.js";
import { studioWordCheck } from "../dist/modules/topics/studio-example.js";
import { openStorage } from "./storage-context.mjs";

const title = "What happens when your computer runs out of memory?", SUBJECT = "a shop computer with too many programs open";
const told = "Say your shop computer has too many programs open.", untold = "Check how many programs you have open.";
test("the example's own words have to stand together in one paragraph", () => {
  assert.equal(tellsExample(["Memory is fast.", told], SUBJECT, title), true); assert.equal(tellsExample([untold, "Swap is slow."], SUBJECT, title), false);
  assert.equal(tellsExample(["A shop opens.", "Programs run."], SUBJECT, title), false, "split over two paragraphs is no story");
  assert.equal(tellsExample(["Shops often run many programmes, and each program counts."], SUBJECT, title), true, "other forms of the words"); assert.equal(tellsExample(["Anything"], "a computer out of memory", title), true, "only words of the title"); assert.equal(tellsExample(["别的"], "一台商店电脑", "内存"), true, "cannot be judged");
});

const quote = "The more memory you have, the more programs can run.", tabs = "A browser sets an inactive tab aside. An inactive tab reloads when you click it.";
const catalog = [{ id: "memory", title: "Computer memory", citation: "https://example.com/m", text: quote }, { id: "tabs", title: "Memory and tabs", citation: "https://example.com/t", text: tabs }];
const fact = (text, citations = ["c1"]) => ({ kind: "factual", text, citations }), cite = (id, excerptId, q) => ({ id, excerptId, claimId: null, title: "T", citation: "C", quote: q });
const brief = (subject = SUBJECT) => ({ id: "b", output: "Brief", shape: 2, citations: [cite("c1", "memory", quote)], brief: { audience: "A", question: "Q", answer: "It slows down.", example: "Too many programs are open at once.", ...(subject ? { subject } : {}), evidence: [fact("It slows down.")] } });
function writing(blocks, { format = "Post", intermediate = {}, ...extra } = {}) {
  const topic = { title, format, ...(format === "Post" ? {} : { style: "Simple" }) }, sent = [];
  const input = { stage: "post", metadata: { id: "x", runId: "r", version: 2, inputDigest: "d", dependencies: [] }, claimExcerptIds: [], intermediate: { brief: brief(), ...intermediate }, ...extra,
    preparation: { topic, provider: { provider: "p", modelId: "m" }, prompts: promptTemplates(topic, {}, false), excerpts: catalog, preferences: {}, disclosure: { inputs: [] }, change: null } };
  const answer = { citations: [{ id: "c1", excerptId: "memory", quote }], conflicts: [], comparison: null, blocks: blocks.map((t) => fact(t)), short: [fact("It slows down.")] };
  return writeStage(input, async ({ prompt }) => { sent.push(JSON.parse(prompt.slice(prompt.lastIndexOf('\n\n{') + 2))); return { stopReason: "stop", text: JSON.stringify(answer) }; }).then((result) => ({ result, sent: sent[0] }));
}
test("copy without the approved example is refused only when that is asked for", async () => {
  const missed = await writing([untold], { requireExample: true }); assert.deepEqual([missed.result.state, missed.result.reason], ["blocked", "example-missing"]);
  assert.equal((await writing([untold])).result.state, "done"); assert.equal((await writing([untold, told], { requireExample: true })).result.state, "done");
  assert.equal((await writing([untold], { requireExample: true, intermediate: { brief: brief(null) } })).result.state, "done", "an unnamed example cannot be judged");
});
test("the writer learns what the example is about, and why its answer came back", async () => {
  const first = (await writing([told])).sent.intermediate; assert.equal(first.brief.brief.subject, SUBJECT); assert.equal("exampleMissed" in first, false);
  assert.equal((await writing([told], { intermediate: { exampleMissed: true } })).sent.intermediate.exampleMissed, true);
  assert.match(promptTemplates({ title, format: "Post" }, {}, false).at(-1).template, /names that subject\. When intermediate\.exampleMissed is true/);
});
test("facts that rest only on a turned down example's source are not sent, however they are worded", async () => {
  const evidence = { citations: [cite("e1", "memory", quote), cite("e2", "tabs", "A browser sets an inactive tab aside.")], assertions: [fact("More memory helps.", ["e1"]), fact("Software sets aside what you do not use.", ["e2"]), fact("Both matter.", ["e1", "e2"])] };
  const { sent } = await writing([told], { intermediate: { evidence, rejectedExamples: ["an inactive browser tab"] } });
  assert.deepEqual(sent.excerpts.map(({ id }) => id), ["memory"]); assert.deepEqual(sent.intermediate.evidence.assertions.map(({ text }) => text), ["More memory helps.", "Both matter."]);
});

async function run(t, { format = "Post", used = 0, answers }) {
  let time = Date.parse("2026-01-01T00:00:00Z"); const now = () => time, store = await openStorage(null, { defer: (fn) => t.after(fn) }, { now: () => new Date(time) });
  const prepare = new StudioPrepareService({ options: () => ({ pairs: [{ provider: "p", modelId: "m" }] }) }, store, { now, catalog }), id = randomUUID(); await store.insert({ id, title, format, ...(format === "Post" ? {} : { style: "Simple" }) });
  const topic = (await store.list())[0], preview = () => prepare.prepareStudio({ topicId: id, topic }), calls = [];
  const start = async () => { const p = await preview(), c = await prepare.consumeConsent({ token: p.token, requestId: randomUUID(), consent: true }, { topicId: id }); return store.startRun({ ...c.start, preparation: c.preparation }); };
  const first = await start();
  for (let i = 0; i < used; i++) { const s = await store.claimStep(id, first.runId, { stage: "evidence", scene: "prior-" + i, inputDigest: String(i), dependencies: [], inputs: {}, billable: true, generation: 1, consentDigest: first.consent.inputDigest }); await store.finishStep(id, first.runId, s.key, { leaseId: s.leaseId, generation: 1, inputDigest: String(i), outputDigest: "o", result: {} }); }
  const runner = new StudioRunner(store, { now, writeStage: async (input) => { calls.push([input.stage, input.requireExample, input.intermediate.exampleMissed]); const base = { ...input.metadata, citations: [], shape: 2 }, evidence = { assertions: [fact("F")], citations: [] };
    if (input.stage === "evidence") return { state: "done", evidence, candidate: null }; if (input.stage === "brief") return { state: "done", evidence, candidate: { ...base, output: "Brief", brief: brief().brief } };
    const answer = answers.shift(); if (answer === "missing") return { state: "blocked", reason: "example-missing", citations: [], nextAction: { kind: "revise", label: "Prepare" } };
    return { state: "done", evidence, candidate: { ...base, output: "Post", blocks: [fact(answer)], short: "S", shortBlocks: [fact("S")] } }; } });
  const act = async (action) => { const r = await store.readRun(id); const full = { kind: "example", requestId: randomUUID(), expectedVersion: r.version, candidateId: r.candidates.findLast((c) => c.output === "Brief").id, ...action }; return store.applyStudioAction({ topicId: id, runId: r.runId, action: full, payload: JSON.stringify(full) }); };
  const drive = async (n = 4) => { for (let i = 0; i < n; i++) await runner.tick(); };
  return { store, id, calls, drive, act, start, preview, read: () => store.readRun(id), runner };
}
test("a first answer without the example is asked again once, and the second one counts", async (t) => {
  const h = await run(t, { answers: ["missing", untold] }); await h.drive(); await h.act({ decision: "use" }); await h.drive();
  assert.deepEqual(h.calls.slice(2), [["post", true, undefined], ["post", false, true]]); const done = await h.read(); assert.equal(done.status, "review"); assert.equal(done.steps.reduce((n, s) => n + s.attempts, 0), 4);
  assert.equal((await h.runner.current(h.id)).words.untold, SUBJECT);
});
test("nothing is refused when the consent leaves no room for another answer", async (t) => {
  for (const [used, format, expected] of [[4, "Post", true], [5, "Post", false], [3, "Both", true], [4, "Both", false]]) { const h = await run(t, { format, used, answers: [told] }); await h.drive(); await h.act({ decision: "use" }); await h.drive(1); assert.equal(h.calls.at(-1)[1], expected, used + format); }
});
test("a new run on a topic leaves out what was turned down before, and says so first", async (t) => {
  const h = await run(t, { answers: [told] }); assert.equal("turnedDown" in (await h.preview()), false); await h.drive(); await h.act({ decision: "another" }); await h.drive(); const before = await h.read(); assert.deepEqual(before.rejectedExamples, [SUBJECT]);
  await h.store.stopRun(h.id, before.runId, before.version); assert.deepEqual((await h.preview()).turnedDown, [SUBJECT]); const next = await h.start(); assert.notEqual(next.runId, before.runId); assert.deepEqual(next.rejectedExamples, [SUBJECT]);
  await h.drive(); await h.act({ decision: "wish", wish: SUBJECT }); assert.deepEqual((await h.read()).rejectedExamples, [], "asking for it by name brings it back");
});
test("the hint names the example only when the finished post leaves it out", () => {
  const post = (text) => ({ output: "Post", shape: 2, version: 2, blocks: [fact(text)], short: "", shortBlocks: [], citations: [] }), b = { ...brief(), version: 1, dependencies: [] }, r = { runId: randomUUID(), topic: { title }, steps: [], candidates: [b], preparation: { excerpts: [] } };
  assert.equal(studioWordCheck({ ...post(untold), id: "1" }, null, r).untold, SUBJECT); assert.equal("untold" in studioWordCheck({ ...post(told), id: "2" }, null, r), false);
});
