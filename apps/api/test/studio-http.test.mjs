import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../dist/app-wiring.js';
import { TOPIC_STORE } from '../dist/modules/topics/topic-store.js';
import { AiService } from '../dist/modules/ai/ai.service.js';
import { paddedMp4, syntheticVtt } from './preview-lease-cases.mjs';
import { studioCover } from './studio-fixtures.mjs';
import { tinyFlacBase64 } from './narration-flac.mjs';
const TINY_AUDIO = tinyFlacBase64();
/** The host catalog the app reads at start; one entry matches the fixture topic. */
const CATALOG = [{ id: 'fixture', title: 'Synthetic compression', citation: 'Fixture source', text: 'Synthetic compression reduces image size.' }];

/** Point the app at a synthetic catalog for the length of one case. */
async function catalogEnv(t, catalog) {
  const dir = await mkdtemp(join(tmpdir(), 'veyra-studio-catalog-'));
  const path = join(dir, 'catalog.json');
  await writeFile(path, JSON.stringify(catalog));
  const ambient = process.env.VEYRA_STUDIO_CATALOG_PATH;
  process.env.VEYRA_STUDIO_CATALOG_PATH = path;
  t.after(async () => {
    if (ambient === undefined) delete process.env.VEYRA_STUDIO_CATALOG_PATH; else process.env.VEYRA_STUDIO_CATALOG_PATH = ambient;
    await rm(dir, { recursive: true, force: true });
  });
}

