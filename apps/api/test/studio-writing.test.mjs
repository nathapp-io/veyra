import assert from "node:assert/strict";
import test from "node:test";
import { studioWritingShape } from "../dist/modules/ai/studio-writing.js";

const pair = { provider: "synthetic", modelId: "fixture-v1" };
const names = ["Aster", "Birch", "Cedar"];
const quote = "Aster, Birch and Cedar are synthetic storage methods. On the same box, Aster stores 10 units, Birch stores 20 units, and Cedar stores 30 units.";
const fact = text => ({ kind: "factual", text, citations: ["c1"] });
const comparison = () => ({
  items: [...names],
  definitions: names.map(item => ({ item, block: fact(`${item} is a synthetic storage method.`) })),
  example: "the same box",
  outcomes: names.map((item, i) => ({ item, example: "the same box", block: fact(`${item} stores ${(i + 1) * 10} units.`) })),
});
const envelope = () => ({ citations: [{ id: "c1", excerptId: "source-1", quote }], conflicts: [], comparison: comparison() });
const short = "Compare the box. Aster stores 10 units. Birch stores 20 units. Cedar stores 30 units. Choose for your box.";
const board = () => ({ style: "Simple", scenes: short.split(/(?<=\.) /).map(line => ({ seconds: 4, line, caption: line, note: "Original diagram" })) });
const brief = () => ({ audience: "Synthetic learners", question: "Which method fits?", answer: fact("Cedar stores 30 units."), example: fact("On the same box, Aster stores 10 units."), evidence: [fact("Aster, Birch and Cedar are synthetic storage methods."), fact("Cedar stores 30 units.")] });
const output = stage => ({ ...envelope(), ...(stage === "evidence" ? { assertions: [fact(quote)] } : stage === "brief" ? { brief: brief() } : stage === "post" ? { blocks: [fact(quote), ...comparison().definitions.map(d => d.block), ...comparison().outcomes.map(o => o.block)], short: [fact(short)] } : { storyboard: board(), sceneCitations: Array.from({ length: 5 }, () => ["c1"]), short: [fact(short)] }) });

async function fixture(stage = "brief", format = "Post") {
  const { StudioPrepareService } = await import("../dist/modules/topics/studio-prepare.js");
  const writing = await import("../dist/modules/ai/studio-writing.js");
  const service = new StudioPrepareService({ options: () => ({ pairs: [pair], prompt: "Reply with OK" }) }, {}, {
    catalog: [{ id: "source-1", title: "Synthetic methods", citation: "Fixture 1", text: quote }], workerHeartbeat: () => Date.now(),
  });
  const preparation = await service.prepareStudio({ topic: { title: "Compare Aster, Birch and Cedar", format, ...(format === "Post" ? {} : { style: "Simple" }) } });
  const input = { stage, preparation, metadata: { id: "candidate-1", runId: "run-1", version: 1, inputDigest: "digest-1", dependencies: ["evidence-step"] }, intermediate: {} };
  return { ...writing, input, value: output(stage) };
}
const complete = value => async () => ({ text: JSON.stringify(value), stopReason: "stop" });
async function blocked(f, reason) {
  const result = await f.writeStage(f.input, complete(f.value));
  assert.equal(result.state, "blocked");
  assert.equal(result.reason, reason);
  assert.ok(result.nextAction.label.length > 0);
  assert.equal(result.candidate, undefined);
  return result;
}

test("AC-1 writeStage sends only consented text inputs to the completion spy", async () => {
  const f = await fixture();
  f.input.secret = "NEVER-SEND";
  f.input.preparation.secret = "NEVER-SEND";
  f.input.intermediate = { evidence: { assertions: [fact(quote)], citations: [{ id: "c1", excerptId: "source-1", claimId: null, title: "Synthetic methods", citation: "Fixture 1", quote }] }, secret: "NEVER-SEND" };
  const calls = [];
  const result = await f.writeStage(f.input, async request => { calls.push(request); return complete(f.value)(); });
  assert.equal(result.state, "done");
  assert.deepEqual(calls, [{ ...pair, prompt: f.input.preparation.prompts.find(p => p.stage === "brief").template + "\n\n" + JSON.stringify({ topic: f.input.preparation.topic, preferences: f.input.preparation.preferences, excerpts: f.input.preparation.excerpts, intermediate: { evidence: f.input.intermediate.evidence }, change: null }) }]);
  assert.doesNotMatch(calls[0].prompt, /NEVER-SEND|candidate-1|run-1|digest-1|evidence-step/);
  assert.match(f.input.preparation.prompts.find(p => p.stage === "brief").template, /JSON schema|JSON shape/);
});

test("AC-1 writeStage blocks a change preparation without disclosed change instructions", async () => {
  const f = await fixture();
  f.input.preparation.change = {
    change: { text: "Explain the synthetic example more clearly.", targets: ["brief"] },
    affected: [{ output: "Brief", stages: ["brief"], reason: "Clarify the example" }],
  };
  assert.equal(f.input.preparation.disclosure.inputs.includes("change-instructions"), false);
  const calls = [];
  const result = await f.writeStage(f.input, async request => { calls.push(request); return complete(f.value)(); });
  assert.equal(result.state, "blocked");
  assert.equal(result.reason, "invalid-input");
  assert.deepEqual(calls, []);
});

test("AC-1 writeStage sends exact change text only when change instructions are disclosed", async () => {
  const f = await fixture();
  const change = { text: "Clarify the box example.\nKeep Cedar's complete ending.", targets: ["brief"] };
  f.input.preparation.change = {
    change: { ...change, secret: "NEVER-SEND" },
    affected: [{ output: "Brief", stages: ["brief"], reason: "LOCAL-ONLY-REASON" }],
  };
  f.input.preparation.disclosure.inputs.push("change-instructions");
  assert.equal(f.input.preparation.disclosure.inputs.includes("change-instructions"), true);
  const calls = [];
  const result = await f.writeStage(f.input, async request => { calls.push(request); return complete(f.value)(); });
  assert.equal(result.state, "done");
  assert.deepEqual(calls, [{ ...pair, prompt: f.input.preparation.prompts.find(p => p.stage === "brief").template + "\n\n" + JSON.stringify({ topic: f.input.preparation.topic, preferences: f.input.preparation.preferences, excerpts: f.input.preparation.excerpts, intermediate: {}, change }) }]);
  assert.doesNotMatch(calls[0].prompt, /NEVER-SEND|LOCAL-ONLY-REASON/);
});

