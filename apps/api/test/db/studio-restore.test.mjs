/**
 * US-010 in PostgreSQL: restore stays isolated from an active studio run.
 *
 * Each case opens its own disposable schema, so the two sides of a round trip
 * never share rows. The transient studio rows live in studio_runs and
 * studio_requests, which no archive carries: these cases read them with a
 * second connection, because only the database can show that a live run really
 * was stored while the archive omitted it, and that a refused restore left the
 * generation it holds untouched.
 */
import { decideExample } from '../studio-fixtures.mjs';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { StudioPrepareService } from '../../dist/modules/topics/studio-prepare.js';
import { openStorage } from '../storage-context.mjs';
import { freezeBrief } from '../revision-cases.mjs';
import { reviewFixture } from '../studio-review-cases.mjs';
import { createTopicFixture, databaseSkipReason } from './fixtures.mjs';

const PROVISIONAL = 'Provisional claim from the model';
const PROVISIONAL_QUOTE = 'Forty percent of nothing';
const PROVISIONAL_SHORT = 'Provisional short copy';
const BOARD = { style: 'Simple', scenes: ['One', 'two', 'three', 'four', 'five.'].map(line => ({ line, seconds: 4, caption: line, note: '' })) };

async function* iterate(records) {
  for (const record of records) yield record;
}

async function exportRecords(store) {
  const records = [];
  for await (const record of store.exportBackup()) records.push(record);
  return records;
}

/** A fresh empty schema with its own store connection. */
async function open(t) {
  const fixture = await createTopicFixture();
  t.after(() => fixture.close());
  const cleanup = { defer: fn => t.after(fn) };
  return { store: await openStorage(fixture.url, cleanup), fixture, cleanup };
}

/** The transient studio rows a second connection counts in the schema. */
async function studioRowCounts(fixture) {
  const runs = await fixture.query('SELECT count(*)::int AS rows FROM "studio_runs"');
  const requests = await fixture.query('SELECT count(*)::int AS rows FROM "studio_requests"');
  return { runs: runs.rows[0].rows, requests: requests.rows[0].rows };
}

/** The stored JSON of every transient run, as the database keeps it. */
async function storedRunText(fixture) {
  const { rows } = await fixture.query('SELECT "data"::text AS data FROM "studio_runs" ORDER BY "generation" ASC');
  return rows.map(row => row.data).join('\n');
}

/**
 * A Both topic with one verified claim, a frozen brief and a live run whose
 * frozen preparation carries a real consent token. The narration step of the
 * first scene is claimed and left in flight, so a worker holds a lease.
 */
async function runningFixture(store) {
  const subject = { id: randomUUID(), title: 'Synthetic studio restore', format: 'Both', style: 'Simple' };
  await store.insert(subject);
  const source = { id: randomUUID(), kind: 'citation', value: 'Lab notes' };
  await store.addSource(subject.id, source);
  const kept = { id: randomUUID(), sourceId: source.id, text: 'Sample size', status: 'open' };
  await store.addClaim(subject.id, kept);
  await store.setClaimStatus(subject.id, kept.id, 'verified');
  const brief = await freezeBrief(store, subject.id, 'First');
  const prepare = new StudioPrepareService(
    { options: () => ({ pairs: [{ provider: 'fixture', modelId: 'one' }] }) },
    store,
    { now: () => Date.now(), workerHeartbeat: () => Date.now() },
  );
  const topic = { title: subject.title, format: 'Both', style: 'Simple' };
  const prepared = await prepare.prepareStudio({ topicId: subject.id, topic });
  const requestId = randomUUID();
  const consent = await prepare.consumeConsent({ token: prepared.token, requestId, consent: true }, { topicId: subject.id });
  const run = await store.startRun({ ...consent.start, preparation: consent.preparation });
  assert.ok(run.runId, 'the prepared consent must start a run');
  const citation = { id: 'c1', excerptId: 'local-1', claimId: null, title: 'Lab', citation: 'Synthetic lab', quote: PROVISIONAL_QUOTE };
  const block = { kind: 'factual', text: PROVISIONAL, citations: ['c1'] };
  const steps = [];
  const claim = async (stage, scene = null) => {
    const claimed = await store.claimStep(subject.id, run.runId, {
      stage, scene, inputDigest: randomUUID(), dependencies: steps.map(step => step.key),
      inputs: { payload: { instruction: 'Synthetic stage input' } }, billable: false,
      generation: run.generation, consentDigest: run.consent.inputDigest,
    });
    assert.ok(claimed, `the ${stage} step must be claimable`);
    steps.push(claimed);
    return claimed;
  };
  const finish = async (claimed, result, candidate) => {
    const saved = await store.finishStep(subject.id, run.runId, claimed.key, {
      leaseId: claimed.leaseId, generation: claimed.generation, inputDigest: claimed.inputDigest,
      outputDigest: randomUUID(), result,
      ...(candidate ? { candidate: { id: randomUUID(), runId: run.runId, inputDigest: claimed.inputDigest,
        dependencies: steps.map(step => step.key), citations: [citation], ...candidate } } : {}),
    });
    assert.ok(saved.runId, `the ${claimed.stage} step must commit its candidate`);
  };
  await finish(await claim('evidence'), { state: 'done', assertions: [{ text: PROVISIONAL, quote: PROVISIONAL_QUOTE }] });
  await finish(await claim('brief'), { state: 'done' },
    { output: 'Brief', version: 1, brief: { audience: 'Readers', question: 'Why?', answer: PROVISIONAL, example: 'Lab', evidence: [block] } });
  assert.ok((await decideExample(store, subject.id, run.runId))?.runId);
  await finish(await claim('post'), { state: 'done' }, { output: 'Post', version: 2, blocks: [block], short: PROVISIONAL_SHORT });
  await finish(await claim('storyboard'), { state: 'done' }, { output: 'Video', version: 3, storyboard: BOARD, short: PROVISIONAL_SHORT });
  const inFlight = await claim('narration', 'Hook');
  return { subject, brief, kept, prepared, requestId, consent, run, steps, inFlight };
}

