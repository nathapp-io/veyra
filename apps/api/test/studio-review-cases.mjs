import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import { freezeBrief } from './revision-cases.mjs';
import { syntheticMp4, syntheticVtt } from './preview-lease-cases.mjs';
import { tinyFlacBase64 } from './narration-flac.mjs';
import { studioCover, decideExample } from './studio-fixtures.mjs';

export async function reviewFixture(store, competitor = store, options = {}) {
  const { StudioReview } = await import('../dist/modules/topics/studio-review.js');
  const { StudioPackageService } = await import('../dist/modules/topics/studio-package.js');
  const review = new StudioReview(store); const packages = new StudioPackageService(store);
  const topic = { id: randomUUID(), title: 'Synthetic savings', format: 'Both', style: 'Simple' };
  await store.insert(topic);
  const source = { id: randomUUID(), kind: 'citation', value: 'Synthetic lab' };
  const link = 'https://example.com/lab';
  if (!options.bare) await store.addSource(topic.id, source);
  const claim = { id: randomUUID(), sourceId: source.id, text: 'Saved forty percent.', status: 'verified' };
  if (!options.bare) await store.addClaim(topic.id, claim);
  // A second verified claim from the same source with the identical quote.
  const duplicate = options.duplicateQuote ? { id: randomUUID(), sourceId: source.id, text: claim.text, status: 'verified' } : null;
  if (duplicate) await store.addClaim(topic.id, duplicate);
  const snapshot = options.bare ? null : await freezeBrief(store, topic.id, 'Explain synthetic savings');
  const scope = await store.readStudioScope(topic.id);
  let run = await store.startRun({ requestId: randomUUID(), topicId: topic.id, topic,
    expectedHeads: scope.heads, expectedScopeDigest: scope.digest,
    consent: { inputDigest: 'fixture', expiresAt: Date.now() + 3500000 } });
  const citation = { id: 'c1', excerptId: 'local-1', claimId: options.unlinked || options.bare ? null : claim.id, title: 'Lab', citation: options.bare ? link : source.value, quote: claim.text };
  const block = { kind: 'factual', text: claim.text, citations: ['c1'] };
  const board = { style: 'Simple', scenes: ['One', 'two', 'three', 'four', 'five.'].map(line => ({ line, seconds: 4, caption: line, note: '' })) };
  const steps = [];
  const step = async (stage, scene, inputs, result, candidate) => {
    const s = await store.claimStep(topic.id, run.runId, { stage, scene, inputDigest: randomUUID(), dependencies: steps.map(s => s.key), inputs, billable: false,
      generation: run.generation, consentDigest: run.consent.inputDigest });
    assert.ok(s);
    run = await store.finishStep(topic.id, run.runId, s.key, { leaseId: s.leaseId, generation: s.generation, inputDigest: s.inputDigest, outputDigest: randomUUID(), result,
      ...(candidate ? { candidate: { id: randomUUID(), runId: run.runId, version: candidate.output === 'Post' ? 2 : candidate.output === 'Video' ? 3 : 1,
        inputDigest: s.inputDigest, dependencies: [...steps.map(s => s.key), s.key], citations: [citation], ...candidate } } : {}) });
    steps.push(s); return s;
  };
  await step('brief', null, {}, {}, { output: 'Brief', brief: { audience: 'Readers', question: 'Why?', answer: claim.text, example: 'Lab', evidence: [block] } });
  run = await decideExample(store, topic.id, run.runId);
  await step('post', null, {}, {}, { output: 'Post', shape: 2, blocks: [block], short: 'Reviewed shared short.', shortBlocks: [block] });
  // The script is not written yet, so the run still has an AI request to make.
  if (options.writing) return { store, topic, claim, link, run, review, read: () => store.readRun(topic.id, run.runId) };
  const own = options.scriptQuote ? [citation, { ...citation, id: 'c2', quote: options.scriptQuote }] : [citation];
  await step('storyboard', null, {}, {}, { output: 'Video', citations: own, shape: 2, storyboard: board, short: 'Reviewed shared short.', shortBlocks: [block], shortCitationOwner: 'Video', sceneCitations: [['c1'], ['c1'], ['c1'], ['c1'], ['c1']] });
  // An approved library clip the scenes are drawn from, when the case supplies footage.
  const footage = options.footage ? await store.importMedia(topic.id, { name: 'Synthetic footage.mp4', mime: 'video/mp4',
    base64: syntheticMp4().toString('base64'), approved: true, rights: 'Synthetic footage licence' }) : null;
  run = await store.selectStudioVisuals(topic.id, run.runId, { generation: run.generation, style: 'Simple', beats: Array(5).fill(footage?.id ?? null) }, null);
  assert.ok(run.runId);
  for (const [i, beat] of ['Hook', 'Setup', 'Change', 'Result', 'Takeaway'].entries()) {
    await step('narration', beat, { payload: { line: board.scenes[i].line, voice: 'Puck', seed: i, speed: 95 } }, { audio: tinyFlacBase64() });
    await step('visuals', beat, { payload: { style: 'Simple', scene: board.scenes[i], ...(footage ?
      { asset: { inputId: footage.id, mime: 'video/mp4', bytes: footage.size, rights: footage.rights }, label: 'Approved footage' } :
      { asset: null, label: 'Illustration' }) } }, { clip: syntheticMp4().toString('base64') });
    await step('alignment', beat, {}, { seconds: 4, cues: [{ start: 0, end: 1, text: board.scenes[i].line }] });
  }
  const timed = { ...board, scenes: board.scenes.map(s => ({ ...s, caption: `[0.00] ${s.line}` })) };
  const artifacts = { mp4: syntheticMp4().toString('base64'), vtt: Buffer.from(syntheticVtt()).toString('base64'),
    ...(options.brokenRender ? { mp4: Buffer.from('broken').toString('base64') } : {}),
    srt: Buffer.from('1\n00:00:00,000 --> 00:00:01,000\nSynthetic\n').toString('base64'), cover: studioCover() };
  const render = await step('render', null, { payload: { board: timed } }, artifacts);
  run = await store.setStudioState(topic.id, run.runId, run.version, 'review', null);
  const read = () => store.readRun(topic.id, run.runId);
  const action = async (extra, requestId = randomUUID()) => review.action(topic.id, run.runId, { requestId, expectedVersion: (await read()).version, ...extra });
  const evidence = () => review.evidence(topic.id, run.runId);
  const save = (outputs = ['Post', 'Video'], extra = {}, requestId = undefined) => action({ kind: 'save', quotes: [], outputs: outputs.map(output => ({ output, candidateVersion: output === 'Post' ? 2 : 3, expectedHeadId: null })), jobId: outputs.includes('Video') ? render.jobId : null, ...extra }, requestId);
  const head = async kind => (await store.readRevisions(topic.id, kind)).history[0];
  const approve = async (selection = 'Both', job = null) => action({ kind: 'approve', selection,
    ...(selection !== 'Video' ? { postRevisionId: (await head('Post')).revision.id } : {}),
    ...(selection !== 'Post' ? { videoRevisionId: (await head('Video')).revision.id, jobId: job } : {}) });
  // A distinct human cut-review action, never part of the studio approve helper.
  const approveCut = async () => {
    const cut = await competitor.decideCut(topic.id, (await head('Video')).revision.id, render.jobId, { status: 'Approved' });
    assert.equal(cut.decision?.status, 'Approved'); assert.equal(cut.canExport, true);
    return cut;
  };
  const selection = async (kind = 'Both') => ({ selection: kind, expectedVersion: (await read()).version,
    ...(kind !== 'Video' ? { postRevisionId: (await head('Post')).revision.id } : {}),
    ...(kind !== 'Post' ? { videoRevisionId: (await head('Video')).revision.id, jobId: render.jobId } : {}) });
  const download = async (kind = 'Both') => packages.download(topic.id, run.runId, await selection(kind));
  return { link, evidence, store, competitor, review, packages, topic, claim, duplicate, footage, snapshot, run, render, artifacts, timed, read, action, save, head, approve, approveCut, selection, download };
}
const named = ({ claimId, citation, quote }) => ({ claimId, citation, quote });
/** The current brief of a topic whose claims were verified by hand. */
async function freezeAfter(h) {
  return { snapshot: (await freezeBrief(h.store, h.topic.id, 'By hand')).id };
}
const conflict = p => assert.rejects(p, e => e.getStatus?.() === 409);
export const sharedReviewCases = [
  [1, 'unconfirmed cited claim cannot freeze a brief', async h => {
    await h.store.setClaimStatus(h.topic.id, h.claim.id, 'open');
    const before = await h.store.readBrief(h.topic.id);
    await conflict(h.save(['Post']));
    assert.deepEqual(await h.store.readBrief(h.topic.id), before);
    assert.equal((await h.store.readRevisions(h.topic.id, 'Post')).history.length, 0);
  }],
  [2, 'confirmed evidence saves a draft on the expected head', async h => {
    await h.save(['Post']); const head = await h.head('Post');
    assert.equal(head.revision.text, h.claim.text); assert.equal(head.revision.snapshotId, h.snapshot.id);
    assert.equal(head.revision.version, 1); assert.equal(head.editorial?.status ?? 'Draft', 'Draft');
  }],
  [3, 'save never creates an approval', async h => {
    await h.save();
    for (const kind of ['Post', 'Video']) assert.equal((await h.head(kind)).editorial?.status ?? 'Draft', 'Draft');
    const cut = await h.store.readCutReview(h.topic.id, (await h.head('Video')).revision.id, h.render.jobId);
    assert.equal(cut.decision, null); assert.equal(cut.canExport, false); await conflict(h.download());
  }],
  [4, 'reviewed preview bytes attach only to the exact timed Video revision', async h => {
    await h.save(['Video']); const id = (await h.head('Video')).revision.id;
    assert.equal((await h.head('Video')).revision.text, 'VeyraStoryboard/1\n' + JSON.stringify(h.timed));
    for (const [kind, key] of [['video', 'mp4'], ['captions', 'vtt']]) assert.deepEqual(await h.store.readPreviewMedia(h.topic.id, id, h.render.jobId, kind), Buffer.from(h.artifacts[key], 'base64'));
    assert.equal(await h.store.readPreviewMedia(randomUUID(), id, h.render.jobId, 'video'), null);
  }],
  [5, 'competing manual save conflicts without partial promotion', async h => {
    await h.competitor.saveRevision(h.topic.id, 'Video', { snapshotId: h.snapshot.id, expectedHeadId: null, text: 'Manual head' });
    const before = await h.read(); await conflict(h.save());
    assert.equal((await h.store.readRevisions(h.topic.id, 'Post')).history.length, 0);
    assert.equal((await h.head('Video')).revision.text, 'Manual head');
    assert.equal((await h.store.listMedia(h.topic.id)).length, 0); assert.deepEqual(await h.read(), before);
  }],
  [6, 'approve rejects stale preview job without partial Post approval', async h => {
    await h.save(); await conflict(h.approve('Both', randomUUID()));
    assert.equal((await h.head('Post')).editorial?.status ?? 'Draft', 'Draft'); await conflict(h.download());
  }],
  [7, 'script-only approval leaves MP4 export blocked', async h => {
    await h.save(['Video']); await h.approve('Video', null);
    assert.equal((await h.head('Video')).editorial.status, 'Approved'); await conflict(h.download('Video'));
    assert.deepEqual(await h.store.exportCut(h.topic.id, (await h.head('Video')).revision.id, h.render.jobId, 'video'), { conflict: true });
  }],
  [8, 'approved Post downloads independently during Video changes', async h => {
    await h.save(); await h.approve('Post');
    const video = await h.head('Video'); await h.competitor.saveRevision(h.topic.id, 'Video', { snapshotId: h.snapshot.id, expectedHeadId: video.revision.id, text: 'Changed video' });
    assert.ok(Buffer.isBuffer(await h.download('Post'))); await conflict(h.download());
  }],
  [9, 'verification loss blocks a previously eligible package even after reverification', async h => {
    await h.save(); await h.approve(); await h.approveCut(); assert.ok(Buffer.isBuffer(await h.download()));
    await h.competitor.setClaimStatus(h.topic.id, h.claim.id, 'open'); await conflict(h.download());
    await h.competitor.setClaimStatus(h.topic.id, h.claim.id, 'verified'); await conflict(h.download());
  }],
  [10, 'changed effective visual selection blocks download', async h => {
    await h.save(); await h.approve(); await h.approveCut(); assert.ok(Buffer.isBuffer(await h.download('Video')));
    await h.competitor.setMedia(h.topic.id, (await h.head('Video')).revision.id, { slot: 'Hook', assetId: null });
    await conflict(h.download('Video'));
  }],
  [11, 'download rechecks the existing cut eligibility immediately before bytes', async h => {
    await h.save(); await h.approve(); await h.approveCut(); let calls = 0;
    const original = h.store.exportCut.bind(h.store); h.store.exportCut = async (...args) => { calls++; return original(...args); };
    try { assert.ok(Buffer.isBuffer(await h.download('Video'))); assert.ok(calls >= 1); }
    finally { h.store.exportCut = original; }
  }],
  [12, 'approved Both ZIP has exactly seven reviewed files and matching digests', async h => {
    await h.save(); await h.approve();
    const videoId = (await h.head('Video')).revision.id;
    assert.equal((await h.store.readCutReview(h.topic.id, videoId, h.render.jobId)).decision, null);
    await conflict(h.download());
    await h.approveCut();
    await h.approve('Both', h.render.jobId);
    const files = unzip(await h.download());
    assert.deepEqual([...files.keys()].sort(), ['README.txt', 'captions.srt', 'captions.vtt', 'cover.png', 'post.txt', 'short.txt', 'video.mp4'].sort());
    assert.equal(files.get('short.txt').toString(), 'Reviewed shared short.'); assert.equal(files.get('post.txt').toString(), h.claim.text);
    for (const [file, key] of [['video.mp4','mp4'], ['cover.png','cover'], ['captions.vtt','vtt'], ['captions.srt','srt']]) assert.equal(hash(files.get(file)), hash(Buffer.from(h.artifacts[key], 'base64')));
    assert.match(files.get('README.txt').toString(), /burned.*caption/i);
  }],
  [13, 'unapproved paired Video prevents combined ZIP', async h => {
    await h.save(); await h.approve('Post'); assert.ok(Buffer.isBuffer(await h.download('Post'))); await conflict(h.download());
  }],
  [14, 'traversal file names return no bytes', async h => {
    for (const name of ['../cover.png', '%2e%2e%2fcover.png', '/etc/passwd', 'unknown.mp4']) await assert.rejects(h.packages.file(h.topic.id, h.run.runId, name, h.render.jobId), e => e.getStatus?.() === 404);
    assert.deepEqual(await h.packages.file(h.topic.id, h.run.runId, 'video.mp4', h.render.jobId), Buffer.from(h.artifacts.mp4, 'base64'));
    // A rendered artifact URL names its immutable render job: another job yields no bytes.
    await assert.rejects(h.packages.file(h.topic.id, h.run.runId, 'video.mp4', randomUUID()), e => e.getStatus?.() === 404);
    await assert.rejects(h.packages.file(h.topic.id, h.run.runId, 'video.mp4'), e => e.getStatus?.() === 404);
  }],
  [15, 'package naming superseded selected head conflicts', async h => {
    await h.save(); await h.approve(); await h.approveCut(); const selected = await h.selection('Post');
    await h.competitor.saveRevision(h.topic.id, 'Post', { snapshotId: h.snapshot.id, expectedHeadId: selected.postRevisionId, text: 'Superseding Post' });
    await conflict(h.packages.download(h.topic.id, h.run.runId, selected));
  }],
];
export const reviewEdgeCases = [
  ['F1 named Video or Both approval requires an independently approved cut', async h => {
    await h.save();
    const before = await h.read();
    const videoId = (await h.head('Video')).revision.id;
    for (const selection of ['Video', 'Both']) {
      await conflict(h.approve(selection, h.render.jobId));
      assert.deepEqual(await h.read(), before, 'rejected approval must not change the run or its bindings');
      for (const kind of ['Post', 'Video']) assert.equal((await h.head(kind)).editorial, undefined);
      const cut = await h.store.readCutReview(h.topic.id, videoId, h.render.jobId);
      assert.equal(cut.decision, null); assert.equal(cut.canExport, false);
      await conflict(h.download());
    }
  }],
  ['F1 scripts alone cannot export Both until a separate explicit cut decision', async h => {
    await h.save(); await h.approve('Both', null);
    const videoId = (await h.head('Video')).revision.id;
    for (const kind of ['Post', 'Video']) assert.equal((await h.head(kind)).editorial.status, 'Approved');
    assert.equal((await h.store.readCutReview(h.topic.id, videoId, h.render.jobId)).decision, null);
    await conflict(h.download());
    await conflict(h.approve('Both', h.render.jobId));
    const explicit = await h.competitor.decideCut(h.topic.id, videoId, h.render.jobId, { status: 'Approved' });
    assert.equal(explicit.decision.status, 'Approved'); assert.equal(explicit.canExport, true);
    assert.equal(unzip(await h.download()).size, 7, 'the separate cut decision unlocks Both export without approving scripts again');
    const scripts = await Promise.all(['Post', 'Video'].map(kind => h.store.readRevisions(h.topic.id, kind)));
    await h.approve('Both', h.render.jobId);
    assert.deepEqual(await Promise.all(['Post', 'Video'].map(kind => h.store.readRevisions(h.topic.id, kind))), scripts);
    assert.equal(unzip(await h.download()).size, 7);
  }],
  ['UUID case normalization preserves replay identity and selected ownership', async h => {
    await h.store.setClaimStatus(h.topic.id, h.claim.id, 'open');
    const id = randomUUID(); const body = { kind: 'save', requestId: id.toUpperCase(), expectedVersion: (await h.read()).version, quotes: [{ claimId: h.claim.id.toUpperCase(), citation: 'Synthetic lab', quote: h.claim.text }], outputs: [{ output: 'Post', candidateVersion: 2, expectedHeadId: null }], jobId: null };
    const receipt = await h.review.action(h.topic.id, h.run.runId, body);
    assert.deepEqual(await h.review.action(h.topic.id, h.run.runId, { ...body, requestId: id, quotes: [{ ...body.quotes[0], claimId: h.claim.id }] }), receipt);
    await h.approve('Post'); const selected = await h.selection('Post');
    assert.ok(Buffer.isBuffer(await h.packages.download(h.topic.id, h.run.runId, { ...selected, postRevisionId: selected.postRevisionId.toUpperCase() })));
  }],
  ['independent topics promote concurrently without a global sequence conflict', async h => {
    const other = await reviewFixture(h.competitor);
    await Promise.all([h.save(), other.save()]);
    assert.equal((await h.store.readRevisions(h.topic.id, 'Video')).history.length, 1);
    assert.equal((await h.store.readRevisions(other.topic.id, 'Video')).history.length, 1);
  }],
  ['current eligibility recomputes approval, evidence, visual and archive blockers independently', async h => {
    assert.equal((await h.packages.eligibility(await h.read())).both.blockedBy, 'approval');
    await h.save(); await h.approve('Post'); let e = await h.packages.eligibility(await h.read());
    assert.equal(e.post.eligible, true); assert.equal(e.video.blockedBy, 'approval');
    await h.approve('Video'); await h.approveCut(); e = await h.packages.eligibility(await h.read()); assert.equal(e.both.eligible, true);
    await h.store.setMedia(h.topic.id, (await h.head('Video')).revision.id, { slot: 'Hook', assetId: null });
    e = await h.packages.eligibility(await h.read()); assert.equal(e.video.blockedBy, 'inputs'); assert.equal(e.post.eligible, true);
    await h.store.setClaimStatus(h.topic.id, h.claim.id, 'open'); e = await h.packages.eligibility(await h.read());
    assert.equal(e.post.blockedBy, 'evidence'); assert.equal(e.video.blockedBy, 'evidence');
    await h.store.patchTopic(h.topic.id, { archived: true }); assert.equal((await h.packages.eligibility(await h.read())).both.blockedBy, 'archived');
  }],
  ['SPEC-030 an unlinked quote is covered by a verified claim, and an open one needs the creator', async h => {
    const catalog = await reviewFixture(h.store, h.competitor, { unlinked: true });
    await catalog.save(['Post']); assert.equal((await catalog.head('Post')).revision.text, catalog.claim.text);
    const fresh = await reviewFixture(h.store, h.competitor, { unlinked: true });
    await fresh.store.setClaimStatus(fresh.topic.id, fresh.claim.id, 'open');
    await conflict(fresh.save(['Post'])); assert.equal((await fresh.store.research(fresh.topic.id)).claims[0].status, 'open');
    await fresh.save(['Post'], { quotes: [named((await fresh.evidence()).quotes[0])] });
    const { claims, sources } = await fresh.store.research(fresh.topic.id);
    assert.deepEqual([claims.length, claims[0].status, sources.length], [1, 'verified', 1]);
  }],
  ['SPEC-030 a run without any topic evidence is saved from its own checked quotes', async h => {
    const bare = await reviewFixture(h.store, h.competitor, { bare: true });
    assert.deepEqual(await bare.store.research(bare.topic.id), { sources: [], claims: [] });
    const list = await bare.evidence();
    assert.deepEqual(list.quotes, [{ claimId: null, citation: bare.link, title: 'Lab', quote: bare.claim.text, usedBy: ['Brief', 'Post', 'Video'], state: 'new', newSource: true, inBrief: false }]);
    assert.deepEqual([list.direction, list.blocked, list.version], [bare.claim.text, null, (await bare.read()).version]);
    await conflict(bare.save()); await conflict(bare.save(['Post'], { quotes: [{ ...named(list.quotes[0]), quote: 'Never cited.' }] }));
    await conflict(bare.save(['Post'], { quotes: [named(list.quotes[0]), named(list.quotes[0])] }));
    assert.deepEqual(await bare.store.research(bare.topic.id), { sources: [], claims: [] });
    assert.equal((await bare.store.readBrief(bare.topic.id)).history.length, 0);
    const before = await bare.read();
    const id = randomUUID(); const saved = await bare.save(['Post', 'Video'], { quotes: list.quotes.map(named) }, id);
    const { claims, sources } = await bare.competitor.research(bare.topic.id);
    assert.deepEqual(sources.map(({ kind, value }) => [kind, value]), [['url', bare.link]]);
    assert.deepEqual(claims.map(({ text, status }) => [text, status]), [[bare.claim.text, 'verified']]);
    const { history } = await bare.store.readBrief(bare.topic.id);
    assert.deepEqual(history.map(e => [e.snapshot.version, e.snapshot.direction, e.needsReview]), [[1, bare.claim.text, false]]);
    for (const kind of ['Post', 'Video']) { const head = await bare.head(kind); assert.equal(head.revision.snapshotId, history[0].snapshot.id); assert.equal(head.editorial?.status ?? 'Draft', 'Draft'); }
    assert.deepEqual(saved.candidates, before.candidates, 'the drafts keep their wording'); assert.deepEqual(saved.steps.map(s => s.key), before.steps.map(s => s.key));
    const after = await bare.evidence(); assert.deepEqual([after.quotes[0].state, after.quotes[0].inBrief, after.blocked], ['verified', true, null]);
    await bare.approve(); assert.equal((await bare.head('Post')).editorial.status, 'Approved');
    const row = (await bare.store.progress()).find(r => r.id === bare.topic.id); assert.equal(row.run.held, undefined);
  }],
  ['SPEC-030 claims verified after the run started no longer refuse its save', async h => {
    const bare = await reviewFixture(h.store, h.competitor, { bare: true });
    const source = { id: randomUUID(), kind: 'url', value: bare.link }; await h.competitor.addSource(bare.topic.id, source);
    await h.competitor.addClaim(bare.topic.id, { id: randomUUID(), sourceId: source.id, text: 'Tests show: ' + bare.claim.text, status: 'verified' });
    const list = await bare.evidence(); assert.deepEqual([list.quotes.length, list.quotes[0].state, list.quotes[0].inBrief], [1, 'verified', false]);
    await bare.save(['Post']);
    const { claims, sources } = await bare.store.research(bare.topic.id); assert.deepEqual([claims.length, sources.length], [1, 1], 'nothing is added twice');
    assert.equal((await bare.store.readBrief(bare.topic.id)).history.length, 1);
    // The Video of the same run is still saveable, on the same brief.
    await bare.save(['Video']); assert.equal((await bare.store.readBrief(bare.topic.id)).history.length, 1);
  }],
  ['SPEC-030 the Post is saved while a quote only the script uses stays unchecked', async h => {
    const split = await reviewFixture(h.store, h.competitor, { bare: true, scriptQuote: 'Only the script says so.' });
    const { quotes } = await split.evidence(); assert.deepEqual(quotes.map(q => q.usedBy.join()), ['Brief,Post,Video', 'Video']);
    await conflict(split.save(['Post'], { quotes: [named(quotes[1])] }));
    await conflict(split.save(['Post', 'Video'], { quotes: [named(quotes[0])] }));
    assert.deepEqual(await split.store.research(split.topic.id), { sources: [], claims: [] });
    await split.save(['Post'], { quotes: [named(quotes[0])] });
    await split.save(['Video'], { quotes: [named(quotes[1])] });
    assert.equal((await split.store.readBrief(split.topic.id)).history.length, 2, 'a new claim needs a new brief');
  }],
  ['SPEC-030 a dispute, another title and a newer saved head are refused with a reason', async h => {
    const bare = await reviewFixture(h.store, h.competitor, { bare: true }); const quotes = (await bare.evidence()).quotes.map(named);
    const source = { id: randomUUID(), kind: 'url', value: bare.link }; await h.competitor.addSource(bare.topic.id, source);
    const claim = { id: randomUUID(), sourceId: source.id, text: bare.claim.text, status: 'disputed' }; await h.competitor.addClaim(bare.topic.id, claim);
    assert.equal((await bare.evidence()).quotes[0].state, 'disputed');
    await conflict(bare.save(['Post'], { quotes })); await conflict(bare.save(['Post'], { quotes: (await bare.evidence()).quotes.map(named) }));
    assert.equal((await bare.store.research(bare.topic.id)).claims[0].status, 'disputed');
    await h.competitor.setClaimStatus(bare.topic.id, claim.id, 'verified');
    await h.competitor.patchTopic(bare.topic.id, { title: 'Another title' });
    assert.equal((await bare.evidence()).blocked, 'topic'); await conflict(bare.save(['Post']));
    await h.competitor.patchTopic(bare.topic.id, { title: bare.topic.title });
    assert.equal((await bare.evidence()).blocked, null);
    const { snapshot } = (await freezeAfter(bare)); await h.competitor.saveRevision(bare.topic.id, 'Post', { snapshotId: snapshot, expectedHeadId: null, text: 'By hand' });
    assert.equal((await bare.evidence()).blocked, 'saved'); await conflict(bare.save(['Video']));
  }],
  ['SPEC-030 nothing is saved while the script is being written, and the Post once that stopped', async h => {
    const early = await reviewFixture(h.store, h.competitor, { bare: true, writing: true });
    const { quotes, version, blocked } = await early.review.evidence(early.topic.id, early.run.runId); assert.equal(blocked, 'writing');
    const save = async expectedVersion => early.review.action(early.topic.id, early.run.runId, { kind: 'save', requestId: randomUUID(), expectedVersion, quotes: quotes.map(named),
      outputs: [{ output: 'Post', candidateVersion: 2, expectedHeadId: null }], jobId: null });
    await conflict(save(version)); assert.deepEqual(await h.store.research(early.topic.id), { sources: [], claims: [] });
    const halted = await h.store.setStudioState(early.topic.id, early.run.runId, version, 'blocked', 'Synthetic stop');
    assert.equal((await early.review.evidence(early.topic.id, early.run.runId)).blocked, null);
    await save(halted.version); assert.equal((await h.store.readRevisions(early.topic.id, 'Post')).history.length, 1);
  }],
  ['SPEC-030 a run restyled on its own is not mistaken for a changed topic', async h => {
    const { StudioChanges } = await import('../dist/modules/topics/studio-changes.js');
    const { StudioPrepareService } = await import('../dist/modules/topics/studio-prepare.js');
    const prepare = new StudioPrepareService({ options: () => ({ pairs: [{ provider: 'fixture', modelId: 'one' }] }) }, h.store, { now: () => Date.now() });
    const change = { text: 'Change the style to Color', targets: ['visuals'] };
    const preview = await prepare.prepareStudio({ topicId: h.topic.id, topic: h.topic, runId: h.run.runId, change });
    const revised = await new StudioChanges(h.store, prepare).action(h.topic.id, h.run.runId, { kind: 'revise', requestId: randomUUID(), expectedVersion: (await h.read()).version, token: preview.token, change });
    assert.equal(revised.topic.style, 'Color'); assert.equal((await h.store.list())[0] && h.topic.style, 'Simple');
    await h.store.setStudioState(h.topic.id, h.run.runId, revised.version, 'blocked', 'Synthetic stop');
    await h.competitor.addSource(h.topic.id, { id: randomUUID(), kind: 'citation', value: 'Unrelated' });
    assert.equal((await h.evidence()).blocked, null);
    await h.competitor.patchTopic(h.topic.id, { title: 'Another title' }); assert.equal((await h.evidence()).blocked, 'topic');
  }],
  ['SPEC-030 a failure after the evidence was recorded leaves nothing behind', async h => {
    const bare = await reviewFixture(h.store, h.competitor, { bare: true, brokenRender: true }); const before = await bare.read();
    await conflict(bare.save(['Post', 'Video'], { quotes: (await bare.evidence()).quotes.map(named) }));
    assert.deepEqual(await bare.store.research(bare.topic.id), { sources: [], claims: [] });
    assert.equal((await bare.store.readBrief(bare.topic.id)).history.length, 0);
    assert.equal((await bare.store.readRevisions(bare.topic.id, 'Post')).history.length, 0);
    assert.deepEqual(await bare.read(), before);
  }],
  ['simultaneous identical submissions share one durable receipt', async h => {
    const body = { kind: 'save', requestId: randomUUID(), expectedVersion: (await h.read()).version, quotes: [], outputs: [{ output: 'Post', candidateVersion: 2, expectedHeadId: null }], jobId: null };
    const { StudioReview } = await import('../dist/modules/topics/studio-review.js');
    const second = new StudioReview(h.competitor);
    const [a, b] = await Promise.all([h.review.action(h.topic.id, h.run.runId, body), second.action(h.topic.id, h.run.runId, body)]);
    assert.deepEqual(a, b); assert.equal((await h.store.readRevisions(h.topic.id, 'Post')).history.length, 1);
  }],
  ['promoted cover is a rights-recorded private library asset retained by existing backups', async h => {
    await h.save(); const media = await h.store.listMedia(h.topic.id);
    const cover = media.find(a => a.name === 'Studio reviewed cover.png'); assert.ok(cover);
    assert.equal(cover.mime, 'image/png'); assert.match(cover.rights, /original/i);
    const records = []; for await (const record of h.store.exportBackup()) records.push(record);
    const serialized = JSON.stringify(records); assert.ok(serialized.includes(h.artifacts.cover), 'portable media records retain the promoted cover bytes');
  }],
  ['a genuinely newer ready preview rolls back both script approvals', async h => {
    await h.save(); const id = (await h.head('Video')).revision.id;
    const preview = await h.store.readPreview(h.topic.id, id);
    const newer = await h.store.queuePreview(h.topic.id, id, { requestId: randomUUID(), visuals: preview.visuals, soundtrack: { kind: 'narration', takeIds: preview.selected } });
    assert.equal(newer.state, 'queued');
    await h.store.seedFinishedPreview(newer.id, null, { video: Buffer.from(h.artifacts.mp4, 'base64'), captions: Buffer.from(h.artifacts.vtt, 'base64') });
    await conflict(h.approve('Both', h.render.jobId));
    for (const kind of ['Post', 'Video']) assert.equal((await h.head(kind)).editorial, undefined);
    assert.equal((await h.store.readCutReview(h.topic.id, id, h.render.jobId)).blockedBy, 'superseded');
  }],
  ['Changes requested refuses approval without a new draft', async h => {
    await h.save(); const id = (await h.head('Video')).revision.id;
    await h.store.recordDecision(h.topic.id, 'Video', { revisionId: id, status: 'In review' });
    await h.store.recordDecision(h.topic.id, 'Video', { revisionId: id, status: 'Changes requested', note: 'Revise the ending' });
    await conflict(h.approve()); assert.equal((await h.head('Post')).editorial, undefined);
    assert.equal((await h.head('Video')).editorial.status, 'Changes requested');
  }],
  ['approval starts at actual In review and independently approves a cut later', async h => {
    await h.save(); const id = (await h.head('Video')).revision.id;
    await h.store.recordDecision(h.topic.id, 'Video', { revisionId: id, status: 'In review' });
    await h.approve('Video', null); await conflict(h.download('Video'));
    await h.approveCut();
    await h.approve('Video', h.render.jobId); assert.ok(Buffer.isBuffer(await h.download('Video')));
  }],
  ['stale run version, candidate version, snapshot and extra IDs are refused', async h => {
    await assert.rejects(h.review.action(h.topic.id, h.run.runId, { kind: 'approve', requestId: randomUUID(), expectedVersion: h.run.version - 1, selection: 'Post', postRevisionId: randomUUID() }), e => e.getStatus?.() === 409);
    await conflict(h.save(['Post'], { outputs: [{ output: 'Post', candidateVersion: 999, expectedHeadId: null }] }));
    await conflict(h.save(['Post'], { quotes: [{ claimId: randomUUID(), citation: 'Synthetic lab', quote: h.claim.text }] }));
    await h.save(); await h.approve(); await h.approveCut();
    await assert.rejects(h.packages.download(h.topic.id, h.run.runId, { ...await h.selection('Post'), jobId: h.render.jobId }), e => e.getStatus?.() === 400);
    await conflict(h.packages.download(h.topic.id, h.run.runId, { ...await h.selection(), expectedVersion: 1 }));
  }],
  ['request replay returns the original receipt and rejects a different body', async h => {
    const id = randomUUID(); const body = { kind: 'save', requestId: id, expectedVersion: (await h.read()).version, quotes: [], outputs: [{ output: 'Post', candidateVersion: 2, expectedHeadId: null }], jobId: null };
    const receipt = await h.review.action(h.topic.id, h.run.runId, body); await h.approve('Post');
    assert.deepEqual(await h.review.action(h.topic.id, h.run.runId, body), receipt);
    await conflict(h.review.action(h.topic.id, h.run.runId, { ...body, quotes: [{ claimId: null, citation: 'Synthetic lab', quote: 'x' }] }));
    assert.equal((await h.store.readRevisions(h.topic.id, 'Post')).history.length, 1);
  }],
  ['save on a non-null expected head remains draft and preserves other history', async h => {
    await h.save(['Post']); await h.approve('Post'); const first = await h.head('Post');
    await h.save(['Post'], { outputs: [{ output: 'Post', candidateVersion: 2, expectedHeadId: first.revision.id }] });
    const view = await h.store.readRevisions(h.topic.id, 'Post');
    assert.equal(view.history[0].revision.version, 2); assert.equal(view.history[0].editorial, undefined);
    assert.deepEqual(view.history[1], first); assert.equal((await h.store.readRevisions(h.topic.id, 'Video')).history.length, 0);
  }],
  ['US-009 AC-6 a shared-fact revision invalidates the candidate approval would name', async h => {
    await h.save();
    const { StudioChanges } = await import('../dist/modules/topics/studio-changes.js');
    const { StudioPrepareService } = await import('../dist/modules/topics/studio-prepare.js');
    const prepare = new StudioPrepareService({ options: () => ({ pairs: [{ provider: 'fixture', modelId: 'one' }] }) }, h.store, { now: () => Date.now() });
    const change = { text: 'Change the shared claim to 650 KB', targets: ['brief'] };
    const preview = await prepare.prepareStudio({ topicId: h.topic.id, topic: h.topic, runId: h.run.runId, change });
    const changes = new StudioChanges(h.store, prepare);
    const revised = await changes.action(h.topic.id, h.run.runId, { kind: 'revise', requestId: randomUUID(), expectedVersion: (await h.read()).version, token: preview.token, change });
    assert.equal(revised.status, 'queued');
    assert.ok(revised.promoted?.Post, 'the promotion binding stays recorded');
    const post = await h.head('Post');
    await conflict(h.review.action(h.topic.id, h.run.runId, { kind: 'approve', requestId: randomUUID(),
      expectedVersion: (await h.read()).version, selection: 'Post', postRevisionId: post.revision.id }));
    assert.equal((await h.head('Post')).editorial?.status ?? 'Draft', 'Draft', 'an invalidated candidate receives no official decision');
    assert.equal(await h.packages.eligibility(await h.read()).then(e => e.post.eligible), false);
  }],
  ['US-005 AC-15 approving an independent output never adopts another head or the evidence scope', async h => {
    await h.save(['Post']);
    const before = await h.read();
    await h.competitor.saveRevision(h.topic.id, 'Video', { snapshotId: h.snapshot.id, expectedHeadId: null, text: 'Manual video edit' });
    const approved = await h.approve('Post');
    assert.equal(approved.heads.Video, before.heads.Video, 'the manual Video head is never adopted');
    assert.equal(approved.scopeDigest, before.scopeDigest, 'approval never refreshes the frozen evidence scope');
    assert.equal(approved.heads.Post, before.heads.Post);
    // The stale-heads fence that protects the in-flight Video work is intact.
    assert.notEqual((await h.store.readStudioScope(h.topic.id)).heads.Video, approved.heads.Video);
  }],
  ['US-005 AC-15 a changed evidence scope refuses an approval, and a new save adopts it', async h => {
    await h.save();
    await h.competitor.addSource(h.topic.id, { id: randomUUID(), kind: 'citation', value: 'New synthetic source' });
    await conflict(h.approve('Both', null));
    assert.equal((await h.head('Post')).editorial, undefined);
    await h.save(['Post'], { outputs: [{ output: 'Post', candidateVersion: 2, expectedHeadId: (await h.head('Post')).revision.id }] });
    await h.approve('Post'); assert.equal((await h.head('Post')).editorial.status, 'Approved');
  }],
  ['US-009 AC-1 a citation bound to a topic claim never bridges to another claim with the same quote', async h => {
    const twin = await reviewFixture(h.store, h.competitor, { duplicateQuote: true });
    // The candidate cites the first claim, so its verified twin proves nothing.
    await twin.store.setClaimStatus(twin.topic.id, twin.claim.id, 'open');
    const twinRef = { claimId: twin.duplicate.id, citation: 'Synthetic lab', quote: twin.claim.text };
    await conflict(twin.save(['Post'])); await conflict(twin.save(['Post'], { quotes: [twinRef] }));
    assert.equal((await twin.store.readRevisions(twin.topic.id, 'Post')).history.length, 0);
    await twin.save(['Post'], { quotes: [{ ...twinRef, claimId: twin.claim.id }] });
    assert.equal((await twin.head('Post')).revision.text, twin.claim.text);
  }],
  ['US-006 AC-7 approved footage keeps its recorded provenance through promotion', async h => {
    const supplied = await reviewFixture(h.store, h.competitor, { footage: true });
    assert.ok(supplied.footage?.id);
    await supplied.save(['Video']);
    const media = await supplied.store.listMedia(supplied.topic.id);
    const promoted = media.filter(asset => asset.name.startsWith('Synthetic footage.mp4 · '));
    assert.equal(promoted.length, 5, 'every reviewed scene keeps the clip it was drawn from');
    assert.deepEqual(promoted.map(asset => asset.name.split(' · ')[1]).sort(), ['Change', 'Hook', 'Result', 'Setup', 'Takeaway']);
    for (const clip of promoted) { assert.equal(clip.mime, 'video/mp4'); assert.match(clip.rights, /Synthetic footage licence/); }
    assert.equal(media.some(asset => asset.name === 'Studio reviewed cover.png'), true);
    assert.equal(media.find(asset => asset.name === 'Studio reviewed cover.png').rights, 'Original programmatic cover');
  }],
  ['foreign ownership and malformed action shapes never mutate state', async h => {
    const before = await h.read();
    await assert.rejects(h.review.action(randomUUID(), h.run.runId, { kind: 'save', requestId: randomUUID(), expectedVersion: before.version, quotes: [], outputs: [{ output: 'Post', candidateVersion: 2, expectedHeadId: null }], jobId: null }), e => e.getStatus?.() === 404);
    for (const body of [null, {}, { kind: 'approve', requestId: randomUUID(), expectedVersion: before.version, selection: 'Post', postRevisionId: randomUUID(), jobId: null }]) await assert.rejects(h.review.action(h.topic.id, h.run.runId, body), e => e.getStatus?.() === 400);
    assert.deepEqual(await h.read(), before);
  }],
  ['private file reads are detached and require owned runs', async h => {
    for (const name of ['post.txt', 'short.txt', 'video.mp4', 'captions.vtt', 'captions.srt', 'cover.png']) {
      const bytes = await h.packages.file(h.topic.id, h.run.runId, name, h.render.jobId); const expected = Buffer.from(bytes); bytes.fill(0);
      assert.deepEqual(await h.packages.file(h.topic.id, h.run.runId, name, h.render.jobId), expected);
    }
    await assert.rejects(h.packages.file(randomUUID(), h.run.runId, 'cover.png', h.render.jobId), e => e.getStatus?.() === 404);
  }],
  ['archive blocks approval and package without discarding prior decisions', async h => {
    await h.save(); await h.approve(); await h.approveCut(); await h.store.patchTopic(h.topic.id, { archived: true });
    await conflict(h.approve()); await conflict(h.download());
    assert.equal((await h.head('Post')).editorial.status, 'Approved');
  }],
];
function hash(bytes) { return createHash('sha256').update(bytes).digest('hex'); }
export function unzip(bytes) {
  const files = new Map(); let offset = 0;
  while (bytes.readUInt32LE(offset) === 0x04034b50) {
    assert.equal(bytes.readUInt16LE(offset + 8), 0, 'stored ZIP');
    const length = bytes.readUInt32LE(offset + 18), nameLength = bytes.readUInt16LE(offset + 26), extra = bytes.readUInt16LE(offset + 28);
    const name = bytes.toString('utf8', offset + 30, offset + 30 + nameLength); const start = offset + 30 + nameLength + extra;
    assert.equal(files.has(name), false); files.set(name, bytes.subarray(start, start + length)); offset = start + length;
  }
  assert.equal(bytes.readUInt32LE(offset), 0x02014b50); return files;
}
