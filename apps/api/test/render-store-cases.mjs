/**
 * Shared render-job admission and lookup scenarios, run against whichever
 * TOPIC_STORE the memory suite or the PostgreSQL suite opened. Every fixture
 * is built through the public store API and uses synthetic UUIDs and assets.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { saveHead } from "./decision-cases.mjs";
import { example } from "./media-store-cases.mjs";
import { conflict } from "./revision-cases.mjs";
import { cleanBrief } from "./save-revision-cases.mjs";

export const SLOTS = ["Hook", "Setup", "Change", "Result", "Takeaway", "Audio"];
export const VISUALS = SLOTS.slice(0, 5);
const JOB_FIELDS = ["id", "progress", "receipt", "revisionId", "slots", "state", "topicId"];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

const wav = (name = "tone.wav") => ({ ...example(), name, mime: "audio/wav" });

/** The six saved slot values of one revision, as the store reports them. */
const saved = async (store, topicId, revisionId) =>
  (await store.readMedia(topicId, revisionId)).slots;

/** Moves one Video head from Draft through In review to Approved. */
export async function approveHead(store, subject, revisionId, kind = "Video") {
  for (const status of ["In review", "Approved"]) {
    const view = await store.recordDecision(subject.id, kind, { revisionId, status });
    assert.ok(view?.history, `the ${status} decision must succeed`);
  }
}

/**
 * A Both topic with one saved Video head and a Post head, approved unless
 * `approved` is false, plus two visual assets and one audio asset. Every visual
 * slot of the Video head holds `visual`; Audio holds `audio` unless
 * `assignAudio` is false, so the null Audio input stays available.
 */
export async function renderSeed(
  store,
  { title = "Render topic", approved = true, assignAudio = true } = {},
) {
  const { subject, brief, kept } = await cleanBrief(store, "Both", title);
  const video = await saveHead(store, subject, "Video", brief, "Video text");
  const post = await saveHead(store, subject, "Post", brief, "Post text");
  const revisionId = video.history[0].revision.id;
  const postId = post.history[0].revision.id;
  const visual = await store.importMedia(subject.id, example());
  const other = await store.importMedia(subject.id, { ...example(), name: "second.png" });
  const audio = await store.importMedia(subject.id, wav());
  for (const slot of VISUALS) {
    const view = await store.setMedia(subject.id, revisionId, { slot, assetId: visual.id });
    assert.equal(view.revisionId, revisionId, `assigning ${slot} must succeed`);
  }
  if (assignAudio) {
    await store.setMedia(subject.id, revisionId, { slot: "Audio", assetId: audio.id });
  }
  if (approved) await approveHead(store, subject, revisionId);
  return {
    subject,
    brief,
    kept,
    revisionId,
    postId,
    visual,
    other,
    audio,
    slots: await saved(store, subject.id, revisionId),
  };
}

/** AC-1 */
async function firstAdmission(store) {
  const seed = await renderSeed(store);
  const job = await store.queueRender(seed.subject.id, seed.revisionId, seed.slots);
  assert.deepEqual(Object.keys(job).sort(), JOB_FIELDS);
  assert.match(job.id, UUID);
  assert.deepEqual(job, {
    id: job.id,
    topicId: seed.subject.id,
    revisionId: seed.revisionId,
    slots: seed.slots,
    state: "queued",
    progress: 0,
    receipt: null,
  });
  // The frozen slots are the complete saved selection, in slot order.
  assert.deepEqual(Object.keys(job.slots), SLOTS);
  assert.deepEqual(job.slots, seed.slots);
  assert.equal("lease" in job, false);
  // The one admitted input is what a lookup reports.
  assert.deepEqual(await store.readRender(seed.subject.id, seed.revisionId), { job });
}

/** AC-2 */
async function missingRevision(store) {
  const seed = await renderSeed(store);
  const other = await renderSeed(store, { title: "Other render" });
  assert.equal(await store.queueRender(seed.subject.id, randomUUID(), seed.slots), null);
  assert.equal(await store.queueRender(seed.subject.id, other.revisionId, seed.slots), null);
  assert.equal(await store.queueRender(seed.subject.id, seed.postId, seed.slots), null);
  assert.equal(await store.queueRender(randomUUID(), seed.revisionId, seed.slots), null);
  assert.equal(await store.queueRender(seed.subject.id, "not-a-uuid", seed.slots), null);
  // Each null above is about locating the revision: the seeded input admits.
  assert.deepEqual(await store.readRender(seed.subject.id, seed.revisionId), { job: null });
  assert.equal((await store.queueRender(seed.subject.id, seed.revisionId, seed.slots)).state, "queued");
}