test('US-010 AC-1 a backup during a run omits provisional claims in PostgreSQL', { skip: databaseSkipReason() }, async t => {
  const { store, fixture } = await open(t);
  const h = await runningFixture(store);
  // The live run and its candidates are durably stored before the export.
  const stored = await storedRunText(fixture);
  assert.equal(stored.includes(PROVISIONAL), true, 'the database holds the provisional claim of the live run');
  assert.equal(stored.includes(PROVISIONAL_SHORT), true, 'the database holds the provisional short copy');
  const records = await exportRecords(store);
  const serialized = JSON.stringify(records);
  assert.equal(serialized.includes(PROVISIONAL), false, 'no provisional claim text reaches the archive');
  assert.equal(serialized.includes(PROVISIONAL_QUOTE), false, 'no provisional quote reaches the archive');
  assert.equal(serialized.includes(PROVISIONAL_SHORT), false, 'no provisional short copy reaches the archive');
  assert.equal(serialized.includes(h.run.runId), false, 'no run identity reaches the archive');
  assert.deepEqual(records.filter(record => record.type === 'revision'), [], 'a run promotes nothing before an explicit save');
  assert.deepEqual(records.filter(record => record.type === 'decision'), [], 'a run never approves anything');
  assert.deepEqual(records.filter(record => record.type === 'claim').map(record => [record.row.text, record.row.status]),
    [[h.kept.text, 'verified']]);
  // Nothing of the installation's twenty-two record types escaped the table.
  assert.equal(records.some(record => !['topic', 'source', 'claim', 'brief', 'revision', 'decision', 'media', 'slot',
    'renderJob', 'narrationTake', 'narrationSelection', 'previewJob', 'previewRequest', 'previewArtifact',
    'previewDecision', 'motionJob', 'motionCandidate'].includes(record.type)), false);
});

test('US-010 AC-2 a backup during a run omits consent tokens in PostgreSQL', { skip: databaseSkipReason() }, async t => {
  const { store, fixture } = await open(t);
  const h = await runningFixture(store);
  const stored = await storedRunText(fixture);
  assert.equal(stored.includes(h.prepared.token), true, 'the database holds the consent token of the live run');
  assert.equal(stored.includes(h.consent.start.consent.inputDigest), true, 'the database holds the consent digest');
  const serialized = JSON.stringify(await exportRecords(store));
  for (const [name, value] of [
    ['the preview token', h.prepared.token],
    ['the consent receipt token', h.consent.preparation.token],
    ['the consent input digest', h.consent.start.consent.inputDigest],
    ['the consent expiry', String(h.consent.start.consent.expiresAt)],
    ['the start request id', h.requestId],
  ]) {
    assert.equal(serialized.includes(value), false, `${name} must not reach the archive`);
  }
});

