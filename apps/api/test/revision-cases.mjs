/**
 * Shared revision-read scenarios.
 *
 * Both the memory store and the PostgreSQL store must answer these the same
 * way, so the memory suite and the database suite run the exact same cases
 * against whichever TOPIC_STORE they opened. Fixtures are built through the
 * public store API only: briefs come from the existing brief operations, and
 * the populated histories take the seeding function their entry point supplies
 * (direct rows in PostgreSQL here, saveRevision once US-003 enables it).
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

/** The domain conflict both stores report instead of an error. */
export const conflict = { conflict: true };

/** The six immutable fields of one stored revision, sorted. */
const REVISION_FIELDS = ["id", "kind", "snapshotId", "text", "topicId", "version"];

const topic = (title, format) => ({ id: randomUUID(), title, format });
const source = () => ({ id: randomUUID(), kind: "citation", value: "Lab notes" });
const claim = (sourceId, text) => ({ id: randomUUID(), sourceId, text, status: "open" });

/** Freezes one brief through the public brief operations and returns it. */
export async function freezeBrief(store, topicId, direction) {
  const { previewToken } = await store.readBrief(topicId);
  const view = await store.freezeBrief(topicId, { direction, previewToken });
  assert.ok(view.history, `freezing "${direction}" conflicted`);
  return view.history[0].snapshot;
}

/**
 * A topic with three briefs whose review flags are clean, flagged, clean: the
 * second brief captures a claim that then loses verification, and the third is
 * frozen after that loss, so it carries the new counter.
 */
async function cleanFlaggedClean(store, format) {
  const subject = topic("Clean flagged clean", format);
  await store.insert(subject);
  const citation = source();
  await store.addSource(subject.id, citation);
  const kept = claim(citation.id, "Sample size");
  const lost = claim(citation.id, "600 KB conversion");
  await store.addClaim(subject.id, kept);
  await store.addClaim(subject.id, lost);
  await store.setClaimStatus(subject.id, kept.id, "verified");

  const brief1 = await freezeBrief(store, subject.id, "First");
  await store.setClaimStatus(subject.id, lost.id, "verified");
  const brief2 = await freezeBrief(store, subject.id, "Second");
  await store.setClaimStatus(subject.id, lost.id, "open");
  const brief3 = await freezeBrief(store, subject.id, "Third");
  return { subject, citation, kept, lost, brief1, brief2, brief3 };
}

/**
 * A Both topic with two briefs where the first is flagged by a claim only it
 * captured: the claim loses verification after brief 1 is frozen, so brief 2
 * never captures it.
 */
async function flaggedFirstBrief(store) {
  const subject = topic("Flagged first brief", "Both");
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
  // Losing verification flags brief 1 and leaves the claim out of brief 2.
  await store.setClaimStatus(subject.id, unique.id, "open");
  const brief2 = await freezeBrief(store, subject.id, "Second");
  return { subject, citation, kept, unique, brief1, brief2 };
}

/**
 * A Both topic whose second brief is still clean: the claim it shares with the
 * first brief has not lost verification yet, so the loss can be observed while
 * a read is in flight.
 */
export async function pendingLossFixture(store) {
  const subject = topic("Pending loss", "Both");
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
  return { subject, citation, kept, unique, brief1, brief2 };
}

/**
 * One view is coherent when its review flags and its choices come from the
 * same state: a snapshot is offered exactly when its revisions are unflagged,
 * choices repeat no snapshot and they run newest brief first.
 */
export function assertCoherent(view) {
  const offered = view.choices.map((choice) => choice.snapshotId);
  assert.equal(new Set(offered).size, offered.length, "choices must not repeat a snapshot");
  const versions = view.choices.map((choice) => choice.briefVersion);
  assert.deepEqual(versions, [...versions].sort((a, b) => b - a), "choices must be newest first");
  for (const entry of view.history) {
    assert.equal(
      offered.includes(entry.revision.snapshotId),
      !entry.needsReview,
      "a flagged revision's snapshot must never be offered as a choice",
    );
  }
}

async function unknownTopic(store) {
  assert.equal(await store.readRevisions(randomUUID(), "Post"), null);
  assert.equal(await store.readRevisions(randomUUID(), "Video"), null);
}