/** AC-3 */
async function supersededHead(store) {
  const seed = await renderSeed(store);
  const newer = await saveHead(store, seed.subject, "Video", seed.brief, "Newer video");
  const head = newer.history[0].revision.id;
  assert.notEqual(head, seed.revisionId);
  assert.deepEqual(await store.queueRender(seed.subject.id, seed.revisionId, seed.slots), conflict);
  assert.deepEqual(await store.readRender(seed.subject.id, seed.revisionId), { job: null });
  // The newer head admits once its own selection is complete and approved.
  for (const slot of VISUALS) {
    await store.setMedia(seed.subject.id, head, { slot, assetId: seed.visual.id });
  }
  await store.setMedia(seed.subject.id, head, { slot: "Audio", assetId: seed.audio.id });
  await approveHead(store, seed.subject, head);
  const next = await saved(store, seed.subject.id, head);
  const job = await store.queueRender(seed.subject.id, head, next);
  assert.equal(job.revisionId, head);
  assert.deepEqual(job.slots, next);
  // The superseded revision conflicts with its own complete input afterwards.
  assert.deepEqual(await store.queueRender(seed.subject.id, seed.revisionId, seed.slots), conflict);
}

/** AC-4 */
async function unapproved(store) {
  const draft = await renderSeed(store, { title: "Draft video", approved: false });
  assert.deepEqual(await store.queueRender(draft.subject.id, draft.revisionId, draft.slots), conflict);

  const reviewing = await renderSeed(store, { title: "In review video", approved: false });
  await store.recordDecision(reviewing.subject.id, "Video", {
    revisionId: reviewing.revisionId,
    status: "In review",
  });
  assert.deepEqual(
    await store.queueRender(reviewing.subject.id, reviewing.revisionId, reviewing.slots),
    conflict,
  );

  const changed = await renderSeed(store, { title: "Changes video", approved: false });
  await store.recordDecision(changed.subject.id, "Video", {
    revisionId: changed.revisionId,
    status: "In review",
  });
  await store.recordDecision(changed.subject.id, "Video", {
    revisionId: changed.revisionId,
    status: "Changes requested",
    note: "Check the hook",
  });
  assert.deepEqual(
    await store.queueRender(changed.subject.id, changed.revisionId, changed.slots),
    conflict,
  );

  for (const seed of [draft, reviewing, changed]) {
    assert.deepEqual(await store.readRender(seed.subject.id, seed.revisionId), { job: null });
  }

  // Only Approved admits: the same topic, revision and media with the missing
  // approval conflicted, and approving admits that identical input.
  await store.recordDecision(draft.subject.id, "Video", {
    revisionId: draft.revisionId,
    status: "In review",
  });
  await store.recordDecision(draft.subject.id, "Video", {
    revisionId: draft.revisionId,
    status: "Approved",
  });
  const job = await store.queueRender(draft.subject.id, draft.revisionId, draft.slots);
  assert.equal(job.state, "queued");
  assert.deepEqual(job.slots, draft.slots);
}

/** AC-5 */
async function flaggedEvidence(store) {
  const seed = await renderSeed(store);
  const queued = await store.queueRender(seed.subject.id, seed.revisionId, seed.slots);
  assert.equal(queued.state, "queued");
  // Losing verification of the claim the head's brief captured flags it.
  await store.setClaimStatus(seed.subject.id, seed.kept.id, "open");
  const head = (await store.readRevisions(seed.subject.id, "Video")).history[0];
  assert.equal(head.needsReview, true);
  assert.equal(head.editorial.status, "Approved");
  assert.deepEqual(await store.queueRender(seed.subject.id, seed.revisionId, seed.slots), conflict);
  // The earlier job stays readable: preparation froze its own ids.
  assert.deepEqual(await store.readRender(seed.subject.id, seed.revisionId), { job: queued });
  // Reverifying leaves the frozen counter behind the live one, so the flag stays.
  await store.setClaimStatus(seed.subject.id, seed.kept.id, "verified");
  assert.equal((await store.readRevisions(seed.subject.id, "Video")).history[0].needsReview, true);
  assert.deepEqual(await store.queueRender(seed.subject.id, seed.revisionId, seed.slots), conflict);
}

