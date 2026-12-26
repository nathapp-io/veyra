import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { studioCandidateView } from '../dist/modules/topics/studio-store.js';
import { PrismaTopicRepository } from '../dist/modules/topics/prisma-topic.repository.js';
import { openStorage } from './storage-context.mjs';
import { createClock } from './render-store-cases.mjs';
import { started, stepInput } from './studio-store-cases.mjs';

for (const format of ['Both', 'Video', undefined]) {
  test(`D-2 legacy mapped video resolves short references using run format ${format}`, () => {
    const stored = { id: randomUUID(), runId: randomUUID(), version: 1, inputDigest: 'old', dependencies: [],
      output: 'Video', citations: [], short: 'Shared copy', shortBlocks: [{ kind: 'factual', text: 'Shared copy', citations: ['c1'] }],
      storyboard: {}, sceneCitations: Array.from({ length: 5 }, () => ['v1']) };
    const before = structuredClone(stored);
    const view = studioCandidateView(stored, format);
    assert.equal(view.shape, format === undefined ? 1 : 2);
    assert.equal(view.shortCitationOwner, format === 'Both' ? 'Post' : format === 'Video' ? 'Video' : undefined);
    assert.deepEqual(stored, before, 'read projection never rewrites historical bytes');
    assert.equal(studioCandidateView({ ...stored, shortCitationOwner: 'Video' }, 'Both').shortCitationOwner, 'Video');
  });
}

test('D-3 nonlegacy full reads and receipts query only active step keys before parsing', async () => {
  const repository = Object.create(PrismaTopicRepository.prototype);
  const run = { runId: randomUUID(), consent: { inputDigest: 'consent' }, steps: [
    { key: 'live', state: 'done', inputsDigest: 'known', consentDigest: 'consent', inputs: null, result: null },
    { key: 'old', invalidated: true, inputsDigest: 'known', consentDigest: 'consent', inputs: null, result: null },
  ] };
  const calls = [];
  const db = { studioStepBlob: { findMany: async query => {
    calls.push(query);
    const keys = query.where.stepKey?.in;
    assert.deepEqual(keys, ['live'], 'invalidated large or malformed JSON never leaves storage');
    return [{ stepKey: 'live', inputs: '{}', result: '{"ready":true}' }];
  } } };
  const full = await repository.studioRunRow(db, { id: run.runId, data: run }, true, () => assert.fail('not legacy'), () => assert.fail('not legacy'));
  const receipt = await repository.studioReceiptRun(db, run);
  assert.deepEqual(full.steps[0].result, { ready: true });
  assert.deepEqual(receipt.steps[0].result, { ready: true });
  assert.equal(full.steps[1].result, null);
  assert.equal(calls.length, 2);
});

test('D-3 memory worker ownership uses an index rather than enumerating topic runs', async t => {
  const clock = createClock();
  const store = await openStorage(null, { defer: fn => t.after(fn) }, { now: clock.now });
  const { run } = await started(store, clock);
  const step = await store.claimStep(run.topicId, run.runId, stepInput(run));
  t.mock.method(store.studioRuns, 'values', () => assert.fail('job lookup must not scan runs'));
  assert.deepEqual(await store.readStudioJob(step.jobId), { topicId: run.topicId, runId: run.runId, stepKey: step.key });
  assert.equal(await store.readStudioJob(randomUUID()), null);
});


test('D-3 legacy lifting still reads archived blobs and preserves inline historical media', async () => {
  const repository = Object.create(PrismaTopicRepository.prototype);
  const run = { runId: randomUUID(), consent: { inputDigest: 'consent' }, steps: [
    { key: 'live', stage: 'visuals', state: 'done', inputs: { old: 'input' }, result: { clip: 'inline-media' } },
    { key: 'old', stage: 'visuals', state: 'done', invalidated: true, inputs: null, result: null },
  ] };
  let queried = 0; const persisted = []; let touched;
  const db = { studioStepBlob: { findMany: async query => {
    queried++;
    assert.equal(query.where.stepKey, undefined, 'legacy lifting retains the historical migration path');
    return [{ stepKey: 'old', inputs: '{}', result: '{"clip":"archived-media"}' }];
  } } };
  const full = await repository.studioRunRow(db, { id: run.runId, data: run }, true, body => persisted.push(body), meta => { touched = meta; });
  assert.equal(queried, 1);
  assert.equal(persisted.length, 1);
  assert.deepEqual(persisted[0].result, { clip: 'inline-media' });
  assert.deepEqual(full.steps[0].result, { clip: 'inline-media' });
  assert.equal(full.steps[1].result, null);
  assert.equal(touched.steps[0].result, null, 'the rewritten metadata never embeds media');
});
