import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { createApp } from '../dist/app-wiring.js';
import { TOPIC_STORE } from '../dist/modules/topics/topic-store.js';
import { AiService } from '../dist/modules/ai/ai.service.js';
import { StudioRunner } from '../dist/modules/topics/studio-runner.js';
import { StudioPrepareService } from '../dist/modules/topics/studio-prepare.js';
import { freezeBrief } from './revision-cases.mjs';
import { tinyFlacBase64 } from './narration-flac.mjs';
import { syntheticMp4, syntheticVtt } from './preview-lease-cases.mjs';
import { studioCover, decideExample } from './studio-fixtures.mjs';

const pace = { text: 'Slow down scene three', targets: ['narration'] };
const shared = { text: 'Change the shared claim to 650 KB', targets: ['brief'] };
const active = run => run.steps.filter(s => !s.invalidated);
async function fixture(t, format = 'Both') {
  delete process.env.VEYRA_DATABASE_URL;
  const app = await createApp();
  const runner = app.get(StudioRunner);
  // Drive ticks manually. Destroying the runner permanently stops new work.
  t.mock.method(runner, 'onModuleInit', () => {});
  await app.init(); t.after(() => app.close());
  app.get(AiService).options = () => ({ pairs: [{ provider: 'fixture', modelId: 'one' }] });
  const store = app.get(TOPIC_STORE);
  let time = Date.now();
  store.clock = () => new Date(time); runner.now = () => time; app.get(StudioPrepareService).now = () => time;
  const inject = (method, url, payload, headers = {}) => app.getHttpAdapter().getInstance().inject({ method, url, payload, headers: { 'content-type': 'application/json', ...headers } });
  const topic = { id: randomUUID(), title: 'Synthetic compression', format, ...(format === 'Post' ? {} : { style: 'Simple' }) };
  await store.insert(topic);
  const source = await store.addSource(topic.id, { id: randomUUID(), kind: 'citation', value: 'Synthetic source' });
  const claim = await store.addClaim(topic.id, { id: randomUUID(), sourceId: source.id, text: 'Synthetic compression saves space.', status: 'open' });
  await store.setClaimStatus(topic.id, claim.id, 'verified');
  const brief = await freezeBrief(store, topic.id, 'Synthetic direction');
  if (format !== 'Video') {
    const saved = await store.saveRevision(topic.id, 'Post', { snapshotId: brief.id, expectedHeadId: null, text: 'Human-edited paired Post.' });
    assert.equal(saved.history[0].revision.text, 'Human-edited paired Post.');
  }
  const base = `/topics/${topic.id}/studio`;
  const p = await inject('POST', `${base}/prepare`, {}); assert.equal(p.statusCode, 200, p.body);
  const started = await inject('POST', `${base}/runs`, { requestId: randomUUID(), token: p.json().data.token, consent: true });
  assert.equal(started.statusCode, 200, started.body);
  const runId = started.json().data.runId;
  const read = () => store.readRun(topic.id, runId);
  const calls = [];
  runner.writer = async input => {
    calls.push(input);
    const evidence = { assertions: [{ kind: 'factual', text: 'Fixture fact.', citations: ['c1'] }], citations: [] };
    const base = { ...input.metadata, citations: [] };
    const candidate = input.stage === 'evidence' ? null : input.stage === 'brief' ? { ...base, shape: 2, output: 'Brief', brief: { audience: 'Readers', question: 'Why?', answer: 'Fact', example: 'Example', evidence: evidence.assertions } } : input.stage === 'post' ? { ...base, shape: 2, output: 'Post', blocks: evidence.assertions, short: 'One two three four five.', shortBlocks: evidence.assertions } : { ...base, shape: 2, output: 'Video', short: 'One two three four five.', shortBlocks: evidence.assertions, shortCitationOwner: 'Video', sceneCitations: [['c1'], ['c1'], ['c1'], ['c1'], ['c1']], storyboard: { style: 'Simple', scenes: ['One', 'two', 'three', 'four', 'five.'].map(line => ({ line, seconds: 4, caption: line, note: '' })) } };
    return { state: 'done', evidence, candidate };
  };
  const drive = async (n = 5) => { for (let i = 0; i < n; i++) { await runner.tick(); await decideExample(store, topic.id, runId); } };
  runner.heartbeat({ version: 1, workerId: 'fixture', capabilities: { voice: true, graphics: true, aligner: true, ffmpeg: true } });
  const finish = async job => {
    const result = job.step === 'narration' ? { audio: tinyFlacBase64() } : job.step === 'visuals' ? { clip: syntheticMp4().toString('base64') } : job.step === 'alignment' ? { seconds: 4, cues: [{ start: 0, end: 1, text: job.payload.line }] } : { mp4: syntheticMp4().toString('base64'), vtt: Buffer.from(syntheticVtt()).toString('base64'), srt: Buffer.from('1\n00:00:00,000 --> 00:00:01,000\nFixture').toString('base64'), cover: studioCover() };
    assert.equal(await runner.finishJob({ version: 1, jobId: job.jobId, leaseId: job.leaseId, step: job.step, inputDigest: job.inputDigest, result }), true);
  };
  const media = async () => { const jobs = []; for (let i = 0; i < 20; i++) { const j = await runner.claimJob(); if (!j) break; jobs.push(j); await finish(j); } await drive(1); return jobs; };
  const preview = async change => {
    const r = await inject('POST', `${base}/prepare`, { runId, ...(change ? { change } : {}) });
    assert.equal(r.statusCode, 200, r.body); return r.json().data;
  };
  const action = async (kind, extra = {}, version) => inject('POST', `${base}/runs/${runId}/actions`, { kind, requestId: randomUUID(), expectedVersion: version ?? (await read()).version, ...extra });
  const revise = async change => { const p = await preview(change); const r = await action('revise', { token: p.token, change }); assert.equal(r.statusCode, 200, r.body); return r; };
  return { app, runner, store, topic, base, runId, read, calls, inject, drive, finish, media, preview, action, revise, advance: ms => { time += ms; } };
}