async function httpFixture(t, catalog = CATALOG) {
  const { StudioRunner } = await import('../dist/modules/topics/studio-runner.js');
  delete process.env.VEYRA_DATABASE_URL;
  await catalogEnv(t, catalog);
  const app = await createApp(); await app.init(); t.after(() => app.close());
  const runner = app.get(StudioRunner); runner.onModuleDestroy();
  app.get(AiService).options = () => ({ pairs: [{ provider: 'fixture', modelId: 'one' }] });
  const store = app.get(TOPIC_STORE);
  const inject = (method, url, payload, headers = {}) => app.getHttpAdapter().getInstance().inject({ method, url, payload, headers: { 'content-type': 'application/json', ...headers } });
  const preview = await inject('POST', '/studio/prepare', { topic: { title: 'Synthetic compression', format: 'Post' } });
  assert.equal(preview.statusCode, 200, preview.body);
  return { app, runner, store, inject, token: preview.json().data.token, preview: preview.json().data };
}
test('AC-1 POST /studio/runs invokes startRun once after valid consent preview', async t => {
  const h = await httpFixture(t); const calls = []; const original = h.store.startRun.bind(h.store);
  h.store.startRun = async input => { calls.push(input); return original(input); };
  const request = { token: h.token, requestId: randomUUID(), consent: true };
  const response = await h.inject('POST', '/studio/runs', request);
  assert.equal(response.statusCode, 200, response.body); assert.equal(calls.length, 1);
  assert.equal(response.json().ret, 0); assert.equal(response.json().data.status, 'queued');
  assert.equal(calls[0].preparation.token, h.token);
  const replay = await h.inject('POST', '/studio/runs', request);
  assert.deepEqual(replay.json(), response.json());
});
test('AC-2 POST /studio/runs without consent returns 400 before store dispatch', async t => {
  const h = await httpFixture(t); let calls = 0; h.store.startRun = async () => { calls++; };
  for (const consent of [undefined, false, 'true']) {
    const response = await h.inject('POST', '/studio/runs', { token: h.token, requestId: randomUUID(), ...(consent === undefined ? {} : { consent }) });
    assert.equal(response.statusCode, 400, response.body);
  }
  assert.equal(calls, 0);
});
const lease = () => ({ version: 1, jobId: randomUUID(), leaseId: randomUUID(), step: 'render', inputDigest: 'a'.repeat(64) });
const renderResult = () => ({ mp4: paddedMp4(2 * 1024 * 1024).toString('base64'), vtt: Buffer.from(syntheticVtt()).toString('base64'), srt: Buffer.from('1\n00:00:00,000 --> 00:00:01,000\nFixture\n').toString('base64'), cover: studioCover() });
test('a failed speech check may name the misheard word, and nothing else may', async t => {
  const h = await httpFixture(t); const calls = [];
  h.runner.finishJob = async input => { calls.push(input); return true; };
  const send = async body => (await h.inject('POST', '/studio-jobs/finish', { ...lease(), step: 'alignment', error: 'speech', ...body })).statusCode;
  assert.equal(await send({}), 200); assert.equal(await send({ misheard: 5 }), 200);
  assert.equal(calls[1].misheard, 5);
  for (const body of [{ misheard: -1 }, { misheard: 1.5 }, { misheard: '5' }, { misheard: null }, { misheard: 2000 }, { misheard: 5, error: 'alignment' }, { misheard: 5, step: 'narration' }]) {
    assert.equal(await send(body), 400, JSON.stringify(body));
  }
  assert.equal(calls.length, 2);
});
test('AC-3 finish accepts valid two MiB video through actual Fastify injection', async t => {
  const h = await httpFixture(t); const calls = [];
  h.runner.finishJob = async input => { calls.push(input); return true; };
  const payload = { ...lease(), result: renderResult() };
  const response = await h.inject('POST', '/studio-jobs/finish', payload);
  assert.equal(response.statusCode, 200, response.body); assert.equal(calls.length, 1);
  assert.equal(Buffer.from(calls[0].result.mp4, 'base64').length, 2 * 1024 * 1024);
  const browser = await h.inject('POST', '/studio-jobs/finish', payload, { origin: 'http://localhost:3000' });
  assert.equal(browser.statusCode, 403); assert.equal(calls.length, 1);
  payload.result.mp4 = 'AA';
  assert.equal((await h.inject('POST', '/studio-jobs/finish', payload)).statusCode, 400);
  assert.equal(calls.length, 1);
  assert.equal((await h.inject('POST', '/studio-jobs/heartbeat', { padding: 'x'.repeat(2 * 1024 * 1024) })).statusCode, 413);
});
test('AC-13 stale worker finish returns 409', async t => {
  const h = await httpFixture(t);
  const response = await h.inject('POST', '/studio-jobs/finish', { ...lease(), result: renderResult() });
  assert.equal(response.statusCode, 409, response.body);
});
test('AC-14 GET current during recording reports claimed scene number', async t => {
  const h = await httpFixture(t);
  const { StudioPrepareService } = await import('../dist/modules/topics/studio-prepare.js');
  const prepare = h.app.get(StudioPrepareService);
  const p = await prepare.prepareStudio({ topic: { title: 'Synthetic compression', format: 'Video', style: 'Simple' } });
  const c = await prepare.consumeConsent({ token: p.token, requestId: randomUUID(), consent: true });
  const run = await h.store.startRun({ ...c.start, preparation: c.preparation });
  const step = await h.store.claimStep(run.topicId, run.runId, { stage: 'storyboard', scene: null, inputDigest: 'board', dependencies: [], inputs: {}, billable: true, generation: run.generation, consentDigest: run.consent.inputDigest });
  await h.store.finishStep(run.topicId, run.runId, step.key, { leaseId: step.leaseId, generation: step.generation, inputDigest: 'board', outputDigest: 'board-out', result: {}, candidate: { id: randomUUID(), runId: run.runId, version: 1, inputDigest: 'board', dependencies: [step.key], citations: [], output: 'Video', short: 'One two three four five.', storyboard: { style: 'Simple', scenes: ['One', 'two', 'three', 'four', 'five.'].map(line => ({ line, caption: line, seconds: 4, note: '' })) } } });
  await h.inject('POST', '/studio-jobs/heartbeat', { version: 1, workerId: 'fixture', capabilities: { voice: true } });
  const claimed = await h.inject('POST', '/studio-jobs/claim', {});
  assert.equal(claimed.statusCode, 200, claimed.body); assert.equal(claimed.json().data.scene, 'Hook');
  const response = await h.inject('GET', `/topics/${run.topicId}/studio/current`);
  assert.equal(response.statusCode, 200, response.body);
  const stage = response.json().data.stages.find(s => s.stage === 'narration');
  assert.equal(stage.state, 'running'); assert.match(stage.label, /scene 1 of 5/i); assert.equal(stage.total, 5); assert.equal(stage.completed, 0);
  const job = claimed.json().data;
  const current = await h.store.readRun(run.topicId, run.runId);
  await h.store.stopRun(run.topicId, run.runId, current.version);
  const late = await h.inject('POST', '/studio-jobs/finish', { version: 1, jobId: job.jobId, leaseId: job.leaseId, step: job.step, inputDigest: job.inputDigest, result: { audio: TINY_AUDIO } });
  assert.equal(late.statusCode, 409, late.body);
});

