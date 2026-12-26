import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { openStorage } from './storage-context.mjs';
import { StudioPrepareService } from '../dist/modules/topics/studio-prepare.js';
import { studioDigest } from '../dist/modules/topics/studio-store.js';
import { tinyFlacBase64 } from './narration-flac.mjs';
const TINY_AUDIO = tinyFlacBase64();
import { syntheticMp4, syntheticVtt } from './preview-lease-cases.mjs';
import { studioCover } from './studio-fixtures.mjs';

export async function runnerFixture(t, format = 'Post', overrides = {}) {
  const { StudioRunner } = await import('../dist/modules/topics/studio-runner.js');
  let time = Date.parse('2026-01-01T00:00:00Z');
  const now = () => time;
  const store = await openStorage(null, { defer: fn => t.after(fn) }, { now: () => new Date(time) });
  const prepare = new StudioPrepareService({ options: () => ({ pairs: [{ provider: 'fixture', modelId: 'one' }] }) }, store, { now });
  const preview = await prepare.prepareStudio({ topic: { title: 'Synthetic compression', format, ...(format === 'Post' ? {} : { style: 'Simple' }) } });
  const consent = await prepare.consumeConsent({ token: preview.token, requestId: randomUUID(), consent: true });
  const run = await store.startRun({ ...consent.start, preparation: consent.preparation });
  const calls = [];
  const evidence = { assertions: [{ kind: 'factual', text: 'Fixture fact.', citations: ['c1'] }], citations: [] };
  const writer = async input => {
    calls.push(input.stage);
    const base = { ...input.metadata, citations: [] };
    const candidate = input.stage === 'evidence' ? null : input.stage === 'brief' ? { ...base, output: 'Brief', brief: { audience: 'Readers', question: 'Why?', answer: 'Fact', example: 'Example', evidence: evidence.assertions } } : input.stage === 'post' ? { ...base, output: 'Post', blocks: evidence.assertions, short: 'One two three four five.' } : { ...base, output: 'Video', short: 'One two three four five.', storyboard: { style: 'Simple', scenes: ['One', 'two', 'three', 'four', 'five.'].map(line => ({ line, seconds: 4, caption: line, note: '' })) } };
    return { state: 'done', evidence, candidate };
  };
  const options = { now, writeStage: writer, ...overrides };
  const runner = new StudioRunner(store, options);
  const read = () => store.readRun(run.topicId, run.runId);
  const drive = async (n = 5) => { for (let i = 0; i < n; i++) await runner.tick(); };
  return { store, run, runner, options, calls, writer, read, drive, advance: ms => { time += ms; }, now };
}