async function oppositeKind(store) {
  const postOnly = topic("Post only", "Post");
  const videoOnly = topic("Video only", "Video");
  await store.insert(postOnly);
  await store.insert(videoOnly);
  assert.deepEqual(await store.readRevisions(postOnly.id, "Video"), conflict);
  assert.deepEqual(await store.readRevisions(videoOnly.id, "Post"), conflict);
  // The configured kind itself stays readable, and nothing was appended.
  assert.deepEqual(await store.readRevisions(postOnly.id, "Post"), {
    topicId: postOnly.id,
    kind: "Post",
    history: [],
    choices: [],
  });
  assert.deepEqual(await store.readRevisions(videoOnly.id, "Video"), {
    topicId: videoOnly.id,
    kind: "Video",
    history: [],
    choices: [],
  });
}

async function emptyBoth(store) {
  const subject = topic("Empty both", "Both");
  await store.insert(subject);
  for (const kind of ["Post", "Video"]) {
    const view = await store.readRevisions(subject.id, kind);
    assert.deepEqual(view, { topicId: subject.id, kind, history: [], choices: [] });
    assert.deepEqual(Object.keys(view).sort(), ["choices", "history", "kind", "topicId"]);
  }
}

async function cleanChoices(store) {
  const { subject, brief1, brief2, brief3 } = await cleanFlaggedClean(store, "Post");
  const view = await store.readRevisions(subject.id, "Post");
  // Brief 2 is flagged, so only briefs 3 and 1 are offered, newest first.
  assert.deepEqual(view.choices, [
    { snapshotId: brief3.id, briefVersion: 3 },
    { snapshotId: brief1.id, briefVersion: 1 },
  ]);
  assert.equal(view.choices.some((choice) => choice.snapshotId === brief2.id), false);
  for (const choice of view.choices) {
    assert.deepEqual(Object.keys(choice).sort(), ["briefVersion", "snapshotId"]);
  }
  // Choices are offered without any revision saved against them.
  assert.deepEqual(view.history, []);
}

async function detachedView(store) {
  const { subject } = await cleanFlaggedClean(store, "Both");
  const view = await store.readRevisions(subject.id, "Post");
  const other = await store.readRevisions(subject.id, "Video");
  assert.equal(view.choices.length, 2);
  assert.deepEqual(other.choices, view.choices);

  const expected = structuredClone(view);
  const expectedOther = structuredClone(other);
  view.topicId = "mutated";
  view.kind = "Video";
  view.history.push({
    revision: {
      id: randomUUID(),
      topicId: subject.id,
      snapshotId: view.choices[0].snapshotId,
      kind: "Post",
      version: 1,
      text: "Injected",
    },
    briefVersion: 1,
    needsReview: false,
  });
  view.choices[0].briefVersion = 99;
  view.choices[0].snapshotId = randomUUID();
  view.choices.reverse();
  view.choices.push({ snapshotId: randomUUID(), briefVersion: 7 });

  assert.deepEqual(await store.readRevisions(subject.id, "Post"), expected);
  assert.deepEqual(await store.readRevisions(subject.id, "Video"), expectedOther);
}

async function interleaved(store, seed) {
  const first = await flaggedFirstBrief(store);
  const second = await flaggedFirstBrief(store);
  const aPost1 = await seed(first.subject.id, "Post", first.brief1.id, "A post one");
  const bPost1 = await seed(second.subject.id, "Post", second.brief1.id, "B post one");
  const aVideo1 = await seed(first.subject.id, "Video", first.brief2.id, "A video one");
  const bPost2 = await seed(second.subject.id, "Post", second.brief2.id, "B post two");
  const aPost2 = await seed(first.subject.id, "Post", first.brief2.id, "A post two");
  const bVideo1 = await seed(second.subject.id, "Video", second.brief2.id, "B video one");
  const aPost3 = await seed(first.subject.id, "Post", first.brief2.id, "A post three");

  const aPost = await store.readRevisions(first.subject.id, "Post");
  assert.deepEqual(aPost.history.map((entry) => entry.revision.version), [3, 2, 1]);
  assert.deepEqual(aPost.history.map((entry) => entry.revision.id), [
    aPost3.id,
    aPost2.id,
    aPost1.id,
  ]);
  for (const { revision } of aPost.history) {
    assert.equal(revision.topicId, first.subject.id);
    assert.equal(revision.kind, "Post");
  }
  const aVideo = await store.readRevisions(first.subject.id, "Video");
  assert.deepEqual(aVideo.history.map((entry) => entry.revision.id), [aVideo1.id]);
  assert.deepEqual(aVideo.history.map((entry) => entry.revision.version), [1]);

  const bPost = await store.readRevisions(second.subject.id, "Post");
  assert.deepEqual(bPost.history.map((entry) => entry.revision.id), [bPost2.id, bPost1.id]);
  assert.deepEqual(bPost.history.map((entry) => entry.revision.version), [2, 1]);
  const bVideo = await store.readRevisions(second.subject.id, "Video");
  assert.deepEqual(bVideo.history.map((entry) => entry.revision.id), [bVideo1.id]);
  for (const view of [aPost, aVideo, bPost, bVideo]) assertCoherent(view);
}