/** AC-6 */
async function unassignedVisual(store) {
  const seed = await renderSeed(store, { title: "Missing visual" });
  for (const slot of VISUALS) {
    await store.setMedia(seed.subject.id, seed.revisionId, { slot, assetId: null });
    assert.deepEqual(
      await store.queueRender(seed.subject.id, seed.revisionId, seed.slots),
      conflict,
      `an unassigned ${slot} must conflict`,
    );
    await store.setMedia(seed.subject.id, seed.revisionId, { slot, assetId: seed.visual.id });
  }
  assert.deepEqual(await store.readRender(seed.subject.id, seed.revisionId), { job: null });
  // A null Audio is an explicit choice, not a missing slot: it admits.
  const bare = await renderSeed(store, { title: "Bare audio", assignAudio: false });
  assert.equal(bare.slots.Audio, null);
  const job = await store.queueRender(bare.subject.id, bare.revisionId, bare.slots);
  assert.equal(job.state, "queued");
  assert.deepEqual(job.slots, bare.slots);
}

/** AC-7 */
async function differingSlots(store) {
  const seed = await renderSeed(store);
  const audio2 = await store.importMedia(seed.subject.id, wav("second.wav"));
  for (const slot of VISUALS) {
    assert.deepEqual(
      await store.queueRender(seed.subject.id, seed.revisionId, { ...seed.slots, [slot]: seed.other.id }),
      conflict,
      `a different ${slot} asset must conflict`,
    );
  }
  for (const Audio of [null, audio2.id]) {
    assert.deepEqual(
      await store.queueRender(seed.subject.id, seed.revisionId, { ...seed.slots, Audio }),
      conflict,
      `an Audio of ${String(Audio)} must conflict`,
    );
  }
  assert.deepEqual(await store.readRender(seed.subject.id, seed.revisionId), { job: null });
  // The exact saved selection still admits after every rejected input.
  const job = await store.queueRender(seed.subject.id, seed.revisionId, seed.slots);
  assert.deepEqual(job.slots, seed.slots);

  // The other direction: a saved null Audio rejects a submitted UUID.
  const bare = await renderSeed(store, { title: "Bare audio", assignAudio: false });
  assert.deepEqual(
    await store.queueRender(bare.subject.id, bare.revisionId, { ...bare.slots, Audio: bare.audio.id }),
    conflict,
  );
  assert.equal((await store.queueRender(bare.subject.id, bare.revisionId, bare.slots)).state, "queued");
}

/** AC-8 */
async function slotChangeRace(store) {
  for (let round = 0; round < 4; round++) {
    const seed = await renderSeed(store, { title: `Race ${round}` });
    const next = { ...seed.slots, Hook: seed.other.id };
    const [written, queued] = await Promise.all([
      store.setMedia(seed.subject.id, seed.revisionId, { slot: "Hook", assetId: seed.other.id }),
      store.queueRender(seed.subject.id, seed.revisionId, next),
    ]);
    assert.equal(written.slots.Hook, seed.other.id);
    // The saved selection is the new one whichever operation ran first.
    assert.deepEqual(await saved(store, seed.subject.id, seed.revisionId), next);
    assert.ok(queued !== null, "admission must resolve to a job or a conflict");
    const lookup = await store.readRender(seed.subject.id, seed.revisionId);
    if (queued.conflict === true) {
      // Admission ran first: the previous selection was still the saved one.
      assert.deepEqual(lookup, { job: null });
    } else {
      // The slot write ran first: admission froze the new selection.
      assert.deepEqual(queued.slots, next);
      assert.deepEqual(lookup, { job: queued });
    }
  }
}

/** AC-9 */
async function shuffledKeys(store) {
  const seed = await renderSeed(store);
  const reversed = () => {
    const { Audio, Takeaway, Result, Change, Setup, Hook } = seed.slots;
    return { Audio, Takeaway, Result, Change, Setup, Hook };
  };
  assert.deepEqual(Object.keys(seed.slots), SLOTS);
  assert.deepEqual(Object.keys(reversed()), [...SLOTS].reverse());
  const [first, second] = await Promise.all([
    store.queueRender(seed.subject.id, seed.revisionId, seed.slots),
    store.queueRender(seed.subject.id, seed.revisionId, reversed()),
  ]);
  assert.ok(first.id, "the first admission must return a job");
  assert.equal(second.id, first.id);
  assert.deepEqual(second, first);
  assert.deepEqual(await store.readRender(seed.subject.id, seed.revisionId), { job: first });
  // A later call with another key order is the same job, never a second one.
  assert.equal((await store.queueRender(seed.subject.id, seed.revisionId, reversed())).id, first.id);
}