test('AC-4 evidence before brief before post', async t => {
  const h = await runnerFixture(t); await h.drive();
  assert.deepEqual(h.calls, ['evidence', 'brief', 'post']);
  assert.equal((await h.runner.current(h.run.topicId)).status, 'review');
  assert.equal((await h.read()).candidates.length, 2);
});
test('AC-5 Post never claims a worker job', async t => {
  const h = await runnerFixture(t); await h.drive();
  h.runner.heartbeat({ version: 1, workerId: 'fixture', capabilities: { voice: true, graphics: true, aligner: true, ffmpeg: true } });
  assert.equal(await h.runner.claimJob(), null);
  assert.equal((await h.read()).steps.some(s => !s.billable), false);
});
test('AC-6 Video skips standalone copy', async t => {
  const h = await runnerFixture(t, 'Video'); await h.drive();
  assert.deepEqual(h.calls, ['evidence', 'brief', 'storyboard']);
  assert.equal((await h.read()).candidates.some(c => c.output === 'Post'), false);
});
test('AC-7 offline heartbeat blocks narration but paired Post is reviewable', async t => {
  const h = await runnerFixture(t, 'Both');
  h.runner.heartbeat({ version: 1, workerId: 'fixture', capabilities: { voice: true } }); h.advance(45000);
  await h.drive();
  const view = await h.runner.current(h.run.topicId);
  assert.equal(view.status, 'blocked'); assert.equal(view.worker.online, false);
  assert.match(view.reason, /Waiting for local worker/);
  assert.ok(view.candidates.post); assert.equal(view.stages.find(s => s.stage === 'post').state, 'done');
  assert.equal(await h.runner.claimJob(), null);
});
test('AC-8 stops before a ninth completion including previous attempts', async t => {
  const h = await runnerFixture(t);
  for (let i = 0; i < 7; i++) {
    const step = await h.store.claimStep(h.run.topicId, h.run.runId, { stage: 'evidence', scene: `prior-${i}`, inputDigest: studioDigest(i), dependencies: [], inputs: {}, billable: true });
    await h.store.finishStep(h.run.topicId, h.run.runId, step.key, { leaseId: step.leaseId, generation: step.generation, inputDigest: step.inputDigest, outputDigest: 'done', result: {} });
  }
  await h.drive();
  assert.equal(h.calls.length, 1);
  const view = await h.runner.current(h.run.topicId);
  assert.equal(view.usage.completions, 8); assert.equal(view.status, 'blocked'); assert.match(view.reason, /budget/i);
});
test('Safety: a competing poll does not fence the eighth in-flight completion', async t => {
  let release; const pending = new Promise(resolve => { release = resolve; });
  const h = await runnerFixture(t, 'Post', { writeStage: async input => { await pending; return h.writer(input); } });
  for (let i = 0; i < 7; i++) {
    const step = await h.store.claimStep(h.run.topicId, h.run.runId, { stage: 'evidence', scene: `prior-${i}`, inputDigest: studioDigest(i), dependencies: [], inputs: {}, billable: true });
    await h.store.finishStep(h.run.topicId, h.run.runId, step.key, { leaseId: step.leaseId, generation: step.generation, inputDigest: step.inputDigest, outputDigest: 'done', result: {} });
  }
  const tick = h.runner.tick();
  await new Promise(resolve => setImmediate(resolve));
  const { StudioRunner } = await import('../dist/modules/topics/studio-runner.js');
  await new StudioRunner(h.store, h.options).tick();
  const during = await h.read();
  release(); await tick;
  assert.equal(during.status, 'running');
  assert.equal((await h.read()).steps.find(s => s.scene === null).state, 'done');
});

test('AC-9 one-hour consent expiry prevents new model dispatch', async t => {
  const h = await runnerFixture(t); await h.runner.tick(); h.advance(3600000); await h.drive();
  assert.deepEqual(h.calls, ['evidence']);
  const view = await h.runner.current(h.run.topicId); assert.equal(view.status, 'blocked'); assert.match(view.reason, /consent/i);
});
test('AC-10 ambiguous completion blocks without replay even after restart', async t => {
  const h = await runnerFixture(t, 'Post', { writeStage: async () => { h.calls.push('uncertain'); throw new Error('private provider diagnostics'); } });
  await h.drive();
  const { StudioRunner } = await import('../dist/modules/topics/studio-runner.js'); await new StudioRunner(h.store, h.options).tick();
  assert.deepEqual(h.calls, ['uncertain']);
  const view = await h.runner.current(h.run.topicId); assert.equal(view.status, 'blocked'); assert.match(view.reason, /[Uu]ncertain/); assert.equal(JSON.stringify(view).includes('private provider'), false);
});
test('AC-11 transient safe failure receives at most two retries', async t => {
  const { StudioSafeTransientError } = await import('../dist/modules/topics/studio-runner.js');
  let attempts = 0;
  const h = await runnerFixture(t, 'Post', { writeStage: async () => { attempts++; throw new StudioSafeTransientError(); } });
  await h.drive(8);
  assert.equal(attempts, 3); assert.equal((await h.read()).steps[0].attempts, 3);
  const view = await h.runner.current(h.run.topicId); assert.equal(view.status, 'blocked'); assert.match(view.reason, /retry/i);
});
test('Safety: blocked writing retains exact citations and its source decision across restart', async t => {
  const citation = { id: 'c1', excerptId: 'local', claimId: null, title: 'Fixture source', citation: 'Synthetic catalog', quote: 'Exact fixture quote' };
  const h = await runnerFixture(t, 'Post', { writeStage: async () => ({ state: 'blocked', reason: 'source-decision', citations: [citation], nextAction: { kind: 'clarify', label: 'Choose conflicting sources' } }) });
  await h.runner.tick();
  const { StudioRunner } = await import('../dist/modules/topics/studio-runner.js');
  const view = await new StudioRunner(h.store, h.options).current(h.run.topicId);
  assert.deepEqual(view.citations, [citation]); assert.equal(view.nextAction.kind, 'clarify');
});