test('US-008 AC-1 pace preview names only scene three, timing, render and package', async t => {
  const h = await fixture(t); await h.drive(); await h.media(); const before = await h.read();
  const p = await h.preview(pace);
  assert.deepEqual(p.change.change, pace);
  assert.deepEqual(p.change.affected.map(a => [a.output, a.stages]), [['Video', ['narration', 'alignment', 'render']]]);
  assert.match(p.change.affected[0].reason, /scene 3.*timing.*render.*package/i);
  assert.ok(p.disclosure.inputs.includes('change-instructions'));
  assert.deepEqual(await h.read(), before, 'preparation is read only');
});
test('US-008 AC-2 ambiguous text asks for clarification without dispatch', async t => {
  const h = await fixture(t); const p = await h.preview({ text: 'Make it better', targets: ['narration'] });
  assert.equal(p.change, null); assert.ok(p.blockers.some(b => b.code === 'clarification' && b.nextAction.kind === 'clarify'));
  assert.equal((await h.action('revise', { token: p.token, change: { text: 'Make it better', targets: ['narration'] } })).statusCode, 400);
  await h.action('stop'); await h.drive(); assert.equal(h.calls.length, 0);
});
test('US-008 AC-3 StudioChanges rejects targets beyond prepared scope', async t => {
  const h = await fixture(t); await h.drive(); const p = await h.preview(pace); const before = await h.read();
  const r = await h.action('revise', { token: p.token, change: { ...pace, targets: ['narration', 'post'] } });
  assert.equal(r.statusCode, 400, r.body); assert.deepEqual(await h.read(), before);
});
test('US-008 AC-4 revise without fresh consent is 400', async t => {
  const h = await fixture(t); const r = await h.action('revise', { change: pace });
  assert.equal(r.statusCode, 400, r.body);
});
test('US-008 AC-5 pace reruns only named audio and dependents, preserving four digests', async t => {
  const h = await fixture(t); await h.drive(); await h.media(); const before = await h.read();
  await h.revise(pace); const jobs = await h.media();
  assert.deepEqual(jobs.map(j => [j.step, j.scene]), [['narration', 'Change'], ['alignment', 'Change'], ['render', null]]);
  assert.equal(jobs[0].payload.speed, 90);
  const after = await h.read();
  for (const old of before.steps.filter(s => s.stage === 'narration' && s.scene !== 'Change')) {
    assert.deepEqual(active(after).find(s => s.key === old.key), old);
    assert.equal(active(after).find(s => s.key === old.key).outputDigest, old.outputDigest);
  }
  assert.deepEqual(after.candidates, before.candidates, 'pace never replaces the writing candidates');
  assert.ok(after.steps.some(s => s.key === before.steps.find(s => s.stage === 'render').key && s.invalidated));
  assert.equal((await h.runner.current(h.topic.id)).stages.find(s => s.stage === 'narration').completed, 5);
});
test('US-008 AC-6 pace preserves the human paired Post head and candidate', async t => {
  const h = await fixture(t); await h.drive(); const head = await h.store.readRevisions(h.topic.id, 'Post');
  const post = (await h.read()).candidates.find(c => c.output === 'Post');
  await h.revise(pace); await h.drive();
  assert.deepEqual(await h.store.readRevisions(h.topic.id, 'Post'), head);
  assert.deepEqual((await h.runner.current(h.topic.id)).candidates.post, post);
  assert.equal(h.calls.filter(c => c.stage === 'post').length, 1);
});
test('US-008 AC-7 a shared claim invalidates both dependent outputs, retaining history', async t => {
  const h = await fixture(t); await h.drive(); await h.media(); const before = await h.read();
  const p = await h.preview(shared); assert.deepEqual(p.change.affected.map(a => a.output), ['Brief', 'Post', 'Video']);
  const r = await h.action('revise', { token: p.token, change: shared }); assert.equal(r.statusCode, 200, r.body);
  assert.equal(r.json().data.candidates.post, null); assert.equal(r.json().data.candidates.video, null);
  assert.equal(active(await h.read()).length, 0);
  await h.drive(); assert.deepEqual(h.calls.map(c => c.stage), ['evidence', 'brief', 'post', 'storyboard', 'evidence', 'brief', 'post', 'storyboard']);
  assert.deepEqual((await h.read()).candidates.slice(0, before.candidates.length), before.candidates);
  assert.deepEqual(h.calls.at(-1).preparation.change.change, shared);
});
test('US-008 AC-8 stale action expectedVersion is 409, with no mutation', async t => {
  const h = await fixture(t); await h.drive(1); const before = await h.read();
  const r = await h.action('stop', {}, before.version - 1); assert.equal(r.statusCode, 409, r.body);
  assert.deepEqual(await h.read(), before);
});
test('US-008 AC-9 stop/resume with valid consent skips completed step keys', async t => {
  const h = await fixture(t, 'Post'); await h.drive(1); const first = (await h.read()).steps[0];
  assert.equal((await h.action('stop')).statusCode, 200);
  const resumed = await h.action('resume'); assert.equal(resumed.statusCode, 200, resumed.body); assert.equal(resumed.json().data.status, 'queued');
  await h.drive(); assert.deepEqual(h.calls.map(c => c.stage), ['evidence', 'brief', 'post']);
  assert.deepEqual(active(await h.read())[0], first);
});
test('US-008 AC-10 no new worker or model jobs after stop; late finish is fenced', async t => {
  const h = await fixture(t); await h.drive(); const job = await h.runner.claimJob(); assert.ok(job);
  const stopped = await h.action('stop'); assert.equal(stopped.statusCode, 200, stopped.body);
  const before = await h.read(); const count = h.calls.length;
  await h.drive(); assert.equal(await h.runner.claimJob(), null); assert.equal(h.calls.length, count);
  assert.equal(await h.runner.finishJob({ version: 1, jobId: job.jobId, leaseId: job.leaseId, step: job.step, inputDigest: job.inputDigest, result: { audio: tinyFlacBase64() } }), false);
  assert.deepEqual(await h.read(), before);
});
test('US-008 AC-10 stop racing a claimed model attempt prevents dispatch', async t => {
  const h = await fixture(t, 'Post'); const original = h.store.claimStep.bind(h.store);
  h.store.claimStep = async (...args) => {
    const step = await original(...args); const run = await h.read();
    await h.store.stopRun(run.topicId, run.runId, run.version); return step;
  };
  await h.drive(1); assert.equal(h.calls.length, 0);
});
test('US-008 AC-10 stop racing a worker claim returns no new job', async t => {
  const h = await fixture(t); await h.drive(); const original = h.store.claimStep.bind(h.store);
  h.store.claimStep = async (...args) => {
    const step = await original(...args); const run = await h.read();
    await h.store.stopRun(run.topicId, run.runId, run.version); return step;
  };
  assert.equal(await h.runner.claimJob(), null);
});
test('US-008 AC-11 current and actions cannot access a foreign topic run', async t => {
  const h = await fixture(t); const foreign = randomUUID();
  await h.store.insert({ id: foreign, title: 'Other synthetic topic', format: 'Post' });
  assert.equal((await h.inject('GET', `/topics/${foreign}/studio/current`)).statusCode, 404);
  const r = await h.inject('POST', `/topics/${foreign}/studio/runs/${h.runId}/actions`, { kind: 'stop', requestId: randomUUID(), expectedVersion: 1 });
  assert.equal(r.statusCode, 404, r.body);
});
test('US-008 AC-12 finish rejects browser Origin before runner dispatch', async t => {
  const h = await fixture(t); let finishes = 0; h.runner.finishJob = async () => { finishes++; return true; };
  const r = await h.inject('POST', '/studio-jobs/finish', {}, { origin: 'http://localhost:3000' });
  assert.equal(r.statusCode, 403, r.body); assert.equal(finishes, 0);
});
test('US-008 AC-13 revise before confirmed scope makes zero model calls', async t => {
  const h = await fixture(t); await h.drive(); const count = h.calls.length;
  const p = await h.preview(pace); assert.equal(h.calls.length, count);
  const r = await h.action('revise', { token: p.token, change: shared }); assert.equal(r.statusCode, 400, r.body);
  await h.drive(); assert.equal(h.calls.length, count);
});

