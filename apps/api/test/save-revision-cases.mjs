/**
 * Shared saveRevision scenarios.
 *
 * Both the memory store and the PostgreSQL store must append revisions the
 * same way, so the memory suite and the database suite run these exact cases
 * against whichever TOPIC_STORE they opened. Every fixture is built through the
 * public store API: briefs come from the existing brief operations and
 * revisions are appended through saveRevision itself.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { assertCoherent, conflict, freezeBrief } from "./revision-cases.mjs";

/** The six immutable fields of one stored revision, sorted. */
const REVISION_FIELDS = ["id", "kind", "snapshotId", "text", "topicId", "version"];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

const topic = (title, format) => ({ id: randomUUID(), title, format });
const source = () => ({ id: randomUUID(), kind: "citation", value: "Lab notes" });
const claim = (sourceId, text) => ({ id: randomUUID(), sourceId, text, status: "open" });

/** Saves one revision through the public store method. */
function save(store, topicId, kind, snapshotId, expectedHeadId, text) {
  return store.saveRevision(topicId, kind, { snapshotId, expectedHeadId, text });
}

/** The current head revision id of one kind, or null for an empty history. */
async function headOf(store, topicId, kind) {
  const view = await store.readRevisions(topicId, kind);
  assert.ok(view.history, "the requested kind must be readable");
  return view.history[0]?.revision.id ?? null;
}

/** A topic with one clean frozen brief and the verified claim behind it. */
export async function cleanBrief(store, format, title = "Clean brief") {
  const subject = topic(title, format);
  await store.insert(subject);
  const citation = source();
  await store.addSource(subject.id, citation);
  const kept = claim(citation.id, "Sample size");
  await store.addClaim(subject.id, kept);
  await store.setClaimStatus(subject.id, kept.id, "verified");
  const brief = await freezeBrief(store, subject.id, "First");
  return { subject, citation, kept, brief };
}

/** A topic with two clean briefs: the second captures one more claim. */
export async function twoCleanBriefs(store, format = "Both") {
  const subject = topic("Two clean briefs", format);
  await store.insert(subject);
  const citation = source();
  await store.addSource(subject.id, citation);
  const kept = claim(citation.id, "Sample size");
  const added = claim(citation.id, "600 KB conversion");
  await store.addClaim(subject.id, kept);
  await store.setClaimStatus(subject.id, kept.id, "verified");
  const brief1 = await freezeBrief(store, subject.id, "First");
  await store.addClaim(subject.id, added);
  await store.setClaimStatus(subject.id, added.id, "verified");
  const brief2 = await freezeBrief(store, subject.id, "Second");
  return { subject, citation, kept, added, brief1, brief2 };
}

/** Three briefs whose review flags are clean, flagged, clean. */
async function cleanFlaggedClean(store, format = "Both") {
  const subject = topic("Clean flagged clean", format);
  await store.insert(subject);
  const citation = source();
  await store.addSource(subject.id, citation);
  const kept = claim(citation.id, "Sample size");
  const unique = claim(citation.id, "600 KB conversion");
  await store.addClaim(subject.id, kept);
  await store.addClaim(subject.id, unique);
  await store.setClaimStatus(subject.id, kept.id, "verified");
  const brief1 = await freezeBrief(store, subject.id, "First");
  await store.setClaimStatus(subject.id, unique.id, "verified");
  const brief2 = await freezeBrief(store, subject.id, "Second");
  await store.setClaimStatus(subject.id, unique.id, "open");
  const brief3 = await freezeBrief(store, subject.id, "Third");
  return { subject, citation, kept, unique, brief1, brief2, brief3 };
}

/**
 * A Both topic whose second brief is still clean: the claim it captures has not
 * lost verification yet, so a loss can race a save aimed at that brief.
 */
export async function pendingLoss(store) {
  const subject = topic("Pending loss", "Both");
  await store.insert(subject);
  const citation = source();
  await store.addSource(subject.id, citation);
  const kept = claim(citation.id, "Sample size");
  const added = claim(citation.id, "600 KB conversion");
  await store.addClaim(subject.id, kept);
  await store.setClaimStatus(subject.id, kept.id, "verified");
  const brief1 = await freezeBrief(store, subject.id, "First");
  await store.addClaim(subject.id, added);
  await store.setClaimStatus(subject.id, added.id, "verified");
  const brief2 = await freezeBrief(store, subject.id, "Second");
  return { subject, citation, kept, added, brief1, brief2 };
}