test('US-005 AC-14 GET current revalidates the topic run id and version before answering', async t => {
  const h = await httpFixture(t);
  const { StudioPrepareService } = await import('../dist/modules/topics/studio-prepare.js');
  const prepare = h.app.get(StudioPrepareService);
  const p = await prepare.prepareStudio({ topic: { title: 'Synthetic compression', format: 'Video', style: 'Simple' } });
  const c = await prepare.consumeConsent({ token: p.token, requestId: randomUUID(), consent: true });
  const run = await h.store.startRun({ ...c.start, preparation: c.preparation });
  const path = `/topics/${run.topicId}/studio/current`;
  assert.equal((await h.inject('GET', path)).statusCode, 200);
  const original = h.store.readRun.bind(h.store);
  const metadata = h.store.readRunMeta.bind(h.store);
  // The topic's current run moves on while the read is in flight.
  let moved = 0;
  h.store.readRun = async (topicId, runId) => {
    const value = await original(topicId, runId);
    if (!value) return value;
    if (runId === undefined && value.runId === run.runId) { moved++; return { ...value, runId: randomUUID() }; }
    return value;
  };
  const superseded = await h.inject('GET', path);
  assert.equal(superseded.statusCode, 409, superseded.body);
  assert.ok(moved >= 3, 'the bounded retry re-reads the current run before giving up');
  // A version that keeps moving never yields an unvalidated projection either.
  moved = 0;
  let reads = 0;
  const movingVersion = read => async (topicId, runId) => {
    const value = await read(topicId, runId);
    return value ? { ...value, version: value.version + (++reads % 2) } : value;
  };
  h.store.readRun = movingVersion(original);
  h.store.readRunMeta = movingVersion(metadata);
  assert.equal((await h.inject('GET', path)).statusCode, 409);
  assert.equal(reads, 6, 'three attempts, two reads each, and no unvalidated answer');
  let fullReads = 0; let metaReads = 0;
  h.store.readRun = async (...args) => { fullReads++; return original(...args); };
  h.store.readRunMeta = async (...args) => { metaReads++; return metadata(...args); };
  assert.equal((await h.inject('GET', path)).statusCode, 200, 'a stable run still answers');
  assert.equal(fullReads, 1, 'D-3 current hydrates the projected run only once');
  assert.equal(metaReads, 1, 'D-3 version revalidation reads metadata, not media');
});

test('Boundary: existing-topic preparation validates supplied details and route ownership', async t => {
  const h = await httpFixture(t);
  const topicId = randomUUID(); await h.store.insert({ id: topicId, title: 'Existing synthetic', format: 'Post' });
  const base = `/topics/${topicId}/studio`;
  assert.equal((await h.inject('POST', `${base}/prepare`, { topic: { title: 'Different details', format: 'Post' } })).statusCode, 409);
  const preview = await h.inject('POST', `${base}/prepare`, {}); assert.equal(preview.statusCode, 200, preview.body);
  const body = { token: preview.json().data.token, requestId: randomUUID(), consent: true };
  assert.equal((await h.inject('POST', '/studio/runs', body)).statusCode, 404);
  const start = await h.inject('POST', `${base}/runs`, body); assert.equal(start.statusCode, 200, start.body); assert.equal(start.json().data.topicId, topicId);
  assert.equal((await h.inject('GET', `/topics/${randomUUID()}/studio/current`)).statusCode, 404);
  assert.equal((await h.inject('POST', '/topics/invalid/studio/prepare', {})).statusCode, 400);
});