test('Recovery safety: receipts replay, changed payload conflicts, and previews bind run version', async t => {
  const h = await fixture(t); const before = await h.read();
  const payload = { kind: 'stop', requestId: randomUUID(), expectedVersion: before.version };
  const url = `${h.base}/runs/${h.runId}/actions`;
  const first = await h.inject('POST', url, payload); assert.equal(first.statusCode, 200, first.body);
  assert.deepEqual((await h.inject('POST', url, payload)).json(), first.json());
  assert.equal((await h.inject('POST', url, { ...payload, kind: 'resume' })).statusCode, 409);
  const p = await h.preview(pace); await h.action('resume');
  assert.equal((await h.action('revise', { token: p.token, change: pace })).statusCode, 409);
});
test('Recovery safety: changed inputs need a fresh preview and fence old steps and edited heads', async t => {
  const h = await fixture(t, 'Post'); await h.drive(); await h.action('stop');
  const revisions = await h.store.readRevisions(h.topic.id, 'Post'); const old = revisions.history[0].revision;
  const saved = await h.store.saveRevision(h.topic.id, 'Post', { snapshotId: old.snapshotId, expectedHeadId: old.id, text: 'New human edit.' });
  assert.equal((await h.action('resume')).statusCode, 409);
  const p = await h.preview(); const r = await h.action('resume', { token: p.token }); assert.equal(r.statusCode, 200, r.body);
  assert.equal(active(await h.read()).length, 0);
  assert.equal((await h.read()).heads.Post, saved.history[0].revision.id);
  await h.drive(); assert.equal((await h.runner.current(h.topic.id)).status, 'review');
});

