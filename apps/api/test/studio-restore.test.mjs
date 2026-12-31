/**
 * US-010: restore stays isolated from an active studio run.
 *
 * The memory suite proves three things about one installation: an archive
 * taken while a run is live carries neither a draft claim nor a consent token,
 * a restore that does not succeed leaves the live generation exactly as it
 * was, and a restore that does succeed installs the promoted editorial work
 * with no run beside it, so no lease handed out before the restore can reach
 * the restored rows. Every fixture is synthetic and built through the public
 * store API; the two cases that drive the restore's own state object are
 * marked, because a successful restore is only reachable on an installation
 * that holds no topic.
 */
import { decideExample } from './studio-fixtures.mjs';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { BACKUP_RECORD_TYPES } from '../dist/modules/backup/backup-records.js';
import { restoreMemoryBackup } from '../dist/modules/backup/memory-backup.js';
import { StudioPrepareService } from '../dist/modules/topics/studio-prepare.js';
import { openStorage } from './storage-context.mjs';
import { freezeBrief } from './revision-cases.mjs';
import { reviewFixture } from './studio-review-cases.mjs';

/** The provisional copy only a run's candidates carry, never official history. */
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

const tally = records => {
  const counts = {};
  for (const type of BACKUP_RECORD_TYPES) counts[type] = 0;
  for (const record of records) counts[record.type] += 1;
  return counts;
};

/** The one memory installation of a case, closed with it. */
function open(t) {
  return openStorage(null, { defer: fn => t.after(fn) });
}