/** AC-10 */
async function repeatedAdmission(store) {
  const seed = await renderSeed(store);
  const first = await store.queueRender(seed.subject.id, seed.revisionId, seed.slots);
  assert.ok(first.id);
  const inputs = [
    seed.slots,
    { ...seed.slots },
    { ...seed.slots, Hook: seed.slots.Hook.toUpperCase() },
  ];
  for (const input of inputs) {
    const again = await store.queueRender(seed.subject.id, seed.revisionId, input);
    assert.equal(again.id, first.id);
    assert.deepEqual(again, first);
  }
  assert.deepEqual(await store.readRender(seed.subject.id, seed.revisionId), { job: first });
}

/** AC-11 */
async function distinctSelections(store) {
  const seed = await renderSeed(store);
  const base = await store.queueRender(seed.subject.id, seed.revisionId, seed.slots);
  assert.ok(base.id);
  const audio2 = await store.importMedia(seed.subject.id, wav("second.wav"));
  const ids = new Set([base.id]);
  for (const slot of VISUALS) {
    await store.setMedia(seed.subject.id, seed.revisionId, { slot, assetId: seed.other.id });
    const next = await saved(store, seed.subject.id, seed.revisionId);
    const job = await store.queueRender(seed.subject.id, seed.revisionId, next);
    assert.ok(job.id, `the ${slot} change must admit`);
    assert.notEqual(job.id, base.id);
    assert.equal(ids.has(job.id), false);
    ids.add(job.id);
    assert.deepEqual(job.slots, next);
    await store.setMedia(seed.subject.id, seed.revisionId, { slot, assetId: seed.visual.id });
    // Restoring the saved selection returns to the job already admitted for it.
    assert.equal(
      (await store.queueRender(seed.subject.id, seed.revisionId, seed.slots)).id,
      base.id,
    );
  }
  // Audio is part of the key: clearing it and swapping it both admit new jobs.
  await store.setMedia(seed.subject.id, seed.revisionId, { slot: "Audio", assetId: null });
  const cleared = await store.queueRender(seed.subject.id, seed.revisionId, {
    ...seed.slots,
    Audio: null,
  });
  assert.equal(ids.has(cleared.id), false);
  assert.deepEqual(cleared.slots, { ...seed.slots, Audio: null });
  ids.add(cleared.id);
  await store.setMedia(seed.subject.id, seed.revisionId, { slot: "Audio", assetId: audio2.id });
  const swapped = await store.queueRender(seed.subject.id, seed.revisionId, {
    ...seed.slots,
    Audio: audio2.id,
  });
  assert.equal(ids.has(swapped.id), false);
  ids.add(swapped.id);
  assert.equal(ids.size, VISUALS.length + 3);
}

/** AC-12 */
async function missingLookupRevision(store) {
  const seed = await renderSeed(store);
  const other = await renderSeed(store, { title: "Other lookup" });
  const job = await store.queueRender(seed.subject.id, seed.revisionId, seed.slots);
  assert.ok(job.id);
  assert.equal(await store.readRender(seed.subject.id, randomUUID()), null);
  assert.equal(await store.readRender(seed.subject.id, other.revisionId), null);
  assert.equal(await store.readRender(seed.subject.id, seed.postId), null);
  assert.equal(await store.readRender(randomUUID(), seed.revisionId), null);
  assert.equal(await store.readRender(seed.subject.id, "not-a-uuid"), null);
  // The owned Video revision still resolves, so the nulls are about location.
  assert.deepEqual(await store.readRender(seed.subject.id, seed.revisionId), { job });
}