test('Recovery safety: expired consent requires fresh preview, preserving completed digests', async t => {
  const h = await fixture(t, 'Post'); await h.drive(1); const first = (await h.read()).steps[0];
  await h.action('stop'); h.advance(3600000);
  assert.equal((await h.action('resume')).statusCode, 409);
  const expired = await h.preview(); h.advance(600000);
  assert.equal((await h.action('resume', { token: expired.token })).statusCode, 409);
  const p = await h.preview(); assert.equal((await h.action('resume', { token: p.token })).statusCode, 200);
  await h.drive(); assert.deepEqual(active(await h.read())[0], first);
  assert.equal((await h.runner.current(h.topic.id)).usage.completions, 2, 'fresh consent counts only new completions');
});
test('Recovery safety: unrecognized compound instructions and preference widening need clarification', async t => {
  const h = await fixture(t); await h.drive();
  const p = await h.preview({ text: 'Slow down scene three and rewrite the Post', targets: ['narration'] });
  assert.equal(p.change, null); assert.ok(p.blockers.some(b => b.code === 'clarification'));
  const r = await h.inject('POST', `${h.base}/prepare`, { runId: h.runId, change: pace, preferences: { voice: 'Heart' } });
  assert.equal(r.statusCode, 400, r.body);
});
test('Recovery safety: late model failures cannot block a freshly revised generation', async t => {
  const h = await fixture(t, 'Post');
  let release; const waiting = new Promise(resolve => { release = resolve; });
  h.runner.writer = async () => { await waiting; throw new Error('synthetic uncertain result'); };
  const pending = h.runner.tick(); await new Promise(resolve => setImmediate(resolve));
  assert.equal((await h.action('stop')).statusCode, 200);
  assert.equal((await h.action('resume')).statusCode, 409, 'in-flight billable work needs renewed consent');
  const p = await h.preview(); assert.equal((await h.action('resume', { token: p.token })).statusCode, 200);
  const renewed = await h.read(); release(); await pending;
  assert.deepEqual(await h.read(), renewed);
});
test('Recovery safety: tokens cannot start or revise a different scope; retries survive later polls', async t => {
  const h = await fixture(t); await h.drive(); const p = await h.preview(pace);
  assert.equal((await h.inject('POST', `${h.base}/runs`, { token: p.token, requestId: randomUUID(), consent: true })).statusCode, 400);
  const payload = { kind: 'revise', expectedVersion: (await h.read()).version, requestId: randomUUID(), token: p.token, change: pace };
  const url = `${h.base}/runs/${h.runId}/actions`; const first = await h.inject('POST', url, payload);
  assert.equal(first.statusCode, 200, first.body); await h.media();
  assert.deepEqual((await h.inject('POST', url, payload)).json(), first.json());
  assert.equal((await h.inject('POST', url, { ...payload, change: shared })).statusCode, 409);
});
test('Recovery safety: stopped progress offers one resume action and malformed actions never dispatch', async t => {
  const h = await fixture(t); const before = await h.read();
  for (const extra of [{ expectedVersion: 0 }, { expectedVersion: 1.5 }, { requestId: 'bad' }, { kind: 'save' }, { extra: true }, { kind: 'revise', token: 'bad', change: pace }]) {
    const r = await h.action('stop', extra); assert.equal(r.statusCode, 400, r.body);
  }
  assert.deepEqual(await h.read(), before);
  assert.equal((await h.action('stop')).statusCode, 200);
  const view = (await h.inject('GET', `${h.base}/current`)).json().data;
  assert.equal(view.nextAction.kind, 'resume');
});