/**
 * Exported by name so US-003 can repeat it over revisions written through
 * saveRevision: its fixture is clean at seed time, so the public save accepts
 * every revision it seeds.
 */
export async function exactEntry(store, seed) {
  const { subject, brief1 } = await pendingLossFixture(store);
  const text = "  First draft\nwith internal lines  ";
  const stored = await seed(subject.id, "Post", brief1.id, text);
  const view = await store.readRevisions(subject.id, "Post");
  assert.equal(view.history.length, 1);
  const [entry] = view.history;
  assert.deepEqual(entry, {
    revision: {
      id: stored.id,
      topicId: subject.id,
      snapshotId: brief1.id,
      kind: "Post",
      version: 1,
      text,
    },
    briefVersion: 1,
    needsReview: false,
  });
  assert.deepEqual(Object.keys(entry.revision).sort(), REVISION_FIELDS);
  assert.deepEqual(Object.keys(entry).sort(), ["briefVersion", "needsReview", "revision"]);
  assert.match(entry.revision.id, /^[0-9a-f-]{36}$/);
  // The stored text is returned verbatim, never trimmed or rebuilt.
  assert.equal(entry.revision.text, text);
}

async function lossFlagsBriefOne(store, seed) {
  const { subject, brief1, brief2 } = await flaggedFirstBrief(store);
  const post1 = await seed(subject.id, "Post", brief1.id, "Post on brief one");
  const post2 = await seed(subject.id, "Post", brief2.id, "Post on brief two");
  const video1 = await seed(subject.id, "Video", brief1.id, "Video on brief one");

  const post = await store.readRevisions(subject.id, "Post");
  assert.deepEqual(
    post.history.map((entry) => [entry.revision.id, entry.briefVersion, entry.needsReview]),
    [
      [post2.id, 2, false],
      [post1.id, 1, true],
    ],
  );
  assert.deepEqual(post.choices, [{ snapshotId: brief2.id, briefVersion: 2 }]);

  const video = await store.readRevisions(subject.id, "Video");
  assert.deepEqual(
    video.history.map((entry) => [entry.revision.id, entry.briefVersion, entry.needsReview]),
    [[video1.id, 1, true]],
  );
  assert.deepEqual(video.choices, [{ snapshotId: brief2.id, briefVersion: 2 }]);
  assertCoherent(post);
  assertCoherent(video);
}

async function reverifiedKeepsFlag(store, seed) {
  const { subject, unique, brief1, brief2 } = await flaggedFirstBrief(store);
  const post1 = await seed(subject.id, "Post", brief1.id, "Post on brief one");
  const post2 = await seed(subject.id, "Post", brief2.id, "Post on brief two");
  const video1 = await seed(subject.id, "Video", brief1.id, "Video on brief one");

  // Restoring verification leaves the live counter one above the frozen copy.
  await store.setClaimStatus(subject.id, unique.id, "verified");

  const post = await store.readRevisions(subject.id, "Post");
  assert.deepEqual(post.history.map((entry) => entry.revision.id), [post2.id, post1.id]);
  assert.deepEqual(post.history.map((entry) => entry.needsReview), [false, true]);
  assert.deepEqual(post.choices, [{ snapshotId: brief2.id, briefVersion: 2 }]);

  const video = await store.readRevisions(subject.id, "Video");
  assert.deepEqual(video.history.map((entry) => entry.revision.id), [video1.id]);
  assert.deepEqual(video.history.map((entry) => entry.needsReview), [true]);
  assert.deepEqual(video.choices, [{ snapshotId: brief2.id, briefVersion: 2 }]);
  assertCoherent(post);
  assertCoherent(video);
}

