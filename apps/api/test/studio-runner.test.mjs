import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { openStorage } from './storage-context.mjs';
import { StudioPrepareService } from '../dist/modules/topics/studio-prepare.js';
import { studioDigest } from '../dist/modules/topics/studio-store.js';
import { tinyFlacBase64 } from './narration-flac.mjs';
const TINY_AUDIO = tinyFlacBase64();
import { paddedMp4, syntheticMp4, syntheticVtt } from './preview-lease-cases.mjs';
import { studioCover, decideExample } from './studio-fixtures.mjs';

/** A claim names the generation and consent the planner observed. */
const claimInput = (h, extra) => ({ scene: null, dependencies: [], inputs: {}, billable: true,
  generation: h.run.generation, consentDigest: h.run.consent.inputDigest, ...extra });

/** The operator catalog the fixtures start runs from: one matching source. */
const catalog = [{ id: 'fixture-source', title: 'Synthetic compression', citation: 'Synthetic catalog', text: 'Synthetic compression reduces image size.' }];

export async function runnerFixture(t, format = 'Post', overrides = {}, style = 'Simple') {
  const { StudioRunner } = await import('../dist/modules/topics/studio-runner.js');
  let time = Date.parse('2026-01-01T00:00:00Z');
  const now = () => time;
  const store = await openStorage(null, { defer: fn => t.after(fn) }, { now: () => new Date(time) });
  const prepare = new StudioPrepareService({ options: () => ({ pairs: [{ provider: 'fixture', modelId: 'one' }] }) }, store, { now, catalog });
  const preview = await prepare.prepareStudio({ topic: { title: 'Synthetic compression', format, ...(format === 'Post' ? {} : { style }) } });
  const consent = await prepare.consumeConsent({ token: preview.token, requestId: randomUUID(), consent: true });
  overrides.prepared?.(consent.preparation);
  const run = await store.startRun({ ...consent.start, preparation: consent.preparation });
  const calls = [];
  const evidence = { assertions: [{ kind: 'factual', text: 'Fixture fact.', citations: ['c1'] }], citations: [] };
  const writer = async input => {
    calls.push(input.stage);
    const base = { ...input.metadata, citations: [] };
    const board = (text) => ({ style: input.preparation.topic.style ?? 'Simple', scenes: text.map(line => ({ line, seconds: 4, caption: line, note: '' })) });
    const candidate = input.stage === 'evidence' ? null : input.stage === 'brief' ? { ...base, shape: 2, output: 'Brief', brief: { audience: 'Readers', question: 'Why?', answer: 'Fact', example: 'Example', evidence: evidence.assertions } } : input.stage === 'post' ? { ...base, shape: 2, output: 'Post', blocks: evidence.assertions, short: 'One two three four five.', shortBlocks: evidence.assertions } : { ...base, shape: 2, output: 'Video', short: 'One two three four five.', shortBlocks: evidence.assertions, shortCitationOwner: input.preparation.topic.format === 'Both' ? 'Post' : 'Video', sceneCitations: [['c1'], ['c1'], ['c1'], ['c1'], ['c1']], storyboard: board(['One', 'two', 'three', 'four', 'five.']) };
    return { state: 'done', evidence, candidate };
  };
  const options = { now, writeStage: writer, ...overrides };
  const runner = new StudioRunner(store, options);
  const read = () => store.readRun(run.topicId, run.runId);
  const drive = async (n = 5) => { for (let i = 0; i < n; i++) { await runner.tick(); await decideExample(store, run.topicId, run.runId); } };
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
    const step = await h.store.claimStep(h.run.topicId, h.run.runId, claimInput(h, { stage: 'evidence', scene: `prior-${i}`, inputDigest: studioDigest(i) }));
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
    const step = await h.store.claimStep(h.run.topicId, h.run.runId, claimInput(h, { stage: 'evidence', scene: `prior-${i}`, inputDigest: studioDigest(i) }));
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
test('Safety: a rejected answer shows which rule failed and keeps it across restart', async t => {
  const h = await runnerFixture(t, 'Post', { writeStage: async () => ({ state: 'blocked', reason: 'ungrounded', detail: 'brief example is not a cited factual block', citations: [], nextAction: { kind: 'revise', label: 'Prepare a corrected writing request' } }) });
  await h.drive(6);
  const { StudioRunner } = await import('../dist/modules/topics/studio-runner.js');
  const view = await new StudioRunner(h.store, h.options).current(h.run.topicId);
  assert.equal(view.status, 'blocked'); assert.equal(view.usage.completions, 3, 'three attempts, then the creator decides');
  assert.equal(view.nextAction.kind, 'revise');
  assert.equal(view.reason, 'ungrounded: brief example is not a cited factual block');
});
test('an unusable answer is asked for again by itself and every attempt counts', async t => {
  const failures = new Map([['brief', 1], ['post', 2]]);
  const h = await runnerFixture(t, 'Post', { writeStage: async input => {
    const left = failures.get(input.stage) ?? 0; failures.set(input.stage, left - 1);
    return left > 0 ? { state: 'blocked', reason: 'malformed-output', detail: 'the answer is not valid JSON', citations: [], nextAction: { kind: 'revise', label: 'Prepare a corrected writing request' } } : h.writer(input);
  } });
  await h.drive(8);
  const view = await h.runner.current(h.run.topicId);
  assert.equal(view.status, 'review'); assert.equal(view.reason, null);
  assert.deepEqual(h.calls, ['evidence', 'brief', 'post']);
  assert.equal(view.usage.completions, 6); assert.equal(view.usage.remaining, 2);
});
test('automatic attempts never pass the eight completions of one consent', async t => {
  let calls = 0; const seen = new Map();
  const h = await runnerFixture(t, 'Both', { writeStage: async input => {
    calls++; const n = (seen.get(input.stage) ?? 0) + 1; seen.set(input.stage, n);
    return n < 3 ? { state: 'blocked', reason: 'ungrounded', detail: 'synthetic', citations: [], nextAction: { kind: 'revise', label: 'Fix' } } : h.writer(input);
  } });
  await h.drive(14);
  const view = await h.runner.current(h.run.topicId);
  assert.equal(calls, 8); assert.equal(view.status, 'blocked'); assert.equal(view.reason, 'ungrounded: synthetic');
});
test('an uncertain charge, a tool request or a source conflict is never asked again', async t => {
  for (const reason of ['completion-unavailable', 'tool-request', 'source-decision', 'invalid-input']) {
    let calls = 0;
    const h = await runnerFixture(t, 'Post', { writeStage: async () => { calls++; return { state: 'blocked', reason, citations: [], nextAction: { kind: 'clarify', label: 'Decide' } }; } });
    await h.drive(5);
    assert.equal(calls, 1, reason); assert.equal((await h.read()).status, 'blocked');
  }
});
/** A brief whose example cites one of two sources and adds words of its own. */
const exampleRun = (t, overrides = {}) => {
  let n = 0;
  return runnerFixture(t, 'Both', { writeStage: async input => {
    overrides.seen?.push(structuredClone(input));
    const h = overrides.h;
    const result = await h.writer(input);
    if (input.stage !== 'brief') return result;
    const example = ['Zipping holiday photos of a text file', 'A text file of zeros'][n++] ?? 'Fixture example';
    result.candidate.citations = [{ id: 'c1', excerptId: 'a', claimId: null, title: 'Synthetic zip notes', citation: 'Fixture 1', quote: 'Zipping a text file.' },
      { id: 'c2', excerptId: 'b', claimId: null, title: 'Other', citation: 'Fixture 2', quote: 'Unrelated.' }];
    result.candidate.brief = { ...result.candidate.brief, example, evidence: [{ kind: 'factual', text: example, citations: ['c1'] }] };
    return result;
  } });
};
test('nothing is written from an example until the creator accepts it', async t => {
  const shared = {}; const h = shared.h = await exampleRun(t, shared);
  for (let i = 0; i < 5; i++) await h.runner.tick();
  assert.deepEqual(h.calls, ['evidence', 'brief'], 'waiting costs no completion');
  const view = await h.runner.current(h.run.topicId);
  assert.equal(view.status, 'blocked'); assert.equal(view.nextAction.kind, 'approve-example'); assert.match(view.reason, /example/);
  assert.equal(view.example.text, 'Zipping holiday photos of a text file'); assert.equal(view.example.subject, null);
  assert.deepEqual(view.example.sources, [{ title: 'Synthetic zip notes', citation: 'Fixture 1', quote: 'Zipping a text file.' }], 'only quotes the example cites');
  assert.ok(view.example.unfamiliar.includes('holiday') && view.example.unfamiliar.includes('photos'));
  assert.equal(view.usage.completions, 2);
  const { StudioRunner } = await import('../dist/modules/topics/studio-runner.js');
  await new StudioRunner(h.store, h.options).tick();
  assert.deepEqual(h.calls, ['evidence', 'brief'], 'a restart still waits');
  await decideExample(h.store, h.run.topicId, h.run.runId);
  assert.equal((await h.runner.current(h.run.topicId)).example ?? null, null);
  for (let i = 0; i < 2; i++) await h.runner.tick();
  assert.deepEqual(h.calls, ['evidence', 'brief', 'post', 'storyboard'], 'one decision covers the post and the video');
});
test('a run that was already writing when this decision arrived is never held at the example', async t => {
  let release; const shared = {}; const h = shared.h = await runnerFixture(t, 'Post', { writeStage: async input => {
    if (input.stage === 'post') await new Promise(resolve => { release = resolve; });
    return shared.h.writer(input);
  } });
  await h.runner.tick(); await h.runner.tick(); await decideExample(h.store, h.run.topicId, h.run.runId);
  const writing = h.runner.tick(); while (!release) await new Promise(resolve => setImmediate(resolve));
  const run = await h.read(); delete run.acceptedExample;
  const { studioPendingExample } = await import('../dist/modules/topics/studio-store.js');
  assert.equal(studioPendingExample(run), null, 'an uncertain charge is reported instead');
  release(); await writing;
});
test('the word hint names invented things, not everyday words or unspaced scripts', async () => {
  const { studioExampleCheck } = await import('../dist/modules/topics/studio-example.js');
  const hint = (example, text, comparedOn) => studioExampleCheck({ id: 'b', output: 'Brief', citations: [], brief: { example, evidence: [], ...(comparedOn ? { comparedOn } : {}) } },
    { topic: { title: 'Does zipping a file twice save more space?', format: 'Post' }, preparation: { excerpts: [{ title: 'Zip', text }] } }).unfamiliar;
  const source = 'Zipped files take less space. A 50MB file filled with zeros compressed to 49 KB.';
  assert.deepEqual(hint("Someone zips a folder of holiday photos, and it barely becomes smaller when it changes again.", source), ['folder', 'holiday', 'photos']);
  assert.deepEqual(hint('A 50MB file filled with zeros is compressed to 49 KB, then zipped again.', source), []);
  assert.deepEqual(hint('把文件夹里的照片再压缩一次', source), []);
  assert.deepEqual(hint('A file.', source, 'a photo album'), ['photo', 'album']);
});
test('the creator can name the example, even one turned down before', async t => {
  const shared = { seen: [] }; const h = shared.h = await exampleRun(t, shared);
  for (let i = 0; i < 3; i++) await h.runner.tick();
  await decideExample(h.store, h.run.topicId, h.run.runId, 'another');
  for (let i = 0; i < 3; i++) await h.runner.tick();
  assert.equal((await h.read()).rejectedExamples.length, 1);
  await decideExample(h.store, h.run.topicId, h.run.runId, 'wish', 'holiday photos');
  for (let i = 0; i < 3; i++) await h.runner.tick();
  const run = await h.read(); const briefs = shared.seen.filter(input => input.stage === 'brief');
  assert.equal(run.wantedExample, 'holiday photos');
  assert.deepEqual(run.rejectedExamples, ['A text file of zeros'], 'naming a thing brings it back');
  assert.deepEqual([briefs[1].intermediate.wantedExample, briefs[2].intermediate.wantedExample], [undefined, 'holiday photos']);
  const view = await h.runner.current(h.run.topicId);
  assert.equal(view.nextAction.kind, 'approve-example', 'a named example is still shown first'); assert.equal(view.example.wanted, 'holiday photos');
  await decideExample(h.store, h.run.topicId, h.run.runId, 'another');
  assert.equal((await h.read()).wantedExample, undefined, 'asking for any other drops the wish');
});
test('the creator can correct the answer while the example stays', async t => {
  const shared = { seen: [] }; const h = shared.h = await exampleRun(t, shared);
  for (let i = 0; i < 3; i++) await h.runner.tick();
  assert.equal((await h.runner.current(h.run.topicId)).example.answer, 'Fact');
  await decideExample(h.store, h.run.topicId, h.run.runId, 'answer', 'Say which is safer');
  for (let i = 0; i < 3; i++) await h.runner.tick();
  const run = await h.read(); const last = shared.seen.filter(input => input.stage === 'brief').at(-1).intermediate;
  assert.deepEqual(run.rejectedExamples, [], 'correcting the answer turns nothing down');
  assert.equal(last.wantedAnswer, 'Say which is safer'); assert.equal(last.wantedExample, 'Zipping holiday photos of a text file');
  const view = await h.runner.current(h.run.topicId);
  assert.equal(view.example.wantedAnswer, 'Say which is safer'); assert.equal(view.example.wanted, null, 'only typed examples count as asked for');
  await decideExample(h.store, h.run.topicId, h.run.runId, 'another');
  for (let i = 0; i < 3; i++) await h.runner.tick();
  const next = shared.seen.filter(input => input.stage === 'brief').at(-1).intermediate;
  assert.equal(next.wantedAnswer, 'Say which is safer', 'the wanted answer outlives a change of example'); assert.equal(next.wantedExample, undefined);
  await decideExample(h.store, h.run.topicId, h.run.runId, 'wish', 'a parcel');
  for (let i = 0; i < 3; i++) await h.runner.tick();
  const shown = (await h.runner.current(h.run.topicId)).example.text;
  await decideExample(h.store, h.run.topicId, h.run.runId, 'answer', 'Say more');
  for (let i = 0; i < 3; i++) await h.runner.tick();
  await decideExample(h.store, h.run.topicId, h.run.runId, 'answer', { fix: 'It is advice' });
  for (let i = 0; i < 3; i++) await h.runner.tick();
  const fixed = shared.seen.filter(input => input.stage === 'brief').at(-1).intermediate;
  assert.deepEqual([fixed.corrections, fixed.wantedAnswer], [['It is advice'], 'Say more'], 'a fix alone keeps the wanted answer');
  assert.deepEqual((await h.runner.current(h.run.topicId)).example.corrections, ['It is advice']);
  assert.equal(shared.seen.filter(input => input.stage === 'brief').at(-2).intermediate.wantedExample, shown, 'the example on the page is kept, not the one asked for earlier');
  await h.drive();
  assert.equal((await h.runner.current(h.run.topicId)).words.answer, 'Fact', 'the approved answer stays beside the finished copy');
});
test('typed words never leave under a consent that did not name them', async t => {
  const h = await runnerFixture(t, 'Post'); assert.ok((await h.read()).preparation.disclosure.inputs.includes('example-wish'));
  const plain = await runnerFixture(t, 'Post', { prepared: p => { p.disclosure.inputs = p.disclosure.inputs.filter(i => i !== 'example-wish'); } });
  await plain.runner.tick(); await plain.runner.tick();
  assert.deepEqual(await decideExample(plain.store, plain.run.topicId, plain.run.runId, 'wish', 'a parcel'), { conflict: true });
  const mute = await runnerFixture(t, 'Post', { prepared: p => { p.disclosure.inputs = p.disclosure.inputs.filter(i => i !== 'answer-wish'); } });
  await mute.runner.tick(); await mute.runner.tick();
  assert.deepEqual(await decideExample(mute.store, mute.run.topicId, mute.run.runId, 'answer', 'Say more'), { conflict: true });
});
test('the finished copy gets a spelling hint against the sources', async () => {
  const { studioWordCheck } = await import('../dist/modules/topics/studio-example.js');
  const run = { topic: { title: 'Does zipping a file twice save more space?', format: 'Both' }, preparation: { excerpts: [{ title: 'Zip', text: 'A zip shrinks wide text. Compression removes redundancy in a document.' }] }, candidates: [], steps: [] };
  const post = { output: 'Post', blocks: [{ kind: 'plain', text: 'Remember, Zig saves space. Compresion shrank a wider docuemnt.' }], short: 'Zip it.' };
  const check = studioWordCheck(post, null, run);
  assert.deepEqual(check.typos, [{ word: 'zig', meant: 'zip' }, { word: 'compresion', meant: 'compression' }, { word: 'docuemnt', meant: 'document' }]);
  assert.deepEqual(check.unfamiliar, ['shrank', 'wider']);
  const scene = { line: 'Zip a parcel.', caption: 'Parcel', note: 'never shown' };
  const video = { output: 'Video', shape: 2, storyboard: { scenes: [scene] }, sceneGraphics: [null, { title: 'Ladder', subtitle: '', items: [{ name: 'Zip', text: 'umbrella' }] }] };
  assert.deepEqual(studioWordCheck(null, video, run), { typos: [], unfamiliar: ['parcel', 'ladder', 'umbrella'], repeats: [] }, 'on-screen words count, notes do not');
  assert.equal(studioWordCheck(null, null, run), null);
});
test('the post hint quotes what a later paragraph says again', async () => {
  const { repeatedStretches } = await import('../dist/modules/topics/studio-terms.js');
  const first = 'At minimum, that second attempt adds a tiny bit of overhead, like a note.';
  assert.deepEqual(repeatedStretches([first, 'So it ends, and at minimum that second attempt adds a tiny bit of overhead, such as a label.']), ['at minimum that second attempt adds a tiny bit of overhead']);
  assert.deepEqual(repeatedStretches([first, 'A second attempt adds a bit of overhead.', '']), [], 'ordinary shared words are fine');
  assert.deepEqual(repeatedStretches([first + ' ' + first]), [], 'only paragraphs are compared');
  assert.equal(repeatedStretches([first, first, first]).length, 2);
});
test('another example costs one completion, avoids the last one and is shown again', async t => {
  const shared = { seen: [] }; const h = shared.h = await exampleRun(t, shared);
  for (let i = 0; i < 3; i++) await h.runner.tick();
  assert.ok((await decideExample(h.store, h.run.topicId, h.run.runId, 'another')).version);
  for (let i = 0; i < 3; i++) await h.runner.tick();
  const view = await h.runner.current(h.run.topicId);
  assert.equal(view.example.text, 'A text file of zeros'); assert.equal(view.usage.completions, 3);
  const briefs = shared.seen.filter(input => input.stage === 'brief');
  assert.equal(briefs[0].intermediate.rejectedExamples, undefined);
  assert.deepEqual(briefs[1].intermediate.rejectedExamples, ['Zipping holiday photos of a text file']);
  await h.drive();
  assert.equal((await h.read()).steps.filter(s => s.stage === 'evidence').length, 1, 'finished evidence is kept');
  assert.ok((await h.runner.current(h.run.topicId)).candidates.video);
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
  for (let i = 0; i < 4; i++) { await restarted.tick(); await decideExample(h.store, h.run.topicId, h.run.runId); }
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

test('a scene drawing reaches its own visuals job and older candidates send none', async t => {
  const graphic = { layout: 'card', title: 'Synthetic title', subtitle: '', items: [], highlight: null };
  for (const sceneGraphics of [[graphic, null, null, null, null], undefined]) {
    const h = await runnerFixture(t, 'Video', { writeStage: async input => {
      const result = await h.writer(input);
      if (result.candidate?.output === 'Video' && sceneGraphics) result.candidate.sceneGraphics = sceneGraphics;
      return result;
    } });
    await h.drive();
    assert.deepEqual((await h.runner.current(h.run.topicId)).candidates.video.sceneGraphics, sceneGraphics);
    h.runner.heartbeat({ version: 1, workerId: 'fixture', capabilities: { voice: true, graphics: true, aligner: true, ffmpeg: true } });
    const visuals = [];
    for (let i = 0; i < 7; i++) {
      const job = await h.runner.claimJob();
      if (job.step === 'visuals') visuals.push(job);
      const lease = { version: 1, jobId: job.jobId, leaseId: job.leaseId, step: job.step, inputDigest: job.inputDigest };
      assert.equal(await h.runner.finishJob({ ...lease, result: job.step === 'narration' ? { audio: TINY_AUDIO } : { clip: syntheticMp4().toString('base64') } }), true);
    }
    assert.equal(visuals.length, 2);
    assert.deepEqual(visuals[0].payload.graphic, sceneGraphics ? graphic : undefined);
    assert.equal('graphic' in visuals[1].payload, false);
  }
});
test('an approved image replaces a stored scene drawing', async t => {
  const graphic = { layout: 'card', title: 'Synthetic title', subtitle: '', items: [], highlight: null };
  const h = await runnerFixture(t, 'Video', { writeStage: async input => {
    const result = await h.writer(input);
    if (result.candidate?.output === 'Video') result.candidate.sceneGraphics = Array(5).fill(graphic);
    return result;
  } });
  await h.drive();
  await h.store.importMedia(h.run.topicId, { name: 'approved.png', mime: 'image/png',
    base64: Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).toString('base64'), approved: true, rights: 'Original synthetic image' });
  h.runner.heartbeat({ version: 1, workerId: 'fixture', capabilities: { voice: true, graphics: true, aligner: true, ffmpeg: true } });
  for (let i = 0; i < 5; i++) {
    const job = await h.runner.claimJob();
    assert.equal(await h.runner.finishJob({ version: 1, jobId: job.jobId, leaseId: job.leaseId, step: job.step, inputDigest: job.inputDigest, result: { audio: TINY_AUDIO } }), true);
  }
  const job = await h.runner.claimJob();
  assert.equal(job.step, 'visuals');
  assert.ok(job.payload.asset);
  assert.equal('graphic' in job.payload, false);
});
test('the voice reads the spoken form while alignment and captions keep the written line', async t => {
  const line = 'vLLM costs $20.';
  let h; h = await runnerFixture(t, 'Video', { writeStage: async input => {
    const result = await h.writer(input);
    if (result.candidate?.output === 'Video') result.candidate.storyboard.scenes[0].line = line;
    return result;
  } });
  await h.drive();
  h.runner.heartbeat({ version: 1, workerId: 'fixture', capabilities: { voice: true, graphics: true, aligner: true, ffmpeg: true } });
  const lines = {};
  for (let i = 0; i < 11; i++) {
    const job = await h.runner.claimJob();
    if (job.scene === 'Hook') lines[job.step] = job.payload.line ?? job.payload.scene.line;
    const result = job.step === 'narration' ? { audio: TINY_AUDIO } : job.step === 'visuals' ? { clip: syntheticMp4().toString('base64') } : { seconds: 4, cues: [{ start: 0, end: 1, text: job.payload.line }] };
    assert.equal(await h.runner.finishJob({ version: job.version, jobId: job.jobId, leaseId: job.leaseId, step: job.step, inputDigest: job.inputDigest, result }), true);
  }
  assert.deepEqual(lines, { narration: 'V L L M costs 20 dollars.', visuals: line, alignment: line });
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

test('a scene that fails the speech check is retaken once with clearer pauses, then blocks', async t => {
  for (const line of ['Image and question.', 'Two']) {
    const h = await runnerFixture(t, 'Video', { writeStage: async input => {
      const result = await h.writer(input);
      if (result.candidate?.output === 'Video') result.candidate.storyboard.scenes[1].line = line;
      return result;
    } });
    await h.drive();
    h.runner.heartbeat({ version: 1, workerId: 'fixture', capabilities: { voice: true, graphics: true, aligner: true, ffmpeg: true } });
    const seen = [];
    const step = async (fail = false) => {
      const job = await h.runner.claimJob(); assert.ok(job); seen.push(job);
      const lease = { version: 1, jobId: job.jobId, leaseId: job.leaseId, step: job.step, inputDigest: job.inputDigest };
      const result = job.step === 'narration' ? { audio: TINY_AUDIO } : job.step === 'visuals' ? { clip: syntheticMp4().toString('base64') } : { seconds: 4, cues: [{ start: 0, end: 4, text: job.payload.line }] };
      assert.equal(await h.runner.finishJob({ ...lease, ...(fail ? { error: 'speech' } : { result }) }), true);
      return job;
    };
    for (let i = 0; i < 11; i++) await step();
    assert.equal((await step(true)).scene, 'Setup');
    if (line === 'Two') {
      assert.equal((await h.read()).status, 'blocked', 'a line without a pause to add is not said again');
      continue;
    }
    const again = await step();
    assert.deepEqual([again.step, again.scene, again.payload.line], ['narration', 'Setup', 'Image, and question.']);
    const check = await step(true);
    assert.deepEqual([check.step, check.scene, check.payload.line], ['alignment', 'Setup', line], 'the check still reads the written line');
    const run = await h.read();
    assert.equal(run.status, 'blocked'); assert.match(run.reason, /speech/);
    assert.equal(await h.runner.claimJob(), null);
    assert.equal(run.steps.filter(s => s.billable).length, 3, 'a retake never asks the AI again');
    // Every other finished scene keeps its take.
    assert.equal(run.steps.filter(s => s.invalidated).length, 2);
  }
});
test('a scene that still fails is retaken once more with a pause only before the misheard word', async t => {
  // Each entry: the written line, the word every failed check reports, and what the voice is then asked to say.
  for (const [line, misheard, spoken] of [
    ['Edit a photo and the drive in swap fills.', 6, ['Edit a photo, and the drive in swap fills.', 'Edit a photo and the drive, in swap fills.']],
    ['The drive in swap fills.', 2, ['The drive, in swap fills.']],
    ['Image and question.', 1, ['Image, and question.']],
    ['Edit a photo and the drive in swap fills.', null, ['Edit a photo, and the drive in swap fills.']],
  ]) {
    const h = await runnerFixture(t, 'Video', { writeStage: async input => {
      const result = await h.writer(input);
      if (result.candidate?.output === 'Video') result.candidate.storyboard.scenes[1].line = line;
      return result;
    } });
    await h.drive();
    h.runner.heartbeat({ version: 1, workerId: 'fixture', capabilities: { voice: true, graphics: true, aligner: true, ffmpeg: true } });
    const said = [];
    for (let job; (job = await h.runner.claimJob());) {
      if (job.step === 'render') break;
      const setup = job.scene === 'Setup';
      if (setup && job.step === 'narration') said.push(job.payload.line);
      const outcome = setup && job.step === 'alignment' ? { error: 'speech', ...(misheard === null ? {} : { misheard }) } : { result:
        job.step === 'narration' ? { audio: TINY_AUDIO } : job.step === 'visuals' ? { clip: syntheticMp4().toString('base64') } : { seconds: 4, cues: [{ start: 0, end: 4, text: job.payload.line }] } };
      assert.equal(await h.runner.finishJob({ version: 1, jobId: job.jobId, leaseId: job.leaseId, step: job.step, inputDigest: job.inputDigest, ...outcome }), true);
    }
    assert.deepEqual(said, [line, ...spoken]);
    const run = await h.read();
    assert.equal(run.status, 'blocked'); assert.match(run.reason, /speech/);
    assert.equal(run.steps.filter(s => s.billable).length, 3, 'a retake never asks the AI again');
  }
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

test('US-009 AC-1 writing receives the frozen topic-claim provenance from the preparation', async t => {
  const { StudioRunner } = await import('../dist/modules/topics/studio-runner.js');
  let time = Date.parse('2026-01-01T00:00:00Z');
  const now = () => time;
  const store = await openStorage(null, { defer: fn => t.after(fn) }, { now: () => new Date(time) });
  const topic = { id: randomUUID(), title: 'Synthetic compression', format: 'Post' };
  await store.insert(topic);
  const source = await store.addSource(topic.id, { id: randomUUID(), kind: 'citation', value: 'Synthetic source' });
  const claim = await store.addClaim(topic.id, { id: randomUUID(), sourceId: source.id, text: 'Synthetic compression saves forty percent.', status: 'open' });
  await store.setClaimStatus(topic.id, claim.id, 'verified');
  const prepare = new StudioPrepareService({ options: () => ({ pairs: [{ provider: 'fixture', modelId: 'one' }] }) }, store, { now });
  const preview = await prepare.prepareStudio({ topicId: topic.id, topic });
  assert.deepEqual(preview.claimExcerptIds, [claim.id], 'preparation freezes which excerpts are topic claims');
  const consent = await prepare.consumeConsent({ token: preview.token, requestId: randomUUID(), consent: true }, { topicId: topic.id });
  const run = await store.startRun({ ...consent.start, preparation: consent.preparation });
  const seen = [];
  const runner = new StudioRunner(store, { now, writeStage: async input => {
    seen.push(input);
    return { state: 'done', evidence: { assertions: [], citations: [] }, candidate: null };
  } });
  await runner.tick();
  assert.equal(seen.length, 1);
  assert.deepEqual(seen[0].claimExcerptIds, [claim.id], 'the runner passes trusted claim ids privately to writing');
  assert.equal(run.preparation.claimExcerptIds[0], claim.id);
  // The frozen provenance is part of the consented inputs, never the prompt text.
  assert.equal(JSON.stringify(preview.prompts).includes('claimExcerptIds'), false);
});

test('US-006 AC-7 Documentary dispatches approved clips and blocks without footage', async t => {
  const h = await runnerFixture(t, 'Video', {}, 'Documentary');
  await h.drive();
  h.runner.heartbeat({ version: 1, workerId: 'fixture', capabilities: { voice: true, graphics: true, aligner: true, ffmpeg: true } });
  // No approved footage yet: the run blocks with one style-change action.
  const blocked = await h.runner.current(h.run.topicId);
  assert.equal(blocked.status, 'blocked'); assert.match(blocked.reason, /five approved clips/i);
  assert.equal(blocked.nextAction.kind, 'change-style');
  assert.equal(await h.runner.claimJob(), null);
  for (let i = 0; i < 5; i++) {
    const asset = await h.store.importMedia(h.run.topicId, { name: `clip-${i}.mp4`, mime: 'video/mp4',
      base64: syntheticMp4().toString('base64'), approved: true, rights: `Synthetic licence ${i}` });
    assert.ok(asset?.id);
  }
  assert.notEqual((await h.runner.current(h.run.topicId)).status, 'blocked');
  const jobs = [];
  for (let i = 0; i < 16; i++) {
    const job = await h.runner.claimJob(); assert.ok(job, `job ${i}`);
    jobs.push(job);
    const result = job.step === 'narration' ? { audio: TINY_AUDIO } : job.step === 'visuals' ? { clip: syntheticMp4().toString('base64') } : job.step === 'alignment' ? { seconds: 4, cues: [{ start: 0, end: 1, text: job.payload.line }] } : { mp4: syntheticMp4().toString('base64'), vtt: Buffer.from(syntheticVtt()).toString('base64'), srt: Buffer.from('1\n00:00:00,000 --> 00:00:01,000\nFixture').toString('base64'), cover: studioCover() };
    assert.equal(await h.runner.finishJob({ version: 1, jobId: job.jobId, leaseId: job.leaseId, step: job.step, inputDigest: job.inputDigest, result }), true);
  }
  const visuals = jobs.filter(job => job.step === 'visuals');
  assert.equal(visuals.length, 5);
  assert.deepEqual(visuals.map(job => job.payload.label), Array(5).fill('Approved footage'));
  for (const job of visuals) {
    assert.ok(job.payload.asset, 'the approved clip is pinned in the payload');
    assert.match(job.payload.asset.rights, /Synthetic licence/);
    assert.equal(job.inputs.length, 1);
    assert.equal(job.inputs[0].id, job.payload.asset.inputId);
    assert.equal(job.inputs[0].source, 'media');
    assert.equal(job.inputs[0].mime, job.payload.asset.mime);
    assert.equal(Buffer.from(job.inputs[0].base64, 'base64').length, job.payload.asset.bytes);
  }
  assert.equal(new Set(visuals.map(job => job.payload.asset.inputId)).size, 5, 'five distinct qualifying clips');
});

test('US-006 AC-7 a Documentary run with no footage recovers through a fresh style change', async t => {
  const { StudioChanges } = await import('../dist/modules/topics/studio-changes.js');
  const h = await runnerFixture(t, 'Video', {}, 'Documentary');
  await h.drive();
  h.runner.heartbeat({ version: 1, workerId: 'fixture', capabilities: { voice: true, graphics: true, aligner: true, ffmpeg: true } });
  assert.equal((await h.runner.current(h.run.topicId)).nextAction.kind, 'change-style');
  const prepare = new StudioPrepareService({ options: () => ({ pairs: [{ provider: 'fixture', modelId: 'one' }] }) }, h.store, { now: h.now });
  const change = { text: 'Change the style to Simple', targets: ['visuals'] };
  const before = await h.read();
  const preview = await prepare.prepareStudio({ topicId: h.run.topicId, topic: before.topic, runId: h.run.runId, change });
  assert.deepEqual(preview.change.affected.map(a => [a.output, a.stages]), [['Video', ['storyboard', 'narration', 'visuals', 'alignment', 'render']]]);
  assert.equal(preview.topic.style, 'Simple');
  assert.ok(preview.disclosure.inputs.includes('change-instructions'));
  assert.deepEqual(await h.read(), before, 'preparing the style change is read only');
  const changes = new StudioChanges(h.store, prepare);
  const revised = await changes.action(h.run.topicId, h.run.runId, { kind: 'revise', requestId: randomUUID(),
    expectedVersion: before.version, token: preview.token, change });
  assert.equal(revised.status, 'queued');
  assert.equal(revised.preparation.topic.style, 'Simple');
  assert.equal(revised.topic.style, 'Simple', 'the style change restyles this run only');
  // The regenerated storyboard uses the new style and dispatches illustrations.
  await h.drive();
  const candidate = (await h.read()).candidates.findLast(c => c.output === 'Video');
  assert.equal(candidate.storyboard.style, 'Simple');
  assert.equal((await h.runner.current(h.run.topicId)).nextAction?.kind ?? null, null);
  const job = await h.runner.claimJob();
  assert.equal(job.step, 'narration');
  // The saved topic record keeps the style the topic was created with.
  assert.equal((await h.store.readStudioScope(h.run.topicId)).topic.style, 'Documentary');
});

test('US-007 AC-7 the cover subtitle stays inside the worker bound without altering the shared short copy', async t => {
  const long = 'Synthetic compression keeps one image intact while the second one drops most of the detail. ' +
    'In this synthetic example the same picture shrinks from one thousand kilobytes to six hundred kilobytes. ' +
    'Compare quality before choosing a format for your own project.';
  assert.ok(Array.from(long).length > 240);
  const lines = ['Hook line.', 'Setup line.', 'Change line.', 'Result line.', 'Takeaway line.'];
  const h = await runnerFixture(t, 'Video', { writeStage: async input => {
    const result = await h.writer(input);
    if (result.candidate?.output === 'Video') {
      result.candidate.short = long;
      result.candidate.storyboard.scenes = lines.map(line => ({ line, seconds: 4, caption: line, note: '' }));
    }
    return result;
  } });
  await h.drive();
  h.runner.heartbeat({ version: 1, workerId: 'fixture', capabilities: { voice: true, graphics: true, aligner: true, ffmpeg: true } });
  let render;
  for (let i = 0; i < 16; i++) {
    const job = await h.runner.claimJob(); assert.ok(job);
    if (job.step === 'render') { render = job; break; }
    const result = job.step === 'narration' ? { audio: TINY_AUDIO } : job.step === 'visuals' ? { clip: syntheticMp4().toString('base64') } : { seconds: 4, cues: [{ start: 0, end: 1, text: job.payload.line }] };
    assert.equal(await h.runner.finishJob({ version: 1, jobId: job.jobId, leaseId: job.leaseId, step: job.step, inputDigest: job.inputDigest, result }), true);
  }
  assert.ok(render, 'the render is claimed once every scene is aligned');
  const subtitle = render.payload.cover.subtitle;
  assert.ok(Array.from(subtitle).length <= 240 && Array.from(subtitle).length > 0);
  assert.ok(long.startsWith(subtitle), 'the poster text is an opening of the reviewed short copy');
  assert.equal(long.slice(subtitle.length, subtitle.length + 1), ' ', 'the subtitle never cuts a word in half');
  const candidate = (await h.read()).candidates.find(c => c.output === 'Video');
  assert.equal(candidate.short, long, 'the shared short copy is never truncated');
});

// --- Branch fix: pinned scene footage, generated provenance and metadata reads ---
const clipBase64 = () => syntheticMp4().toString('base64');
const online = h => h.runner.heartbeat({ version: 1, workerId: 'fixture', capabilities: { voice: true, graphics: true, aligner: true, ffmpeg: true } });
const settle = (h, job, result) => h.runner.finishJob({ version: 1, jobId: job.jobId, leaseId: job.leaseId, step: job.step, inputDigest: job.inputDigest, result });
const importClip = (h, name, rights) => h.store.importMedia(h.run.topicId, { name, mime: 'video/mp4',
  base64: clipBase64(), approved: true, rights });
async function narrate(h, count = 5) {
  for (let i = 0; i < count; i++) {
    const job = await h.runner.claimJob();
    assert.equal(job.step, 'narration');
    assert.equal(await settle(h, job, { audio: TINY_AUDIO }), true);
  }
}

test('US-006 AC-7 Documentary pins five distinct scene clips that library additions never reshuffle', async t => {
  const h = await runnerFixture(t, 'Video', {}, 'Documentary');
  await h.drive(); online(h);
  for (let i = 0; i < 5; i++) assert.ok((await importClip(h, `clip-${i}.mp4`, `Synthetic licence ${i}`)).id);
  await narrate(h);
  const hook = await h.runner.claimJob();
  assert.equal(hook.step, 'visuals'); assert.equal(hook.scene, 'Hook');
  const pinned = (await h.read()).visualSelection;
  assert.equal(pinned.style, 'Documentary');
  assert.equal(pinned.beats.length, 5);
  assert.equal(new Set(pinned.beats).size, 5, 'five distinct scene clips are bound to the generation');
  assert.equal(pinned.beats[0], hook.payload.asset.inputId);
  assert.equal(await settle(h, hook, { clip: clipBase64() }), true);
  // A late import is never allowed to reshuffle the scenes already bound.
  const added = await importClip(h, 'late.mp4', 'Late licence');
  const setup = await h.runner.claimJob();
  assert.equal(setup.step, 'visuals'); assert.equal(setup.scene, 'Setup');
  assert.equal(setup.payload.asset.inputId, pinned.beats[1]);
  assert.notEqual(setup.payload.asset.inputId, added.id);
  assert.deepEqual((await h.read()).visualSelection.beats, pinned.beats, 'the persisted binding is stable');
});

for (const style of ['Simple', 'Color']) {
  test(`approved MP4 inserts reach only their named ${style} scene`, async t => {
    const h = await runnerFixture(t, 'Video', {}, style);
    await h.drive(); online(h);
    const insert = await importClip(h, 'Hook-tour.mp4', 'Synthetic rights');
    await importClip(h, 'unused.mp4', 'Synthetic rights');
    await importClip(h, 'Setup illustration.mp4', 'Original programmatic illustration');
    await importClip(h, 'Change.mp4 · Hook', 'Approved library footage: Synthetic');
    await narrate(h);
    const hook = await h.runner.claimJob();
    assert.equal(hook.payload.style, style);
    assert.equal(hook.payload.asset.inputId, insert.id);
    assert.equal(hook.inputs[0].mime, 'video/mp4');
    assert.equal(hook.inputs[0].source, 'media');
    assert.deepEqual((await h.read()).visualSelection.beats, [insert.id, null, null, null, null]);
    assert.equal(await settle(h, hook, { clip: clipBase64() }), true);
    assert.equal((await h.runner.claimJob()).payload.asset, null);
  });
  for (const completed of [true, false]) {
    test(`late image import preserves ${completed ? 'completed' : 'running'} ${style} illustration and production continues`, async t => {
      const h = await runnerFixture(t, 'Video', {}, style);
      await h.drive(); online(h);
      await narrate(h);
      const hook = await h.runner.claimJob();
      assert.equal(hook.step, 'visuals'); assert.equal(hook.scene, 'Hook');
      assert.equal(hook.payload.asset, null);
      assert.equal(hook.payload.label, 'Illustration');
      if (completed) assert.equal(await settle(h, hook, { clip: clipBase64() }), true);
      const hookStep = (await h.read()).steps.find(step => step.jobId === hook.jobId);
      const image = await h.store.importMedia(h.run.topicId, { name: 'late.png', mime: 'image/png',
        base64: Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).toString('base64'), approved: true, rights: 'Original synthetic image' });
      assert.ok(image.id);
      if (!completed) {
        assert.equal(await h.runner.claimJob(), null, 'the in-flight illustration still owns its lease');
        assert.equal((await h.read()).visualSelection.beats[0], null);
        assert.equal(await settle(h, hook, { clip: clipBase64() }), true);
      }
      for (const beat of ['Setup', 'Change', 'Result', 'Takeaway']) {
        const job = await h.runner.claimJob();
        assert.ok(job, 'late imports must not stall remaining visuals');
        assert.equal(job.step, 'visuals'); assert.equal(job.scene, beat);
        assert.equal(job.payload.asset.inputId, image.id, 'unclaimed scenes can use the late image');
        assert.equal(job.inputs[0].base64, Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).toString('base64'));
        assert.equal(await settle(h, job, { clip: clipBase64() }), true);
      }
      const run = await h.read();
      assert.deepEqual(run.visualSelection.beats, [null, image.id, image.id, image.id, image.id]);
      if (completed) assert.deepEqual(run.steps.find(step => step.jobId === hook.jobId), hookStep, 'completed illustration stays unchanged');
      for (let i = 0; i < 5; i++) {
        const job = await h.runner.claimJob();
        assert.equal(job.step, 'alignment');
        assert.equal(await settle(h, job, { seconds: 4, cues: [{ start: 0, end: 1, text: job.payload.line }] }), true);
      }
      const render = await h.runner.claimJob();
      assert.equal(render.step, 'render');
      assert.equal(render.inputs.find(input => input.id === hook.jobId).base64, clipBase64(), 'render uses the original illustration');
      assert.equal(await settle(h, render, { mp4: clipBase64(), vtt: Buffer.from(syntheticVtt()).toString('base64'),
        srt: Buffer.from('1\n00:00:00,000 --> 00:00:01,000\nFixture').toString('base64'), cover: studioCover() }), true);
      await h.runner.tick();
      assert.equal((await h.runner.current(h.run.topicId)).status, 'review');
    });
  }
}

test('US-006 AC-7 an unsuitable pinned clip is replaced explicitly by a qualifying alternative', async t => {
  const h = await runnerFixture(t, 'Video', {}, 'Documentary');
  await h.drive(); online(h);
  for (let i = 0; i < 5; i++) await importClip(h, `clip-${i}.mp4`, `Synthetic licence ${i}`);
  await narrate(h);
  const hook = await h.runner.claimJob();
  assert.equal(hook.scene, 'Hook');
  assert.equal(await settle(h, hook, { clip: clipBase64() }), true);
  const pinned = (await h.read()).visualSelection.beats;
  const spare = await importClip(h, 'spare.mp4', 'Spare licence');
  // The clip bound to Setup loses its recorded bytes; a qualifying alternative now exists.
  const read = h.store.readMediaBytes.bind(h.store);
  h.store.readMediaBytes = async (topicId, assetId) => assetId.toLowerCase() === pinned[1] ? null : read(topicId, assetId);
  const setup = await h.runner.claimJob();
  assert.equal(setup.step, 'visuals'); assert.equal(setup.scene, 'Setup');
  assert.equal(setup.payload.asset.inputId, spare.id, 'the unreadable selection is replaced, not retried forever');
  assert.deepEqual((await h.read()).visualSelection.beats, [pinned[0], spare.id, pinned[2], pinned[3], pinned[4]]);
  assert.notEqual((await h.runner.current(h.run.topicId)).status, 'blocked');
});

test('US-006 AC-7 generated motion clips never enter the approved footage pool', async t => {
  const h = await runnerFixture(t, 'Video', {}, 'Documentary');
  await h.drive(); online(h);
  for (let i = 0; i < 4; i++) await importClip(h, `clip-${i}.mp4`, `Synthetic licence ${i}`);
  const generated = { id: randomUUID(), name: 'Hook motion.mp4', mime: 'video/mp4', size: 128, rights: 'Original motion clip',
    generated: { jobId: randomUUID(), sourceAssetId: randomUUID(), revisionId: randomUUID(), beat: 'Hook', workflow: 'wan22-i2v-v1' } };
  const list = h.store.listMedia.bind(h.store);
  h.store.listMedia = async topicId => [...(await list(topicId) ?? []), generated];
  // Four imported clips beside one generated clip are not five qualifying clips.
  const blocked = await h.runner.current(h.run.topicId);
  assert.equal(blocked.status, 'blocked'); assert.equal(blocked.nextAction.kind, 'change-style');
  assert.equal(await h.runner.claimJob(), null);
  await importClip(h, 'clip-4.mp4', 'Synthetic licence 4');
  await narrate(h);
  const hook = await h.runner.claimJob();
  assert.equal(hook.step, 'visuals');
  assert.notEqual(hook.payload.asset.inputId, generated.id);
  const pinned = (await h.read()).visualSelection.beats;
  assert.equal(pinned.includes(generated.id), false, 'a generated clip belongs to its own revision and beat');
  assert.equal(new Set(pinned).size, 5);
});

test('US-002 AC-10 worker lease lookup and renewal read scheduling metadata only', async t => {
  const { StudioPrepareService } = await import('../dist/modules/topics/studio-prepare.js');
  const { StudioChanges } = await import('../dist/modules/topics/studio-changes.js');
  const h = await runnerFixture(t, 'Video'); await h.drive(); online(h);
  for (let i = 0; i < 5; i++) {
    const job = await h.runner.claimJob(); assert.equal(job.step, 'narration');
    assert.equal(await settle(h, job, { audio: TINY_AUDIO }), true);
  }
  for (let i = 0; i < 5; i++) {
    const job = await h.runner.claimJob(); assert.equal(job.step, 'visuals');
    assert.equal(await settle(h, job, { clip: clipBase64() }), true);
  }
  for (let i = 0; i < 5; i++) {
    const job = await h.runner.claimJob(); assert.equal(job.step, 'alignment');
    assert.equal(await settle(h, job, { seconds: 4, cues: [{ start: 0, end: 1, text: job.payload.line }] }), true);
  }
  const render = await h.runner.claimJob(); assert.equal(render.step, 'render');
  assert.equal(await settle(h, render, { mp4: paddedMp4(3 * 1024 * 1024).toString('base64'),
    vtt: Buffer.from(syntheticVtt()).toString('base64'), srt: Buffer.from('1\n00:00:00,000 --> 00:00:01,000\nFixture').toString('base64'), cover: studioCover() }), true);
  // A pace revision archives that generation together with its multi-megabyte render body.
  const prepare = new StudioPrepareService({ options: () => ({ pairs: [{ provider: 'fixture', modelId: 'one' }] }) }, h.store, { now: h.now });
  const change = { text: 'Slow down scene three', targets: ['narration'] };
  const before = await h.read();
  const preview = await prepare.prepareStudio({ topicId: h.run.topicId, topic: before.topic, runId: h.run.runId, change });
  const changes = new StudioChanges(h.store, prepare);
  await changes.action(h.run.topicId, h.run.runId, { kind: 'revise', requestId: randomUUID(), expectedVersion: before.version, token: preview.token, change });
  const counts = { full: 0, bodies: 0, meta: 0 };
  const readRun = h.store.readRun.bind(h.store);
  h.store.readRun = async (...args) => { counts.full++; return readRun(...args); };
  const readBodies = h.store.readStudioBodies.bind(h.store);
  h.store.readStudioBodies = async (...args) => { counts.bodies++; return readBodies(...args); };
  const readMeta = h.store.readRunMeta.bind(h.store);
  h.store.readRunMeta = async (...args) => { counts.meta++; return readMeta(...args); };
  await h.runner.tick();
  const job = await h.runner.claimJob();
  assert.equal(job.step, 'narration');
  const identity = { version: 1, jobId: job.jobId, leaseId: job.leaseId, step: job.step, inputDigest: job.inputDigest };
  assert.equal(await h.runner.renewJob(identity), true);
  assert.equal(await h.runner.finishJob({ ...identity, result: { audio: TINY_AUDIO } }), true);
  assert.equal(counts.full, 0, 'no scheduling or lease path performs a full run read');
  assert.equal(counts.bodies, 0, 'invalidated generations keep their large bodies archived');
  assert.ok(counts.meta >= 1, 'the indexed job lookup reads scheduling metadata');
});

test('a candidate stored before assertion mappings projects as an unmapped shape 1', async t => {
  const h = await runnerFixture(t, 'Post', { writeStage: async input => {
    if (input.stage !== 'post') return h.writer(input);
    const evidence = { assertions: [{ kind: 'factual', text: 'Fixture fact.', citations: ['c1'] }], citations: [] };
    // The pre-fix candidate: copy and its recorded citations, no shape, no short-copy mapping.
    return { state: 'done', evidence, candidate: { ...input.metadata, output: 'Post', citations: [],
      blocks: evidence.assertions, short: 'Legacy short copy.' } };
  } });
  await h.drive();
  const stored = (await h.read()).candidates.find(c => c.output === 'Post');
  assert.equal(stored.shape, undefined, 'the stored candidate is never rewritten');
  const view = await h.runner.current(h.run.topicId);
  assert.deepEqual(view.candidates.post, { ...stored, shape: 1 });
  assert.equal('shortBlocks' in view.candidates.post, false, 'no assertion mapping is invented');
  assert.equal(view.candidates.post.short, 'Legacy short copy.');
  assert.equal(view.candidates.brief.shape, 2, 'a candidate that recorded its references keeps them');
});


test('D-1 scene content ranks footage ahead of UUID order', async t => {
  const h = await runnerFixture(t, 'Video', {}, 'Documentary');
  await h.drive(); online(h);
  const clips = [];
  for (let i = 0; i < 6; i++) clips.push(await importClip(h, `unrelated-${i}.mp4`, 'Synthetic licence'));
  // Put the matching metadata last in UUID order, regardless of random ids.
  const ordered = clips.toSorted((a, b) => a.id.localeCompare(b.id));
  const match = ordered.at(-1);
  const list = h.store.listMedia.bind(h.store);
  h.store.listMedia = async id => (await list(id)).map(asset => ({ ...asset, name: asset.id === match.id ? 'One Hook observable-action.mp4' : 'unrelated.mp4' }));
  await narrate(h);
  const hook = await h.runner.claimJob();
  assert.equal(hook.payload.asset.inputId, match.id, 'match the scene, not just file eligibility');
});

test('D-1 worker needs-media replaces only the rejected scene and survives runner restart', async t => {
  const h = await runnerFixture(t, 'Video', {}, 'Documentary');
  await h.drive(); online(h);
  for (let i = 0; i < 6; i++) await importClip(h, `clip-${i}.mp4`, 'Synthetic licence');
  await narrate(h);
  const hook = await h.runner.claimJob();
  assert.equal(await settle(h, hook, { clip: clipBase64() }), true);
  const setup = await h.runner.claimJob();
  const pinned = (await h.read()).visualSelection.beats;
  const reject = job => h.runner.finishJob({ version: 1, jobId: job.jobId, leaseId: job.leaseId, step: job.step, inputDigest: job.inputDigest, error: 'needs-media' });
  assert.equal(await reject(setup), true);
  assert.equal(await reject(setup), false, 'late or duplicate rejection is fenced');
  const { StudioRunner } = await import('../dist/modules/topics/studio-runner.js');
  const restarted = new StudioRunner(h.store, h.options);
  restarted.heartbeat({ version: 1, workerId: 'fixture', capabilities: { voice: true, graphics: true, aligner: true, ffmpeg: true } });
  const replacement = await restarted.claimJob();
  assert.ok(replacement, 'a readable unsuitable clip must not leave the run blocked');
  assert.equal(replacement.scene, 'Setup');
  assert.notEqual(replacement.payload.asset.inputId, setup.payload.asset.inputId);
  const next = (await h.read()).visualSelection.beats;
  assert.deepEqual([next[0], ...next.slice(2)], [pinned[0], ...pinned.slice(2)], 'qualifying bindings stay pinned');
  assert.equal(await restarted.finishJob({ version: 1, jobId: replacement.jobId, leaseId: replacement.leaseId, step: replacement.step, inputDigest: replacement.inputDigest, error: 'needs-media' }), true);
  assert.equal(await restarted.claimJob(), null, 'finite alternatives, no looping on rejected footage');
  const view = await restarted.current(h.run.topicId);
  assert.equal(view.status, 'blocked');
  assert.equal(view.nextAction.kind, 'change-style');
});


test('D-2 current and replay project legacy Both short-copy references as Post-owned', async t => {
  const h = await runnerFixture(t, 'Both', { writeStage: async input => {
    const result = await h.writer(input);
    if (result.candidate?.output === 'Video') {
      delete result.candidate.shape;
      delete result.candidate.shortCitationOwner;
    }
    return result;
  } });
  await h.drive();
  const run = await h.read();
  const stored = run.candidates.find(c => c.output === 'Video');
  assert.equal(stored.shortCitationOwner, undefined);
  assert.equal((await h.runner.current(run.topicId)).candidates.video.shortCitationOwner, 'Post');
  assert.equal(h.runner.receipt(run).candidates.video.shortCitationOwner, 'Post');
  assert.deepEqual((await h.read()).candidates.find(c => c.output === 'Video'), stored);
});