/** AC-1 */
async function unknownTopic(store) {
  const input = { snapshotId: randomUUID(), expectedHeadId: null, text: "Draft" };
  assert.equal(await store.saveRevision(randomUUID(), "Post", input), null);
  assert.equal(await store.saveRevision(randomUUID(), "Video", input), null);
  // A known topic still resolves, so the null above is about the missing row.
  const { subject, brief } = await cleanBrief(store, "Post");
  assert.ok((await save(store, subject.id, "Post", brief.id, null, "Known")).history);
}

/** AC-2 */
async function oppositeKind(store) {
  const postOnly = await cleanBrief(store, "Post", "Post only");
  const videoOnly = await cleanBrief(store, "Video", "Video only");
  // Each rejected save has a clean own snapshot and a matching null head, so
  // only the format can stop it.
  assert.deepEqual(await save(store, postOnly.subject.id, "Video", postOnly.brief.id, null, "Video"), conflict);
  assert.deepEqual(await save(store, videoOnly.subject.id, "Post", videoOnly.brief.id, null, "Post"), conflict);

  // Nothing was inserted: the offered kind still starts at version one.
  const post = await save(store, postOnly.subject.id, "Post", postOnly.brief.id, null, "Post");
  const video = await save(store, videoOnly.subject.id, "Video", videoOnly.brief.id, null, "Video");
  assert.deepEqual(post.history.map((entry) => [entry.revision.kind, entry.revision.version]), [["Post", 1]]);
  assert.deepEqual(video.history.map((entry) => [entry.revision.kind, entry.revision.version]), [["Video", 1]]);
  assert.deepEqual(await store.readRevisions(postOnly.subject.id, "Video"), conflict);
  assert.deepEqual(await store.readRevisions(videoOnly.subject.id, "Post"), conflict);
}

/** AC-3 */
async function ineligibleSnapshot(store) {
  const first = await cleanBrief(store, "Post", "First");
  const second = await cleanBrief(store, "Post", "Second");
  const { subject, brief } = first;

  // An absent snapshot conflicts even though the head matches (null here).
  assert.deepEqual(await save(store, subject.id, "Post", randomUUID(), null, "Absent"), conflict);
  // Another topic's real snapshot conflicts even though the head matches too.
  assert.deepEqual(await save(store, subject.id, "Post", second.brief.id, null, "Foreign"), conflict);
  assert.deepEqual(await store.readRevisions(subject.id, "Post"), {
    topicId: subject.id,
    kind: "Post",
    history: [],
    choices: [{ snapshotId: brief.id, briefVersion: 1 }],
  });

  // The same holds once the head is a real stored revision.
  const firstView = await save(store, subject.id, "Post", brief.id, null, "Own");
  const head = firstView.history[0].revision.id;
  assert.deepEqual(await save(store, subject.id, "Post", randomUUID(), head, "Absent"), conflict);
  assert.deepEqual(await save(store, subject.id, "Post", second.brief.id, head, "Foreign"), conflict);
  // The matching head and own snapshot still succeed afterwards, unchecked.
  const next = await save(store, subject.id, "Post", brief.id, head, "Next");
  assert.deepEqual(next.history.map((entry) => entry.revision.version), [2, 1]);
}

/** AC-4 */
async function flaggedSnapshot(store) {
  const { subject, unique, brief1, brief2, brief3 } = await cleanFlaggedClean(store, "Both");
  // Brief 2 is flagged: its captured claim lost verification after it froze.
  assert.deepEqual(await save(store, subject.id, "Post", brief2.id, null, "Flagged"), conflict);
  // Restoring verification leaves the live counter above the frozen copy.
  await store.setClaimStatus(subject.id, unique.id, "verified");
  assert.deepEqual(await save(store, subject.id, "Post", brief2.id, null, "Reverified"), conflict);
  assert.deepEqual(await save(store, subject.id, "Video", brief2.id, null, "Reverified"), conflict);

  // The clean briefs stay eligible and no rejected save consumed a version.
  const saved = await save(store, subject.id, "Post", brief3.id, null, "Eligible");
  assert.deepEqual(
    saved.history.map((entry) => [entry.revision.version, entry.revision.snapshotId, entry.needsReview]),
    [[1, brief3.id, false]],
  );
  assert.deepEqual(saved.choices, [
    { snapshotId: brief3.id, briefVersion: 3 },
    { snapshotId: brief1.id, briefVersion: 1 },
  ]);
  assert.deepEqual(await store.readRevisions(subject.id, "Post"), saved);
}