/**
 * Exported by name for US-003 for the same reason as {@link exactEntry}: both
 * briefs are clean when the revisions are seeded, and the loss happens after.
 */
export async function coherentDuringStatusChange(store, seed) {
  const { subject, unique, brief1, brief2 } = await pendingLossFixture(store);
  const post1 = await seed(subject.id, "Post", brief1.id, "Post on the stable brief");
  const post2 = await seed(subject.id, "Post", brief2.id, "Post on the pending brief");
  const video1 = await seed(subject.id, "Video", brief2.id, "Video on the pending brief");

  const before = await store.readRevisions(subject.id, "Post");
  assert.deepEqual(before.choices, [
    { snapshotId: brief2.id, briefVersion: 2 },
    { snapshotId: brief1.id, briefVersion: 1 },
  ]);
  assert.deepEqual(before.history.map((entry) => entry.needsReview), [false, false]);
  assertCoherent(before);

  // Start the loss and read without waiting for it to finish: every read must
  // see the brief flags, the choices and the history from one state.
  const pending = store.setClaimStatus(subject.id, unique.id, "open");
  const during = await Promise.all(
    ["Post", "Video"].map((kind) => store.readRevisions(subject.id, kind)),
  );
  await pending;

  const after = await store.readRevisions(subject.id, "Post");
  const afterVideo = await store.readRevisions(subject.id, "Video");
  for (const view of [...during, after, afterVideo]) assertCoherent(view);

  // A read in flight sees either the whole flagged state or the whole clean one.
  const flagged = JSON.stringify([brief1.id]);
  const clean = JSON.stringify([brief2.id, brief1.id]);
  for (const view of during) {
    assert.ok(
      [flagged, clean].includes(JSON.stringify(view.choices.map((choice) => choice.snapshotId))),
      "an in-flight read returned choices from no stored state",
    );
  }

  assert.deepEqual(after.choices, [{ snapshotId: brief1.id, briefVersion: 1 }]);
  assert.deepEqual(
    after.history.map((entry) => [entry.revision.id, entry.needsReview]),
    [
      [post2.id, true],
      [post1.id, false],
    ],
  );
  assert.deepEqual(afterVideo.choices, [{ snapshotId: brief1.id, briefVersion: 1 }]);
  assert.deepEqual(
    afterVideo.history.map((entry) => [entry.revision.id, entry.needsReview]),
    [[video1.id, true]],
  );
}

/**
 * Cases that need no saved revision: every fixture is built from the public
 * brief operations, so both stores run them unchanged.
 */
export const sharedRevisionCases = [
  ["AC-4", "readRevisions for an unknown topic returns null", unknownTopic],
  [
    "AC-5",
    "readRevisions for the opposite kind on a single-format topic returns a conflict",
    oppositeKind,
  ],
  [
    "AC-6",
    "an existing empty Both topic yields an empty history and choices for either kind",
    emptyBoth,
  ],
  [
    "AC-9",
    "choices list only the clean briefs newest first, without revisions",
    cleanChoices,
  ],
  ["AC-12", "mutating a returned RevisionView leaves later reads unchanged", detachedView],
];

/**
 * Cases over a populated history. The entry point supplies `seed`, which
 * appends one revision and resolves to the stored record.
 */
export const seededRevisionCases = [
  [
    "AC-7",
    "interleaved histories return only the requested topic and kind newest first",
    interleaved,
  ],
  [
    "AC-8",
    "a seeded entry returns the exact six stored fields with its brief version",
    exactEntry,
  ],
  [
    "AC-10",
    "a claim unique to brief one flags only brief one's revisions in both kinds",
    lossFlagsBriefOne,
  ],
  [
    "AC-11",
    "restoring verification leaves needsReview true on the next read",
    reverifiedKeepsFlag,
  ],
  [
    "AC-13",
    "a read during a status change stays coherent across flags and choices",
    coherentDuringStatusChange,
  ],
];