test('US-008 AC-9 recovery after changed inputs dispatches the real writing adapter', async t => {
  const { writeStage } = await import('../dist/modules/ai/studio-writing.js');
  const h = await fixture(t, 'Post');
  await h.drive();
  await h.action('stop');
  // A manual edit changes the saved head, so recovery needs a fresh preview.
  const head = (await h.store.readRevisions(h.topic.id, 'Post')).history[0].revision;
  await h.store.saveRevision(h.topic.id, 'Post', { snapshotId: head.snapshotId, expectedHeadId: head.id, text: 'Manual edit before recovery.' });
  const preview = await h.preview();
  assert.ok(preview.change?.affected.length, 'the synthetic recovery scope is disclosed');
  assert.deepEqual(preview.change.affected[0].output, 'Brief');
  assert.ok(preview.disclosure.inputs.includes('change-instructions'), 'recovery instructions are disclosed before consent');
  const resumed = await h.action('resume', { token: preview.token });
  assert.equal(resumed.statusCode, 200, resumed.body);
  assert.equal(resumed.json().data.status, 'queued');
  // The real writer validates the disclosed recovery instructions instead of
  // refusing the dispatched step as an unconsented change.
  const claim = (await h.store.research(h.topic.id)).claims[0];
  const quote = claim.text;
  const fact = text => ({ kind: 'factual', text, citations: ['c1'] });
  const envelope = { citations: [{ id: 'c1', excerptId: claim.id, quote }], conflicts: [], comparison: null };
  const prompts = [];
  h.runner.writer = async input => {
    const value = input.stage === 'evidence' ? { ...envelope, assertions: [fact(quote)] }
      : input.stage === 'brief' ? { ...envelope, brief: { audience: 'Readers', question: 'Does it save space?', answer: fact(quote), example: fact(quote), evidence: [fact(quote)] } }
        : { ...envelope, blocks: [fact(quote)], short: [fact(quote)] };
    return writeStage(input, async request => { prompts.push({ stage: input.stage, prompt: request.prompt }); return { text: JSON.stringify(value), stopReason: 'stop' }; });
  };
  await h.drive();
  assert.deepEqual(prompts.map(item => item.stage), ['evidence', 'brief', 'post']);
  assert.match(prompts[0].prompt, /Recover against current inputs/);
  const run = await h.read();
  assert.equal(run.status, 'review');
  assert.ok(run.candidates.some(candidate => candidate.output === 'Post'));
  assert.equal(run.reason, null);
});