test('US-010 AC-3 a failed restore preserves the active generation in PostgreSQL', { skip: databaseSkipReason() }, async t => {
  const source = await open(t);
  await reviewFixture(source.store);
  const records = await exportRecords(source.store);
  const { store, fixture } = await open(t);
  const h = await runningFixture(store);
  const before = await store.readRun(h.subject.id, h.run.runId);
  // One request started the run and one accepted its example.
  assert.deepEqual(await studioRowCounts(fixture), { runs: 1, requests: 2 });
  // The installation holds a topic, so the restore refuses before it pulls a record.
  assert.deepEqual(await store.restoreBackup(iterate(records)), { conflict: true });
  // The transient rows of the refused restore are not deleted by it: a
  // restore that cannot install must clear nothing at all.
  assert.deepEqual(await studioRowCounts(fixture), { runs: 1, requests: 2 });
  const after = await store.readRun(h.subject.id, h.run.runId);
  assert.deepEqual(after, before, 'a refused restore changes nothing of the live run');
  assert.equal(after.generation, h.run.generation);
  assert.deepEqual((await store.listStudioRuns()).map(run => run.runId), [h.run.runId]);
  // The lease of the active generation still commits after the refusal.
  assert.equal(await store.renewStep(h.subject.id, h.run.runId, h.inFlight.key, h.inFlight.leaseId), true);
  const committed = await store.finishStep(h.subject.id, h.run.runId, h.inFlight.key, {
    leaseId: h.inFlight.leaseId, generation: h.inFlight.generation, inputDigest: h.inFlight.inputDigest,
    outputDigest: randomUUID(), result: { state: 'done' },
  });
  assert.ok(committed.runId, 'the in-flight lease of the active generation still commits');
  assert.equal((await store.readRevisions(h.subject.id, 'Post')).history.length, 0);
});

test('US-010 AC-4 a studio finish after a successful restore cannot change restored data in PostgreSQL', { skip: databaseSkipReason() }, async t => {
  const source = await open(t);
  const h = await reviewFixture(source.store);
  await h.save(); await h.approve(); await h.approveCut();
  const records = await exportRecords(source.store);
  const videoId = (await h.head('Video')).revision.id;
  const before = {
    post: await source.store.readRevisions(h.topic.id, 'Post'),
    video: await source.store.readRevisions(h.topic.id, 'Video'),
    brief: await source.store.readBrief(h.topic.id),
    media: await source.store.listMedia(h.topic.id),
    cut: await source.store.readCutReview(h.topic.id, videoId, h.render.jobId),
  };
  const target = await open(t);
  assert.equal('conflict' in await target.store.restoreBackup(iterate(records)), false, 'the empty installation accepts the archive');
  // The restored installation holds the promoted rows and no transient run.
  assert.deepEqual(await studioRowCounts(target.fixture), { runs: 0, requests: 0 });
  assert.deepEqual(await target.store.listStudioRuns(), []);
  assert.equal(await target.store.readRun(h.topic.id, h.run.runId), null);
  const read = async () => ({
    post: await target.store.readRevisions(h.topic.id, 'Post'),
    video: await target.store.readRevisions(h.topic.id, 'Video'),
    brief: await target.store.readBrief(h.topic.id),
    media: await target.store.listMedia(h.topic.id),
    cut: await target.store.readCutReview(h.topic.id, videoId, h.render.jobId),
  });
  assert.deepEqual(await read(), before, 'the restored editorial work is the reviewed work');
  // Every way the old run could finish is refused by the restored installation.
  const render = (await h.read()).steps.at(-1);
  assert.equal(await target.store.renewStep(h.topic.id, h.run.runId, render.key, render.leaseId), false);
  assert.deepEqual(await target.store.finishStep(h.topic.id, h.run.runId, render.key, {
    leaseId: render.leaseId, generation: render.generation, inputDigest: render.inputDigest,
    outputDigest: randomUUID(), result: { state: 'done' },
  }), null);
  assert.equal(await target.store.claimStep(h.topic.id, h.run.runId, {
    stage: 'post', scene: null, inputDigest: 'late-input', dependencies: [], inputs: {}, billable: false,
    generation: h.run.generation, consentDigest: h.run.consent.inputDigest,
  }), null);
  assert.equal(await target.store.stopRun(h.topic.id, h.run.runId, (await h.read()).version), null);
  assert.deepEqual(await read(), before, 'no late finish changed a restored row');
  assert.deepEqual(await studioRowCounts(target.fixture), { runs: 0, requests: 0 }, 'no late finish resurrected a run');
});