/** AC-5 */
async function olderCleanSnapshot(store) {
  const { subject, brief1, brief2, brief3 } = await cleanFlaggedClean(store, "Post");
  const newest = await save(store, subject.id, "Post", brief3.id, null, "Newest brief");
  const head = newest.history[0].revision.id;
  assert.equal(newest.history[0].briefVersion, 3);

  const text = "  Older brief draft\nwith an internal line  ";
  const view = await save(store, subject.id, "Post", brief1.id, head, text);
  assert.deepEqual(Object.keys(view).sort(), ["choices", "history", "kind", "topicId"]);
  assert.equal(view.topicId, subject.id);
  assert.equal(view.kind, "Post");
  assert.equal(view.history.length, 2);

  const [entry, previous] = view.history;
  assert.deepEqual(Object.keys(entry).sort(), ["briefVersion", "needsReview", "revision"]);
  assert.deepEqual(Object.keys(entry.revision).sort(), REVISION_FIELDS);
  assert.match(entry.revision.id, UUID);
  assert.notEqual(entry.revision.id, head);
  assert.deepEqual(entry.revision, {
    id: entry.revision.id,
    topicId: subject.id,
    snapshotId: brief1.id,
    kind: "Post",
    version: 2,
    text,
  });
  assert.equal(entry.briefVersion, 1);
  assert.equal(entry.needsReview, false);
  assert.equal(previous.revision.id, head);
  assert.deepEqual(previous.revision, newest.history[0].revision);

  // Choices still offer the clean briefs only, newest brief first.
  assert.deepEqual(view.choices, [
    { snapshotId: brief3.id, briefVersion: 3 },
    { snapshotId: brief1.id, briefVersion: 1 },
  ]);
  assert.equal(view.choices.some((choice) => choice.snapshotId === brief2.id), false);
  assertCoherent(view);
  assert.deepEqual(await store.readRevisions(subject.id, "Post"), view);
}

/** AC-6 */
async function bothKinds(store) {
  const { subject, brief1, brief2 } = await twoCleanBriefs(store, "Both");
  const post1 = await save(store, subject.id, "Post", brief1.id, null, "Post 1");
  assert.deepEqual(post1.history.map((entry) => entry.revision.version), [1]);

  // Video starts its own sequence at one with the same brief and a null head.
  const video1 = await save(store, subject.id, "Video", brief1.id, null, "Video 1");
  assert.deepEqual(video1.history.map((entry) => entry.revision.version), [1]);

  const post2 = await save(store, subject.id, "Post", brief2.id, post1.history[0].revision.id, "Post 2");
  assert.deepEqual(
    post2.history.map((entry) => [entry.revision.version, entry.revision.snapshotId, entry.revision.text]),
    [
      [2, brief2.id, "Post 2"],
      [1, brief1.id, "Post 1"],
    ],
  );
  assert.equal(post2.kind, "Post");

  // The other kind's history is untouched by both Post saves.
  const video = await store.readRevisions(subject.id, "Video");
  assert.deepEqual(
    video.history.map((entry) => [entry.revision.version, entry.revision.text]),
    [[1, "Video 1"]],
  );
  assert.deepEqual(video, video1);
}