test('a named example is one short line and nothing else', async t => {
  const h = await fixture(t); await h.runner.tick(); await h.runner.tick();
  const candidateId = (await h.inject('GET', `${h.base}/current`)).json().data.example.candidateId;
  for (const extra of [{ decision: 'wish' }, { decision: 'wish', wish: '' }, { decision: 'wish', wish: ' padded ' }, { decision: 'wish', wish: 'two\nlines' }, { decision: 'wish', wish: 'x'.repeat(81) }, { decision: 'wish', wish: 3 },
    { decision: 'answer' }, { decision: 'answer', answer: 'x'.repeat(201) }, { decision: 'answer', answer: 'ok', wish: 'a parcel' }, { decision: 'answer', fix: '' }, { decision: 'answer', answer: 'ok', fix: 'two\nlines' }, { decision: 'use', fix: 'ok' }, { decision: 'use', wish: 'a parcel' }, { decision: 'other' }]) assert.equal((await h.action('example', { candidateId, ...extra })).statusCode, 400, JSON.stringify(extra));
  const sent = await h.action('example', { candidateId, decision: 'wish', wish: 'a parcel' });
  assert.equal(sent.statusCode, 200, sent.body); assert.equal((await h.read()).wantedExample, 'a parcel');
});

test('US-012 AC-4 two renders of one run never share a candidate file URL', async t => {
  const h = await fixture(t); await h.drive(); await h.media();
  const first = (await h.inject('GET', `${h.base}/current`)).json().data;
  const firstRender = first.renderJobId;
  assert.ok(firstRender);
  const firstVideo = first.files.find(f => f.name === 'video.mp4');
  assert.equal(firstVideo.href, `/api/topics/${h.topic.id}/studio/runs/${h.runId}/files/video.mp4?render=${firstRender}`);
  assert.equal((await h.inject('GET', `/topics/${h.topic.id}/studio/runs/${h.runId}/files/video.mp4?render=${firstRender}`)).statusCode, 200);
  // A pace revision replaces the active render inside the same run.
  await h.revise(pace);
  const jobs = await h.media();
  const render = jobs.find(job => job.step === 'render');
  assert.ok(render);
  assert.notEqual(render.jobId, firstRender);
  const second = (await h.inject('GET', `${h.base}/current`)).json().data;
  assert.equal(second.renderJobId, render.jobId);
  const secondVideo = second.files.find(f => f.name === 'video.mp4');
  assert.notEqual(secondVideo.href, firstVideo.href, 'the URL names the new render, not the same bytes location');
  assert.equal((await h.inject('GET', `/topics/${h.topic.id}/studio/runs/${h.runId}/files/video.mp4?render=${render.jobId}`)).statusCode, 200);
  // An old review page asking for its URL receives no bytes, never the newest render.
  for (const name of ['video.mp4', 'cover.png', 'captions.vtt', 'captions.srt']) {
    assert.equal((await h.inject('GET', `/topics/${h.topic.id}/studio/runs/${h.runId}/files/${name}?render=${firstRender}`)).statusCode, 404, name);
    assert.equal((await h.inject('GET', `/topics/${h.topic.id}/studio/runs/${h.runId}/files/${name}?render=${render.jobId}`)).statusCode, 200, name);
  }
});

