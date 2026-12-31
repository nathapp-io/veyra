import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { cleanBrief } from "./save-revision-cases.mjs";
import { StudioPrepareService } from "../dist/modules/topics/studio-prepare.js";
import { StudioChanges } from "../dist/modules/topics/studio-changes.js";

/** The operator catalog these cases prepare from: one source matching the fixture topic. */
const catalog = [{ id: "fixture-source", title: "Synthetic studio", citation: "Synthetic catalog", text: "Synthetic studio notes cover sample size." }];

async function recoveryHarness(store, clock) {
  const prepare = new StudioPrepareService({ options: () => ({ pairs: [{ provider: "fixture", modelId: "one" }] }) }, store, { now: () => clock.now().getTime(), catalog });
  return { prepare, changes: new StudioChanges(store, prepare) };
}

export const conflict = { conflict: true };
export const startInput = (clock, topicId = null) => ({
  requestId: randomUUID(), topicId,
  topic: { title: "Synthetic studio", format: "Post" },
  expectedHeads: { Post: null, Video: null }, expectedScopeDigest: null,
  consent: { inputDigest: "displayed-input-v1", expiresAt: clock.now().getTime() + 3_600_000 },
});
export async function existingInput(store, clock, topicId) {
  const scope = await store.readStudioScope(topicId);
  return { ...startInput(clock, topicId), expectedHeads: scope.heads, expectedScopeDigest: scope.digest };
}
/** A claim names the generation and consent the planner observed. */
export const stepInput = (run, extra = {}) => ({
  stage: "post", scene: null, inputDigest: "post-input-v1", dependencies: [],
  inputs: { text: "Synthetic instruction" }, billable: true,
  generation: run?.generation ?? 1, consentDigest: run?.consent?.inputDigest ?? "displayed-input-v1",
  ...extra,
});
export const completion = (run, claim) => ({
  leaseId: claim.leaseId, generation: claim.generation, inputDigest: claim.inputDigest,
  outputDigest: "post-output-v1", result: { text: "Synthetic output" },
  candidate: {
    id: randomUUID(), runId: run.runId, version: 1, output: "Post", shape: 2,
    inputDigest: claim.inputDigest, dependencies: [claim.key], citations: [],
    blocks: [{ kind: "plain", text: "Synthetic draft" }], short: "Short synthetic draft",
    shortBlocks: [{ kind: "plain", text: "Synthetic draft" }],
  },
});
export async function started(store, clock) {
  const input = startInput(clock);
  const run = await store.startRun(input);
  assert.ok(run?.runId);
  return { run, input };
}
export async function completed(store, clock) {
  const { run } = await started(store, clock);
  const claim = await store.claimStep(run.topicId, run.runId, stepInput(run));
  const finish = completion(run, claim);
  const saved = await store.finishStep(run.topicId, run.runId, claim.key, finish);
  assert.equal(saved.steps[0].state, "done");
  // The completed run as later reads return it, bodies included.
  return { run, claim, finish, saved: await store.readRun(run.topicId, run.runId) };
}

