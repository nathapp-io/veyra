import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { cleanBrief } from "./save-revision-cases.mjs";
import { StudioPrepareService } from "../dist/modules/topics/studio-prepare.js";
import { StudioChanges } from "../dist/modules/topics/studio-changes.js";

async function recoveryHarness(store, clock) {
  const prepare = new StudioPrepareService({ options: () => ({ pairs: [{ provider: "fixture", modelId: "one" }] }) }, store, { now: () => clock.now().getTime() });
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
export const stepInput = () => ({
  stage: "post", scene: null, inputDigest: "post-input-v1", dependencies: [],
  inputs: { text: "Synthetic instruction" }, billable: true,
});
export const completion = (run, claim) => ({
  leaseId: claim.leaseId, generation: claim.generation, inputDigest: claim.inputDigest,
  outputDigest: "post-output-v1", result: { text: "Synthetic output" },
  candidate: {
    id: randomUUID(), runId: run.runId, version: 1, output: "Post",
    inputDigest: claim.inputDigest, dependencies: [claim.key], citations: [],
    blocks: [{ kind: "plain", text: "Synthetic draft" }], short: "Short synthetic draft",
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
  const claim = await store.claimStep(run.topicId, run.runId, stepInput());
  const finish = completion(run, claim);
  const saved = await store.finishStep(run.topicId, run.runId, claim.key, finish);
  assert.equal(saved.steps[0].state, "done");
  return { run, claim, finish, saved };
}

export const sharedStudioCases = [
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
      const claim = await store.claimStep(run.topicId, run.runId, { stage, scene, inputDigest: `${stage}-${scene}`, dependencies: [], inputs: {}, billable: stage === "post" });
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
    const first = await store.claimStep(run.topicId, run.runId, stepInput());
    clock.advance(45_000);
    const next = await store.claimStep(run.topicId, run.runId, { ...stepInput(), stage: "brief", inputDigest: "different-input" });
    assert.equal(next, null);
    const saved = await store.readRun(run.topicId, run.runId);
    assert.equal(saved.status, "blocked");
    assert.match(saved.reason, /consent/i);
    assert.equal(saved.steps.length, 1);
    assert.deepEqual(await store.finishStep(run.topicId, run.runId, first.key, completion(run, first)), conflict);
  }],
  ["Safety", "safe work retries twice then blocks with a reason", async (store, clock) => {
    const { run } = await started(store, clock);
    const input = { ...stepInput(), billable: false };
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
    const c = await store.claimStep(subject.id, run.runId, stepInput());
    await store.setClaimStatus(subject.id, kept.id, "open");
    await store.setClaimStatus(subject.id, kept.id, "verified");
    assert.deepEqual(await store.finishStep(subject.id, run.runId, c.key, completion(run, c)), conflict);
    assert.equal(await store.renewStep(subject.id, run.runId, c.key, c.leaseId), false);
    assert.equal(await store.claimStep(subject.id, run.runId, { ...stepInput(), inputDigest: "new" }), null);
    const second = await started(store, clock);
    const next = await store.claimStep(second.run.topicId, second.run.runId, stepInput());
    clock.advance(3_600_000);
    assert.equal(await store.claimStep(second.run.topicId, second.run.runId, stepInput()), null);
    assert.deepEqual(await store.finishStep(second.run.topicId, second.run.runId, next.key, completion(second.run, next)), conflict);
  }],
  ["Safety", "completed inputs and candidates are immutable and stale finishes fail", async (store, clock) => {
    const { run, claim, finish, saved } = await completed(store, clock);
    saved.steps[0].inputs.text = "Changed by caller";
    saved.candidates[0].short = "Changed by caller";
    const current = await store.readRun(run.topicId, run.runId);
    assert.equal(current.steps[0].inputs.text, "Synthetic instruction");
    assert.equal(current.candidates[0].short, "Short synthetic draft");
    assert.equal(await store.claimStep(run.topicId, run.runId, stepInput()), null);
    assert.deepEqual(await store.finishStep(run.topicId, run.runId, claim.key, finish), conflict);
    assert.deepEqual(await store.stopRun(run.topicId, run.runId, run.version), conflict);
    const next = await store.claimStep(run.topicId, run.runId, { ...stepInput(), inputDigest: "new" });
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
    assert.equal(await store.claimStep(first.topicId, first.runId, stepInput()), null);
  }],
  ["Safety", "step dependencies and frozen retry inputs cannot be replaced", async (store, clock) => {
    const { run } = await started(store, clock);
    const input = { ...stepInput(), billable: false };
    assert.equal(await store.claimStep(run.topicId, run.runId, { ...input, dependencies: ["missing"] }), null);
    const c = await store.claimStep(run.topicId, run.runId, input);
    assert.equal(await store.claimStep(run.topicId, run.runId, { ...input, stage: "brief" }), null);
    clock.advance(45_000);
    assert.equal(await store.claimStep(run.topicId, run.runId, { ...input, inputs: { text: "replacement" } }), null);
    const retry = await store.claimStep(run.topicId, run.runId, input);
    assert.notEqual(retry.leaseId, c.leaseId);
    assert.deepEqual(await store.finishStep(run.topicId, run.runId, c.key, completion(run, c)), conflict);
    const finish = completion(run, retry);
    assert.deepEqual(await store.finishStep(run.topicId, run.runId, retry.key, { ...finish, candidate: { ...finish.candidate, runId: randomUUID() } }), conflict);
    const ready = await store.finishStep(run.topicId, run.runId, retry.key, finish);
    assert.equal(ready.candidates.length, 1);
    const dependent = await store.claimStep(run.topicId, run.runId, { ...input, inputDigest: "dependent", dependencies: [retry.key] });
    assert.ok(dependent.leaseId);
  }],
  ["AC-1", "identical new-topic replay returns the original topic and receipt", async (store, clock, other = store) => {
    const input = startInput(clock);
    const first = await store.startRun(input);
    const claim = await store.claimStep(first.topicId, first.runId, stepInput());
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
    const claims = await Promise.all([store.claimStep(run.topicId, run.runId, stepInput()), other.claimStep(run.topicId, run.runId, stepInput())]);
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
    const c = await store.claimStep(run.topicId, run.runId, stepInput());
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
    const c = await store.claimStep(run.topicId, run.runId, { ...stepInput(), inputDigest: "post-input-v2" });
    const current = await store.readRun(run.topicId, run.runId);
    const stopped = await other.stopRun(run.topicId, run.runId, current.version);
    assert.equal(stopped.status, "stopped");
    assert.deepEqual(await store.finishStep(run.topicId, run.runId, c.key, completion(run, c)), conflict);
    assert.deepEqual((await store.readRun(run.topicId, run.runId)).candidates, saved.candidates);
  }],
  ["AC-7", "a newer manual output head fences completion", async (store, clock, other = store) => {
    const { subject, brief } = await cleanBrief(store, "Post", "Synthetic studio");
    const run = await store.startRun(await existingInput(store, clock, subject.id));
    const c = await store.claimStep(subject.id, run.runId, stepInput());
    const edited = await other.saveRevision(subject.id, "Post", { snapshotId: brief.id, text: "Manual draft", expectedHeadId: null });
    assert.ok(edited.history?.length);
    assert.deepEqual(await store.finishStep(subject.id, run.runId, c.key, completion(run, c)), conflict);
    assert.deepEqual((await store.readRun(subject.id, run.runId)).candidates, []);
  }],
  ["AC-8", "an archived topic fences completion", async (store, clock, other = store) => {
    const { run } = await started(store, clock);
    const c = await store.claimStep(run.topicId, run.runId, stepInput());
    await other.patchTopic(run.topicId, { archived: true });
    assert.deepEqual(await store.finishStep(run.topicId, run.runId, c.key, completion(run, c)), conflict);
    assert.deepEqual((await store.readRun(run.topicId, run.runId)).candidates, []);
    await other.patchTopic(run.topicId, { archived: false });
    assert.deepEqual(await store.finishStep(run.topicId, run.runId, c.key, completion(run, c)), conflict,
      "unarchiving must not revive an invalidated lease");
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
