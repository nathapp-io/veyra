import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

export const conflict = { conflict: true };
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** Insert through the existing store binding, in deliberately mixed order. */
export async function freezeFixture(store) {
  const topic = { id: randomUUID(), title: "Measurements", format: "Post" };
  await store.insert(topic);
  const sources = [
    { id: randomUUID(), kind: "citation", value: "Original lab notes, p. 4" },
    { id: randomUUID(), kind: "url", value: "https://example.org/conversion" },
  ];
  for (const source of sources) await store.addSource(topic.id, source);
  const claims = [
    { id: randomUUID(), sourceId: sources[0].id, text: "1,000 KB original", status: "open" },
    { id: randomUUID(), sourceId: sources[1].id, text: "Quality preserved", status: "open" },
    { id: randomUUID(), sourceId: sources[0].id, text: "600 KB conversion", status: "open" },
  ];
  for (const claim of claims) await store.addClaim(topic.id, claim);
  await store.setClaimStatus(topic.id, claims[2].id, "verified");
  await store.setClaimStatus(topic.id, claims[0].id, "verified");
  const evidence = [claims[0], claims[2]].map(({ id, sourceId, text }) => {
    const { kind, value } = sources.find(source => source.id === sourceId);
    return { claimId: id, sourceId, text, kind, value };
  });
  return { topic, sources, claims, evidence };
}

export async function freezeFresh(store, topicId, direction = "Explain the measurements") {
  const { previewToken } = await store.readBrief(topicId);
  return store.freezeBrief(topicId, { direction, previewToken });
}

async function missing(store) {
  assert.equal(await store.freezeBrief(randomUUID(), { direction: "Missing", previewToken: "0".repeat(64) }), null);
}

async function empty(store) {
  const { topic, claims } = await freezeFixture(store);
  for (const claim of claims) await store.setClaimStatus(topic.id, claim.id, "open");
  const before = await store.readBrief(topic.id);
  assert.deepEqual(await freezeFresh(store, topic.id), conflict);
  assert.deepEqual(await store.readBrief(topic.id), before);
  await store.setClaimStatus(topic.id, claims[0].id, "verified");
  await freezeFresh(store, topic.id);
  await store.setClaimStatus(topic.id, claims[0].id, "disputed");
  const withHistory = await store.readBrief(topic.id);
  assert.equal(withHistory.history.length, 1);
  assert.deepEqual(await freezeFresh(store, topic.id), conflict);
  assert.deepEqual(await store.readBrief(topic.id), withHistory);
}

async function exact(store) {
  const { topic, evidence } = await freezeFixture(store);
  const preview = await store.readBrief(topic.id);
  assert.deepEqual(preview.verified, evidence);
  const view = await store.freezeBrief(topic.id, { direction: "  Explain these numbers  ", previewToken: preview.previewToken });
  assert.equal(view.history.length, 1);
  const { snapshot, needsReview } = view.history[0];
  assert.match(snapshot.id, uuid);
  assert.deepEqual(snapshot, { id: snapshot.id, topicId: topic.id, version: 1, direction: "Explain these numbers", evidence });
  assert.equal(needsReview, false);
  assert.deepEqual(view.verified, evidence);
  assert.equal(view.openCount, 1);
  assert.equal(view.disputedCount, 0);
  assert.notEqual(view.previewToken, preview.previewToken);
  assert.deepEqual(await store.readBrief(topic.id), view);
}

async function second(store) {
  const { topic } = await freezeFixture(store);
  const first = await freezeFresh(store, topic.id);
  const next = await store.freezeBrief(topic.id, { direction: first.history[0].snapshot.direction, previewToken: first.previewToken });
  assert.deepEqual(next.history.map(entry => entry.snapshot.version), [2, 1]);
  assert.notEqual(next.history[0].snapshot.id, first.history[0].snapshot.id);
  assert.deepEqual(next.history[1], first.history[0]);
  assert.deepEqual(next.history[0].snapshot.evidence, first.history[0].snapshot.evidence);
  assert.notEqual(next.previewToken, first.previewToken);
  assert.deepEqual(await store.freezeBrief(topic.id, { direction: "Accidental replay", previewToken: first.previewToken }), conflict);
  assert.deepEqual(await store.readBrief(topic.id), next);
}

async function independent(store) {
  const a = await freezeFixture(store);
  const b = await freezeFixture(store);
  const a1 = await freezeFresh(store, a.topic.id);
  const a2 = await store.freezeBrief(a.topic.id, { direction: "Again", previewToken: a1.previewToken });
  const b1 = await freezeFresh(store, b.topic.id);
  assert.equal(b1.history.length, 1);
  assert.equal(b1.history[0].snapshot.version, 1);
  assert.equal(b1.history[0].snapshot.topicId, b.topic.id);
  assert.notEqual(b1.history[0].snapshot.id, a1.history[0].snapshot.id);
  assert.deepEqual(await store.readBrief(a.topic.id), a2);
}

async function stale(store) {
  const { topic, claims } = await freezeFixture(store);
  const other = await freezeFixture(store);
  const original = await store.readBrief(topic.id);
  const reject = async previewToken => {
    const before = await store.readBrief(topic.id);
    assert.deepEqual(await store.freezeBrief(topic.id, { direction: "Stale", previewToken }), conflict);
    assert.deepEqual(await store.readBrief(topic.id), before);
  };
  await reject((await store.readBrief(other.topic.id)).previewToken);
  await store.setClaimStatus(topic.id, claims[0].id, "open");
  await reject(original.previewToken);
  await store.setClaimStatus(topic.id, claims[0].id, "verified");
  assert.deepEqual((await store.readBrief(topic.id)).verified, original.verified);
  await reject(original.previewToken);
  const current = await store.readBrief(topic.id);
  await store.setClaimStatus(topic.id, claims[1].id, "verified");
  await reject(current.previewToken);
}