/**
 * A Both topic with one verified claim, a frozen brief and a live run whose
 * frozen preparation carries a real consent token. The first writing stage is
 * claimed and left in flight, so the worker that claimed it still holds a
 * lease while the candidates of the other stages are already stored.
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
  // A worker is in flight on the narration of the first scene of this run.
  const inFlight = await claim('narration', 'Hook');
  const triggered = await prepare.prepareStudio({ topicId: subject.id, topic, runId: run.runId });
  return { subject, brief, kept, prepare, prepared, requestId, consent, run, steps, inFlight, triggered };
}

test('US-010 AC-1 a backup during a run omits provisional claims in memory', async t => {
  const store = await open(t);
  const h = await runningFixture(store);
  const records = await exportRecords(store);
  const counts = tally(records);
  // The run really holds the draft claims the archive must leave behind.
  const live = await store.readRun(h.subject.id, h.run.runId);
  assert.equal(live.candidates.length, 3, 'the run must hold three candidates when the backup runs');
  assert.equal(live.candidates.find(candidate => candidate.output === 'Post').short, PROVISIONAL_SHORT);
  // No record type outside the archive table exists, so nothing of the run travels.
  assert.deepEqual(Object.keys(counts), [...BACKUP_RECORD_TYPES]);
  const serialized = JSON.stringify(records);
  assert.equal(serialized.includes(PROVISIONAL), false, 'no provisional claim text reaches the archive');
  assert.equal(serialized.includes(PROVISIONAL_QUOTE), false, 'no provisional quote reaches the archive');
  assert.equal(serialized.includes(PROVISIONAL_SHORT), false, 'no provisional short copy reaches the archive');
  assert.equal(serialized.includes(h.run.runId), false, 'no run identity reaches the archive');
  for (const candidate of live.candidates) {
    assert.equal(serialized.includes(candidate.id), false, 'no candidate identity reaches the archive');
  }
  // The archive's claims are the human-verified research claims and nothing else.
  assert.equal(counts.claim, 1);
  assert.equal(counts.revision, 0, 'a run promotes nothing before an explicit save');
  assert.equal(counts.decision, 0, 'a run never approves anything');
  const claim = records.find(record => record.type === 'claim');
  assert.deepEqual([claim.row.text, claim.row.status], [h.kept.text, 'verified']);
});

test('US-010 AC-2 a backup during a run omits consent tokens in memory', async t => {
  const store = await open(t);
  const h = await runningFixture(store);
  const live = await store.readRun(h.subject.id, h.run.runId);
  // The installation holds the consent the run was started under, so the
  // archive is proved to omit something the store really kept.
  assert.equal(live.preparation.token, h.prepared.token, 'the run keeps the preparation it was consented to');
  assert.equal(live.consent.inputDigest, h.consent.start.consent.inputDigest);
  assert.equal(live.consent.expiresAt, h.consent.start.consent.expiresAt);
  const records = await exportRecords(store);
  const serialized = JSON.stringify(records);
  for (const [name, value] of [
    ['the preview token', h.prepared.token],
    ['the consent receipt token', h.consent.preparation.token],
    ['the consent input digest', h.consent.start.consent.inputDigest],
    ['the consent expiry', String(h.consent.start.consent.expiresAt)],
    ['the start request id', h.requestId],
  ]) {
    assert.equal(serialized.includes(value), false, `${name} must not reach the archive`);
  }
  // No later preview token of the same installation travels either.
  assert.equal(serialized.includes(h.triggered.token), false, 'no recovery preview token reaches the archive');
});

test('US-010 AC-3 a failed restore preserves the active generation in memory', async t => {
  const store = await open(t);
  const h = await runningFixture(store);
  const source = await open(t);
  await reviewFixture(source);
  const records = await exportRecords(source);
  const before = await store.readRun(h.subject.id, h.run.runId);
  // The installation holds a topic, so the restore refuses before it pulls a record.
  assert.deepEqual(await store.restoreBackup(iterate(records)), { conflict: true });
  const after = await store.readRun(h.subject.id, h.run.runId);
  assert.deepEqual(after, before, 'a refused restore changes nothing of the live run');
  assert.equal(after.generation, h.run.generation);
  assert.deepEqual((await store.listStudioRuns()).map(run => run.runId), [h.run.runId]);
  // The lease the worker holds is still honoured after the refused restore.
  assert.equal(await store.renewStep(h.subject.id, h.run.runId, h.inFlight.key, h.inFlight.leaseId), true);
  const committed = await store.finishStep(h.subject.id, h.run.runId, h.inFlight.key, {
    leaseId: h.inFlight.leaseId, generation: h.inFlight.generation, inputDigest: h.inFlight.inputDigest,
    outputDigest: randomUUID(), result: { state: 'done' },
  });
  assert.ok(committed.runId, 'the in-flight lease of the active generation still commits');
  assert.equal((await store.readRevisions(h.subject.id, 'Post')).history.length, 0);
});

test('US-010 AC-3 a restore that fails mid-archive preserves the transient runs', async t => {
  const source = await open(t);
  const h = await runningFixture(source);
  const records = await exportRecords(source);
  const run = await source.readRun(h.subject.id, h.run.runId);
  // The store keeps its transient runs in the state a restore publishes into;
  // a restore is accepted only by an installation whose topics are empty, so
  // this state starts from the editorial emptiness the rule requires.
  const state = {
    brands: [], topics: [], byId: new Map(), previewArtifacts: new Map(), motionCandidates: new Map(),
    sequences: { preview: 0, motion: 0 },
    studioRuns: new Map([[h.subject.id, [run]]]),
    studioRequests: new Map([[h.requestId, { requestId: h.requestId, payload: 'fixture', receipt: run }]]),
  };
  const failure = new Error('archive read failed');
  async function* failing() {
    for (const record of records.slice(0, 6)) yield record;
    throw failure;
  }
  await assert.rejects(restoreMemoryBackup(failing(), state), error => error === failure);
  assert.deepEqual(state.topics, [], 'the failed restore installed nothing');
  assert.equal(state.studioRuns.get(h.subject.id)?.length, 1, 'the active run outlives the failed restore');
  assert.equal(state.studioRuns.get(h.subject.id)[0].generation, run.generation);
  assert.equal(state.studioRequests.size, 1, 'the frozen receipts outlive the failed restore');
});

test('US-010 AC-4 a studio finish after a successful restore cannot change restored data in memory', async t => {
  const source = await open(t);
  const h = await reviewFixture(source);
  await h.save(); await h.approve(); await h.approveCut();
  const records = await exportRecords(source);
  const before = {
    post: await source.readRevisions(h.topic.id, 'Post'),
    video: await source.readRevisions(h.topic.id, 'Video'),
    brief: await source.readBrief(h.topic.id),
    media: await source.listMedia(h.topic.id),
    cut: await source.readCutReview(h.topic.id, (await h.head('Video')).revision.id, h.render.jobId),
  };
  const target = await open(t);
  assert.equal('conflict' in await target.restoreBackup(iterate(records)), false, 'the empty installation accepts the archive');
  // The restored installation holds the promoted rows and no run at all.
  assert.deepEqual(await target.listStudioRuns(), []);
  assert.equal(await target.readRun(h.topic.id, h.run.runId), null);
  const after = {
    post: await target.readRevisions(h.topic.id, 'Post'),
    video: await target.readRevisions(h.topic.id, 'Video'),
    brief: await target.readBrief(h.topic.id),
    media: await target.listMedia(h.topic.id),
    cut: await target.readCutReview(h.topic.id, (await h.head('Video')).revision.id, h.render.jobId),
  };
  assert.deepEqual(after, before, 'the restored editorial work is the reviewed work');
  // Every way the old run could finish is refused by the restored installation.
  const render = (await h.read()).steps.at(-1);
  assert.equal(await target.renewStep(h.topic.id, h.run.runId, render.key, render.leaseId), false);
  assert.deepEqual(await target.finishStep(h.topic.id, h.run.runId, render.key, {
    leaseId: render.leaseId, generation: render.generation, inputDigest: render.inputDigest,
    outputDigest: randomUUID(), result: { state: 'done' },
  }), null);
  assert.equal(await target.claimStep(h.topic.id, h.run.runId, {
    stage: 'render', scene: null, inputDigest: render.inputDigest, dependencies: [], inputs: {}, billable: false,
    generation: h.run.generation, consentDigest: h.run.consent.inputDigest,
  }), null);
  // A new dispatch for the restored topic cannot invent a run either.
  assert.equal(await target.claimStep(h.topic.id, h.run.runId, {
    stage: 'post', scene: null, inputDigest: 'new-input', dependencies: [], inputs: {}, billable: false,
    generation: h.run.generation, consentDigest: h.run.consent.inputDigest,
  }), null);
  assert.equal(await target.stopRun(h.topic.id, h.run.runId, (await h.read()).version), null);
  assert.deepEqual({
    post: await target.readRevisions(h.topic.id, 'Post'),
    video: await target.readRevisions(h.topic.id, 'Video'),
    brief: await target.readBrief(h.topic.id),
    media: await target.listMedia(h.topic.id),
    cut: await target.readCutReview(h.topic.id, (await h.head('Video')).revision.id, h.render.jobId),
  }, before, 'no late finish changed a restored row');
});

test('US-010 AC-4 a successful restore discards transient studio runs and receipts', async t => {
  const source = await open(t);
  const h = await runningFixture(source);
  const records = await exportRecords(source);
  const run = await source.readRun(h.subject.id, h.run.runId);
  const receipt = { requestId: h.requestId, payload: 'fixture', receipt: run };
  // The transient half of the state a store hands its restore: the runs of the
  // process that wrote the archive, whose leases must not outlive the restore.
  const state = {
    brands: [], topics: [], byId: new Map(), previewArtifacts: new Map(), motionCandidates: new Map(),
    sequences: { preview: 0, motion: 0 },
    studioRuns: new Map([[h.subject.id, [run]]]),
    studioRequests: new Map([[h.requestId, receipt]]),
    studioJobs: new Map([[randomUUID(), { topicId: h.subject.id, runId: h.run.runId, stepKey: "fixture" }]]),
    studioBodies: new Map([[`${h.run.runId}:fixture`, { inputs: {}, result: {} }]]),
  };
  const result = await restoreMemoryBackup(iterate(records), state);
  assert.equal('conflict' in result, false, 'the empty installation accepted the archive');
  assert.equal(state.studioRuns.size, 0, 'the restored installation holds no run of the old generation');
  assert.equal(state.studioRequests.size, 0, 'no frozen receipt of the old installation survives');
  assert.equal(state.studioBodies.size, 0, 'no immutable step body of the old installation survives');
  assert.equal(state.studioJobs.size, 0, 'no transient job owner survives restore');
  // The editorial rows the archive carried are installed beside the discard.
  assert.deepEqual(state.topics.map(topic => topic.topic.id), [h.subject.id]);
  assert.deepEqual(state.byId.get(h.subject.id).claims.map(claim => [claim.text, claim.status]), [[h.kept.text, 'verified']]);
});

test('US-010 AC-5 a promoted approved preview survives a private archive round trip in memory', async t => {
  const source = await open(t);
  const h = await reviewFixture(source);
  await h.save(); await h.approve(); await h.approveCut();
  const videoId = (await h.head('Video')).revision.id;
  const records = await exportRecords(source);
  const target = await open(t);
  assert.equal('conflict' in await target.restoreBackup(iterate(records)), false, 'the empty installation accepts the archive');
  // The reviewed Post and the timed Video come back as the approved heads.
  for (const kind of ['Post', 'Video']) {
    assert.deepEqual(await target.readRevisions(h.topic.id, kind), await source.readRevisions(h.topic.id, kind));
    assert.equal((await target.readRevisions(h.topic.id, kind)).history[0].editorial.status, 'Approved');
  }
  // The private preview keeps its bytes, its chosen takes and its cut decision.
  const preview = await target.readPreview(h.topic.id, videoId);
  assert.equal(preview.latest.id, h.render.jobId);
  assert.equal(preview.lastReady.state, 'ready');
  assert.deepEqual(preview.selected, (await source.readPreview(h.topic.id, videoId)).selected);
  assert.deepEqual(await target.readPreviewMedia(h.topic.id, videoId, h.render.jobId, 'video'), Buffer.from(h.artifacts.mp4, 'base64'));
  assert.deepEqual(await target.readPreviewMedia(h.topic.id, videoId, h.render.jobId, 'captions'), Buffer.from(h.artifacts.vtt, 'base64'));
  const cut = await target.readCutReview(h.topic.id, videoId, h.render.jobId);
  assert.equal(cut.decision.status, 'Approved');
  assert.equal(cut.canExport, true, 'the restored approved cut stays exportable');
  // Exporting the restored cut yields the exact reviewed bytes.
  assert.deepEqual(await target.exportCut(h.topic.id, videoId, h.render.jobId, 'video'), Buffer.from(h.artifacts.mp4, 'base64'));
  assert.deepEqual(await target.exportCut(h.topic.id, videoId, h.render.jobId, 'captions'), Buffer.from(h.artifacts.vtt, 'base64'));
  // The promoted cover and the original illustrations travel as private assets.
  const names = (await target.listMedia(h.topic.id)).map(asset => asset.name);
  assert.deepEqual(names, (await source.listMedia(h.topic.id)).map(asset => asset.name));
  assert.ok(names.includes('Studio reviewed cover.png'));
  assert.equal((await target.listMedia(h.topic.id)).find(asset => asset.name === 'Studio reviewed cover.png').rights.trim().length > 0, true);
  // Nothing of the run itself travelled with the promoted work.
  assert.deepEqual(await target.listStudioRuns(), []);
});

test('US-010 AC-6 a restored approval fixture records the selected revision as Approved in memory', async t => {
  const source = await open(t);
  const h = await reviewFixture(source);
  await h.save();
  const postId = (await h.head('Post')).revision.id;
  // The explicit In review transition happens before the separate approval.
  await source.recordDecision(h.topic.id, 'Post', { revisionId: postId, status: 'In review' });
  assert.equal((await h.head('Post')).editorial.status, 'In review');
  await h.approve('Post');
  assert.equal((await h.head('Post')).editorial.status, 'Approved');
  const records = await exportRecords(source);
  assert.equal(tally(records).decision, 1, 'one decision row per selected revision');
  const target = await open(t);
  assert.equal('conflict' in await target.restoreBackup(iterate(records)), false, 'the empty installation accepts the archive');
  const post = await target.readRevisions(h.topic.id, 'Post');
  assert.deepEqual(post, await source.readRevisions(h.topic.id, 'Post'));
  assert.equal(post.history[0].revision.id, postId);
  assert.equal(post.history[0].editorial.status, 'Approved', 'the restored decision is the approval, not the earlier review');
  assert.equal(post.history[0].editorial.note, undefined);
});