/** AC-7 */
async function preservesEarlierRecords(store) {
  const first = await twoCleanBriefs(store, "Both");
  const second = await twoCleanBriefs(store, "Both");
  const a1 = await save(store, first.subject.id, "Post", first.brief1.id, null, "A post 1");
  const b1 = await save(store, second.subject.id, "Post", second.brief1.id, null, "B post 1");
  const aVideo = await save(store, first.subject.id, "Video", first.brief2.id, null, "A video 1");
  const b2 = await save(store, second.subject.id, "Post", second.brief2.id, b1.history[0].revision.id, "B post 2");
  const a2 = await save(store, first.subject.id, "Post", first.brief2.id, a1.history[0].revision.id, "A post 2");
  const bVideo = await save(store, second.subject.id, "Video", second.brief1.id, null, "B video 1");
  const a3 = await save(store, first.subject.id, "Post", first.brief2.id, a2.history[0].revision.id, "A post 3");

  // Snapshot the first version of A's Post history before later appends.
  assert.deepEqual(a3.history.map((entry) => entry.revision.version), [3, 2, 1]);
  const a1Entry = a1.history[0];
  const a2Entry = a2.history[0];
  const stored = await store.readRevisions(first.subject.id, "Post");
  assert.deepEqual(
    stored.history.map((entry) => entry.revision.id),
    [a3.history[0].revision.id, a2Entry.revision.id, a1Entry.revision.id],
  );
  // Earlier records are returned exactly as they were first returned.
  assert.equal(JSON.stringify(stored.history[2]), JSON.stringify(a1Entry));
  assert.equal(JSON.stringify(stored.history[1]), JSON.stringify(a2Entry));

  const video = await store.readRevisions(first.subject.id, "Video");
  assert.deepEqual(video.history.map((entry) => entry.revision.id), [aVideo.history[0].revision.id]);
  assert.equal(JSON.stringify(video.history[0]), JSON.stringify(aVideo.history[0]));

  const secondPost = await store.readRevisions(second.subject.id, "Post");
  assert.deepEqual(
    secondPost.history.map((entry) => entry.revision.id),
    [b2.history[0].revision.id, b1.history[0].revision.id],
  );
  assert.equal(JSON.stringify(secondPost.history[1]), JSON.stringify(b1.history[0]));
  const secondVideo = await store.readRevisions(second.subject.id, "Video");
  assert.deepEqual(secondVideo.history.map((entry) => entry.revision.id), [bVideo.history[0].revision.id]);
  for (const view of [stored, video, secondPost, secondVideo]) assertCoherent(view);
}

/** AC-8 */
async function staleHead(store) {
  const { subject, brief1, brief2 } = await twoCleanBriefs(store, "Both");
  const post1 = await save(store, subject.id, "Post", brief1.id, null, "Post 1");
  const postHead = post1.history[0].revision.id;

  // Null on a populated history is stale, not an invitation to start over.
  assert.deepEqual(await save(store, subject.id, "Post", brief2.id, null, "Replayed"), conflict);
  // Another kind's head is not this kind's head.
  const video1 = await save(store, subject.id, "Video", brief1.id, null, "Video 1");
  const videoHead = video1.history[0].revision.id;
  assert.deepEqual(await save(store, subject.id, "Post", brief2.id, videoHead, "Wrong kind"), conflict);
  // An unknown head is stale as well.
  assert.deepEqual(await save(store, subject.id, "Post", brief2.id, randomUUID(), "Unknown"), conflict);

  // No rejected save consumed a version: the next one is exactly version two.
  const post2 = await save(store, subject.id, "Post", brief2.id, postHead, "Post 2");
  assert.deepEqual(post2.history.map((entry) => entry.revision.version), [2, 1]);
  // An earlier head of its own kind is stale once a newer one exists.
  assert.deepEqual(await save(store, subject.id, "Post", brief1.id, postHead, "Superseded"), conflict);
  const post3 = await save(store, subject.id, "Post", brief1.id, post2.history[0].revision.id, "Post 3");
  assert.deepEqual(post3.history.map((entry) => entry.revision.version), [3, 2, 1]);
  assert.deepEqual(await store.readRevisions(subject.id, "Video"), video1);
}

/** AC-9 */
async function concurrentIdentical(store) {
  const { subject, brief1, brief2 } = await twoCleanBriefs(store, "Both");
  const first = await save(store, subject.id, "Post", brief1.id, null, "First");
  const input = { snapshotId: brief2.id, expectedHeadId: first.history[0].revision.id, text: "Same input" };

  const results = await Promise.all([
    store.saveRevision(subject.id, "Post", { ...input }),
    store.saveRevision(subject.id, "Post", { ...input }),
  ]);
  assert.equal(results.filter((result) => result.conflict === true).length, 1);
  const success = results.find((result) => result.history !== undefined);
  assert.ok(success, "one of the two identical saves must append");
  assert.deepEqual(success.history.map((entry) => entry.revision.version), [2, 1]);
  assert.deepEqual(success.history[1], first.history[0]);
  assert.deepEqual(await store.readRevisions(subject.id, "Post"), success);
}