/** AC-14 */
async function unmatchedLookup(store) {
  const seed = await renderSeed(store);
  const empty = await store.readRender(seed.subject.id, seed.revisionId);
  assert.deepEqual(empty, { job: null });
  assert.deepEqual(Object.keys(empty), ["job"]);
  const job = await store.queueRender(seed.subject.id, seed.revisionId, seed.slots);
  assert.deepEqual(await store.readRender(seed.subject.id, seed.revisionId), { job });
  // A selection nothing has prepared yet reports no job.
  await store.setMedia(seed.subject.id, seed.revisionId, { slot: "Hook", assetId: seed.other.id });
  assert.deepEqual(await store.readRender(seed.subject.id, seed.revisionId), { job: null });
  // So does an incomplete selection: clearing a visual leaves nothing to match.
  await store.setMedia(seed.subject.id, seed.revisionId, { slot: "Hook", assetId: null });
  assert.deepEqual(await store.readRender(seed.subject.id, seed.revisionId), { job: null });
  // Restoring the prepared selection finds its own job again.
  await store.setMedia(seed.subject.id, seed.revisionId, { slot: "Hook", assetId: seed.visual.id });
  assert.deepEqual(await store.readRender(seed.subject.id, seed.revisionId), { job });
  // Clearing Audio is an explicit null selection that matches only its own job.
  await store.setMedia(seed.subject.id, seed.revisionId, { slot: "Audio", assetId: null });
  assert.deepEqual(await store.readRender(seed.subject.id, seed.revisionId), { job: null });
  const bare = await store.queueRender(seed.subject.id, seed.revisionId, {
    ...seed.slots,
    Audio: null,
  });
  assert.deepEqual(await store.readRender(seed.subject.id, seed.revisionId), { job: bare });
}

/** A later head does not invalidate or hide the job admitted for its revision. */
async function supersededKeepsJob(store) {
  const seed = await renderSeed(store);
  const job = await store.queueRender(seed.subject.id, seed.revisionId, seed.slots);
  assert.ok(job.id);
  const newer = await saveHead(store, seed.subject, "Video", seed.brief, "Newer video");
  assert.notEqual(newer.history[0].revision.id, seed.revisionId);
  assert.deepEqual(await store.readRender(seed.subject.id, seed.revisionId), { job });
  assert.deepEqual(job.slots, seed.slots);
}

/** Mixed-case UUIDs address the same topic, revision and job. */
async function mixedCaseIds(store) {
  const seed = await renderSeed(store);
  const job = await store.queueRender(
    seed.subject.id.toUpperCase(),
    seed.revisionId.toUpperCase(),
    seed.slots,
  );
  assert.equal(job.topicId, seed.subject.id);
  assert.equal(job.revisionId, seed.revisionId);
  assert.equal(
    job.id,
    (await store.queueRender(seed.subject.id, seed.revisionId, seed.slots)).id,
  );
  assert.deepEqual(
    await store.readRender(seed.subject.id.toUpperCase(), seed.revisionId.toUpperCase()),
    { job },
  );
}

/** Returned jobs are detached from stored state. */
async function detachedJob(store) {
  const seed = await renderSeed(store);
  const job = await store.queueRender(seed.subject.id, seed.revisionId, seed.slots);
  const expected = structuredClone(job);
  job.slots.Hook = seed.other.id;
  job.state = "prepared";
  job.receipt = { version: 1, jobId: job.id };
  assert.deepEqual(await store.queueRender(seed.subject.id, seed.revisionId, seed.slots), expected);
  const lookup = await store.readRender(seed.subject.id, seed.revisionId);
  assert.deepEqual(lookup, { job: expected });
  lookup.job.slots.Audio = null;
  lookup.job.id = randomUUID();
  assert.deepEqual(await store.readRender(seed.subject.id, seed.revisionId), { job: expected });
}

export const sharedRenderCases = [
  ["AC-1", "first admission returns the exact queued job shape", firstAdmission],
  ["AC-2", "queueRender is null for an absent, foreign or Post revision", missingRevision],
  ["AC-3", "queueRender conflicts for a superseded Video head", supersededHead],
  ["AC-4", "queueRender conflicts in every editorial state but Approved", unapproved],
  ["AC-5", "queueRender conflicts for a flagged revision even after an admission", flaggedEvidence],
  ["AC-6", "queueRender conflicts when any visual slot is unassigned", unassignedVisual],
  ["AC-7", "queueRender conflicts when any submitted slot differs", differingSlots],
  ["AC-8", "a setMedia racing queueRender leaves one serialized outcome", slotChangeRace],
  ["AC-9", "simultaneous admissions with shuffled keys persist one job", shuffledKeys],
  ["AC-10", "repeating an eligible admission returns the same job", repeatedAdmission],
  ["AC-11", "changing any one saved slot admits a distinct job", distinctSelections],
  ["AC-12", "readRender is null for an absent, foreign or Post revision", missingLookupRevision],
  ["AC-14", "readRender reports no job for a selection nothing prepared", unmatchedLookup],
  ["lifecycle", "a superseded revision still reports the job admitted for it", supersededKeepsJob],
  ["ids", "mixed-case UUIDs address the same job", mixedCaseIds],
  ["detached", "returned jobs are detached from stored state", detachedJob],
];
