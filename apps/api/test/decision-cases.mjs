/**
 * Shared recordDecision scenarios, run against the memory store and the
 * PostgreSQL store alike. Fixtures use the public store API only.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { conflict } from "./revision-cases.mjs";
import { cleanBrief } from "./save-revision-cases.mjs";

export const IN_REVIEW = "In review";
export const APPROVED = "Approved";
export const CHANGES = "Changes requested";

/** Saves a revision on top of the current head of one kind. */
export async function saveHead(store, subject, kind, brief, text = "Draft") {
  const before = await store.readRevisions(subject.id, kind);
  const view = await store.saveRevision(subject.id, kind, {
    snapshotId: brief.id,
    expectedHeadId: before.history[0]?.revision.id ?? null,
    text,
  });
  assert.ok(view.history, "the save must succeed");
  return view;
}

/** A clean topic with one saved Post head. */
export async function draftPost(store, format = "Post", title = "Decision topic") {
  const { subject, brief, kept } = await cleanBrief(store, format, title);
  const view = await saveHead(store, subject, "Post", brief);
  return { subject, brief, kept, view, head: view.history[0].revision.id };
}

const decide = (store, subject, kind, revisionId, status, note) =>
  store.recordDecision(subject.id, kind, note === undefined ? { revisionId, status } : { revisionId, status, note });

/** A clone through JSON so a later mutation cannot alias stored state. */
const snap = (value) => JSON.parse(JSON.stringify(value));

async function ac1(store) {
  const { subject, view, head } = await draftPost(store);
  const result = await decide(store, subject, "Post", head, IN_REVIEW);
  const expected = snap(view);
  expected.history[0].editorial = { status: IN_REVIEW };
  assert.deepEqual(result, expected);
  assert.deepEqual(await store.readRevisions(subject.id, "Post"), expected);
}

async function ac2(store) {
  const { subject, head } = await draftPost(store);
  await decide(store, subject, "Post", head, IN_REVIEW);
  const approved = await decide(store, subject, "Post", head, APPROVED);
  assert.deepEqual(approved.history[0].editorial, { status: APPROVED });
  approved.history[0].editorial.status = "Changes requested";
  approved.history[0].editorial.note = "tamper";
  approved.history[0].revision.text = "tamper";
  const reread = await store.readRevisions(subject.id, "Post");
  assert.deepEqual(reread.history[0].editorial, { status: APPROVED });
  assert.equal(reread.history[0].revision.text, "Draft");
}

async function ac3(store) {
  const { subject, head } = await draftPost(store);
  await decide(store, subject, "Post", head, IN_REVIEW);
  const note = "Cite source";
  const result = await decide(store, subject, "Post", head, CHANGES, note);
  assert.deepEqual(result.history[0].editorial, { status: CHANGES, note });
  assert.deepEqual((await store.readRevisions(subject.id, "Post")).history[0].editorial, {
    status: CHANGES,
    note,
  });
}

async function ac4(store) {
  const { subject, head } = await draftPost(store);
  // Draft cannot jump to a final state.
  for (const [status, note] of [[APPROVED], [CHANGES, "x"]]) {
    const before = snap(await store.readRevisions(subject.id, "Post"));
    assert.deepEqual(await decide(store, subject, "Post", head, status, note), conflict);
    assert.deepEqual(await store.readRevisions(subject.id, "Post"), before);
  }
  await decide(store, subject, "Post", head, IN_REVIEW);
  const inReview = snap(await store.readRevisions(subject.id, "Post"));
  assert.deepEqual(await decide(store, subject, "Post", head, IN_REVIEW), conflict);
  assert.deepEqual(await store.readRevisions(subject.id, "Post"), inReview);
  await decide(store, subject, "Post", head, APPROVED);
  const final = snap(await store.readRevisions(subject.id, "Post"));
  for (const [status, note] of [[IN_REVIEW], [APPROVED], [CHANGES, "x"]]) {
    assert.deepEqual(await decide(store, subject, "Post", head, status, note), conflict);
    assert.deepEqual(await store.readRevisions(subject.id, "Post"), final);
  }
  // The other final state is final too.
  const other = await draftPost(store, "Post", "Other");
  await decide(store, other.subject, "Post", other.head, IN_REVIEW);
  await decide(store, other.subject, "Post", other.head, CHANGES, "Cite source");
  const changed = snap(await store.readRevisions(other.subject.id, "Post"));
  for (const [status, note] of [[IN_REVIEW], [APPROVED], [CHANGES, "y"]]) {
    assert.deepEqual(await decide(store, other.subject, "Post", other.head, status, note), conflict);
    assert.deepEqual(await store.readRevisions(other.subject.id, "Post"), changed);
  }
}