/** AC-10 */
async function simultaneousKinds(store) {
  const { subject, brief1 } = await twoCleanBriefs(store, "Both");
  const [post, video] = await Promise.all([
    save(store, subject.id, "Post", brief1.id, null, "Post 1"),
    save(store, subject.id, "Video", brief1.id, null, "Video 1"),
  ]);
  for (const [view, kind] of [[post, "Post"], [video, "Video"]]) {
    assert.equal(view.kind, kind);
    assert.deepEqual(view.history.map((entry) => [entry.revision.kind, entry.revision.version]), [[kind, 1]]);
    assert.equal(view.history[0].revision.snapshotId, brief1.id);
  }
  assert.notEqual(post.history[0].revision.id, video.history[0].revision.id);
  assert.deepEqual(await store.readRevisions(subject.id, "Post"), post);
  assert.deepEqual(await store.readRevisions(subject.id, "Video"), video);
}

/** AC-11 */
async function racingLoss(store) {
  // Exercise both invocation orders; PostgreSQL also has controlled lock races.
  for (const lossFirst of [false, true]) {
    const { subject, added, brief1, brief2 } = await pendingLoss(store);
    const append = () => save(store, subject.id, "Post", brief2.id, null, "Race");
    const loss = () => store.setClaimStatus(subject.id, added.id, "open");
    const results = await Promise.all(lossFirst ? [loss(), append()] : [append(), loss()]);
    const result = results[lossFirst ? 1 : 0];
    const next = await store.readRevisions(subject.id, "Post");
    if (result.conflict === true) {
      // The loss won: nothing was appended and brief 2 is no longer offered.
      assert.deepEqual(next.history, []);
    } else {
      // The save won before the loss, and the next read flags its entry.
      assert.equal(next.history.length, 1);
      assert.equal(next.history[0].revision.id, result.history[0].revision.id);
      assert.equal(next.history[0].needsReview, true);
    }
    // Either way the flagged snapshot is never offered and brief 1 still is.
    assert.deepEqual(next.choices, [{ snapshotId: brief1.id, briefVersion: 1 }]);
    assertCoherent(next);
  }
}

/** AC-15 */
async function replayAfterLostResponse(store) {
  const { subject, brief1, brief2 } = await twoCleanBriefs(store, "Both");
  const input = { snapshotId: brief1.id, expectedHeadId: null, text: "First draft" };
  const first = await store.saveRevision(subject.id, "Post", input);
  assert.deepEqual(first.history.map((entry) => entry.revision.version), [1]);
  const persisted = await store.readRevisions(subject.id, "Post");

  // The response was lost, so the caller repeats the exact original input.
  assert.deepEqual(await store.saveRevision(subject.id, "Post", { ...input }), conflict);
  // A reload shows the single entry that persisted; the replay appended nothing.
  assert.deepEqual(await store.readRevisions(subject.id, "Post"), persisted);
  assert.equal(persisted.history.length, 1);
  // Only an explicit save with the reloaded head appends again.
  const committed = await save(
    store,
    subject.id,
    "Post",
    brief2.id,
    persisted.history[0].revision.id,
    "Second draft",
  );
  assert.deepEqual(committed.history.map((entry) => entry.revision.version), [2, 1]);
}