test('Safety: actual writing adapter uncertainty consumes once and requires renewed consent', async t => {
  let calls = 0;
  const h = await runnerFixture(t, 'Post', { writeStage: undefined, complete: async () => { calls++; throw new Error('synthetic uncertain timeout'); } });
  await h.drive(); assert.equal(calls, 1);
  const view = await h.runner.current(h.run.topicId); assert.equal(view.status, 'blocked'); assert.match(view.reason, /[Uu]ncertain/);
});

test('Safety: an online worker missing voice readiness cannot silently leave narration running', async t => {
  const h = await runnerFixture(t, 'Both'); await h.drive();
  h.runner.heartbeat({ version: 1, workerId: 'fixture', capabilities: { graphics: true } });
  const view = await h.runner.current(h.run.topicId);
  assert.equal(view.status, 'blocked'); assert.match(view.reason, /voice/); assert.equal(view.worker.online, true); assert.ok(view.candidates.post);
  assert.equal(await h.runner.claimJob(), null);
});

test('AC-12 restart skips completed step keys and uses frozen preparation', async t => {
  const h = await runnerFixture(t); await h.runner.tick();
  const first = (await h.read()).steps[0];
  const { StudioRunner } = await import('../dist/modules/topics/studio-runner.js');
  const restarted = new StudioRunner(h.store, h.options);
  for (let i = 0; i < 4; i++) await restarted.tick();
  assert.deepEqual(h.calls, ['evidence', 'brief', 'post']);
  assert.deepEqual((await h.read()).steps[0], first);
  assert.equal((await h.read()).preparation.provider.modelId, 'one');
});
test('AC-15 changed source fences next runner commit', async t => {
  const h = await runnerFixture(t, 'Post', { writeStage: async input => {
    await h.store.addSource(h.run.topicId, { kind: 'citation', value: 'Changed synthetic source' });
    return h.writer(input);
  } });
  await h.runner.tick(); await h.runner.tick();
  const run = await h.read(); assert.equal(run.candidates.length, 0); assert.equal(run.steps[0].state, 'running');
  assert.deepEqual(h.calls, ['evidence']);
  assert.equal((await h.runner.current(h.run.topicId)).status, 'blocked');
});

test('Safety: local production completes five takes, visuals, alignments and one pinned render', async t => {
  const h = await runnerFixture(t, 'Video'); await h.drive();
  h.runner.heartbeat({ version: 1, workerId: 'fixture', capabilities: { voice: true, graphics: true, aligner: true, ffmpeg: true } });
  const jobs = [];
  for (let i = 0; i < 16; i++) {
    const job = await h.runner.claimJob(); assert.ok(job); jobs.push(job);
    assert.equal(await h.runner.claimJob(), null, 'only one active generation per topic');
    const identity = { version: job.version, jobId: job.jobId, leaseId: job.leaseId, step: job.step, inputDigest: job.inputDigest };
    assert.equal(await h.runner.renewJob({ ...identity, inputDigest: '0'.repeat(64) }), false);
    assert.equal(await h.runner.renewJob(identity), true);
    const result = job.step === 'narration' ? { audio: TINY_AUDIO } : job.step === 'visuals' ? { clip: syntheticMp4().toString('base64') } : job.step === 'alignment' ? { seconds: 4, cues: [{ start: 0, end: 1, text: job.payload.line }] } : { mp4: syntheticMp4().toString('base64'), vtt: Buffer.from(syntheticVtt()).toString('base64'), srt: Buffer.from('1\n00:00:00,000 --> 00:00:01,000\nFixture').toString('base64'), cover: studioCover() };
    assert.equal(await h.runner.finishJob({ ...identity, result }), true);
    assert.equal(await h.runner.finishJob({ ...identity, result }), false, 'duplicate finish is stale');
  }
  assert.deepEqual(jobs.map(j => j.step), [...Array(5).fill('narration'), ...Array(5).fill('visuals'), ...Array(5).fill('alignment'), 'render']);
  assert.equal(jobs[0].payload.voice, 'Puck'); assert.equal(jobs[0].payload.speed, 95);
  assert.equal(jobs[5].payload.label, 'Illustration');
  assert.equal(jobs[10].inputs[0].base64, TINY_AUDIO);
  assert.equal(jobs[15].inputs.length, 10); assert.equal(jobs[15].payload.board.scenes[4].line, 'five.');
  assert.equal(jobs[15].payload.board.scenes[4].caption, '[0.00] five.');
  assert.equal(studioDigest((await h.read()).steps.find(s => s.stage === 'render').inputs), jobs[15].inputDigest);
  await h.runner.tick(); assert.equal((await h.runner.current(h.run.topicId)).status, 'review');
});