async function ac5(store) {
  assert.equal(await decide(store, { id: randomUUID() }, "Post", randomUUID(), IN_REVIEW), null);
  assert.equal(await decide(store, { id: randomUUID() }, "Video", randomUUID(), IN_REVIEW), null);
}

async function ac6(store) {
  const { subject, head } = await draftPost(store, "Post");
  assert.deepEqual(await decide(store, subject, "Video", head, IN_REVIEW), conflict);
  // An empty history has no head to decide.
  const empty = await cleanBrief(store, "Post", "Empty");
  assert.deepEqual(await decide(store, empty.subject, "Post", randomUUID(), IN_REVIEW), conflict);
  assert.deepEqual(await store.readRevisions(subject.id, "Post").then((v) => v.history[0].editorial), undefined);
}

async function ac7(store) {
  const { subject, brief, head } = await draftPost(store, "Both", "Mine");
  const old = head;
  const newer = await saveHead(store, subject, "Post", brief, "Newer");
  const video = await saveHead(store, subject, "Video", brief, "Video");
  const foreign = await draftPost(store, "Both", "Foreign");
  const post = snap(await store.readRevisions(subject.id, "Post"));
  const vid = snap(video);
  const foreignView = snap(await store.readRevisions(foreign.subject.id, "Post"));
  assert.notEqual(newer.history[0].revision.id, old);
  for (const id of [old, randomUUID(), foreign.head, video.history[0].revision.id, "not-a-uuid"]) {
    assert.deepEqual(await decide(store, subject, "Post", id, IN_REVIEW), conflict);
  }
  assert.deepEqual(await decide(store, subject, "Video", head, IN_REVIEW), conflict);
  assert.deepEqual(await store.readRevisions(subject.id, "Post"), post);
  assert.deepEqual(await store.readRevisions(subject.id, "Video"), vid);
  assert.deepEqual(await store.readRevisions(foreign.subject.id, "Post"), foreignView);
}

async function ac8(store) {
  // Draft head flagged by verification loss, then reverified.
  const a = await draftPost(store, "Post", "Flagged draft");
  await store.setClaimStatus(a.subject.id, a.kept.id, "open");
  await store.setClaimStatus(a.subject.id, a.kept.id, "verified");
  const aBefore = snap(await store.readRevisions(a.subject.id, "Post"));
  assert.equal(aBefore.history[0].needsReview, true);
  assert.deepEqual(await decide(store, a.subject, "Post", a.head, IN_REVIEW), conflict);
  assert.deepEqual(await store.readRevisions(a.subject.id, "Post"), aBefore);
  // In review head flagged, then reverified: neither final state is allowed.
  const b = await draftPost(store, "Post", "Flagged in review");
  await decide(store, b.subject, "Post", b.head, IN_REVIEW);
  await store.setClaimStatus(b.subject.id, b.kept.id, "open");
  await store.setClaimStatus(b.subject.id, b.kept.id, "verified");
  const bBefore = snap(await store.readRevisions(b.subject.id, "Post"));
  assert.equal(bBefore.history[0].needsReview, true);
  for (const [status, note] of [[IN_REVIEW], [APPROVED], [CHANGES, "x"]]) {
    assert.deepEqual(await decide(store, b.subject, "Post", b.head, status, note), conflict);
    assert.deepEqual(await store.readRevisions(b.subject.id, "Post"), bBefore);
  }
}