const videoOf = run => run.candidates.findLast(c => c.output === 'Video');
const postOf = run => run.candidates.findLast(c => c.output === 'Post');
test('correcting one spoken line records only that scene again and asks no AI', async t => {
  const h = await fixture(t); await h.drive(); await h.media(); await h.drive(1);
  const before = await h.read(); assert.equal(before.status, 'review'); const asked = h.calls.length;
  // Long after the consent ran out, a correction is still the creator's own act.
  h.advance(2 * 3_600_000); h.runner.heartbeat({ version: 1, workerId: 'fixture', capabilities: { voice: true, graphics: true, aligner: true, ffmpeg: true } });
  const body = { candidateId: videoOf(before).id, part: 'scene', index: 2, text: 'Three, said better.' };
  const r = await h.action('edit', body); assert.equal(r.statusCode, 200, r.body);
  assert.equal(r.json().data.candidates.video.storyboard.scenes[2].line, 'Three, said better.');
  const jobs = await h.media(); await h.drive(1);
  assert.deepEqual(jobs.map(j => [j.step, j.scene]), [['narration', 'Change'], ['alignment', 'Change'], ['render', null]]);
  assert.equal(jobs[0].payload.line, 'Three, said better.');
  const after = await h.read();
  assert.equal(after.status, 'review'); assert.equal(h.calls.length, asked);
  assert.deepEqual(after.candidates.slice(0, before.candidates.length), before.candidates, 'earlier versions stay');
  assert.equal(postOf(after).short, videoOf(after).short);
  assert.equal((await h.action('edit', { ...body, text: 'Late.' })).statusCode, 409, 'the version the creator read is no longer current');
});
test('correcting a paragraph changes only the post and starts no work', async t => {
  const h = await fixture(t); await h.drive(); await h.media(); await h.drive(1); const before = await h.read();
  const r = await h.action('edit', { candidateId: postOf(before).id, part: 'paragraph', index: 0, text: 'Corrected fact.' });
  assert.equal(r.statusCode, 200, r.body);
  const after = await h.read();
  assert.equal(after.status, 'review'); assert.equal(after.generation, before.generation);
  assert.deepEqual(after.steps, before.steps); assert.equal(videoOf(after).id, videoOf(before).id);
  assert.equal(postOf(after).blocks[0].text, 'Corrected fact.');
  assert.deepEqual(await h.media(), []);
});
test('a post is not corrected before the script that would be written from it', async t => {
  const h = await fixture(t);
  for (let i = 0; i < 5 && !postOf(await h.read()); i++) await h.drive(1);
  assert.ok(postOf(await h.read()), 'Post candidate should be ready before writing the script');
  const run = await h.read(); assert.equal(videoOf(run), undefined);
  const paragraph = { candidateId: postOf(run).id, part: 'paragraph', index: 0, text: 'First line.\nSecond line.' };
  assert.equal((await h.action('edit', paragraph)).statusCode, 409);
  await h.drive();
  const r = await h.action('edit', paragraph); assert.equal(r.statusCode, 200, r.body);
  assert.equal(postOf(await h.read()).blocks[0].text, 'First line.\nSecond line.', 'a paragraph keeps its line breaks');
});
test('a scene blocked by the speech check continues once its line is corrected', async t => {
  const h = await fixture(t, 'Video'); await h.drive();
  for (let job; (job = await h.runner.claimJob());) {
    if (job.step !== 'alignment') { await h.finish(job); continue; }
    assert.equal(await h.runner.finishJob({ version: 1, jobId: job.jobId, leaseId: job.leaseId, step: job.step, inputDigest: job.inputDigest, error: 'speech' }), true);
  }
  const before = await h.read(); assert.equal(before.status, 'blocked');
  const r = await h.action('edit', { candidateId: videoOf(before).id, part: 'scene', index: 0, text: 'Said another way.' });
  assert.equal(r.statusCode, 200, r.body);
  await h.media(); await h.drive(1); assert.equal((await h.read()).status, 'review');
});
test('a correction is checked, replayed once and refused on a stopped run', async t => {
  const h = await fixture(t); await h.drive(); const run = await h.read();
  const good = { candidateId: videoOf(run).id, part: 'scene', index: 0, text: 'New first line.' };
  for (const bad of [{ part: 'cover' }, { index: -1 }, { index: 1.5 }, { index: '0' }, { text: '' }, { text: ' padded ' }, { text: 'two\nlines' }, { text: 'x'.repeat(2001) }, { candidateId: 'x' }, { extra: true }]) {
    assert.equal((await h.action('edit', { ...good, ...bad })).statusCode, 400, JSON.stringify(bad).slice(0, 60));
  }
  assert.equal((await h.action('edit', { ...good, candidateId: postOf(run).id })).statusCode, 409);
  const requestId = randomUUID(), expectedVersion = run.version;
  const send = () => h.inject('POST', `${h.base}/runs/${h.runId}/actions`, { kind: 'edit', requestId, expectedVersion, ...good });
  const first = await send(); assert.equal(first.statusCode, 200, first.body);
  assert.deepEqual((await send()).json(), first.json());
  assert.equal((await h.read()).candidates.length, run.candidates.length + 2);
  await h.action('stop');
  assert.equal((await h.action('edit', { ...good, candidateId: videoOf(await h.read()).id, text: 'After stop.' })).statusCode, 409);
});