test("AC-2 writeStage refuses an unknown citation ID", async () => {
  const f = await fixture(); f.value.brief.evidence[0].citations = ["invented"];
  await blocked(f, "unknown-citation");
  const g = await fixture(); g.value.citations[0].excerptId = "invented-source";
  await blocked(g, "unknown-citation");
});
test("AC-3 writeStage rejects a quote absent from the selected excerpt", async () => {
  const f = await fixture(); f.value.citations[0].quote = "Invented quote";
  await blocked(f, "quote-not-found");
});
test("AC-4 conflicting evidence yields a source decision with exact source links", async () => {
  const f = await fixture("evidence");
  f.input.preparation.excerpts.push({ id: "source-2", title: "Contradiction", citation: "Fixture 2", text: "Aster stores 99 units." });
  f.value.citations.push({ id: "c2", excerptId: "source-2", quote: "Aster stores 99 units." });
  f.value.conflicts = [{ citations: ["c1", "c2"], reason: "Incompatible Aster outcomes" }];
  const result = await blocked(f, "source-decision");
  assert.equal(result.nextAction.kind, "clarify");
  assert.match(result.nextAction.label, /Choose sources/);
  assert.deepEqual(result.citations.map(c => c.quote), [quote, "Aster stores 99 units."]);
});
test("a source decision shows only the quotes that clash", async () => {
  const f = await fixture("evidence");
  f.input.preparation.excerpts.push({ id: "source-2", title: "Contradiction", citation: "Fixture 2", text: "Aster stores 99 units. Birch is older." });
  f.value.citations.push({ id: "c2", excerptId: "source-2", quote: "Aster stores 99 units." }, { id: "c3", excerptId: "source-2", quote: "Birch is older." });
  f.value.conflicts = [{ citations: ["c2", "c1"], reason: "Incompatible Aster outcomes" }];
  const result = await blocked(f, "source-decision");
  assert.deepEqual(result.citations.map(c => c.id), ["c1", "c2"]);
});
test("every stage is told that a rule and its exception do not conflict", () => {
  for (const stage of ["evidence", "brief", "post", "storyboard"]) {
    const shape = studioWritingShape(stage, { format: "Both", title: "Synthetic topic" });
    assert.match(shape, /cannot both be true/);
    assert.match(shape, /general rule and its exception/);
  }
});
test("AC-5 writeStage without a cited premise blocks a factual paragraph", async () => {
  for (const block of [{ kind: "factual", text: "An unsupported fact", citations: [] }, { kind: "plain", text: "A fact disguised as plain copy" }]) {
    const f = await fixture("post"); f.value.blocks = [block]; await blocked(f, "ungrounded");
  }
});
test("AC-6 writeStage tool requests never invoke an external action", async t => {
  const f = await fixture();
  const fetch = t.mock.method(globalThis, "fetch", () => { throw new Error("Must not fetch"); });
  let actions = 0;
  const result = await f.writeStage(f.input, async () => ({ text: JSON.stringify(f.value), stopReason: "toolUse", toolCalls: [{ name: "fetch", arguments: { url: "https://example.invalid" } }], execute: () => actions++ }));
  assert.equal(result.reason, "tool-request");
  assert.equal(actions, 0); assert.equal(fetch.mock.callCount(), 0);
  f.value.toolCalls = [{ name: "shell" }]; await blocked(f, "tool-request");
});
test("AC-7 writeStage refuses a 16001-character completion before JSON validation", async () => {
  const f = await fixture();
  assert.equal((await f.writeStage(f.input, async () => ({ text: "x".repeat(16001), stopReason: "stop" }))).reason, "response-limit");
  assert.equal((await f.writeStage(f.input, async () => ({ text: "x".repeat(16000), stopReason: "stop" }))).reason, "malformed-output");
});
test("AC-8 writeStage rejects a comparison missing the third definition", async () => {
  const f = await fixture(); f.value.comparison.definitions.pop(); await blocked(f, "comparison-definitions");
  const g = await fixture(); g.value.comparison.items.pop(); g.value.comparison.definitions.pop(); g.value.comparison.outcomes.pop(); await blocked(g, "comparison-definitions");
});
test("AC-9 writeStage rejects a comparison without a shared contrasting example", async () => {
  const f = await fixture(); f.value.comparison.outcomes[2].example = "another box"; await blocked(f, "comparison-example");
  const g = await fixture(); g.value.comparison.outcomes.forEach(o => { o.block.text = "The same outcome"; }); await blocked(g, "comparison-example");
});
test("AC-10 writeStage returns a brief with evidence links and immutable candidate identity", async () => {
  const f = await fixture(); const result = await f.writeStage(f.input, complete(f.value));
  assert.equal(result.state, "done"); assert.equal(result.candidate.output, "Brief");
  assert.deepEqual(result.candidate.brief.audience, f.value.brief.audience);
  assert.deepEqual(result.candidate.brief.evidence.slice(0, 2), f.value.brief.evidence);
  // The answer and example carry their own citations and join the evidence once.
  assert.equal(result.candidate.brief.answer, "Cedar stores 30 units.");
  assert.equal(result.candidate.brief.example, "On the same box, Aster stores 10 units.");
  assert.deepEqual(result.candidate.brief.evidence.slice(2), [f.value.brief.example,
    ...comparison().definitions.map(d => d.block), ...comparison().outcomes.map(o => o.block)]);
  assert.deepEqual(result.candidate.citations, [{ id: "c1", excerptId: "source-1", claimId: null, title: "Synthetic methods", citation: "Fixture 1", quote }]);
  for (const [key, value] of Object.entries(f.input.metadata)) assert.deepEqual(result.candidate[key], value);
  f.value.brief.evidence[0].text = "mutated"; f.input.metadata.dependencies.push("mutated");
  assert.notEqual(result.candidate.brief.evidence[0].text, "mutated"); assert.deepEqual(result.candidate.dependencies, ["evidence-step"]);
});
test("AC-11 writeStage returns standalone and one short copy for Post", async () => {
  const f = await fixture("post"); const result = await f.writeStage(f.input, complete(f.value));
  assert.equal(result.state, "done"); assert.equal(result.candidate.output, "Post");
  assert.deepEqual(result.candidate.blocks, f.value.blocks); assert.equal(result.candidate.short, short);
  // The typed references of the short copy travel with the candidate.
  assert.deepEqual(result.candidate.shortBlocks, f.value.short);
});
test("AC-12 writeStage rejects a six-scene storyboard", async () => {
  const f = await fixture("storyboard", "Video"); f.value.storyboard.scenes.push(f.value.storyboard.scenes[0]);
  await blocked(f, "storyboard-invalid");
});
test("AC-13 writeStage rejects a serialized storyboard above 4000 code points including prefix", async () => {
  const f = await fixture("storyboard", "Video"); f.value.storyboard.scenes[0].note = "😀".repeat(4000);
  await blocked(f, "storyboard-limit");
});

test("Video returns five scenes and Both reuses Post short copy without regeneration or truncating ending", async () => {
  const f = await fixture("storyboard", "Video");
  const result = await f.writeStage(f.input, complete(f.value));
  assert.equal(result.state, "done"); assert.equal(result.candidate.short, short);
  assert.equal(result.candidate.storyboard.scenes.length, 5);
  // Every spoken scene keeps the typed evidence behind its line.
  assert.deepEqual(result.candidate.sceneCitations, f.value.sceneCitations);
  assert.deepEqual(result.candidate.shortBlocks, f.value.short);
  const both = await fixture("storyboard", "Both"); delete both.value.short;
  both.input.intermediate.post = { ...result.candidate, output: "Post", blocks: [fact(quote)], short, shortBlocks: [fact(short)] };
  const shared = await both.writeStage(both.input, complete(both.value));
  assert.equal(shared.state, "done"); assert.equal(shared.candidate.short, short);
  assert.deepEqual(shared.candidate.shortBlocks, [fact(short)], "Both shares the Post short copy and its references");
  both.value.storyboard.scenes[4].line = "Truncated";
  await blocked(both, "storyboard-ending");
});

const drawing = (extra = {}) => ({ layout: "grid", title: "Three methods", subtitle: "", items: [{ name: "Aster", text: "stores 10 units" }, { name: "Cedar", text: "stores 30 units" }], highlight: 2, ...extra });
async function drawn(sceneGraphics) {
  const f = await fixture("storyboard", "Video");
  if (sceneGraphics !== undefined) f.value.sceneGraphics = sceneGraphics;
  const result = await f.writeStage(f.input, complete(f.value));
  assert.equal(result.state, "done", "a drawing never blocks the script");
  return result.candidate.sceneGraphics;
}
const five = first => [first, ...Array.from({ length: 4 }, () => drawing())];