/** Lifecycle: verification loss flags only the revisions that captured it. */
async function lossFlagsSavedRevisions(store) {
  // Save while the briefs are clean, then lose a claim's verification, then
  // freeze a brief that no longer captures it.
  const subject = topic("Saved then flagged", "Both");
  await store.insert(subject);
  const citation = source();
  await store.addSource(subject.id, citation);
  const kept = claim(citation.id, "Sample size");
  const unique = claim(citation.id, "600 KB conversion");
  await store.addClaim(subject.id, kept);
  await store.addClaim(subject.id, unique);
  await store.setClaimStatus(subject.id, kept.id, "verified");
  await store.setClaimStatus(subject.id, unique.id, "verified");
  const brief1 = await freezeBrief(store, subject.id, "First");

  const post1 = await save(store, subject.id, "Post", brief1.id, null, "Post on brief one");
  const video1 = await save(store, subject.id, "Video", brief1.id, null, "Video on brief one");

  // Losing verification on the claim only brief 1 captured flags that brief.
  await store.setClaimStatus(subject.id, unique.id, "open");
  const brief2 = await freezeBrief(store, subject.id, "Second");
  // A revision saved against brief 2 is clean; brief 1 is no longer eligible.
  assert.deepEqual(
    await save(store, subject.id, "Post", brief1.id, post1.history[0].revision.id, "Late"),
    conflict,
  );
  const post2 = await save(store, subject.id, "Post", brief2.id, post1.history[0].revision.id, "Post on brief two");

  const post = await store.readRevisions(subject.id, "Post");
  assert.deepEqual(
    post.history.map((entry) => [entry.revision.id, entry.briefVersion, entry.needsReview]),
    [
      [post2.history[0].revision.id, 2, false],
      [post1.history[0].revision.id, 1, true],
    ],
  );
  assert.deepEqual(post.choices, [{ snapshotId: brief2.id, briefVersion: 2 }]);
  const video = await store.readRevisions(subject.id, "Video");
  assert.deepEqual(
    video.history.map((entry) => [entry.revision.id, entry.briefVersion, entry.needsReview]),
    [[video1.history[0].revision.id, 1, true]],
  );
  assert.deepEqual(video.choices, [{ snapshotId: brief2.id, briefVersion: 2 }]);

  // Restoring verification leaves the frozen counter behind the live one.
  await store.setClaimStatus(subject.id, unique.id, "verified");
  const afterReverify = await store.readRevisions(subject.id, "Post");
  assert.deepEqual(afterReverify.history.map((entry) => entry.needsReview), [false, true]);
  assert.deepEqual(afterReverify.choices, [{ snapshotId: brief2.id, briefVersion: 2 }]);
  // Saving against the still-flagged brief stays a conflict after reverification.
  assert.deepEqual(
    await save(
      store,
      subject.id,
      "Post",
      brief1.id,
      post.history[0].revision.id,
      "After reverify",
    ),
    conflict,
  );
  for (const view of [post, video, afterReverify]) assertCoherent(view);
}

export const sharedSaveCases = [
  ["AC-1", "saveRevision for an unknown topic resolves to null", unknownTopic],
  ["AC-2", "saving the opposite kind on a single-format topic conflicts without an insert", oppositeKind],
  ["AC-3", "saving against an absent or foreign snapshot conflicts even with a matching head", ineligibleSnapshot],
  ["AC-4", "saving against a flagged snapshot conflicts even after reverification", flaggedSnapshot],
  ["AC-5", "an older clean snapshot with a matching head appends a fresh revision", olderCleanSnapshot],
  ["AC-6", "saving Post, Video and Post on Both yields versions 1, 1 and 2", bothKinds],
  ["AC-7", "interleaved saves leave earlier records unchanged", preservesEarlierRecords],
  ["AC-8", "a stale expected head conflicts without consuming a version", staleHead],
  ["AC-9", "concurrent identical saves append once and conflict once", concurrentIdentical],
  ["AC-10", "simultaneous first saves of both kinds each start at version one", simultaneousKinds],
  ["AC-11", "a save racing verification loss conflicts or is flagged on reread", racingLoss],
  ["AC-15", "replaying the original save input after a lost response conflicts", replayAfterLostResponse],
  [
    "US-003",
    "verification loss flags only the saved revisions that captured it",
    lossFlagsSavedRevisions,
  ],
];

/**
 * Appends through saveRevision: the populated read scenarios from US-002 take
 * the seeding function their entry point supplies, and this one uses the public
 * save so the read semantics are re-exercised over revisions that were written
 * by the store itself.
 */
export function saveRevisionSeed(store) {
  return async (topicId, kind, snapshotId, text) => {
    const view = await save(store, topicId, kind, snapshotId, await headOf(store, topicId, kind), text);
    assert.ok(view.history, `saving against snapshot ${snapshotId} conflicted`);
    return view.history[0].revision;
  };
}