test('US-010 AC-5 a promoted approved preview survives a private archive round trip in PostgreSQL', { skip: databaseSkipReason() }, async t => {
  const source = await open(t);
  const h = await reviewFixture(source.store);
  await h.save(); await h.approve(); await h.approveCut();
  const videoId = (await h.head('Video')).revision.id;
  const records = await exportRecords(source.store);
  const target = await open(t);
  assert.equal('conflict' in await target.store.restoreBackup(iterate(records)), false, 'the empty installation accepts the archive');
  for (const kind of ['Post', 'Video']) {
    assert.deepEqual(await target.store.readRevisions(h.topic.id, kind), await source.store.readRevisions(h.topic.id, kind));
    assert.equal((await target.store.readRevisions(h.topic.id, kind)).history[0].editorial.status, 'Approved');
  }
  // The private preview keeps its chosen takes, its bytes and its cut decision.
  const preview = await target.store.readPreview(h.topic.id, videoId);
  assert.equal(preview.latest.id, h.render.jobId);
  assert.equal(preview.lastReady.state, 'ready');
  assert.deepEqual(preview.selected, (await source.store.readPreview(h.topic.id, videoId)).selected);
  assert.deepEqual(await target.store.readPreviewMedia(h.topic.id, videoId, h.render.jobId, 'video'), Buffer.from(h.artifacts.mp4, 'base64'));
  const cut = await target.store.readCutReview(h.topic.id, videoId, h.render.jobId);
  assert.equal(cut.decision.status, 'Approved');
  assert.equal(cut.canExport, true, 'the restored approved cut stays exportable');
  assert.deepEqual(await target.store.exportCut(h.topic.id, videoId, h.render.jobId, 'video'), Buffer.from(h.artifacts.mp4, 'base64'));
  assert.deepEqual(await target.store.exportCut(h.topic.id, videoId, h.render.jobId, 'captions'), Buffer.from(h.artifacts.vtt, 'base64'));
  // The promoted cover and the original illustrations come back as library assets.
  const names = (await target.store.listMedia(h.topic.id)).map(asset => asset.name);
  assert.deepEqual(names, (await source.store.listMedia(h.topic.id)).map(asset => asset.name));
  assert.ok(names.includes('Studio reviewed cover.png'));
  assert.deepEqual(await target.store.listStudioRuns(), [], 'nothing of the run travelled with the promoted work');
});

test('US-010 AC-6 a restored approval fixture records the selected revision as Approved in PostgreSQL', { skip: databaseSkipReason() }, async t => {
  const source = await open(t);
  const h = await reviewFixture(source.store);
  await h.save();
  const postId = (await h.head('Post')).revision.id;
  // The explicit In review transition happens before the separate approval.
  await source.store.recordDecision(h.topic.id, 'Post', { revisionId: postId, status: 'In review' });
  assert.equal((await h.head('Post')).editorial.status, 'In review');
  await h.approve('Post');
  assert.equal((await h.head('Post')).editorial.status, 'Approved');
  const decisions = async fixture => (await fixture.query(
    'SELECT "revisionId", "status", "note" FROM "editorial_decisions" ORDER BY "revisionId" ASC',
  )).rows;
  assert.deepEqual(await decisions(source.fixture), [{ revisionId: postId, status: 'Approved', note: null }]);
  const records = await exportRecords(source.store);
  const target = await open(t);
  assert.equal('conflict' in await target.store.restoreBackup(iterate(records)), false, 'the empty installation accepts the archive');
  const post = await target.store.readRevisions(h.topic.id, 'Post');
  assert.deepEqual(post, await source.store.readRevisions(h.topic.id, 'Post'));
  assert.equal(post.history[0].revision.id, postId);
  assert.equal(post.history[0].editorial.status, 'Approved', 'the restored decision is the approval, not the earlier review');
  assert.deepEqual(await decisions(target.fixture), [{ revisionId: postId, status: 'Approved', note: null }]);
});