test('US-007 AC-14 alignment extends and pins scene seconds without shortening existing scenes', async t => {
  const h = await runnerFixture(t, 'Video', { writeStage: async input => {
    const result = await h.writer(input);
    if (result.candidate?.output === 'Video') result.candidate.storyboard.scenes[0].line = 'Start here. Finish completely.';
    return result;
  } }); await h.drive();
  h.runner.heartbeat({ version: 1, workerId: 'fixture', capabilities: { voice: true, graphics: true, aligner: true, ffmpeg: true } });
  for (let i = 0; i < 15; i++) {
    const job = await h.runner.claimJob(); assert.ok(job);
    const result = job.step === 'narration' ? { audio: TINY_AUDIO } : job.step === 'visuals' ? { clip: syntheticMp4().toString('base64') } : {
      seconds: job.scene === 'Hook' ? 6 : 2,
      cues: job.scene === 'Hook' ? [{ start: 0, end: 5.2, text: 'Start here.' }, { start: 5.2, end: 6, text: 'Finish completely.' }] : [{ start: 0, end: 2, text: job.payload.line }],
    };
    assert.equal(await h.runner.finishJob({ version: 1, jobId: job.jobId, leaseId: job.leaseId, step: job.step, inputDigest: job.inputDigest, result }), true);
  }
  const render = await h.runner.claimJob(); assert.equal(render.step, 'render');
  assert.deepEqual(render.payload.board.scenes.map(s => s.seconds), [6, 4, 4, 4, 4]);
  const pinned = (await h.read()).steps.find(s => s.stage === 'render');
  assert.deepEqual(pinned.inputs.payload.board, render.payload.board);
  assert.equal(studioDigest(pinned.inputs), render.inputDigest);
  assert.deepEqual(render.payload.board.scenes.map(s => s.caption), ['[0.00] Start here.\n[5.20] Finish completely.', '[0.00] two', '[0.00] three', '[0.00] four', '[0.00] five.']);
});

test('Safety: alignment missing the ending blocks the candidate rather than rendering', async t => {
  const h = await runnerFixture(t, 'Video'); await h.drive();
  h.runner.heartbeat({ version: 1, workerId: 'fixture', capabilities: { voice: true, graphics: true, aligner: true, ffmpeg: true } });
  let job;
  for (let i = 0; i < 11; i++) {
    job = await h.runner.claimJob(); assert.ok(job);
    if (job.step === 'alignment') break;
    await h.runner.finishJob({ version: 1, jobId: job.jobId, leaseId: job.leaseId, step: job.step, inputDigest: job.inputDigest, result: job.step === 'narration' ? { audio: TINY_AUDIO } : { clip: syntheticMp4().toString('base64') } });
  }
  assert.equal(await h.runner.finishJob({ version: 1, jobId: job.jobId, leaseId: job.leaseId, step: 'alignment', inputDigest: job.inputDigest, result: { seconds: 4, cues: [{ start: 0, end: 1, text: 'wrong words' }] } }), false);
  assert.equal((await h.runner.current(h.run.topicId)).status, 'blocked');
});

test('Safety: worker leases expire and stop fences a known late result', async t => {
  const h = await runnerFixture(t, 'Video'); await h.drive();
  const beat = () => h.runner.heartbeat({ version: 1, workerId: 'fixture', capabilities: { voice: true } }); beat();
  const first = await h.runner.claimJob(); const identity = { version: 1, jobId: first.jobId, leaseId: first.leaseId, step: first.step, inputDigest: first.inputDigest };
  h.advance(45000); beat();
  assert.equal(await h.runner.finishJob({ ...identity, result: { audio: TINY_AUDIO } }), false);
  const second = await h.runner.claimJob(); assert.equal(second.jobId, first.jobId); assert.notEqual(second.leaseId, first.leaseId);
  const current = await h.read(); await h.store.stopRun(current.topicId, current.runId, current.version);
  assert.equal(await h.runner.finishJob({ ...identity, leaseId: second.leaseId, result: { audio: TINY_AUDIO } }), false);
});
