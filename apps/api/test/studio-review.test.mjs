import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../dist/app-wiring.js';
import { TOPIC_STORE } from '../dist/modules/topics/topic-store.js';
import { StudioRunner } from '../dist/modules/topics/studio-runner.js';
import { openStorage } from './storage-context.mjs';
import { reviewFixture, sharedReviewCases, reviewEdgeCases } from './studio-review-cases.mjs';
for (const [ac, name, scenario] of [...sharedReviewCases, ...reviewEdgeCases.map(([name, fn]) => ['edge', name, fn])]) {
  test(`US-009 AC-${ac} ${name} in memory`, async t => {
    const store = await openStorage(null, { defer: fn => t.after(fn) });
    await scenario(await reviewFixture(store));
  });
}
test('US-009 AC-5 manual save racing an in-flight memory promotion wins without partial writes', async t => {
  const store = await openStorage(null, { defer: fn => t.after(fn) }); const h = await reviewFixture(store);
  const original = store.studioReviewTransaction.bind(store); let raced = false;
  store.studioReviewTransaction = (topicId, requestId, apply) => original(topicId, requestId, async draft => {
    const save = draft.saveRevision.bind(draft);
    draft.saveRevision = async (...args) => {
      const result = await save(...args);
      if (!raced) { raced = true; await store.saveRevision(h.topic.id, 'Video', { snapshotId: h.snapshot.id, expectedHeadId: null, text: 'Winning manual draft' }); }
      return result;
    };
    return apply(draft);
  });
  await assert.rejects(h.save(), e => e.getStatus?.() === 409);
  assert.equal((await store.readRevisions(h.topic.id, 'Post')).history.length, 0);
  assert.equal((await h.head('Video')).revision.text, 'Winning manual draft');
  assert.equal((await store.listMedia(h.topic.id)).length, 0);
  assert.deepEqual((await h.read()).promoted, undefined);
});
async function http(t) {
  delete process.env.VEYRA_DATABASE_URL;
  const app = await createApp(); await app.init(); t.after(() => app.close());
  app.get(StudioRunner).onModuleDestroy();
  const h = await reviewFixture(app.get(TOPIC_STORE));
  const base = `/topics/${h.topic.id}/studio/runs/${h.run.runId}`;
  const inject = (method, url, payload) => app.getHttpAdapter().getInstance().inject({ method, url, payload });
  return { ...h, base, inject };
}
test('US-012 review projection identifies the exact completed render for promotion', async t => {
  const h = await http(t);
  const current = await h.inject('GET', `/topics/${h.topic.id}/studio/current`);
  assert.equal(current.statusCode, 200, current.body);
  assert.equal(current.json().data.renderJobId, h.render.jobId);
});
test('HTTP save and approve remain distinct, idempotent review actions', async t => {
  const h = await http(t);
  const body = { kind: 'save', requestId: crypto.randomUUID(), expectedVersion: (await h.read()).version,
    snapshotId: h.snapshot.id, confirmedClaimIds: [h.claim.id], outputs: [{ output: 'Post', candidateVersion: 2, expectedHeadId: null }], jobId: null };
  const saved = await h.inject('POST', h.base + '/actions', body);
  assert.equal(saved.statusCode, 200, saved.body); assert.equal(saved.json().ret, 0);
  assert.deepEqual((await h.inject('POST', h.base + '/actions', body)).json(), saved.json());
  assert.equal((await h.head('Post')).editorial, undefined);
  const approved = await h.inject('POST', h.base + '/actions', { kind: 'approve', requestId: crypto.randomUUID(), expectedVersion: saved.json().data.version, selection: 'Post', postRevisionId: (await h.head('Post')).revision.id });
  assert.equal(approved.statusCode, 200, approved.body);
  assert.equal(approved.json().data.eligibility.post.eligible, true);
  const current = await h.inject('GET', `/topics/${h.topic.id}/studio/current`);
  assert.equal(current.json().data.eligibility.post.eligible, true);
  const head = await h.head('Post');
  await h.store.saveRevision(h.topic.id, 'Post', { snapshotId: h.snapshot.id, expectedHeadId: head.revision.id, text: 'Later manual draft' });
  assert.deepEqual((await h.inject('POST', h.base + '/actions', body)).json(), saved.json(), 'response-loss receipt stays identical after later edits');
});
test('F1 HTTP scripts and cut approval are separate explicit requests before Both export', async t => {
  const h = await http(t); await h.save();
  const videoId = (await h.head('Video')).revision.id;
  const approve = async jobId => h.inject('POST', h.base + '/actions', {
    kind: 'approve', requestId: crypto.randomUUID(), expectedVersion: (await h.read()).version,
    selection: 'Both', postRevisionId: (await h.head('Post')).revision.id, videoRevisionId: videoId, jobId,
  });
  const packageResponse = async () => h.inject('GET', `${h.base}/package?${new URLSearchParams(await h.selection())}`);
  const cutUrl = `/topics/${h.topic.id}/outputs/Video/revisions/${videoId}/previews/${h.render.jobId}/review`;
  assert.equal((await approve(h.render.jobId)).statusCode, 409);
  const scripts = await approve(null); assert.equal(scripts.statusCode, 200, scripts.body);
  assert.equal(scripts.json().data.eligibility.video.eligible, false);
  assert.equal((await h.inject('GET', cutUrl)).json().data.decision, null);
  assert.equal((await packageResponse()).statusCode, 409);
  assert.equal((await approve(h.render.jobId)).statusCode, 409);
  const explicitCut = await h.inject('POST', cutUrl, { status: 'Approved' });
  assert.equal(explicitCut.statusCode, 201, explicitCut.body);
  assert.equal(explicitCut.json().data.decision.status, 'Approved');
  const current = await h.inject('GET', `/topics/${h.topic.id}/studio/current`);
  assert.equal(current.json().data.eligibility.both.eligible, true);
  assert.equal((await packageResponse()).statusCode, 200);
  const named = await approve(h.render.jobId); assert.equal(named.statusCode, 200, named.body);
  assert.equal(named.json().data.eligibility.both.eligible, true);
  assert.equal((await packageResponse()).statusCode, 200);
});
test('US-009 AC-11 HTTP package rechecks eligibility and refuses extra or stale IDs', async t => {
  const h = await http(t); await h.save(); await h.approve(); await h.approveCut();
  let calls = 0; const original = h.store.exportCut.bind(h.store);
  h.store.exportCut = async (...args) => { calls++; return original(...args); };
  const query = new URLSearchParams(await h.selection());
  const response = await h.inject('GET', `${h.base}/package?${query}`);
  assert.equal(response.statusCode, 200, response.body); assert.ok(calls >= 1);
  assert.equal(response.headers['content-type'], 'application/zip'); assert.equal(response.headers['cache-control'], 'no-store');
  assert.match(response.headers['content-disposition'], /attachment/); assert.equal(response.rawPayload.readUInt32LE(0), 0x04034b50);
  const extra = await h.inject('GET', `${h.base}/package?${query}&unexpected=x`); assert.equal(extra.statusCode, 400);
  query.set('postRevisionId', crypto.randomUUID()); assert.equal((await h.inject('GET', `${h.base}/package?${query}`)).statusCode, 409);
  await h.store.setClaimStatus(h.topic.id, h.claim.id, 'open');
  assert.equal((await h.inject('GET', `${h.base}/package?${new URLSearchParams(await h.selection())}`)).statusCode, 409);
});
test('US-009 AC-14 HTTP private files allow exact names and never traversal bytes', async t => {
  const h = await http(t);
  const good = await h.inject('GET', h.base + '/files/video.mp4'); assert.equal(good.statusCode, 200, good.body);
  assert.equal(good.headers['cache-control'], 'no-store'); assert.deepEqual(good.rawPayload, Buffer.from(h.artifacts.mp4, 'base64'));
  for (const name of ['..%2Fcover.png', '%252e%252e%252fcover.png', 'unknown.mp4']) {
    const r = await h.inject('GET', h.base + '/files/' + name); assert.equal(r.statusCode, 404, r.body);
    assert.notEqual(r.headers['content-type'], 'video/mp4');
  }
  const foreign = h.base.replace(h.topic.id, crypto.randomUUID());
  assert.equal((await h.inject('GET', foreign + '/files/video.mp4')).statusCode, 404);
});
test('browser rewrites include review files and package but never worker routes', async () => {
  const config = (await import('../../web/next.config.mjs')).default;
  const rules = await config.rewrites();
  for (const path of ['studio/prepare', 'studio/runs', 'studio/current', 'studio/runs/:runId/actions', 'studio/runs/:runId/files/:file', 'studio/runs/:runId/package']) assert.ok(rules.some(r => r.source === `/api/topics/:id/${path}`));
  assert.equal(rules.some(r => r.source.includes('studio-jobs')), false);
});