test("the storyboard keeps five usable scene drawings", async () => {
  const cards = [drawing(), drawing({ layout: "card", items: [], highlight: null }), drawing({ layout: "grid" }), drawing({ layout: "inside", highlight: null }),
    drawing({ layout: "ask-photo", items: ["You show", "You ask", "Answer"].map(name => ({ name, text: "the same box" })), highlight: 3 })];
  assert.deepEqual(await drawn(cards), cards);
  const f = await fixture("storyboard", "Video");
  const template = f.input.preparation.prompts.find(p => p.stage === "storyboard").template;
  assert.match(template, /"sceneGraphics":\[/);
  assert.match(studioWritingShape("post", { format: "Post", title: "Synthetic" }), /Explain each point once, in one block/);
  // Arrows and nesting state a relationship, so the model must not pick them for variety.
  assert.match(template, /never use it for a comparison/); assert.match(template, /only when the scene says the parts belong/);
  assert.doesNotMatch(template, /different layouts/);
  for (const stage of ["evidence", "brief", "post"]) assert.doesNotMatch(studioWritingShape(stage, { format: "Both", title: "Synthetic" }), /sceneGraphics/);
});

test("an unusable scene drawing falls back alone and never rejects the script", async () => {
  const none = [null, null, null, null, null];
  for (const value of [undefined, null, "x", [], five(drawing()).slice(1)]) assert.deepEqual(await drawn(value), none);
  const bad = {
    layout: { layout: "photo" }, prototype: { layout: "constructor" }, count: { items: [drawing().items[0]] }, items: { items: "x" },
    title: { title: " " }, "long title": { title: "x".repeat(41) }, "long text": { items: [{ name: "Aster", text: "x".repeat(61) }, drawing().items[1]] },
    newline: { title: "Three\nmethods" }, surrogate: { title: "\ud800" }, extra: { path: "/etc/passwd" }, "blank answer": { layout: "ask", items: ["a", "b", "c"].map(name => ({ name, text: "" })) },
    "unknown number": { subtitle: "Cedar stores 300 units" },
  };
  for (const [name, change] of Object.entries(bad)) assert.deepEqual(await drawn(five(drawing(change))), five(null), name);
  assert.equal((await drawn(five(drawing({ highlight: 9 }))))[0].highlight, null, "a wrong highlight only loses its emphasis");
});

test("a drawing shows only numbers its own scene, title or cited quotes state", async () => {
  const shown = async subtitle => (await drawn(five(drawing({ subtitle }))))[0] !== null;
  for (const text of ["10 units", "10.0 units", "Ten units"]) assert.equal(await shown(text), true, text);
  for (const text of ["10% of units", "10 percent", "10M units", "10 million", ".10 units", "1 unit", "３００ units", "٣٠ units", "½ unit", "10²"]) assert.equal(await shown(text), false, text);
  // Two quotes, each cited by one scene: a number never travels between scenes.
  const f = await fixture("storyboard", "Video");
  f.value.citations = [{ id: "c1", excerptId: "source-1", quote }, { id: "c2", excerptId: "source-1", quote: "Aster, Birch and Cedar are synthetic storage methods." }];
  f.value.sceneCitations = [["c2"], ["c1"], ["c1"], ["c1"], ["c1"]];
  f.value.sceneGraphics = five(drawing());
  const result = await f.writeStage(f.input, complete(f.value));
  assert.deepEqual(result.candidate.sceneGraphics.map(item => item !== null), [false, true, true, true, true]);
});

test("Both keeps the shared short copy's references owned by the Post completion", async () => {
  const f = await fixture("storyboard", "Both");
  const postCitation = { id: "p1", excerptId: "source-1", claimId: null, title: "Synthetic methods", citation: "Fixture 1", quote };
  const shared = [{ kind: "factual", text: short, citations: ["p1"] }];
  // Disjoint citation ids: the Video completion never reuses the Post's local id.
  delete f.value.short;
  f.value.citations = [{ id: "v1", excerptId: "source-1", quote }];
  f.value.comparison = JSON.parse(JSON.stringify(comparison()).replaceAll('"c1"', '"v1"'));
  f.value.sceneCitations = Array.from({ length: 5 }, () => ["v1"]);
  f.input.intermediate.post = { ...f.input.metadata, shape: 2, output: "Post", citations: [postCitation],
    blocks: [fact(quote)], short, shortBlocks: shared };
  const result = await f.writeStage(f.input, complete(f.value));
  assert.equal(result.state, "done");
  assert.equal(result.candidate.shortCitationOwner, "Post", "the shared short copy stays owned by the Post completion");
  assert.deepEqual(result.candidate.shortBlocks, shared, "its typed references travel unchanged");
  assert.deepEqual(result.candidate.citations.map(item => item.id), ["v1"], "no Post-local id enters the Video completion");
  assert.deepEqual(result.candidate.sceneCitations, [["v1"], ["v1"], ["v1"], ["v1"], ["v1"]]);
  assert.equal(result.candidate.shape, 2);
});

test("a five-part shared short copy reaches the storyboard as its scene lines", async () => {
  const f = await fixture("storyboard", "Both");
  delete f.value.short;
  const lines = f.value.storyboard.scenes.map(scene => scene.line);
  const post = shortBlocks => ({ ...f.input.metadata, shape: 2, output: "Post", citations: [], blocks: [fact(quote)], short: lines.join(" "), shortBlocks });
  let prompt;
  const spy = async request => { prompt = request.prompt; return complete(f.value)(request); };
  f.input.intermediate.post = post(lines.map(fact));
  assert.equal((await f.writeStage(f.input, spy)).state, "done");
  assert.ok(prompt.includes(`"sceneLines":${JSON.stringify(lines)}`));
  f.input.intermediate.post = post([fact(lines.join(" "))]);
  await f.writeStage(f.input, spy);
  assert.ok(!prompt.includes('"sceneLines":'));
});

test("US-004 AC-11 a standalone Post above the 4000 code point serialization blocks before review", async () => {
  const { StudioPrepareService } = await import("../dist/modules/topics/studio-prepare.js");
  const writing = await import("../dist/modules/ai/studio-writing.js");
  const service = new StudioPrepareService({ options: () => ({ pairs: [pair] }) }, {}, {
    catalog: [{ id: "source-1", title: "Synthetic methods", citation: "Fixture 1", text: quote }], workerHeartbeat: () => Date.now(),
  });
  const preparation = await service.prepareStudio({ topic: { title: "Synthetic storage methods", format: "Post" } });
  assert.match(preparation.prompts.find(prompt => prompt.stage === "post").template, /4000 code points/);
  const input = { stage: "post", preparation, metadata: { id: "candidate-1", runId: "run-1", version: 1, inputDigest: "digest-1", dependencies: ["evidence-step"] }, intermediate: {} };
  const value = { citations: [{ id: "c1", excerptId: "source-1", quote }], conflicts: [], comparison: null, blocks: [], short: [fact(short)] };
  const length = blocks => Array.from(blocks.map(block => block.text).join("\n\n")).length;
  // Exactly 4000 code points including the one blank line between blocks.
  value.blocks = [fact("a".repeat(2000)), fact("b".repeat(4000 - 2000 - 2))];
  assert.equal(length(value.blocks), 4000);
  const ok = await writing.writeStage(input, complete(value));
  assert.equal(ok.state, "done"); assert.equal(ok.candidate.shortBlocks[0].text, short);
  value.blocks = [fact("a".repeat(2000)), fact("b".repeat(4000 - 2000 - 1))];
  assert.equal(length(value.blocks), 4001);
  const tooLong = await writing.writeStage(input, complete(value));
  assert.equal(tooLong.state, "blocked"); assert.equal(tooLong.reason, "post-limit");
  // The bound counts code points, so astral emoji do not double.
  value.blocks = [fact("😀".repeat(1998)), fact("😀".repeat(1998))];
  assert.equal(length(value.blocks), 3998);
  assert.equal((await writing.writeStage(input, complete(value))).state, "done");
  value.blocks = [fact("😀".repeat(2000)), fact("😀".repeat(2000))];
  assert.equal(length(value.blocks), 4002);
  assert.equal((await writing.writeStage(input, complete(value))).reason, "post-limit");
});

test("malformed output, duplicate IDs, ungrounded brief answer and hidden fields fail closed", async () => {
  const f = await fixture();
  for (const text of ["not JSON", "null", "[]", JSON.stringify({ ...f.value, extra: "hidden" }), JSON.stringify({ ...f.value, citations: [...f.value.citations, f.value.citations[0]] })]) {
    assert.equal((await f.writeStage(f.input, async () => ({ text, stopReason: "stop" }))).state, "blocked");
  }
  f.value.brief.answer = "An unsupported answer"; await blocked(f, "ungrounded");
  const uncited = await fixture(); uncited.value.brief.example.citations = []; await blocked(uncited, "ungrounded");
});

test("grounding preserves local claim links and snapshots inputs before awaiting the provider", async () => {
  const f = await fixture();
  f.input.claimExcerptIds = ["source-1"];
  const result = await f.writeStage(f.input, async request => {
    assert.doesNotMatch(request.prompt, /claimExcerptIds/);
    f.input.preparation.excerpts[0].text = "Changed during dispatch";
    f.input.metadata.dependencies.push("late-step");
    return complete(f.value)();
  });
  assert.equal(result.state, "done");
  assert.equal(result.candidate.citations[0].claimId, "source-1");
  assert.equal(result.candidate.citations[0].quote, quote);
  assert.deepEqual(result.candidate.dependencies, ["evidence-step"]);
});

test("writer rejects unavailable stages before dispatch and never retries a failed completion", async () => {
  const f = await fixture("storyboard", "Post");
  let calls = 0;
  const unavailable = await f.writeStage(f.input, async () => { calls++; });
  assert.equal(unavailable.reason, "invalid-input"); assert.equal(calls, 0);
  const g = await fixture();
  const failed = await g.writeStage(g.input, async () => { calls++; throw new Error("SECRET provider diagnostics"); });
  assert.equal(failed.reason, "completion-unavailable"); assert.equal(calls, 1);
  assert.doesNotMatch(JSON.stringify(failed), /SECRET/);
  for (const response of [null, {}, { text: "{}", stopReason: "length" }, { text: "\ud800", stopReason: "stop" }, { text: JSON.stringify(g.value), stopReason: "tool_use" }, { text: JSON.stringify(g.value), stopReason: "stop", toolCalls: [{ name: "fetch" }] }]) {
    assert.equal((await g.writeStage(g.input, async () => response)).state, "blocked");
  }
});

test("storyboard enforces selected style, cited scenes, exact size boundary and unchanged Both short copy", async () => {
  const f = await fixture("storyboard", "Video");
  const base = structuredClone(f.value);
  const prefix = "VeyraStoryboard/1\n";
  const size = value => Array.from(prefix + JSON.stringify(value)).length;
  const remaining = 4000 - size(f.value.storyboard);
  f.value.storyboard.scenes[0].note += "x".repeat(remaining);
  assert.equal(size(f.value.storyboard), 4000);
  assert.equal((await f.writeStage(f.input, complete(f.value))).state, "done");
  f.value.storyboard.scenes[0].note += "x"; await blocked(f, "storyboard-limit");
  f.value = structuredClone(base); f.value.storyboard.style = "Color"; await blocked(f, "storyboard-invalid");
  f.value = structuredClone(base); f.value.sceneCitations[4] = []; await blocked(f, "ungrounded");
  f.value = structuredClone(base); f.value.storyboard.scenes[0].seconds = 0; await blocked(f, "storyboard-invalid");
  const both = await fixture("storyboard", "Both");
  both.input.intermediate.post = { output: "Post", blocks: [fact(quote)], short, citations: [] };
  await blocked(both, "malformed-output"); // Both must not generate another short.
});

test("Nax adapter deadlines fence late SDK setup and clear timers", async () => {
  const { createStudioCompletion } = await import("../dist/modules/ai/studio-writing.js");
  let deadline, resolveSdk, cleared = 0, providers = 0;
  const ai = {
    options: () => ({ pairs: [pair] }),
    scheduleDeadline: (ms, callback) => { assert.equal(ms, 30000); deadline = callback; return () => cleared++; },
    loadSdk: () => new Promise(resolve => { resolveSdk = resolve; }),
  };
  const pending = createStudioCompletion(ai)({ ...pair, prompt: "Consented" });
  deadline();
  await assert.rejects(pending, e => e.message === "Studio completion unavailable");
  resolveSdk({ piProviders: () => { providers++; } });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(providers, 0); assert.equal(cleared, 1);
});

test("a non-comparison topic with and in its title does not require comparison metadata", async () => {
  const f = await fixture();
  f.input.preparation.topic.title = "Facts and figures";
  f.value.comparison = null;
  assert.equal((await f.writeStage(f.input, complete(f.value))).state, "done");
});

test("comparison item lists accept an Oxford comma without losing the third item", async () => {
  const f = await fixture();
  f.input.preparation.topic.title = "Compare Aster, Birch, and Cedar";
  assert.equal((await f.writeStage(f.input, complete(f.value))).state, "done");
});

test("Nax adapter uses the first configured pair, disables retries, and refuses tools and diagnostics", async () => {
  const { createStudioCompletion } = await import("../dist/modules/ai/studio-writing.js");
  const calls = [];
  let response = { text: "{}", stopReason: "stop" };
  const ai = {
    options: () => ({ pairs: [pair, { provider: "other", modelId: "no-fallback" }] }),
    scheduleDeadline: () => () => {},
    loadSdk: async () => ({ piProviders: async p => { calls.push(["providers", p]); return p; }, piProtocols: () => [], createClient: options => { calls.push(["client", options]); return { model: async (...args) => { calls.push(["model", args]); return "model"; }, complete: async (...args) => { calls.push(["complete", args]); return response; } }; } }),
  };
  const send = createStudioCompletion(ai);
  assert.deepEqual(await send({ ...pair, prompt: "Consented prompt" }), response);
  assert.deepEqual(calls[0], ["providers", [pair.provider]]); assert.equal(calls[1][1].transportRetries, 0);
  assert.deepEqual(calls[2], ["model", [pair.provider, pair.modelId]]);
  assert.deepEqual(calls[3], ["complete", ["model", { messages: [{ role: "user", content: "Consented prompt" }] }]]);
  await assert.rejects(send({ provider: "other", modelId: "no-fallback", prompt: "no" }), /Studio completion unavailable/);
  response = { text: "{}", stopReason: "toolUse", toolCalls: [{ name: "fetch" }] };
  assert.equal((await send({ ...pair, prompt: "prompt" })).stopReason, "toolUse");
  ai.loadSdk = async () => { throw new Error("SECRET diagnostics"); };
  await assert.rejects(send({ ...pair, prompt: "prompt" }), e => e.message === "Studio completion unavailable");
});

test("prompts name each comparison item exactly and define what a source conflict is", async () => {
  const { StudioPrepareService } = await import("../dist/modules/topics/studio-prepare.js");
  const service = new StudioPrepareService({ options: () => ({ pairs: [pair] }) }, {}, { workerHeartbeat: () => Date.now() });
  const prepare = async title => (await service.prepareStudio({ topic: { title, format: "Both", style: "Simple" } })).prompts;
  for (const { template, stage } of await prepare("ASTER vs aster vs Birch")) {
    assert.ok(template.includes(stage === "brief" ? 'comparison.items must be exactly ["ASTER","aster","Birch"]' : 'compares exactly ["ASTER","aster","Birch"]'));
    assert.match(template, /capitalization/);
    assert.match(template, /similar names is not a conflict/);
  }
  for (const { template } of await prepare("Synthetic storage")) assert.doesNotMatch(template, /comparison\.items must be/);
  const post = (await prepare("ASTER vs Birch")).find(p => p.stage === "post" || /standalone copy/.test(p.template));
  assert.doesNotMatch(post.template, /word for word inside blocks/);
  assert.match(post.template, /general reader/);
  assert.match(post.template, /never inside text/);
});

test("a rejected answer names the exact rule without repeating model text", async () => {
  const cases = [
    ["brief", v => { v.brief.example.citations = []; }, "ungrounded", "brief example"],
    ["brief", v => { v.brief.extra = "MODEL TEXT"; }, "malformed-output", "brief"],
    ["brief", v => { v.comparison.items[2] = "MODEL TEXT"; }, "comparison-definitions", "comparison items"],
    ["post", v => { v.blocks = [fact("MODEL TEXT")]; }, "comparison-definitions", "post"],
  ];
  for (const [stage, change, reason, detail] of cases) {
    const f = await fixture(stage); change(f.value);
    const result = await blocked(f, reason);
    assert.ok(result.detail.includes(detail), `${result.detail} should mention ${detail}`);
    assert.doesNotMatch(result.detail, /MODEL TEXT/);
  }
});

test("Nax adapter turns thinking off only for a model that supports it", async () => {
  const { createStudioCompletion } = await import("../dist/modules/ai/studio-writing.js");
  for (const [thinkingLevels, expected] of [[["off", "high"], "off"], [["low", "high"], undefined], [undefined, undefined]]) {
    let sent;
    const ai = {
      options: () => ({ pairs: [pair] }), scheduleDeadline: () => () => {},
      loadSdk: async () => ({ piProviders: async p => p, piProtocols: () => [], createClient: () => ({
        model: async () => ({ thinkingLevels }), complete: async (_, request) => { sent = request; return { text: "{}", stopReason: "stop" }; } }) }),
    };
    await createStudioCompletion(ai)({ ...pair, prompt: "Consented" });
    assert.equal(sent.thinking, expected);
    assert.equal(Object.hasOwn(sent, "thinking"), expected !== undefined);
  }
});

test("a brief answer that repeats evidence text keeps its own citations", async () => {
  const f = await fixture();
  f.value.citations.push({ id: "c2", excerptId: "source-1", quote: "Cedar stores 30 units" });
  f.value.brief.answer = { ...fact("Cedar stores 30 units."), citations: ["c2", "c1"] };
  const result = await f.writeStage(f.input, complete(f.value));
  assert.equal(result.state, "done");
  const listed = result.candidate.brief.evidence.slice(0, 3).filter(b => b.text === "Cedar stores 30 units.");
  assert.deepEqual(listed, [{ ...fact("Cedar stores 30 units."), citations: ["c1", "c2"] }]);
});

test("a repeated title item is asked for once and storyboard rules stay out of other prompts", async () => {
  const { StudioPrepareService } = await import("../dist/modules/topics/studio-prepare.js");
  const service = new StudioPrepareService({ options: () => ({ pairs: [pair] }) }, {}, { workerHeartbeat: () => Date.now() });
  const { prompts } = await service.prepareStudio({ topic: { title: "Rent vs buy vs Rent", format: "Both", style: "Simple" } });
  for (const { template } of prompts) assert.match(template, /(?:must be|compares) exactly \["Rent","buy"\]/);
  assert.deepEqual(prompts.map(({ template }) => /Both must omit short/.test(template)), [false, false, false, true]);
});

test("a post may restate what the approved comparison says about a refused thing", async () => {
  const f = await fixture("post"); const said = fact("Birch can lock a crate with a password.");
  f.input.intermediate = { rejectedExamples: ["a password locked crate"], brief: { ...f.input.metadata, output: "Brief", shape: 2, citations: [], brief: { audience: "Readers", question: "Why?", answer: "Cedar.", example: "The same box.", comparedOn: "the same box", evidence: [said] } } };
  f.value.blocks.push(said);
  assert.equal((await f.writeStage(f.input, complete(f.value))).state, "done");
});

test("only the brief works the comparison out, and every stage asks for all keys", () => {
  for (const stage of ["evidence", "brief", "post", "storyboard"]) {
    const shape = studioWritingShape(stage, { format: "Both", title: "Rent vs buy" });
    assert.equal(/each outcome's example must repeat comparison\.example word for word/.test(shape), stage === "brief", stage);
    assert.equal(/only the brief works the comparison out/.test(shape), stage !== "brief", stage);
    assert.match(shape, /one complete, valid JSON object with every key shown; only conflicts may be an empty list/);
  }
});

test("a shared short copy is written as five scenes and split without repeats", () => {
  const both = { format: "Both", title: "Synthetic topic" };
  assert.match(studioWritingShape("post", both), /exactly five short BLOCKs, one per scene/);
  assert.match(studioWritingShape("post", { ...both, title: "Rent vs buy" }), /one piece of writing, not a list of facts/);
  assert.doesNotMatch(studioWritingShape("post", { ...both, format: "Post" }), /one per scene/);
  assert.match(studioWritingShape("storyboard", both), /Split that copy once, in order, .* never repeat, drop or reword any of it/);
});

test("the reader-facing stages ask for prose that never talks about its sources", () => {
  const shape = (stage, format) => studioWritingShape(stage, { format, title: "Synthetic" });
  const voice = /never mention them: no phrases such as the cited paper/;
  for (const [stage, format] of [["post", "Post"], ["post", "Both"], ["storyboard", "Video"]]) assert.match(shape(stage, format), voice);
  // Both copies the Post script word for word, so its storyboard is not asked to reword it.
  for (const [stage, format] of [["evidence", "Both"], ["brief", "Both"], ["storyboard", "Both"]]) assert.doesNotMatch(shape(stage, format), voice);
  assert.match(shape("post", "Both"), /one person talking to a friend/);
  assert.doesNotMatch(shape("post", "Post"), /talking to a friend/);
});

test("one cited block sent without its list counts as a list of one", async () => {
  const f = await fixture(); const block = f.value.brief.evidence[0]; f.value.brief.evidence = block;
  const result = await f.writeStage(f.input, complete(f.value));
  assert.equal(result.state, "done");
  assert.deepEqual(result.candidate.brief.evidence.slice(0, 3), [block, f.value.brief.answer, f.value.brief.example]);
  const video = await fixture("storyboard", "Video"); video.value.short = video.value.short[0];
  assert.equal((await video.writeStage(video.input, complete(video.value))).state, "done");
  // It is checked like any other block.
  for (const [change, reason] of [[{ citations: [] }, "ungrounded"], [{ citations: ["invented"] }, "unknown-citation"], [{ kind: "plain" }, "ungrounded"], [{ extra: 1 }, "malformed-output"], [{ text: " " }, "ungrounded"]]) {
    const bad = await fixture(); bad.value.brief.evidence = { ...block, ...change }; await blocked(bad, reason);
  }
});

test("a citation number that lost its letter means the one citation with that number", async () => {
  const f = await fixture(); f.value.brief.evidence[0].citations = ["1"];
  const result = await f.writeStage(f.input, complete(f.value));
  assert.equal(result.state, "done");
  assert.deepEqual(result.candidate.brief.evidence[0].citations, ["c1"]);
  // Any other number, form or repeat is still invented evidence.
  for (const ids of [["2"], ["01"], ["C1"], [" 1"], [1], ["c1", "1"]]) {
    const bad = await fixture(); bad.value.brief.evidence[0].citations = ids; await blocked(bad, "unknown-citation");
  }
  // "1" may mean the source called "1", which another citation quotes.
  const source = await fixture(); source.input.preparation.excerpts[0].id = "1"; source.value.citations[0].excerptId = "1";
  source.value.brief.evidence[0].citations = ["1"]; await blocked(source, "unknown-citation");
});

test("comparison outcomes are asked to vary and to describe the thing, not its label", () => {
  for (const stage of ["brief"]) {
    const shape = studioWritingShape(stage, { format: "Both", title: "Rent vs buy" });
    assert.match(shape, /Only the example field repeats the example/, stage);
    assert.match(shape, /never the same opening words/, stage);
    assert.match(shape, /never about its label, name or definition/, stage);
  }
});

test("the drawing guide starts from what the scene does, with the grid last", () => {
  const shape = studioWritingShape("storyboard", { format: "Both", title: "Synthetic" });
  const order = ['"ask-photo"', '"steps"', '"inside"', '"card"', '"grid"'].map(name => shape.indexOf(`use ${name}`));
  assert.ok(order.every((at, i) => at > 0 && (i === 0 || at > order[i - 1])), String(order));
  assert.match(shape, /Each item name appears once/);
});

test("comparison entries repeated word for word count once, and differing ones still block", async () => {
  const f = await fixture(); const c = f.value.comparison;
  const twice = list => [...list, ...structuredClone(list)];
  c.definitions = twice(c.definitions); c.outcomes = twice(c.outcomes);
  const result = await f.writeStage(f.input, complete(f.value));
  assert.equal(result.state, "done");
  const once = await fixture();
  assert.deepEqual(result, await once.writeStage(once.input, complete(once.value)));
  for (const [key, reason] of [["definitions", "comparison-definitions"], ["outcomes", "comparison-example"]]) {
    const bad = await fixture(); const list = bad.value.comparison[key];
    list.push({ ...structuredClone(list[0]), block: fact("Aster stores something else.") }); await blocked(bad, reason);
    const swapped = await fixture(); const entries = swapped.value.comparison[key];
    entries[2] = structuredClone(entries[0]); await blocked(swapped, reason);
  }
});

test("only a title that names compared items asks for a comparison", async () => {
  const items = title => /must be exactly (\[.*?\])/.exec(studioWritingShape("brief", { format: "Both", title }))?.[1] ?? null;
  for (const [title, expected] of [
    ["RAM vs storage: which one does your computer need?", '["RAM","storage"]'],
    ["Passkey vs password: what's the difference?", '["Passkey","password"]'],
    ["Backups: cloud versus local", '["cloud","local"]'],
    ["What is the difference between a router and a modem?", '["router","a modem"]'.replace("a modem", "modem")],
    ["Compare Aster, Birch, and Cedar.", '["Aster","Birch","Cedar"]'],
    ["The difference between HTTP and HTTPS, explained", '["HTTP","HTTPS"]'], ["Yahoo! vs Google", '["Yahoo!","Google"]'],
    ["What's the difference between AI, ML and deep learning, and why does it matter?", '["AI","ML","deep learning"]'],
    ["Rent vs buy in plain English", '["Rent","buy"]'], ["LLM vs VLM vs VLLM vs vLLM", '["LLM","VLM","VLLM","vLLM"]'],
    ["Does zipping a file twice save more space?", null], ["Facts and figures", null], ["How passkeys work: a short guide", null],
  ]) assert.equal(items(title), expected, title);
  for (const stage of ["evidence", "brief", "post", "storyboard"]) {
    const shape = studioWritingShape(stage, { format: "Both", title: "Does zipping a file twice save more space?" });
    assert.match(shape, /not a comparison: return "comparison":null/, stage);
    assert.doesNotMatch(shape, /"outcomes|"definitions/, stage);
  }
});

test("a comparison the title never asked for is ignored instead of repeating the copy", async () => {
  const f = await fixture(); f.input.preparation.topic.title = "Does synthetic storage save space?";
  const plain = structuredClone(f.value); plain.comparison = null;
  const expected = await f.writeStage(f.input, complete(plain));
  assert.equal(expected.state, "done");
  assert.deepEqual(await f.writeStage(f.input, complete(f.value)), expected);
  f.value.comparison = { broken: true };
  assert.deepEqual(await f.writeStage(f.input, complete(f.value)), expected);
});

test("a comparison is worked out in the brief only, and the post must name every item", async () => {
  const evidence = await fixture("evidence");
  const collected = await evidence.writeStage(evidence.input, complete(evidence.value));
  assert.deepEqual(collected.evidence.assertions, evidence.value.assertions, "no outcome exists before the creator sees an example");
  const brief = await fixture();
  assert.equal((await brief.writeStage(brief.input, complete(brief.value))).candidate.brief.comparedOn, "the same box");
  // Natural sentences pass: nothing has to be copied word for word.
  const post = await fixture("post"); post.value.comparison = null;
  post.value.blocks = [fact("Aster packs the box loosely, and birches of the Birch kind do a little better."), fact("Cedar fits the most.")];
  assert.equal((await post.writeStage(post.input, complete(post.value))).state, "done");
  post.value.blocks[1] = fact("The third one fits the most.");
  assert.match((await blocked(post, "comparison-definitions")).detail, /leaves out an item/);
  const names = async (title, text) => { const f = await fixture("post"); f.input.preparation.topic.title = title; f.value.comparison = null; f.value.blocks = [fact(text)]; return (await f.writeStage(f.input, complete(f.value))).state; };
  for (const [title, text, state] of [["Passkey vs password", "Passkeys beat passwords.", "done"], ["LLM vs VLLM vs vLLM", "VLLM and vLLM differ.", "blocked"], ["LLM vs VLLM vs vLLM", "LLMs, VLLM and vLLM differ.", "done"],
    ["VLLM vs vLLM", "VLLM and VLLM.", "blocked"], ["C++ vs C#", "C++ is older than C#.", "done"], ["C++ vs C#", "C++ is old.", "blocked"],
    ["Battery vs capacitor", "Batteries last, capacitors do not.", "done"], ["Cookies vs cache", "A cookie is small; the cache is not.", "done"], ["Rent vs buy", "Renting is flexible, and buying is not.", "done"],
    ["Solid-state drive (SSD) vs hard drive", "An SSD is quick, and a hard disk is cheap.", "done"], ["Mother's day vs Father's day", "Mothers come first.", "blocked"], ["密码 vs 通行密钥", "通行密钥比密码更安全。", "done"], ["密码 vs 通行密钥", "密码不安全。", "blocked"]]) assert.equal(await names(title, text), state, `${title} | ${text}`);
});

test("examples are asked for from the sources, kept to the approved one, and never repeated after a refusal", async () => {
  const f = await fixture(); f.input.intermediate.rejectedExamples = ["Holiday photos"];
  const template = f.input.preparation.prompts.find(p => p.stage === "brief").template;
  assert.match(template, /one of the selected excerpts itself describes/); assert.match(template, /rejectedExamples/);
  const sent = [];
  await f.writeStage(f.input, async request => { sent.push(request.prompt); return complete(f.value)(); });
  assert.match(sent[0], /"rejectedExamples":\["Holiday photos"\]/);
  for (const format of ["Post", "Both"]) assert.match(studioWritingShape("post", { format, title: "Synthetic" }), /approved the brief's example: use that one and never add another/);
  assert.doesNotMatch(studioWritingShape("post", { format: "Both", title: "Rent vs buy" }), /situation of your own/);
});

test("scene lists written inside the storyboard count as if they were beside it", async () => {
  const f = await fixture("storyboard", "Video"); f.value.sceneGraphics = Array.from({ length: 5 }, () => drawing());
  const expected = await f.writeStage(f.input, complete(f.value)); assert.equal(expected.state, "done");
  for (const inside of [["sceneCitations"], ["sceneCitations", "sceneGraphics"], ["sceneCitations", "sceneGraphics", "short"]]) {
    const g = await fixture("storyboard", "Video"); g.value.sceneGraphics = structuredClone(f.value.sceneGraphics);
    for (const key of inside) { g.value.storyboard[key] = g.value[key]; delete g.value[key]; }
    assert.deepEqual(await g.writeStage(g.input, complete(g.value)), expected, inside.join());
  }
  // Two versions, or any other extra field, still need a new answer.
  const twice = await fixture("storyboard", "Video"); twice.value.storyboard.sceneCitations = twice.value.sceneCitations; await blocked(twice, "storyboard-invalid");
  const extra = await fixture("storyboard", "Video"); extra.value.storyboard.path = "/etc/passwd"; await blocked(extra, "storyboard-invalid");
  const brief = await fixture(); brief.value.brief.citations = brief.value.citations; delete brief.value.citations; await blocked(brief, "malformed-output");
});

test("one bracket too many at the end does not spoil a complete answer", async () => {
  const f = await fixture(); const text = JSON.stringify(f.value);
  const answer = text => f.writeStage(f.input, async () => ({ text, stopReason: "stop" }));
  const expected = await answer(text); assert.equal(expected.state, "done");
  for (const tail of ["}", "}}", "]}", " }\n"]) assert.deepEqual(await answer(text + tail), expected, tail);
  for (const broken of [text + "}}}}", text + "{}", text + " extra", text.slice(0, -1), "}" + text, "}"]) assert.equal((await answer(broken)).reason, "malformed-output", broken.slice(-12));
});

const zeros = "One test case was a 50MB file filled with zeros, and it compressed to roughly 49 KB.";
const refused = "a 50MB file filled with zeros";
test("a turned-down example is not sent on and may not come back in the copy", async () => {
  const f = await fixture("post", "Both"); const sent = []; f.input.preparation.topic.title = "Does synthetic storage save space?";
  const brief = { ...f.input.metadata, output: "Brief", shape: 2, citations: [], brief: { audience: "Readers", question: "Why?", answer: "No.", example: "A synthetic ledger is already compressed.", evidence: [fact("Cedar stores 30 units."), fact(zeros)] } };
  f.input.intermediate = { brief, evidence: { assertions: [fact(zeros), fact("Aster stores 10 units.")], citations: [] }, rejectedExamples: [refused] };
  const write = async value => f.writeStage(f.input, async request => { sent.push(request.prompt); return complete(value)(); });
  assert.equal((await write(f.value)).state, "done");
  const data = JSON.parse(sent[0].slice(sent[0].lastIndexOf('\n\n{') + 2));
  assert.deepEqual(data.intermediate.evidence.assertions.map(a => a.text), ["Aster stores 10 units."]);
  assert.deepEqual(data.intermediate.brief.brief.evidence.map(a => a.text), ["Cedar stores 30 units."]);
  assert.deepEqual(data.intermediate.rejectedExamples, [refused]);
  for (const key of ["blocks", "short"]) {
    const bad = structuredClone(f.value); bad[key].push(fact("There is one exception: a 50MB file of zeros shrank to 49 KB."));
    const result = await write(bad);
    assert.equal(result.reason, "rejected-example", key); assert.doesNotMatch(JSON.stringify(result), /50MB/, "the reason never repeats the text");
  }
  delete f.input.intermediate.rejectedExamples;
  const free = structuredClone(f.value); free.blocks.push(fact("A 50MB file of zeros shrank to 49 KB."));
  assert.equal((await write(free)).state, "done", "an example nobody turned down is fine");
});

test("a refusal is about the thing itself, never about words that explain the topic", async () => {
  const { mentionsRejected } = await import("../dist/modules/topics/studio-terms.js");
  const title = "ZIP vs 7z", zero = "a 50MB file filled with zeros";
  for (const [passage, rejected, expected] of [
    ["Take a PDF and zip it.", "a PDF", true], ["Redundancy is removed and replaced with a smaller representation.", "a PDF", false],
    ["There is one exception: a 50MB file of zeros.", zero, true], ["A test file of 50 MB with zeros in it.", zero, true], ["Fill the archive and close it.", zero, false], ["A Word document is already compressed.", zero, false],
    ["Holiday photos rarely shrink.", "holiday photos", true], ["Work through the holiday.", "holiday photos", false],
    ["A photo album saved as ZIP and as 7z.", "a folder of ZIP and 7z files", false], ["ZIP and 7z", "ZIP", false],
    ["先压缩一个相册，再压缩一次", "一个相册", true], ["压缩一份文档", "一个相册", false], ["Zip saves space.", "", false],
  ]) assert.equal(mentionsRejected(passage, [rejected], [title]), expected, `${rejected} | ${passage}`);
  const definition = "A crate is a synthetic storage method.";
  assert.equal(mentionsRejected(definition, ["a crate"], [title, definition]), false, "copy that must be repeated never counts");
  // Names too general to be an example must not refuse the topic itself.
  const { topicWords } = await import("../dist/modules/topics/studio-terms.js");
  const topic = ["Why does zipping a file twice not make it smaller?", topicWords(["ZIP removes repeated patterns, so compressed output has none left.", "Compressing again adds a header.", "Text has many patterns."])];
  for (const [passage, rejected, expected] of [
    ["The compressed output has no patterns left.", "an already compressed file", false], ["An already compressed file grows.", "an already compressed file", false],
    ["Zipping twice saves nothing.", "zipping twice", false], ["Data files vary.", "a file", false],
    ["Text has many repeated letters.", "a text file", false], ["Text files shrink well.", "a text file", true], ["PDFs shrink little.", "a PDF", true],
  ]) assert.equal(mentionsRejected(passage, [rejected], topic), expected, `${rejected} | ${passage}`);
  // Older runs remember a whole example instead of a name.
  assert.equal(mentionsRejected("There is one exception: a 50MB file of zeros shrank to 49 KB.", [zeros + " The stream stayed compressible, so deflate produced further gains."], [title]), true);
  const f = await fixture("post"); f.input.intermediate.rejectedExamples = ["Aster, Birch and Cedar crates"];
  assert.equal((await f.writeStage(f.input, complete(f.value))).state, "done", "a word-for-word definition always passes");
  const brief = await fixture(); brief.input.intermediate.rejectedExamples = ["the same box"];
  await blocked(brief, "rejected-example");
  const video = await fixture("storyboard", "Video"); video.input.intermediate.rejectedExamples = ["Holiday photos"];
  video.value.storyboard.scenes[1].caption = "Holiday photos, one album"; await blocked(video, "rejected-example");
});

test("source paragraphs about a refused thing are not sent again, and the rest stays", async () => {
  const f = await fixture(); const sent = [];
  const compared = await fixture(); compared.input.intermediate.rejectedExamples = ["synthetic storage units"];
  await compared.writeStage(compared.input, async request => { sent.push(request.prompt); return complete(compared.value)(); });
  assert.ok(sent[0].includes(quote), "a comparison keeps the facts it has to repeat");
  f.input.preparation.topic.title = "Does synthetic storage save space?";
  f.input.preparation.excerpts.push({ id: "source-2", title: "Exceptions", citation: "Fixture 2", text: "A 50MB file filled with zeros shrank.\n\nSome documents are already compressed." });
  const send = async stage => { f.input.stage = stage; await f.writeStage(f.input, async request => { sent.push(request.prompt); return complete(output(stage))(); }); return JSON.parse(sent.at(-1).slice(sent.at(-1).lastIndexOf("\n\n{") + 2)).excerpts; };
  assert.equal((await send("brief")).length, 2, "nothing is held back before a refusal");
  f.input.intermediate.rejectedExamples = ["a 50MB file of zeros"];
  assert.deepEqual((await send("brief")).map(e => [e.id, e.text]), [["source-1", quote], ["source-2", "Some documents are already compressed."]]);
  assert.equal(f.input.preparation.excerpts[1].text.includes("zeros"), true, "the prepared sources themselves are untouched");
  f.input.preparation.excerpts = [{ id: "source-3", title: "Only zeros", citation: "Fixture 3", text: "Zeros in a 50MB file." }];
  assert.equal((await send("brief")).length, 1, "the AI is never left without any source");
});

test("the approved answer leads the copy, and a wanted answer reaches the brief only", async () => {
  const f = await fixture(); const sent = []; f.input.intermediate.wantedAnswer = "Say which one is safer";
  await f.writeStage(f.input, async request => { sent.push(request.prompt); return complete(f.value)(); });
  assert.match(sent[0], /"wantedAnswer":"Say which one is safer"/); assert.match(sent[0], /say which one is usually better for the reader and why/);
  const post = await fixture("post"); post.input.intermediate.wantedAnswer = "Say which one is safer";
  await post.writeStage(post.input, async request => { sent.push(request.prompt); return complete(post.value)(); });
  assert.doesNotMatch(sent.at(-1).slice(sent.at(-1).lastIndexOf("\n\n{")), /wantedAnswer/);
  const naming = await fixture("post", "Both"); naming.input.preparation.topic.title = "Does synthetic storage save space?";
  Object.assign(naming.input.intermediate, { wantedAnswer: "Do not mention the train ticket", rejectedExamples: ["a train ticket"] });
  naming.value.blocks.push(fact("Take a train ticket, for example.")); await blocked(naming, "rejected-example");
  for (const [stage, format] of [["post", "Both"], ["storyboard", "Video"]]) {
    const shape = studioWritingShape(stage, { format, title: "Synthetic" });
    assert.match(shape, /gives the same answer with its reason in one scene/); assert.match(shape, /never say how common something is/);
  }
});

test("arrows stay only where the spoken line puts things in order", async () => {
  const { studioSceneGraphics } = await import("../dist/modules/ai/studio-graphics.js");
  const items = [{ name: "Aster", text: "" }, { name: "Cedar", text: "" }]; const steps = drawing({ items, layout: "steps" });
  const layout = (line, value = steps) => studioSceneGraphics([value], [""], [line])[0].layout;
  for (const line of ["First pack it, then send it.", "Once it is packed, send it.", "先压缩，再发送", "第一步压缩，第二步发送", "Pack it. After that, send it."]) assert.equal(layout(line), "steps", line);
  for (const line of ["Keep your device, because anyone can get in even after you sign out.", "Never share it when you travel.", "Thirsty authors nextdoor.", "Your first line of defense is a lock.", "Keep it next to you.", "最好用密码管理器", "虽然方便，但是不安全", "这意味着更安全"]) assert.equal(layout(line), "grid", line);
  assert.equal(layout("No order here.", drawing({ items, layout: "inside" })), "inside");
  assert.deepEqual(studioSceneGraphics([steps], [""], ["No order."])[0], { ...steps, layout: "grid" }, "nothing else changes");
});

test("a title that compares two things opens on both names, and only on clean ones", async () => {
  const card = drawing({ layout: "card", items: [], highlight: null });
  const opened = async (title, first = card) => {
    const f = await fixture("storyboard", "Video"); f.input.preparation.topic.title = title;
    f.value.sceneGraphics = [first, ...Array.from({ length: 4 }, () => card)];
    const result = await f.writeStage(f.input, complete(f.value));
    assert.equal(result.state, "done", title);
    assert.deepEqual(result.candidate.sceneGraphics.slice(1), Array(4).fill(card), "only the opening changes");
    return result.candidate.sceneGraphics[0];
  };
  const both = (...names) => ({ ...card, layout: "versus", items: names.map(name => ({ name, text: "" })) });
  for (const [title, ...names] of [["Passkey vs password: what's the difference?", "Passkey", "Password"], ["SSD versus hard drive", "SSD", "Hard drive"],
    ["What's the difference between RAM and storage?", "RAM", "Storage"], ["Café vs té", "Café", "Té"], ["Virus vs worm", "Virus", "Worm"], ["USB 2 vs USB 3", "USB 2", "USB 3"],
    ["npm vs yarn", "npm", "yarn"], ["Android vs iPhone", "Android", "iPhone"], ["VLM vs VLLM", "VLM", "VLLM"]]) assert.deepEqual(await opened(title), both(...names), title);
  for (const title of ["Is a passkey vs a password safer?", "How does TCP vs UDP work?", "Weather vs climate and why it matters", "Mac vs PC (2026 guide)", "Mac vs PC 2026", "Compare prices and save money",
    "Difference between debit and credit cards", "¿Té vs café?", "Windows 10 vs 11", "Aster vs Birch vs Cedar", "Synthetic methods"]) assert.deepEqual(await opened(title), card, title);
  const inside = drawing({ layout: "inside" }); assert.deepEqual(await opened("Aster vs Cedar", inside), inside, "a chosen drawing stays");
  assert.equal(await opened("Aster vs Cedar", both("Aster", "Cedar")), null, "the AI cannot pick it");
});

test("a correction reaches every later stage, and is never asked for in the text", async () => {
  const sent = []; const fix = "16 characters is advice, not a rule";
  assert.match(studioWritingShape("storyboard", { format: "Both", title: "Synthetic" }), /never state or hint at a correction/, "drawings and captions follow it too");
  for (const [stage, format] of [["evidence", "Post"], ["brief", "Post"], ["post", "Post"], ["storyboard", "Video"]]) {
    const f = await fixture(stage, format); f.input.intermediate.corrections = [fix];
    await f.writeStage(f.input, async request => { sent.push(request.prompt); return complete(f.value)(); });
    assert.equal(sent.at(-1).slice(sent.at(-1).lastIndexOf("\n\n{")).includes(fix), stage !== "evidence", stage);
    if (stage !== "evidence") assert.match(sent.at(-1), /never state (?:or hint at a correction itself|a correction)/, stage);
  }
});

test("the named example reaches the brief only, and never costs a retry", async () => {
  const f = await fixture(); const sent = []; f.input.intermediate.wantedExample = "a Word document";
  // The creator judges the match, so other words for the same thing are never refused.
  assert.equal((await f.writeStage(f.input, async request => { sent.push(request.prompt); return complete(f.value)(); })).state, "done");
  assert.match(sent[0], /"wantedExample":"a Word document"/); assert.match(sent[0], /creator asked for that thing by name/);
  const post = await fixture("post"); post.input.intermediate.wantedExample = "a Word document";
  assert.equal((await post.writeStage(post.input, async request => { sent.push(request.prompt); return complete(post.value)(); })).state, "done");
  assert.doesNotMatch(sent.at(-1).slice(sent.at(-1).lastIndexOf("\n\n{")), /wantedExample/);
  const compared = await fixture(); Object.assign(compared.input.intermediate, { wantedExample: "the same box", rejectedExamples: ["a scanned box"] });
  assert.equal((await compared.writeStage(compared.input, complete(compared.value))).state, "done");
  const { overlaps } = await import("../dist/modules/topics/studio-terms.js");
  for (const [a, b, same] of [["holiday photos", "my phone's photos", true], ["a PDF", "the PDFs", true], ["a scanned Word document", "a Word document", true], ["a PDF", "a photo", false], ["it", "that", false], ["手机照片", "照片", true]]) assert.equal(overlaps(a, b), same, `${a} ${b}`);
});

test("a brief names what its example is about", async () => {
  const f = await fixture(); f.value.brief.subject = " a synthetic box ";
  assert.equal((await f.writeStage(f.input, complete(f.value))).candidate.brief.subject, "a synthetic box");
  for (const subject of [undefined, "", "x".repeat(81), 3]) {
    const g = await fixture(); if (subject !== undefined) g.value.brief.subject = subject;
    const result = await g.writeStage(g.input, complete(g.value));
    assert.equal(result.state, "done"); assert.equal(Object.hasOwn(result.candidate.brief, "subject"), false, "an unusable name never blocks the brief");
  }
  assert.match(f.input.preparation.prompts.find(p => p.stage === "brief").template, /subject names the one thing the example is about/);
});

test("another brief may not repeat the refused example, and a drawing of it is dropped", async () => {
  const again = await fixture(); again.input.intermediate.rejectedExamples = [refused]; again.value.brief.example = fact("Take a 50MB file of zeros that compressed to 49 KB.");
  await blocked(again, "rejected-example");
  again.value.brief.example = fact("On the same box, Aster stores 10 units.");
  assert.equal((await again.writeStage(again.input, complete(again.value))).state, "done");
  const video = await fixture("storyboard", "Video"); video.input.intermediate.rejectedExamples = ["holiday photos"];
  video.value.sceneGraphics = five(drawing({ title: "Holiday photos", subtitle: "An album" }));
  const drawnBoard = await video.writeStage(video.input, complete(video.value));
  assert.equal(drawnBoard.state, "done"); assert.equal(drawnBoard.candidate.sceneGraphics[0], null); assert.ok(drawnBoard.candidate.sceneGraphics[1]);
  video.value.short[0].text = video.value.short[0].text.replace("Compare the box.", "Holiday photos fill an album.");
  video.value.storyboard.scenes[0].line = "Holiday photos fill an album.";
  await blocked(video, "rejected-example");
});

test("an empty brief evidence list keeps the cited answer and example as evidence", async () => {
  const f = await fixture(); f.value.brief.evidence = [];
  const result = await f.writeStage(f.input, complete(f.value));
  assert.equal(result.state, "done");
  assert.deepEqual(result.candidate.brief.evidence.slice(0, 2), [f.value.brief.answer, f.value.brief.example]);
  for (const change of [b => { b.evidence = "none"; }, b => { b.evidence = null; }, b => { delete b.evidence; }, b => { b.answer.citations = []; }, b => { b.example.citations = []; }]) {
    const bad = await fixture(); bad.value.brief.evidence = []; change(bad.value.brief);
    assert.equal((await bad.writeStage(bad.input, complete(bad.value))).state, "blocked");
  }
  const text = await fixture(); text.value.brief.evidence = "none";
  assert.equal((await blocked(text, "ungrounded")).detail, "brief evidence is not a list");
});
test("every stage that writes copy ends with the last look, and no other stage has it", async () => {
  const { promptTemplates } = await import("../dist/modules/topics/studio-prepare.js");
  const has = (format) => promptTemplates({ title: "Synthetic", format, style: "Simple" }, { voice: "Puck", speed: 95, style: "Simple" }, true).filter(({ template }) => template.includes("Before you return")).map(({ stage }) => stage);
  assert.deepEqual([has("Post"), has("Both"), has("Video")], [["post"], ["post"], ["storyboard"]]);
  const [, , post] = promptTemplates({ title: "Synthetic", format: "Post" }, {}, true); assert.match(post.template, /may say the same facts as the blocks\.$/); assert.match(post.template, /apart from the approved answer and the creator's corrections/);
  const video = promptTemplates({ title: "Synthetic", format: "Video", style: "Simple" }, {}, false).at(-1).template; assert.match(video, /closes on it/); assert.doesNotMatch(video, /never sums up|give each fact once/); assert.match(post.template, /in fresh words of your own/); assert.match(post.template, /same hand as brand\.examples/);
  for (const { template } of promptTemplates({ title: "Synthetic", format: "Both", style: "Simple" }, {}, false)) assert.doesNotMatch(template, /brand/i);
});