/** A progress row without the run's mark, which P-4 covers. */
const unmarked = ({ run, ...row }) => {
  if (!run) return row;
  const { mark, ...rest } = run;
  assert.equal(typeof mark, "string");
  return { ...row, run: rest };
};
export const sharedStudioCases = [
  ["P-1", "library progress says where the newest draft run stands and never its text", async (store, clock, other = store) => {
    const hint = async id => unmarked((await other.progress()).find(row => row.id === id));
    const input = startInput(clock);
    const run = await store.startRun({ ...input, topic: { ...input.topic, format: "Both", style: "Simple" } });
    assert.deepEqual((await hint(run.topicId)).run, { status: "queued", post: false, video: false });
    const claim = await store.claimStep(run.topicId, run.runId, stepInput(run));
    assert.deepEqual((await hint(run.topicId)).run, { status: "running", post: false, video: false });
    await store.finishStep(run.topicId, run.runId, claim.key, completion(run, claim));
    const drafted = await hint(run.topicId);
    assert.equal(drafted.run.post, true);
    assert.equal(drafted.run.video, false);
    assert.equal(drafted.Post, null, "a draft is not a saved revision");
    assert.doesNotMatch(JSON.stringify(drafted), /Synthetic/, "only status and flags leave the store");
    const meta = await store.readRunMeta(run.topicId);
    await store.stopRun(run.topicId, run.runId, meta.version);
    assert.deepEqual((await hint(run.topicId)).run, { status: "stopped", post: true, video: false }, "a stopped run is still the current one");
    // The next run starts over, so the older draft no longer counts.
    const next = await store.startRun({ ...await existingInput(store, clock, run.topicId), topic: run.topic });
    assert.ok(next?.runId);
    assert.deepEqual((await hint(run.topicId)).run, { status: "queued", post: false, video: false });
    clock.advance(3_600_001);
    assert.equal((await hint(run.topicId)).run.status, "blocked", "nothing continues once the consent ran out");
  }],
  ["P-2", "library progress leaves the run out for a topic without one", async (store) => {
    const { subject } = await cleanBrief(store, "Post");
    const row = (await store.progress()).find(item => item.id === subject.id);
    assert.equal(Object.hasOwn(row, "run"), false);
  }],
  ["P-3", "library progress holds a run back once other work was saved", async (store, clock, other = store) => {
    const { subject, brief } = await cleanBrief(store, "Post", "Synthetic studio");
    const hint = async () => unmarked((await other.progress()).find(row => row.id === subject.id)).run;
    const run = await store.startRun(await existingInput(store, clock, subject.id));
    const claim = await store.claimStep(subject.id, run.runId, stepInput(run));
    await store.finishStep(subject.id, run.runId, claim.key, completion(run, claim));
    const ready = await store.readRunMeta(subject.id);
    await store.setStudioState(subject.id, run.runId, ready.version, "review", null);
    assert.deepEqual(await hint(), { status: "review", post: true, video: false });
    clock.advance(3_600_001);
    assert.equal((await hint()).status, "review", "a finished run needs no consent");
    await store.saveRevision(subject.id, "Post", { snapshotId: brief.id, expectedHeadId: null, text: "Written by hand" });
    assert.deepEqual(await hint(), { status: "blocked", post: true, video: false, held: true });
    // The runner stores the block of a run it finds held, which must not hide why.
    await store.setStudioState(subject.id, run.runId, (await store.readRunMeta(subject.id)).version, "blocked", "Inputs changed");
    assert.deepEqual(await hint(), { status: "blocked", post: true, video: false, held: true });
    await store.stopRun(subject.id, run.runId, (await store.readRunMeta(subject.id)).version);
    const again = await store.startRun(await existingInput(store, clock, subject.id));
    assert.ok(again?.runId);
    assert.deepEqual(await hint(), { status: "queued", post: false, video: false }, "a run that starts from the saved Post is current");
  }],
  ["P-4", "library progress marks a run so any change to it can be told", async (store, clock, other = store) => {
    const input = startInput(clock);
    const run = await store.startRun(input);
    const mark = async () => (await other.progress()).find(row => row.id === run.topicId).run.mark;
    const first = await mark();
    assert.match(first, /^\d+\.\d+$/);
    assert.equal(await mark(), first, "reading changes nothing");
    const claim = await store.claimStep(run.topicId, run.runId, stepInput(run));
    await store.finishStep(run.topicId, run.runId, claim.key, completion(run, claim));
    const second = await mark();
    assert.notEqual(second, first);
    await store.stopRun(run.topicId, run.runId, (await store.readRunMeta(run.topicId)).version);
    await store.startRun({ ...await existingInput(store, clock, run.topicId), topic: run.topic });
    assert.ok(![first, second].includes(await mark()));
  }],
  ["D-1", "worker rejection is leased, durable and isolated to exact scene content", async (store, clock, other = store) => {
    const run = await store.startRun({ ...startInput(clock), topic: { title: 'Synthetic scene', format: 'Video', style: 'Simple' } });
    const assetId = randomUUID();
    const selection = { generation: run.generation, style: 'Simple', beats: Array(5).fill(assetId) };
    await store.selectStudioVisuals(run.topicId, run.runId, selection, null);
    const claim = (scene, text) => stepInput(run, { stage: 'visuals', scene, billable: false, inputDigest: `${scene}-${text}`,
      inputs: { payload: { scene: { line: text, caption: text, note: '' }, asset: { inputId: assetId } } } });
    const hook = await store.claimStep(run.topicId, run.runId, claim('Hook', 'Original scene'));
    assert.ok(hook);
    assert.equal(await other.rejectStudioVisual(run.topicId, run.runId, hook.key, randomUUID()), false);
    assert.equal(await other.rejectStudioVisual(run.topicId, run.runId, hook.key, hook.leaseId), true);
    assert.equal(await store.rejectStudioVisual(run.topicId, run.runId, hook.key, hook.leaseId), false);
    const after = await other.readRunMeta(run.topicId);
    assert.equal(after.visualRejections.length, 1);
    assert.equal(after.visualRejections[0].assetId, assetId);
    assert.equal(after.steps[0].invalidated, true);
    assert.deepEqual(after.visualSelection, selection);
    assert.equal(await store.claimStep(run.topicId, run.runId, claim('Hook', 'Original scene')), null, 'the exact rejected binding stays excluded');
    const setup = await other.claimStep(run.topicId, run.runId, claim('Setup', 'Original scene'));
    assert.ok(setup, 'a scene rejection is not a global asset ban');
  }],
  ["D-5", "a scene is retaken once per line, under its lease, without touching other scenes", async (store, clock, other = store) => {
    const run = await store.startRun({ ...startInput(clock), topic: { title: 'Synthetic scene', format: 'Video', style: 'Simple' } });
    const step = (stage, scene, take = 1) => stepInput(run, { stage, scene, billable: false, inputDigest: `${stage}-${scene}-${take}`, inputs: { take } });
    const ready = async input => {
      const claim = await store.claimStep(run.topicId, run.runId, input); assert.ok(claim);
      assert.ok((await store.finishStep(run.topicId, run.runId, claim.key, { leaseId: claim.leaseId, generation: claim.generation,
        inputDigest: claim.inputDigest, outputDigest: 'output', result: { ok: true } })).steps);
      return claim;
    };
    await ready(step('narration', 'Hook')); await ready(step('alignment', 'Hook')); await ready(step('narration', 'Setup'));
    const retake = (target, claim, lease = claim.leaseId, line = 'line-1') => target.retakeStudioScene(run.topicId, run.runId, claim.key, lease, line);
    const narrating = await store.claimStep(run.topicId, run.runId, step('narration', 'Change'));
    assert.equal(await retake(store, narrating), false, 'only a speech check can ask for a retake');
    assert.ok(await store.finishStep(run.topicId, run.runId, narrating.key, { leaseId: narrating.leaseId, generation: narrating.generation,
      inputDigest: narrating.inputDigest, outputDigest: 'output', result: { ok: true } }));
    const checking = await store.claimStep(run.topicId, run.runId, step('alignment', 'Setup'));
    assert.equal(await retake(other, checking, randomUUID()), false);
    assert.equal(await retake(other, checking), true);
    assert.equal(await retake(store, checking), false, 'a repeated finish finds no live lease');
    const after = await other.readRunMeta(run.topicId);
    assert.deepEqual(after.clearTakes, [{ scene: 'Setup', lineDigest: 'line-1' }]);
    assert.equal(after.status, 'queued');
    assert.deepEqual(after.steps.filter(s => s.invalidated).map(s => `${s.stage}-${s.scene}`), ['narration-Setup', 'alignment-Setup']);
    await ready(step('narration', 'Setup', 2));
    const again = await store.claimStep(run.topicId, run.runId, step('alignment', 'Setup', 2));
    assert.equal(await retake(other, again), false, 'the same line never gets the same retake twice');
    assert.equal((await other.readRunMeta(run.topicId)).steps.find(s => s.key === again.key).state, 'running');
    clock.advance(60_000);
    assert.equal(await retake(other, again, again.leaseId, 'line-2'), false, 'an expired lease changes nothing');
    const late = await store.claimStep(run.topicId, run.runId, step('alignment', 'Setup', 2)); assert.ok(late);
    await store.stopRun(run.topicId, run.runId, (await store.readRunMeta(run.topicId)).version);
    assert.equal(await retake(other, late, late.leaseId, 'line-2'), false, 'a stopped run changes nothing');
  }],
  ["D-5b", "a line gets one more retake for its misheard word, and no third", async (store, clock, other = store) => {
    const run = await store.startRun({ ...startInput(clock), topic: { title: 'Synthetic scene', format: 'Video', style: 'Simple' } });
    const check = async take => {
      const claim = await store.claimStep(run.topicId, run.runId, stepInput(run, { stage: 'alignment', scene: 'Setup', billable: false, inputDigest: `check-${take}`, inputs: { take } }));
      assert.ok(claim); return claim;
    };
    const retake = (target, claim, word) => target.retakeStudioScene(run.topicId, run.runId, claim.key, claim.leaseId, 'line-1', word);
    assert.equal(await retake(store, await check(1)), true);
    assert.equal(await retake(other, await check(2), 4), true);
    const last = await check(3);
    for (const word of [undefined, 4, 7]) assert.equal(await retake(store, last, word), false);
    assert.deepEqual((await other.readRunMeta(run.topicId)).clearTakes, [{ scene: 'Setup', lineDigest: 'line-1' }, { scene: 'Setup', lineDigest: 'line-1', word: 4 }]);
  }],
  ["D-5c", "a correction is durable, keeps the old version and redoes only its scene", async (store, clock, other = store) => {
    const run = await store.startRun({ ...startInput(clock), topic: { title: 'Synthetic correction', format: 'Both', style: 'Simple' } });
    const lines = ['One.', 'Two.', 'Three.', 'Four.', 'Five.'], short = lines.join(' ');
    const fact = text => ({ kind: 'factual', text, citations: ['c1'] });
    const done = async (stage, scene, candidate) => {
      const claim = await store.claimStep(run.topicId, run.runId, stepInput(run, { stage, scene, billable: scene === null && stage !== 'render', inputDigest: `${stage}-${scene}`, inputs: { stage, scene } }));
      assert.ok(claim, stage);
      const saved = await store.finishStep(run.topicId, run.runId, claim.key, { leaseId: claim.leaseId, generation: claim.generation, inputDigest: claim.inputDigest, outputDigest: 'output', result: { ok: true },
        ...(candidate ? { candidate: { id: randomUUID(), runId: run.runId, inputDigest: claim.inputDigest, dependencies: [claim.key], citations: [], shape: 2, short, shortBlocks: lines.map(fact), ...candidate } } : {}) });
      assert.ok(saved.steps, stage); return saved;
    };
    await done('post', null, { version: 1, output: 'Post', blocks: [fact('First.')] });
    await done('storyboard', null, { version: 2, output: 'Video', shortCitationOwner: 'Post', sceneCitations: lines.map(() => ['c1']),
      storyboard: { style: 'Simple', scenes: lines.map(line => ({ seconds: 4, line, caption: line, note: 'Note' })) } });
    let ready;
    for (const scene of ['Hook', 'Setup']) for (const stage of ['narration', 'alignment']) ready = await done(stage, scene);
    const edit = (target, extra, expectedVersion) => {
      const action = { kind: 'edit', requestId: randomUUID(), expectedVersion, ...extra };
      return target.applyStudioAction({ topicId: run.topicId, runId: run.runId, action, payload: JSON.stringify(action) });
    };
    const video = ready.candidates.find(c => c.output === 'Video');
    const scene = { candidateId: video.id, part: 'scene', index: 1, text: 'Two, corrected.' };
    assert.deepEqual(await edit(other, scene, ready.version - 1), { conflict: true });
    assert.ok((await edit(other, scene, ready.version)).candidates);
    const after = await store.readRun(run.topicId, run.runId);
    assert.deepEqual(after.candidates.slice(0, 2), ready.candidates);
    assert.deepEqual(after.candidates.slice(2).map(c => [c.output, c.version, c.short]), [['Post', 3, 'One. Two, corrected. Three. Four. Five.'], ['Video', 4, 'One. Two, corrected. Three. Four. Five.']]);
    assert.deepEqual(after.steps.filter(s => s.invalidated).map(s => `${s.stage}-${s.scene}`), ['narration-Setup', 'alignment-Setup']);
    assert.equal(after.status, 'queued'); assert.equal(after.generation, run.generation + 1);
    assert.deepEqual(await edit(store, { ...scene, text: 'Again.' }, after.version), { conflict: true }, 'the corrected version has its own id');
    const post = after.candidates.findLast(c => c.output === 'Post');
    const last = await edit(store, { candidateId: post.id, part: 'paragraph', index: 0, text: 'First, corrected.' }, after.version);
    assert.equal(last.generation, after.generation); assert.equal(last.candidates.at(-1).blocks[0].text, 'First, corrected.');
  }],
  ["D-6", "the example gate is durable, names one brief and fences its copy", async (store, clock, other = store) => {
    const run = await store.startRun({ ...startInput(clock), topic: { title: 'Synthetic example', format: 'Both', style: 'Simple' } });
    const id = randomUUID();
    const brief = await store.claimStep(run.topicId, run.runId, stepInput(run, { stage: 'brief', inputDigest: 'brief-1' }));
    const drafted = await store.finishStep(run.topicId, run.runId, brief.key, { leaseId: brief.leaseId, generation: brief.generation, inputDigest: brief.inputDigest,
      outputDigest: 'output', result: {}, candidate: { id, runId: run.runId, version: 1, output: 'Brief', shape: 2, inputDigest: brief.inputDigest, dependencies: [brief.key], citations: [],
        brief: { audience: 'Readers', question: 'Why?', answer: 'Fact', example: 'First example, told at length', subject: 'First example', evidence: [] } } });
    const post = input => other.claimStep(run.topicId, run.runId, stepInput(input, { inputDigest: 'post-1' }));
    assert.equal(await post(drafted), null, 'the store itself refuses copy from an undecided example');
    const hint = async () => (await other.progress()).find(row => row.id === run.topicId).run;
    assert.equal((await hint()).status, 'blocked', 'the library says the creator is needed');
    assert.equal((await hint()).example, true); assert.equal((await hint()).held, undefined);
    const decide = (target, extra) => { const action = { kind: 'example', requestId: randomUUID(), expectedVersion: drafted.version, decision: 'use', candidateId: id, ...extra };
      return target.applyStudioAction({ topicId: run.topicId, runId: run.runId, action, payload: JSON.stringify(action) }); };
    assert.deepEqual(await decide(other, { candidateId: randomUUID() }), conflict);
    assert.deepEqual(await decide(other, { expectedVersion: drafted.version - 1 }), conflict);
    const requestId = randomUUID();
    const first = await decide(store, { requestId, decision: 'another' });
    assert.equal((await hint()).example, undefined);
    assert.notEqual((await hint()).status, 'blocked', 'a rejected brief no longer waits for the creator');
    assert.deepEqual(first.rejectedExamples, ['First example']); assert.ok(first.generation > drafted.generation);
    assert.equal((await decide(other, { requestId, decision: 'another' })).version, first.version, 'a repeated submission is one decision');
    assert.deepEqual(await decide(other, { expectedVersion: first.version }), conflict, 'the rejected brief can no longer be accepted');
    const again = await store.claimStep(run.topicId, run.runId, stepInput(first, { stage: 'brief', inputDigest: 'brief-2' }));
    const next = await store.finishStep(run.topicId, run.runId, again.key, { leaseId: again.leaseId, generation: again.generation, inputDigest: again.inputDigest,
      outputDigest: 'output', result: {}, candidate: { id: randomUUID(), runId: run.runId, version: 2, output: 'Brief', shape: 2, inputDigest: again.inputDigest, dependencies: [again.key], citations: [],
        brief: { audience: 'Readers', question: 'Why?', answer: 'Fact', example: 'Second example', evidence: [] } } });
    const accepted = await decide(other, { expectedVersion: next.version, candidateId: next.candidates.at(-1).id });
    assert.equal((await store.readRunMeta(run.topicId)).acceptedExample, next.candidates.at(-1).id);
    assert.notEqual((await hint()).status, 'blocked');
    assert.ok(await post(accepted));
    assert.deepEqual(await decide(store, { expectedVersion: (await store.readRunMeta(run.topicId)).version, candidateId: next.candidates.at(-1).id }), conflict, 'nothing is left to decide');
  }],
  ["D-4", "visual selection fences generation, prior binding and dispatched asset across sessions", async (store, clock, other = store) => {
    const input = { ...startInput(clock), topic: { title: 'Synthetic footage', format: 'Video', style: 'Documentary' } };
    const run = await store.startRun(input);
    const selection = { generation: run.generation, style: 'Documentary', beats: Array.from({ length: 5 }, () => randomUUID()) };
    assert.deepEqual(await other.selectStudioVisuals(run.topicId, run.runId, { ...selection, generation: run.generation - 1 }, null), conflict);
    assert.ok((await store.selectStudioVisuals(run.topicId, run.runId, selection, null)).runId);
    const competing = { ...selection, beats: [randomUUID(), ...selection.beats.slice(1)] };
    assert.deepEqual(await other.selectStudioVisuals(run.topicId, run.runId, competing, null), conflict, 'a delayed initial selection loses CAS');
    assert.deepEqual((await store.readRunMeta(run.topicId)).visualSelection, selection);
    const claim = assetId => stepInput(run, { stage: 'visuals', scene: 'Hook', billable: false, inputDigest: assetId,
      inputs: { payload: { style: 'Documentary', scene: { line: 'Action', caption: '', note: '', seconds: 4 }, asset: { inputId: assetId } } } });
    assert.equal(await other.claimStep(run.topicId, run.runId, claim(competing.beats[0])), null, 'claim must match winning selection');
    const step = await store.claimStep(run.topicId, run.runId, claim(selection.beats[0]));
    assert.ok(step);
    assert.deepEqual(await other.selectStudioVisuals(run.topicId, run.runId, competing, selection), conflict, 'a dispatched binding cannot change underneath its lease');
    const current = await store.readRunMeta(run.topicId);
    const stopped = await store.stopRun(run.topicId, run.runId, current.version);
    const resumed = await other.applyStudioAction({ topicId: run.topicId, runId: run.runId, payload: 'resume', action: { kind: 'resume', requestId: randomUUID(), expectedVersion: stopped.version } });
    assert.ok(resumed.generation > run.generation);
    assert.deepEqual(await store.selectStudioVisuals(run.topicId, run.runId, competing, selection), conflict, 'stale planner cannot overwrite a new generation');
    assert.ok((await other.selectStudioVisuals(run.topicId, run.runId, { ...selection, generation: resumed.generation }, selection)).runId);
  }],
  ["US-008 recovery", "durable stop and resume receipts preserve completed keys across sessions", async (store, clock, other = store) => {
    const { run, saved, claim } = await completed(store, clock);
    const { changes } = await recoveryHarness(store, clock);
    const second = await recoveryHarness(other, clock);
    const action = { kind: "stop", requestId: randomUUID(), expectedVersion: saved.version };
    const stopped = await changes.action(run.topicId, run.runId, action);
    assert.deepEqual(await second.changes.action(run.topicId, run.runId, action), stopped);
    const resumed = await second.changes.action(run.topicId, run.runId, { kind: "resume", requestId: randomUUID(), expectedVersion: stopped.version });
    assert.equal(resumed.status, "queued"); assert.ok(resumed.generation > run.generation);
    assert.deepEqual(resumed.steps[0], saved.steps[0]);
    assert.deepEqual(await store.readRun(run.topicId), resumed);
    assert.deepEqual(await store.finishStep(run.topicId, run.runId, claim.key, completion(run, claim)), conflict);
    await assert.rejects(changes.action(run.topicId, run.runId, { ...action, kind: "resume" }), e => e.getStatus() === 409);
  }],
  ["US-008 recovery", "fresh scoped revision invalidates only selected keys across sessions", async (store, clock, other = store) => {
    const { prepare, changes } = await recoveryHarness(store, clock);
    const p = await prepare.prepareStudio({ topic: { title: "Synthetic studio", format: "Both", style: "Simple" } });
    const consent = await prepare.consumeConsent({ token: p.token, requestId: randomUUID(), consent: true });
    const run = await store.startRun({ ...consent.start, preparation: consent.preparation });
    for (const [stage, scene] of [["post", null], ...["Hook", "Setup", "Change", "Result", "Takeaway"].map(scene => ["narration", scene]), ["alignment", "Change"], ["render", null]]) {
      const claim = await store.claimStep(run.topicId, run.runId, { stage, scene, inputDigest: `${stage}-${scene}`, dependencies: [], inputs: {}, billable: stage === "post", generation: run.generation, consentDigest: run.consent.inputDigest });
      assert.ok(claim);
      const result = await store.finishStep(run.topicId, run.runId, claim.key, { leaseId: claim.leaseId, generation: claim.generation, inputDigest: claim.inputDigest, outputDigest: `${stage}-${scene}-out`, result: {} });
      assert.ok(result.runId);
    }
    const prior = await other.readRun(run.topicId, run.runId);
    const change = { text: "Slow down scene three", targets: ["narration"] };
    const preview = await prepare.prepareStudio({ topicId: run.topicId, topic: run.topic, runId: run.runId, change });
    const action = { kind: "revise", requestId: randomUUID(), expectedVersion: prior.version, token: preview.token, change };
    const revised = await changes.action(run.topicId, run.runId, action);
    assert.deepEqual(revised.steps.filter(s => s.invalidated).map(s => [s.stage, s.scene]), [["narration", "Change"], ["alignment", "Change"], ["render", null]]);
    for (const step of revised.steps.filter(s => !s.invalidated)) assert.deepEqual(step, prior.steps.find(s => s.key === step.key));
    assert.deepEqual(await other.readRun(run.topicId), revised);
    const second = await recoveryHarness(other, clock);
    assert.deepEqual(await second.changes.action(run.topicId, run.runId, action), revised, "receipt replays without the original process preview");
  }],
  ["US-008 recovery", "resuming an older stopped run makes it current without violating one-active fencing", async (store, clock, other = store) => {
    const { run, saved } = await completed(store, clock);
    const { changes } = await recoveryHarness(store, clock);
    const stopped = await changes.action(run.topicId, run.runId, { kind: "stop", requestId: randomUUID(), expectedVersion: saved.version });
    const newer = await other.startRun(await existingInput(other, clock, run.topicId));
    await assert.rejects(changes.action(run.topicId, run.runId, { kind: "resume", requestId: randomUUID(), expectedVersion: stopped.version }), e => e.getStatus() === 409);
    await other.stopRun(newer.topicId, newer.runId, newer.version);
    const resumed = await changes.action(run.topicId, run.runId, { kind: "resume", requestId: randomUUID(), expectedVersion: stopped.version });
    assert.equal((await other.readRun(run.topicId)).runId, resumed.runId);
    assert.deepEqual((await other.readRun(run.topicId)).candidates, saved.candidates);
  }],
  ["Safety", "start atomically compares the prepared evidence scope", async (store, clock, other = store) => {
    const { subject, kept } = await cleanBrief(store, "Post", "Synthetic studio");
    const input = await existingInput(store, clock, subject.id);
    await other.setClaimStatus(subject.id, kept.id, "open");
    assert.deepEqual(await store.startRun(input), conflict);
    assert.equal(await store.readRun(subject.id), null);
    const fresh = await existingInput(store, clock, subject.id);
    assert.ok((await store.startRun(fresh)).runId);
  }],
  ["Safety", "uncertain billable timeout blocks dispatch of a different step", async (store, clock) => {
    const { run } = await started(store, clock);
    const first = await store.claimStep(run.topicId, run.runId, stepInput(run));
    clock.advance(45_000);
    const next = await store.claimStep(run.topicId, run.runId, stepInput(run, { stage: "brief", inputDigest: "different-input" }));
    assert.equal(next, null);
    const saved = await store.readRun(run.topicId, run.runId);
    assert.equal(saved.status, "blocked");
    assert.match(saved.reason, /consent/i);
    assert.equal(saved.steps.length, 1);
    assert.deepEqual(await store.finishStep(run.topicId, run.runId, first.key, completion(run, first)), conflict);
  }],
  ["Safety", "safe work retries twice then blocks with a reason", async (store, clock) => {
    const { run } = await started(store, clock);
    const input = stepInput(run, { billable: false });
    const leases = [];
    for (let attempt = 1; attempt <= 3; attempt++) {
      const c = await store.claimStep(run.topicId, run.runId, input);
      assert.equal(c.attempts, attempt);
      leases.push(c.leaseId);
      clock.advance(45_000);
    }
    assert.equal(new Set(leases).size, 3);
    assert.equal(await store.claimStep(run.topicId, run.runId, input), null);
    const saved = await store.readRun(run.topicId, run.runId);
    assert.equal(saved.status, "blocked");
    assert.match(saved.reason, /retry/i);
    assert.equal(saved.steps[0].attempts, 3);
  }],
  ["Safety", "consent expiry and evidence reverification fence late results", async (store, clock) => {
    const { subject, kept } = await cleanBrief(store, "Post", "Synthetic studio");
    const run = await store.startRun(await existingInput(store, clock, subject.id));
    const c = await store.claimStep(subject.id, run.runId, stepInput(run));
    await store.setClaimStatus(subject.id, kept.id, "open");
    await store.setClaimStatus(subject.id, kept.id, "verified");
    assert.deepEqual(await store.finishStep(subject.id, run.runId, c.key, completion(run, c)), conflict);
    assert.equal(await store.renewStep(subject.id, run.runId, c.key, c.leaseId), false);
    assert.equal(await store.claimStep(subject.id, run.runId, stepInput(run, { inputDigest: "new" })), null);
    const second = await started(store, clock);
    const next = await store.claimStep(second.run.topicId, second.run.runId, stepInput(second.run));
    clock.advance(3_600_000);
    assert.equal(await store.claimStep(second.run.topicId, second.run.runId, stepInput(second.run)), null);
    assert.deepEqual(await store.finishStep(second.run.topicId, second.run.runId, next.key, completion(second.run, next)), conflict);
  }],
  ["Safety", "completed inputs and candidates are immutable and stale finishes fail", async (store, clock) => {
    const { run, claim, finish, saved } = await completed(store, clock);
    saved.steps[0].inputs.text = "Changed by caller";
    saved.candidates[0].short = "Changed by caller";
    const current = await store.readRun(run.topicId, run.runId);
    assert.equal(current.steps[0].inputs.text, "Synthetic instruction");
    assert.equal(current.candidates[0].short, "Short synthetic draft");
    assert.equal(await store.claimStep(run.topicId, run.runId, stepInput(run)), null);
    assert.deepEqual(await store.finishStep(run.topicId, run.runId, claim.key, finish), conflict);
    assert.deepEqual(await store.stopRun(run.topicId, run.runId, run.version), conflict);
    const next = await store.claimStep(run.topicId, run.runId, stepInput(run, { inputDigest: "new" }));
    for (const bad of [{ generation: 999 }, { inputDigest: "old" }, { leaseId: randomUUID() }, { outputDigest: "" }]) {
      assert.deepEqual(await store.finishStep(run.topicId, run.runId, next.key, { ...completion(run, next), ...bad }), conflict);
    }
    assert.deepEqual((await store.readRevisions(run.topicId, "Post")).history, []);
  }],
  ["Safety", "concurrent new-topic replay and stopped generations keep their receipts", async (store, clock, other = store) => {
    const input = startInput(clock);
    const [first, replay] = await Promise.all([store.startRun(input), other.startRun(input)]);
    assert.deepEqual(first, replay);
    const stopped = await store.stopRun(first.topicId, first.runId, first.version);
    assert.equal(stopped.status, "stopped");
    const second = await other.startRun(await existingInput(store, clock, first.topicId));
    assert.equal(second.generation, 2);
    assert.notEqual(second.runId, first.runId);
    assert.deepEqual(await store.startRun(input), first);
    assert.equal((await store.readRun(first.topicId)).runId, second.runId);
    assert.equal(await store.claimStep(first.topicId, first.runId, stepInput(first)), null);
  }],
  ["Safety", "step dependencies and frozen retry inputs cannot be replaced", async (store, clock) => {
    const { run } = await started(store, clock);
    const input = stepInput(run, { billable: false });
    assert.equal(await store.claimStep(run.topicId, run.runId, stepInput(run, { ...input, dependencies: ["missing"] })), null);
    const c = await store.claimStep(run.topicId, run.runId, input);
    assert.equal(await store.claimStep(run.topicId, run.runId, stepInput(run, { ...input, stage: "brief" })), null);
    clock.advance(45_000);
    assert.equal(await store.claimStep(run.topicId, run.runId, stepInput(run, { ...input, inputs: { text: "replacement" } })), null);
    const retry = await store.claimStep(run.topicId, run.runId, input);
    assert.notEqual(retry.leaseId, c.leaseId);
    assert.deepEqual(await store.finishStep(run.topicId, run.runId, c.key, completion(run, c)), conflict);
    const finish = completion(run, retry);
    assert.deepEqual(await store.finishStep(run.topicId, run.runId, retry.key, { ...finish, candidate: { ...finish.candidate, runId: randomUUID() } }), conflict);
    const ready = await store.finishStep(run.topicId, run.runId, retry.key, finish);
    assert.equal(ready.candidates.length, 1);
    const dependent = await store.claimStep(run.topicId, run.runId, stepInput(run, { ...input, inputDigest: "dependent", dependencies: [retry.key] }));
    assert.ok(dependent.leaseId);
  }],
  ["AC-1", "identical new-topic replay returns the original topic and receipt", async (store, clock, other = store) => {
    const input = startInput(clock);
    const first = await store.startRun(input);
    const claim = await store.claimStep(first.topicId, first.runId, stepInput(first));
    assert.ok(claim.leaseId);
    clock.advance(3_600_001);
    assert.deepEqual(await other.startRun(structuredClone(input)), first);
    assert.equal((await store.list()).length, 1);
  }],
  ["AC-2", "changed payload under the same request ID conflicts", async (store, clock, other = store) => {
    const input = startInput(clock);
    const first = await store.startRun(input);
    assert.deepEqual(await other.startRun({ ...input, topic: { ...input.topic, title: "Different" } }), conflict);
    assert.equal((await store.list()).length, 1);
    assert.equal((await store.readRun(first.topicId, first.runId)).version, first.version);
  }],
  ["AC-3", "concurrent starts admit one active generation", async (store, clock, other = store) => {
    const topic = { id: randomUUID(), title: "Synthetic studio", format: "Post" };
    await store.insert(topic);
    const first = await existingInput(store, clock, topic.id);
    const second = await existingInput(other, clock, topic.id);
    const results = await Promise.all([store.startRun(first), other.startRun(second)]);
    assert.equal(results.filter(r => r?.runId).length, 1);
    assert.deepEqual(results.filter(r => r?.conflict), [conflict]);
    assert.equal((await store.readRun(topic.id)).generation, 1);
  }],
  ["AC-4", "concurrent claimants award one step and persist its attempt", async (store, clock, other = store) => {
    const { run } = await started(store, clock);
    const claims = await Promise.all([store.claimStep(run.topicId, run.runId, stepInput(run)), other.claimStep(run.topicId, run.runId, stepInput(run))]);
    assert.equal(claims.filter(c => c?.leaseId).length, 1);
    assert.equal(claims.filter(c => c === null).length, 1);
    const saved = await other.readRun(run.topicId, run.runId);
    assert.equal(saved.status, "running");
    assert.equal(saved.steps.length, 1);
    assert.equal(saved.steps[0].attempts, 1);
    assert.equal(saved.steps[0].inputDigest, "post-input-v1");
  }],
  ["AC-5", "renewal refuses the exact 45-second deadline and later", async (store, clock) => {
    const { run } = await started(store, clock);
    const c = await store.claimStep(run.topicId, run.runId, stepInput(run));
    clock.advance(10_000);
    assert.equal(await store.renewStep(run.topicId, run.runId, c.key, c.leaseId), true);
    clock.advance(44_999);
    assert.equal(await store.renewStep(run.topicId, run.runId, c.key, randomUUID()), false);
    clock.advance(1);
    assert.equal(await store.renewStep(run.topicId, run.runId, c.key, c.leaseId), false);
    clock.advance(1);
    assert.equal(await store.renewStep(run.topicId, run.runId, c.key, c.leaseId), false);
    assert.deepEqual(await store.finishStep(run.topicId, run.runId, c.key, completion(run, c)), conflict);
  }],
  ["AC-6", "stop fences a late finish without changing prior candidates", async (store, clock, other = store) => {
    const { run, saved } = await completed(store, clock);
    const c = await store.claimStep(run.topicId, run.runId, stepInput(run, { inputDigest: "post-input-v2" }));
    const current = await store.readRun(run.topicId, run.runId);
    const stopped = await other.stopRun(run.topicId, run.runId, current.version);
    assert.equal(stopped.status, "stopped");
    assert.deepEqual(await store.finishStep(run.topicId, run.runId, c.key, completion(run, c)), conflict);
    assert.deepEqual((await store.readRun(run.topicId, run.runId)).candidates, saved.candidates);
  }],
  ["AC-7", "a newer manual output head fences completion", async (store, clock, other = store) => {
    const { subject, brief } = await cleanBrief(store, "Post", "Synthetic studio");
    const run = await store.startRun(await existingInput(store, clock, subject.id));
    const c = await store.claimStep(subject.id, run.runId, stepInput(run));
    const edited = await other.saveRevision(subject.id, "Post", { snapshotId: brief.id, text: "Manual draft", expectedHeadId: null });
    assert.ok(edited.history?.length);
    assert.deepEqual(await store.finishStep(subject.id, run.runId, c.key, completion(run, c)), conflict);
    assert.deepEqual((await store.readRun(subject.id, run.runId)).candidates, []);
  }],
  ["AC-8", "an archived topic fences completion", async (store, clock, other = store) => {
    const { run } = await started(store, clock);
    const c = await store.claimStep(run.topicId, run.runId, stepInput(run));
    await other.patchTopic(run.topicId, { archived: true });
    assert.deepEqual(await store.finishStep(run.topicId, run.runId, c.key, completion(run, c)), conflict);
    assert.deepEqual((await store.readRun(run.topicId, run.runId)).candidates, []);
    await other.patchTopic(run.topicId, { archived: false });
    assert.deepEqual(await store.finishStep(run.topicId, run.runId, c.key, completion(run, c)), conflict,
      "unarchiving must not revive an invalidated lease");
  }],
  ["US-008 AC-10", "a plan built before a stop and resume cannot claim under the new generation", async (store, clock, other = store) => {
    const { run, saved } = await completed(store, clock);
    const { changes } = await recoveryHarness(store, clock);
    // An evidence step has no dependencies, so only the observed generation fences it.
    const planned = stepInput(saved, { stage: "evidence", inputDigest: "stale-plan", billable: false, dependencies: [] });
    const stopped = await changes.action(run.topicId, run.runId, { kind: "stop", requestId: randomUUID(), expectedVersion: saved.version });
    const resumed = await changes.action(run.topicId, run.runId, { kind: "resume", requestId: randomUUID(), expectedVersion: stopped.version });
    assert.ok(resumed.generation > saved.generation);
    assert.equal(await other.claimStep(run.topicId, run.runId, planned), null, "the stale plan must not claim the new generation");
    const steps = (await store.readRun(run.topicId, run.runId)).steps;
    assert.equal(steps.some(s => s.inputDigest === "stale-plan"), false, "no attempt may be recorded for a stale plan");
    // The same work planned from the generation the runner now observes claims normally.
    const claimed = await store.claimStep(run.topicId, run.runId, stepInput(resumed, { stage: "evidence", inputDigest: "stale-plan", billable: false, dependencies: [] }));
    assert.ok(claimed?.leaseId);
  }],
  ["US-008 AC-10", "a plan built under an older consent cannot claim under a renewed one", async (store, clock, other = store) => {
    const { prepare, changes } = await recoveryHarness(store, clock);
    const prepared = await prepare.prepareStudio({ topic: { title: "Synthetic studio", format: "Both", style: "Simple" } });
    const consent = await prepare.consumeConsent({ token: prepared.token, requestId: randomUUID(), consent: true });
    const run = await store.startRun({ ...consent.start, preparation: consent.preparation });
    const planned = stepInput(run, { stage: "evidence", inputDigest: "consent-plan", billable: false, dependencies: [] });
    const change = { text: "Slow down scene three", targets: ["narration"] };
    const preview = await prepare.prepareStudio({ topicId: run.topicId, topic: run.topic, runId: run.runId, change });
    const revised = await changes.action(run.topicId, run.runId, { kind: "revise", requestId: randomUUID(), expectedVersion: run.version, token: preview.token, change });
    assert.notEqual(revised.consent.inputDigest, run.consent.inputDigest);
    assert.equal(await other.claimStep(run.topicId, run.runId, planned), null, "the superseded consent cannot dispatch");
    assert.equal(await other.claimStep(run.topicId, run.runId, { ...planned, generation: revised.generation }), null,
      "the current generation alone does not carry the old consent");
    const fresh = await store.claimStep(run.topicId, run.runId, { ...planned, generation: revised.generation, consentDigest: revised.consent.inputDigest });
    assert.ok(fresh?.leaseId);
  }],
  ["US-011 AC-9", "a review run whose inputs changed accepts a freshly bound recovery preview", async (store, clock, other = store) => {
    const { subject, brief } = await cleanBrief(store, "Post", "Synthetic studio");
    const scope = await store.readStudioScope(subject.id);
    const run = await store.startRun(await existingInput(store, clock, subject.id));
    const step = await store.claimStep(subject.id, run.runId, stepInput(run, { billable: false, dependencies: [] }));
    await store.finishStep(subject.id, run.runId, step.key, { leaseId: step.leaseId, generation: step.generation, inputDigest: step.inputDigest, outputDigest: "done", result: {} });
    const current = await store.readRun(subject.id, run.runId);
    const review = await other.setStudioState(subject.id, run.runId, current.version, "review", null);
    assert.equal(review.status, "review");
    // A manual edit changes the heads, which the runner projects as blocked.
    const edited = await other.saveRevision(subject.id, "Post", { snapshotId: brief.id, expectedHeadId: null, text: "Manual post edit" });
    assert.ok(edited.history?.length);
    const { prepare, changes } = await recoveryHarness(other, clock);
    await assert.rejects(changes.action(subject.id, run.runId, { kind: "resume", requestId: randomUUID(), expectedVersion: review.version }), e => e.getStatus() === 409,
      "a projected blocker without fresh consent is refused");
    const preview = await prepare.prepareStudio({ topicId: subject.id, topic: scope.topic, runId: run.runId });
    const resumed = await changes.action(subject.id, run.runId, { kind: "resume", requestId: randomUUID(), expectedVersion: review.version, token: preview.token });
    assert.equal(resumed.status, "queued");
    assert.equal(resumed.heads.Post, edited.history[0].revision.id);
    assert.ok(resumed.generation > review.generation);
  }],
  ["Quality", "a large completed generation leaves scheduling metadata and the polling list unchanged", async (store, clock, other = store) => {
    const { run } = await started(store, clock);
    // Two MiB of canonical base64, the size a single rendered artifact reaches.
    const media = "A".repeat(2 * 1024 * 1024);
    const render = await store.claimStep(run.topicId, run.runId, stepInput(run, { stage: "render", scene: null, inputDigest: "render-input", billable: false }));
    await store.finishStep(run.topicId, run.runId, render.key, { leaseId: render.leaseId, generation: render.generation, inputDigest: render.inputDigest, outputDigest: "render-out", result: { mp4: media } });
    const live = await store.readRun(run.topicId, run.runId);
    assert.equal(live.steps[0].result.mp4, media, "the stored bytes stay readable");
    assert.deepEqual(await store.listStudioRuns(), [{ topicId: run.topicId, runId: run.runId }], "schedulable runs are still polled");
    // A lease renewal and a retry change only scheduling state.
    const beat = await other.claimStep(run.topicId, run.runId, stepInput(run, { stage: "evidence", inputDigest: "later", billable: false }));
    assert.equal(await other.renewStep(run.topicId, run.runId, beat.key, beat.leaseId), true);
    const renewed = await store.readRun(run.topicId, run.runId);
    assert.equal(renewed.version, (await other.readRun(run.topicId, run.runId)).version, "a renewal never bumps the action version");
    assert.equal(renewed.steps[0].result.mp4, media, "a renewal never rewrites the media");
    // Once the run stops scheduling work the poller no longer enumerates it.
    const reviewed = await other.setStudioState(run.topicId, run.runId, renewed.version, "review", null);
    assert.equal(reviewed.status, "review");
    assert.deepEqual(await store.listStudioRuns(), [], "a completed review is not polled");
    assert.equal((await other.readRun(run.topicId, run.runId)).steps[0].result.mp4, media);
  }],
  ["AC-9", "foreign run IDs expose no candidate", async (store, clock, other = store) => {
    const { run, saved } = await completed(store, clock);
    assert.equal(saved.candidates.length, 1);
    const foreign = randomUUID();
    await store.insert({ id: foreign, title: "Other synthetic topic", format: "Post" });
    assert.equal(await other.readRun(foreign, run.runId), null);
    assert.equal(await other.readRun(randomUUID(), run.runId), null);
    assert.equal(await other.readRun(run.topicId, "not-a-uuid"), null);
  }],
];