test('Boundary: start returns a complete private RunView receipt', async t => {
  const h = await httpFixture(t); const body = { token: h.token, requestId: randomUUID(), consent: true };
  const result = await h.inject('POST', '/studio/runs', body); const view = result.json().data;
  assert.equal(view.format, 'Post'); assert.ok(Array.isArray(view.stages)); assert.equal(view.usage.completions, 0);
  assert.equal(view.eligibility.post.eligible, false); assert.deepEqual(view.files, []);
  assert.equal(result.headers['cache-control'], 'no-store');
  h.runner.heartbeat({ version: 1, workerId: 'fixture', capabilities: { voice: true } });
  assert.deepEqual((await h.inject('POST', '/studio/runs', body)).json(), result.json());
});

test('Boundary: finish validates dimensions and exact result and lease shapes', async t => {
  const h = await httpFixture(t); let calls = 0; h.runner.finishJob = async () => { calls++; return true; };
  const valid = { ...lease(), result: renderResult() };
  const invalid = [
    { ...valid, unexpected: true }, { ...valid, inputDigest: 'invalid' },
    { ...valid, result: { ...valid.result, cover: studioCover(100, 100) } },
    { ...valid, result: { ...valid.result, vtt: Buffer.from('invalid').toString('base64') } },
    { ...valid, result: { ...valid.result, mp4: 'Zh==' } },
    { ...valid, result: { ...valid.result, srt: 'not-base64' } },
    { ...lease(), step: 'narration', result: { audio: 'AAAA' } },
    { ...lease(), step: 'visuals', result: { clip: 'AAAA' } },
    { ...lease(), step: 'alignment', result: { seconds: 4, cues: [{ start: 0, end: 0.01, text: 'Not a frame' }] } },
    { ...lease(), step: 'alignment', result: { seconds: 4, cues: [] } },
  ];
  for (const payload of invalid) assert.equal((await h.inject('POST', '/studio-jobs/finish', payload)).statusCode, 400);
  assert.equal(calls, 0);
});

test('US-002 AC-1 an identical start retry replays its durable receipt after a restart', async t => {
  const { StudioPrepareService } = await import('../dist/modules/topics/studio-prepare.js');
  const h = await httpFixture(t);
  const request = { token: h.token, requestId: randomUUID(), consent: true };
  const first = await h.inject('POST', '/studio/runs', request);
  assert.equal(first.statusCode, 200, first.body);
  // A restarted process holds a fresh preview map: the durable receipt answers.
  h.app.get(StudioPrepareService).previews = new Map();
  const replay = await h.inject('POST', '/studio/runs', request);
  assert.equal(replay.statusCode, 200, replay.body);
  assert.deepEqual(replay.json(), first.json());
  assert.equal(replay.json().data.runId, first.json().data.runId);
  // The same lost token cannot start a different submission, and a different
  // payload under the same request id conflicts.
  assert.equal((await h.inject('POST', '/studio/runs', { ...request, requestId: randomUUID() })).statusCode, 409);
  assert.equal((await h.inject('POST', '/studio/runs', { ...request, token: randomUUID() })).statusCode, 409);
  assert.equal((await h.inject('GET', `/topics/${first.json().data.topicId}/studio/current`)).json().data.runId, first.json().data.runId);
});