test('correcting a drawing redraws only that scene and never swaps it for library footage', async t => {
  const h = await fixture(t); await h.drive(); await h.media(); await h.drive(1);
  const before = await h.read(); const asked = h.calls.length;
  const image = await h.store.importMedia(h.topic.id, { name: 'Reviewed cover.png', mime: 'image/png', rights: 'Original', approved: true, base64: studioCover() });
  assert.ok(image && !('conflict' in image));
  const words = { title: 'My title', subtitle: 'My subtitle', items: [] };
  const body = { candidateId: videoOf(before).id, part: 'drawing', index: 1, words };
  for (const bad of [{ words: { ...words, title: 'x'.repeat(41) } }, { words: { ...words, extra: 1 } }, { words: { ...words, title: 'a\nb' } }, { words: { ...words, title: ' a' } }, { words: { ...words, items: 'x' } }, { words: undefined }, { text: 'both' }]) {
    assert.equal((await h.action('edit', { ...body, ...bad })).statusCode, 400, JSON.stringify(bad).slice(0, 60));
  }
  const r = await h.action('edit', body); assert.equal(r.statusCode, 200, r.body);
  const jobs = await h.media(); await h.drive(1);
  assert.deepEqual(jobs.map(j => [j.step, j.scene]), [['visuals', 'Setup'], ['render', null]]);
  assert.equal(jobs[0].payload.asset, null);
  assert.deepEqual(jobs[0].payload.graphic, { layout: 'card', ...words, highlight: null });
  const after = await h.read(); assert.equal(after.status, 'review'); assert.equal(h.calls.length, asked);
  assert.equal(postOf(after).id, postOf(before).id, 'the post has no drawings');
  assert.deepEqual((await h.runner.current(h.topic.id)).footage, []);
});
test('a scene that shows footage has no drawing to correct', async t => {
  const h = await fixture(t);
  await h.store.importMedia(h.topic.id, { name: 'Picture.png', mime: 'image/png', rights: 'Original', approved: true, base64: studioCover() });
  await h.drive(); await h.media(); await h.drive(1); const run = await h.read();
  assert.deepEqual((await h.runner.current(h.topic.id)).footage, [0, 1, 2, 3, 4]);
  assert.equal((await h.action('edit', { candidateId: videoOf(run).id, part: 'drawing', index: 1, words: { title: 'Mine', subtitle: '', items: [] } })).statusCode, 409);
});