async function ac9(store) {
  const { subject, brief, head } = await draftPost(store, "Both", "Archived both");
  await decide(store, subject, "Post", head, IN_REVIEW);
  await decide(store, subject, "Post", head, APPROVED);
  const video = await saveHead(store, subject, "Video", brief, "Video");
  await store.patchTopic(subject.id, { archived: true });
  const postBefore = snap(await store.readRevisions(subject.id, "Post"));
  const submitted = await decide(store, subject, "Video", video.history[0].revision.id, IN_REVIEW);
  assert.deepEqual(submitted.history[0].editorial, { status: IN_REVIEW });
  assert.deepEqual(await store.readRevisions(subject.id, "Post"), postBefore);
  assert.deepEqual(postBefore.history[0].editorial, { status: APPROVED });
}

async function ac10(store) {
  for (const finish of [
    [APPROVED, undefined],
    [CHANGES, "Cite source"],
  ]) {
    const { subject, brief, head } = await draftPost(store, "Post", `Final ${finish[0]}`);
    await decide(store, subject, "Post", head, IN_REVIEW);
    await decide(store, subject, "Post", head, ...[finish[0], finish[1]]);
    const decided = (await store.readRevisions(subject.id, "Post")).history[0].editorial;
    const saved = await saveHead(store, subject, "Post", brief, "Draft");
    assert.equal(saved.history.length, 2);
    assert.equal("editorial" in saved.history[0], false);
    assert.notEqual(saved.history[0].revision.id, head);
    assert.deepEqual(saved.history[1].editorial, decided);
    assert.deepEqual(await store.readRevisions(subject.id, "Post"), saved);
  }
}

const settle = (promises) => Promise.all(promises);

async function ac11(store) {
  const { subject, head } = await draftPost(store);
  const results = await settle(
    Array.from({ length: 6 }, () => decide(store, subject, "Post", head, IN_REVIEW)),
  );
  assert.equal(results.filter((r) => r?.history).length, 1);
  assert.equal(results.filter((r) => r?.conflict === true).length, 5);
  assert.deepEqual((await store.readRevisions(subject.id, "Post")).history[0].editorial, {
    status: IN_REVIEW,
  });
}

async function ac12(store) {
  const { subject, head } = await draftPost(store);
  await decide(store, subject, "Post", head, IN_REVIEW);
  const results = await settle([
    decide(store, subject, "Post", head, APPROVED),
    decide(store, subject, "Post", head, CHANGES, "Cite source"),
  ]);
  const winners = results.filter((r) => r?.history);
  assert.equal(winners.length, 1);
  assert.equal(results.filter((r) => r?.conflict === true).length, 1);
  const reread = await store.readRevisions(subject.id, "Post");
  assert.deepEqual(reread.history[0].editorial, winners[0].history[0].editorial);
  assert.ok([APPROVED, CHANGES].includes(reread.history[0].editorial.status));
}

export const sharedDecisionCases = [
  ["AC-1", "a Draft head moves to In review with only that editorial set", ac1],
  ["AC-2", "approval persists after mutating the returned decision", ac2],
  ["AC-3", "a change request persists its note", ac3],
  ["AC-4", "transitions outside the state machine conflict unchanged", ac4],
  ["AC-5", "a missing topic returns null", ac5],
  ["AC-6", "an unsupported kind or empty history conflicts", ac6],
  ["AC-7", "a non-head revision id conflicts without changing histories", ac7],
  ["AC-8", "a needsReview head conflicts even after reverification", ac8],
  ["AC-9", "submitting Video on an archived Both topic keeps the Post view", ac9],
  ["AC-10", "saving over a final state keeps its decision under a Draft head", ac10],
  ["AC-11", "concurrent submissions produce exactly one success", ac11],
  ["AC-12", "concurrent approval and change request leave one outcome", ac12],
];