test('US-002 AC-1 a durable start receipt answers identical retries after its consent elapsed', async t => {
  const { StudioPrepareService } = await import('../dist/modules/topics/studio-prepare.js');
  const h = await httpFixture(t);
  // The store clock advances relative to the process clock, so consent expiries
  // computed by the prepare service stay comparable with the store's now.
  let offset = 0;
  h.store.clock = () => new Date(Date.now() + offset);
  const request = { token: h.token, requestId: randomUUID(), consent: true };
  const first = await h.inject('POST', '/studio/runs', request);
  assert.equal(first.statusCode, 200, first.body);
  // The ten minute preview token expired; the one hour start consent is still valid.
  offset += 600_001;
  assert.deepEqual((await h.inject('POST', '/studio/runs', request)).json(), first.json());
  assert.equal((await h.inject('POST', '/studio/runs', { ...request, requestId: randomUUID() })).statusCode, 409, 'an expired preview never admits a new start');
  // After the receipt's consent elapsed the identical retry still returns it.
  offset += 3_000_000;
  assert.deepEqual((await h.inject('POST', '/studio/runs', request)).json(), first.json());
  assert.equal((await h.inject('POST', '/studio/runs', { ...request, requestId: randomUUID() })).statusCode, 409);
  assert.equal((await h.inject('POST', '/studio/runs', { token: h.token, requestId: request.requestId, consent: false })).statusCode, 400);
  // The restarted process cannot start anything new from the lost token either.
  h.app.get(StudioPrepareService).previews = new Map();
  assert.equal((await h.inject('POST', '/studio/runs', { ...request, requestId: randomUUID() })).statusCode, 409);
  assert.deepEqual((await h.inject('POST', '/studio/runs', request)).json(), first.json());
});

test('US-001 AC-9 POST /studio/runs with the token of a preparation without evidence answers 409', async t => {
  const h = await httpFixture(t, []);
  assert.deepEqual(h.preview.excerpts, []);
  assert.deepEqual(h.preview.blockers.map(blocker => blocker.code), ['evidence']);
  const response = await h.inject('POST', '/studio/runs', { token: h.token, requestId: randomUUID(), consent: true });
  assert.equal(response.statusCode, 409, response.body);
});

test('US-001 AC-10 a refused start without evidence never calls startRun', async t => {
  const h = await httpFixture(t, []);
  let calls = 0; h.store.startRun = async () => { calls++; };
  const response = await h.inject('POST', '/studio/runs', { token: h.token, requestId: randomUUID(), consent: true });
  assert.equal(response.statusCode, 409, response.body);
  assert.equal(calls, 0);
});

test('US-001 AC-11 POST /topics/:id/studio/runs answers 200 after a claim is recorded and a new preparation is confirmed', async t => {
  const h = await httpFixture(t, []);
  const topicId = randomUUID();
  await h.store.insert({ id: topicId, title: 'Synthetic compression', format: 'Post' });
  const source = await h.store.addSource(topicId, { id: randomUUID(), kind: 'citation', value: 'Synthetic lab notebook' });
  const base = `/topics/${topicId}/studio`;
  const withoutClaim = await h.inject('POST', `${base}/prepare`, {});
  assert.equal(withoutClaim.statusCode, 200, withoutClaim.body);
  assert.deepEqual(withoutClaim.json().data.blockers.map(blocker => blocker.code), ['evidence']);
  assert.equal(withoutClaim.json().data.blockers[0].nextAction.label, 'Record a claim');
  const refused = await h.inject('POST', `${base}/runs`, { token: withoutClaim.json().data.token, requestId: randomUUID(), consent: true });
  assert.equal(refused.statusCode, 409, refused.body);
  await h.store.addClaim(topicId, { id: randomUUID(), sourceId: source.id, text: 'Synthetic compression saves space.', status: 'open' });
  const withClaim = await h.inject('POST', `${base}/prepare`, {});
  assert.equal(withClaim.statusCode, 200, withClaim.body);
  assert.deepEqual(withClaim.json().data.blockers, []);
  const started = await h.inject('POST', `${base}/runs`, { token: withClaim.json().data.token, requestId: randomUUID(), consent: true });
  assert.equal(started.statusCode, 200, started.body);
  assert.equal(started.json().data.topicId, topicId);
});