async function newlyVerified(store) {
  const { topic, claims } = await freezeFixture(store);
  const first = await freezeFresh(store, topic.id);
  await store.setClaimStatus(topic.id, claims[1].id, "verified");
  const next = await store.readBrief(topic.id);
  assert.equal(next.verified.length, 3);
  assert.deepEqual(next.history, first.history);
  const frozen = await freezeFresh(store, topic.id);
  assert.equal(frozen.history[0].snapshot.evidence.length, 3);
  assert.deepEqual(frozen.history[1], first.history[0]);
}

async function lost(store) {
  for (const status of ["open", "disputed"]) {
    const { topic, claims } = await freezeFixture(store);
    await store.setClaimStatus(topic.id, claims[2].id, "open");
    await freezeFresh(store, topic.id); // v1 does not capture claim 2
    await store.setClaimStatus(topic.id, claims[2].id, "verified");
    await freezeFresh(store, topic.id); // v2 and v3 do
    const before = await freezeFresh(store, topic.id);
    await store.setClaimStatus(topic.id, claims[2].id, status);
    const after = await store.readBrief(topic.id);
    assert.deepEqual(after.history.map(entry => entry.needsReview), [true, true, false]);
    assert.deepEqual(after.history.map(entry => entry.snapshot), before.history.map(entry => entry.snapshot));
    await store.setClaimStatus(topic.id, claims[1].id, "disputed");
    assert.deepEqual((await store.readBrief(topic.id)).history, after.history);
  }
}

async function reverified(store) {
  const { topic, claims } = await freezeFixture(store);
  const first = await freezeFresh(store, topic.id);
  await store.setClaimStatus(topic.id, claims[0].id, "disputed");
  await store.setClaimStatus(topic.id, claims[0].id, "verified");
  const next = await freezeFresh(store, topic.id);
  assert.deepEqual(next.history.map(entry => entry.needsReview), [false, true]);
  assert.deepEqual(next.history[1].snapshot, first.history[0].snapshot);
  assert.deepEqual(next.history[0].snapshot.evidence, first.history[0].snapshot.evidence);
}

async function topicChanges(store) {
  const { topic } = await freezeFixture(store);
  const first = await freezeFresh(store, topic.id);
  await store.patchTopic(topic.id, { title: "Retitled" });
  await store.patchTopic(topic.id, { archived: true });
  assert.deepEqual(await store.readBrief(topic.id), first);
  const archived = await store.freezeBrief(topic.id, { direction: "While archived", previewToken: first.previewToken });
  assert.equal(archived.history[0].snapshot.version, 2);
  assert.deepEqual(archived.history[1], first.history[0]);
  await store.patchTopic(topic.id, { archived: false });
  assert.deepEqual(await store.readBrief(topic.id), archived);
}

async function simultaneous(store) {
  const { topic } = await freezeFixture(store);
  const first = await freezeFresh(store, topic.id);
  const results = await Promise.all(["Left", "Right"].map(direction => store.freezeBrief(topic.id, { direction, previewToken: first.previewToken })));
  assert.equal(results.filter(result => result.conflict === true).length, 1);
  const success = results.find(result => result.history);
  assert.ok(success);
  assert.deepEqual(success.history.map(entry => entry.snapshot.version), [2, 1]);
  assert.deepEqual(success.history[1], first.history[0]);
  assert.deepEqual(await store.readBrief(topic.id), success);
}

async function racingLoss(store) {
  // Exercise both invocation orders; PostgreSQL also has controlled lock races.
  for (const lossFirst of [false, true]) {
    const { topic, claims } = await freezeFixture(store);
    const { previewToken } = await store.readBrief(topic.id);
    const freeze = () => store.freezeBrief(topic.id, { direction: "Race", previewToken });
    const loss = () => store.setClaimStatus(topic.id, claims[0].id, "open");
    const pending = lossFirst ? [loss(), freeze()] : [freeze(), loss()];
    const results = await Promise.all(pending);
    const result = results[lossFirst ? 1 : 0];
    const next = await store.readBrief(topic.id);
    if (result.conflict === true) assert.deepEqual(next.history, []);
    else {
      assert.equal(next.history.length, 1);
      assert.equal(next.history[0].needsReview, true);
      assert.deepEqual(next.history[0].snapshot, result.history[0].snapshot);
    }
  }
}

export const sharedFreezeCases = [
  ["AC-1", "missing topic returns null", missing],
  ["AC-2", "empty verified preview conflicts before and after history", empty],
  ["AC-3", "freeze copies the exact ordered preview with private counters hidden", exact],
  ["AC-4", "fresh explicit submission appends version two and rejects replay", second],
  ["AC-5", "topics allocate independent versions and history", independent],
  ["AC-6", "foreign and obsolete previews conflict including reverification", stale],
  ["AC-7", "newly verified evidence leaves existing snapshots clean", newlyVerified],
  ["AC-8", "loss to open or disputed flags all and only captured snapshots", lost],
  ["AC-9", "reverification freezes clean without clearing old review flags", reverified],
  ["AC-10", "retitle archive and restore preserve history and archived eligibility", topicChanges],
  ["AC-12", "simultaneous freezes produce one success and one conflict", simultaneous],
  ["AC-13", "freeze racing verification loss conflicts or needs review", racingLoss],
];
