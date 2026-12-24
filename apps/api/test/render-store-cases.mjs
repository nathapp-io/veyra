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
const CLAIM_FIELDS = ["id", "lease", "revisionId", "slots", "topicId", "version"];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
/** The lease lifetime both stores use: 60 seconds from the claim. */
export const LEASE_MS = 60_000;

/**
 * A controllable server clock. Both suites pass `now` into the store and the
 * same clock into the scenarios, so a transition's time is exactly one the
 * case chose, never the wall clock.
 */
export function createClock(start = Date.UTC(2024, 0, 1)) {
  let current = start;
  return {
    now: () => new Date(current),
    millis: () => current,
    set: (ms) => { current = ms; },
    advance: (ms) => { current += ms; },
  };
}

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

/**
 * One seeded topic with its input admitted and nothing else queued, so the
 * next claim of a fresh store is exactly this job. The store's clock is the
 * only time source, so the attempt starts at whatever `clock` reads.
 */
async function queuedJob(store, options) {
  const seed = await renderSeed(store, options);
  const job = await store.queueRender(seed.subject.id, seed.revisionId, seed.slots);
  assert.equal(job.state, "queued", "the seeded input must admit a queued job");
  return { seed, job };
}

/** One queued job claimed under the lease the store handed out. */
async function claimedJob(store, options) {
  const { seed, job } = await queuedJob(store, options);
  const claim = await store.claimRender();
  assert.equal(claim?.id, job.id, "the sole queued job must be the one claimed");
  return { seed, job, claim };
}

/** A claimed job whose attempt has already reported 50. */
async function runningJob(store, options) {
  const seeded = await claimedJob(store, options);
  const reported = await store.reportRender(seeded.job.id, seeded.claim.lease, 50);
  assert.equal(reported.progress, 50, "the seeded attempt must reach progress 50");
  return { ...seeded, reported };
}

/** The exact version 1 claim shape one stored input must produce. */
function assertClaim(claim, seed, job) {
  assert.deepEqual(Object.keys(claim).sort(), CLAIM_FIELDS);
  assert.deepEqual(claim, {
    version: 1,
    id: job.id,
    topicId: seed.subject.id,
    revisionId: seed.revisionId,
    slots: seed.slots,
    lease: claim.lease,
  });
  assert.match(claim.lease, UUID);
}

/** The exact public job shape at one state and progress, lease excluded. */
function publicJob(seed, job, state, progress, receipt = null) {
  return {
    id: job.id,
    topicId: seed.subject.id,
    revisionId: seed.revisionId,
    slots: seed.slots,
    state,
    progress,
    receipt,
  };
}

/** AC-1 */
async function claimNothing(store) {
  assert.equal(await store.claimRender(), null);
  // An approved current Video with complete media is not claimable until one
  // of its inputs is admitted.
  const seed = await renderSeed(store, { title: "Nothing to claim" });
  assert.equal(await store.claimRender(), null);
  const job = await store.queueRender(seed.subject.id, seed.revisionId, seed.slots);
  const claim = await store.claimRender();
  assert.equal(claim.id, job.id);
  // The one attempt now runs under a live lease, so nothing is left to claim.
  assert.equal(await store.claimRender(), null);
}

/** AC-2 */
async function earliestClaim(store, clock) {
  clock.set(Date.UTC(2024, 4, 1));
  const first = await queuedJob(store, { title: "Earliest claim" });
  clock.advance(1000);
  const second = await queuedJob(store, { title: "Later claim" });
  // A later head and a later slot write do not reach the frozen snapshot.
  const edited = { ...first.seed.slots, Hook: first.seed.other.id };
  await store.setMedia(first.seed.subject.id, first.seed.revisionId, {
    slot: "Hook",
    assetId: first.seed.other.id,
  });
  await saveHead(store, first.seed.subject, "Video", first.seed.brief, "Newer video");
  // Earliest creation time wins, and the claim keeps the slots admitted then.
  const earliest = await store.claimRender();
  assertClaim(earliest, first.seed, first.job);
  assert.notDeepEqual(edited, first.seed.slots);
  const later = await store.claimRender();
  assertClaim(later, second.seed, second.job);
  assert.notEqual(later.lease, earliest.lease);
  assert.equal(await store.claimRender(), null);

  // Two jobs created at the same instant order by id.
  clock.advance(5000);
  const twinA = await queuedJob(store, { title: "Same instant A" });
  const twinB = await queuedJob(store, { title: "Same instant B" });
  const [smaller] = [twinA.job.id, twinB.job.id].sort();
  const tieBreak = await store.claimRender();
  assert.equal(tieBreak.id, smaller);
}

/** AC-3 */
async function simultaneousClaims(store, clock) {
  const { seed, job } = await queuedJob(store, { title: "One claim wins" });
  const [one, two] = await Promise.all([store.claimRender(), store.claimRender()]);
  const served = [one, two].filter((claim) => claim !== null);
  assert.equal(served.length, 1, "two simultaneous claims must serve exactly one caller");
  assert.equal([one, two].filter((claim) => claim === null).length, 1);
  assertClaim(served[0], seed, job);
  // The one served attempt is the running job at zero under that one lease.
  const lookup = (await store.readRender(seed.subject.id, seed.revisionId)).job;
  assert.deepEqual(lookup, publicJob(seed, job, "running", 0));
  // While the lease is live neither caller can claim again.
  assert.equal(await store.claimRender(), null);

  // An expired attempt is served to exactly one of two callers as well.
  clock.advance(LEASE_MS);
  const [three, four] = await Promise.all([store.claimRender(), store.claimRender()]);
  const reclaimed = [three, four].filter((claim) => claim !== null);
  assert.equal(reclaimed.length, 1, "an expired attempt must be reclaimed once");
  assert.equal(reclaimed[0].id, job.id);
  assert.notEqual(reclaimed[0].lease, served[0].lease);
}

/** AC-4 */
async function claimProjectsRunning(store) {
  const { seed, job } = await queuedJob(store, { title: "Running at zero" });
  assert.deepEqual(await store.readRender(seed.subject.id, seed.revisionId), { job });
  const claim = await store.claimRender();
  assert.equal(claim.id, job.id);
  const lookup = await store.readRender(seed.subject.id, seed.revisionId);
  assert.deepEqual(lookup, { job: publicJob(seed, job, "running", 0) });
  assert.equal("lease" in lookup.job, false);
  assert.deepEqual(lookup.job.slots, seed.slots);
}

/** AC-5 */
async function reportFifty(store) {
  const { seed, job, claim } = await claimedJob(store, { title: "Report fifty" });
  const reported = await store.reportRender(job.id, claim.lease, 50);
  assert.deepEqual(reported, publicJob(seed, job, "running", 50));
  assert.equal("lease" in reported, false);
  assert.deepEqual(await store.readRender(seed.subject.id, seed.revisionId), { job: reported });
}

/** AC-6 */
async function invalidReports(store) {
  const first = await claimedJob(store, { title: "Initial finish" });
  // 100 without the intermediate 50 conflicts and changes nothing.
  assert.deepEqual(await store.reportRender(first.job.id, first.claim.lease, 100), conflict);
  assert.deepEqual(
    await store.readRender(first.seed.subject.id, first.seed.revisionId),
    { job: publicJob(first.seed, first.job, "running", 0) },
  );
  // The rejected finish left the attempt live: 50 is still the next step.
  assert.equal((await store.reportRender(first.job.id, first.claim.lease, 50)).progress, 50);
  // Repeating a reported progress conflicts.
  assert.deepEqual(await store.reportRender(first.job.id, first.claim.lease, 50), conflict);
  assert.deepEqual(await store.reportRender(first.job.id, first.claim.lease, 50), conflict);

  // A lease issued for another job never advances this one.
  const second = await claimedJob(store, { title: "Other lease" });
  assert.notEqual(second.claim.lease, first.claim.lease);
  assert.deepEqual(await store.reportRender(first.job.id, second.claim.lease, 100), conflict);
  assert.deepEqual(await store.reportRender(second.job.id, first.claim.lease, 50), conflict);
  assert.deepEqual(await store.reportRender(first.job.id, randomUUID(), 100), conflict);
  // A queued job holds no attempt at all.
  const queued = await queuedJob(store, { title: "Not claimed yet" });
  assert.deepEqual(await store.reportRender(queued.job.id, randomUUID(), 50), conflict);
  // A job nothing ever stored is missing, not conflicting.
  assert.equal(await store.reportRender(randomUUID(), first.claim.lease, 50), null);
  assert.equal(await store.reportRender("not-a-uuid", first.claim.lease, 50), null);

  // Prepared is terminal: every later report conflicts, both progress steps.
  const finished = await store.reportRender(first.job.id, first.claim.lease, 100);
  assert.equal(finished.state, "prepared");
  assert.deepEqual(await store.reportRender(first.job.id, first.claim.lease, 100), conflict);
  assert.deepEqual(await store.reportRender(first.job.id, first.claim.lease, 50), conflict);
  // None of the conflicts advanced the untouched attempt of the second job.
  assert.deepEqual(
    await store.readRender(second.seed.subject.id, second.seed.revisionId),
    { job: publicJob(second.seed, second.job, "running", 0) },
  );
}

/** AC-7 */
async function expiredDedupeProjectsInterrupted(store, clock) {
  const fresh = await claimedJob(store, { title: "Interrupted at zero" });
  // One millisecond later, so creation order and id order cannot disagree.
  clock.advance(1);
  const progress = await runningJob(store, { title: "Interrupted at fifty" });
  clock.advance(LEASE_MS);
  // Repeating the same eligible input returns the job already admitted for it,
  // projected with the last progress its expired attempt reported.
  const atZero = await store.queueRender(
    fresh.seed.subject.id,
    fresh.seed.revisionId,
    fresh.seed.slots,
  );
  assert.deepEqual(atZero, publicJob(fresh.seed, fresh.job, "interrupted", 0));
  const atFifty = await store.queueRender(
    progress.seed.subject.id,
    progress.seed.revisionId,
    progress.seed.slots,
  );
  assert.deepEqual(atFifty, publicJob(progress.seed, progress.job, "interrupted", 50));
  // No second job was admitted for either input: both are the same rows.
  assert.equal(atZero.id, fresh.job.id);
  assert.equal(atFifty.id, progress.job.id);
  // Both expired attempts are the ones a claim can take, in creation order.
  const reclaimed = await store.claimRender();
  assert.equal(reclaimed.id, fresh.job.id);
  assert.notEqual(reclaimed.lease, fresh.claim.lease);
}

/** AC-8 */
async function claimSkipsLiveLease(store, clock) {
  const { seed, job } = await runningJob(store, { title: "Live lease" });
  clock.advance(LEASE_MS - 1);
  // One millisecond before the deadline the attempt is still live.
  assert.equal(await store.claimRender(), null);
  const lookup = (await store.readRender(seed.subject.id, seed.revisionId)).job;
  assert.deepEqual(lookup, publicJob(seed, job, "running", 50));
  // The next millisecond is the deadline, and the attempt stops being live.
  clock.advance(1);
  assert.equal((await store.readRender(seed.subject.id, seed.revisionId)).job.state, "interrupted");
}

/** AC-9 */
async function readExpiredInterrupted(store, clock) {
  const { seed, job } = await runningJob(store, { title: "Expired lookup" });
  clock.advance(LEASE_MS - 1);
  assert.deepEqual(
    await store.readRender(seed.subject.id, seed.revisionId),
    { job: publicJob(seed, job, "running", 50) },
  );
  clock.advance(1);
  const lookup = await store.readRender(seed.subject.id, seed.revisionId);
  assert.deepEqual(lookup, { job: publicJob(seed, job, "interrupted", 50) });
  assert.equal(lookup.job.receipt, null);
  assert.equal("lease" in lookup.job, false);
}

/** AC-10 */
async function finishAtExpiry(store, clock) {
  // One millisecond before the deadline the finish still completes.
  const inTime = await runningJob(store, { title: "Finish in time" });
  clock.advance(LEASE_MS - 1);
  const prepared = await store.reportRender(inTime.job.id, inTime.claim.lease, 100);
  assert.deepEqual(
    prepared,
    publicJob(inTime.seed, inTime.job, "prepared", 100, { version: 1, jobId: inTime.job.id }),
  );
  // At the deadline the same finish conflicts and leaves the attempt
  // interrupted at its last progress, with no receipt.
  const late = await runningJob(store, { title: "Finish at expiry" });
  clock.advance(LEASE_MS);
  assert.deepEqual(await store.reportRender(late.job.id, late.claim.lease, 100), conflict);
  assert.deepEqual(
    await store.readRender(late.seed.subject.id, late.seed.revisionId),
    { job: publicJob(late.seed, late.job, "interrupted", 50) },
  );
}

/** AC-11 */
async function reclaimStartsFreshAttempt(store, clock) {
  const { seed, job, claim } = await runningJob(store, { title: "Reclaimed attempt" });
  clock.advance(LEASE_MS);
  const reclaimed = await store.claimRender();
  assertClaim(reclaimed, seed, job);
  assert.notEqual(reclaimed.lease, claim.lease);
  // The new attempt starts at zero, so the job runs rather than reads as
  // interrupted, and its fresh lease is live for another full lease.
  assert.deepEqual(
    await store.readRender(seed.subject.id, seed.revisionId),
    { job: publicJob(seed, job, "running", 0) },
  );
  clock.advance(LEASE_MS - 1);
  assert.equal(await store.claimRender(), null);
  // The same attempt now takes both steps again from zero.
  assert.equal((await store.reportRender(job.id, reclaimed.lease, 50)).progress, 50);
  assert.equal((await store.reportRender(job.id, reclaimed.lease, 100)).state, "prepared");
}

/** AC-12 */
async function oldLeaseConflictsAfterReclaim(store, clock) {
  const { seed, job, claim } = await runningJob(store, { title: "Stale lease" });
  clock.advance(LEASE_MS);
  const reclaimed = await store.claimRender();
  assert.equal(reclaimed.id, job.id);
  // The previous attempt's lease cannot advance the new attempt.
  assert.deepEqual(await store.reportRender(job.id, claim.lease, 50), conflict);
  assert.deepEqual(await store.reportRender(job.id, claim.lease, 100), conflict);
  assert.deepEqual(
    await store.readRender(seed.subject.id, seed.revisionId),
    { job: publicJob(seed, job, "running", 0) },
  );
  // The fresh lease can.
  assert.equal((await store.reportRender(job.id, reclaimed.lease, 50)).progress, 50);
}

/** AC-13 */
async function simultaneousFinishes(store) {
  const { seed, job, claim } = await runningJob(store, { title: "One finish wins" });
  const [one, two] = await Promise.all([
    store.reportRender(job.id, claim.lease, 100),
    store.reportRender(job.id, claim.lease, 100),
  ]);
  const prepared = [one, two].filter((result) => result.conflict !== true);
  const conflicts = [one, two].filter((result) => result.conflict === true);
  assert.equal(prepared.length, 1, "only one concurrent finish may prepare the job");
  assert.equal(conflicts.length, 1);
  assert.deepEqual(
    prepared[0],
    publicJob(seed, job, "prepared", 100, { version: 1, jobId: job.id }),
  );
  assert.deepEqual(
    await store.readRender(seed.subject.id, seed.revisionId),
    { job: publicJob(seed, job, "prepared", 100, { version: 1, jobId: job.id }) },
  );
}

/** AC-14 */
async function preparedDedupeKeepsReceipt(store) {
  const { seed, job, claim } = await runningJob(store, { title: "Completed input" });
  const receipt = { version: 1, jobId: job.id };
  const prepared = await store.reportRender(job.id, claim.lease, 100);
  assert.deepEqual(prepared, publicJob(seed, job, "prepared", 100, receipt));
  // The same eligible input still dedupes to the completed job and its receipt.
  const repeated = await store.queueRender(seed.subject.id, seed.revisionId, seed.slots);
  assert.deepEqual(repeated, publicJob(seed, job, "prepared", 100, receipt));
  assert.equal(repeated.id, job.id);
  assert.deepEqual(await store.readRender(seed.subject.id, seed.revisionId), { job: repeated });
}

/** AC-15 */
async function claimSkipsPrepared(store, clock) {
  const { seed, job, claim } = await runningJob(store, { title: "Prepared job" });
  const receipt = { version: 1, jobId: job.id };
  assert.equal((await store.reportRender(job.id, claim.lease, 100)).state, "prepared");
  // A long time after the former deadline a prepared job is still terminal.
  clock.advance(LEASE_MS * 4);
  assert.equal(await store.claimRender(), null);
  assert.deepEqual(
    await store.readRender(seed.subject.id, seed.revisionId),
    { job: publicJob(seed, job, "prepared", 100, receipt) },
  );
  // A queued job beside it is what the next claim takes instead.
  const next = await queuedJob(store, { title: "Queued beside prepared" });
  const claimed = await store.claimRender();
  assert.equal(claimed.id, next.job.id);
  assert.notEqual(claimed.id, job.id);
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
  ["AC-1", "claimRender is null with no eligible job", claimNothing],
  ["AC-2", "claimRender claims the earliest created eligible job with its frozen slots", earliestClaim],
  ["AC-3", "two simultaneous claims of one job serve exactly one caller", simultaneousClaims],
  ["AC-4", "readRender projects a claimed job as running at zero", claimProjectsRunning],
  ["AC-5", "reporting 50 under the fresh lease returns running at 50", reportFifty],
  ["AC-6", "reportRender conflicts on every invalid transition", invalidReports],
  ["AC-7", "an eligible queue repeats the expired attempt as interrupted", expiredDedupeProjectsInterrupted],
  ["AC-8", "claimRender skips a running job one millisecond before its deadline", claimSkipsLiveLease],
  ["AC-9", "readRender shows an expired attempt as interrupted with its last progress", readExpiredInterrupted],
  ["AC-10", "a finish at the lease deadline conflicts", finishAtExpiry],
  ["AC-11", "claiming an expired attempt issues a fresh lease at progress zero", reclaimStartsFreshAttempt],
  ["AC-12", "the reclaimed attempt's previous lease can no longer report", oldLeaseConflictsAfterReclaim],
  ["AC-13", "two simultaneous finishes prepare exactly one receipt", simultaneousFinishes],
  ["AC-14", "repeating a completed input returns its prepared job and receipt", preparedDedupeKeepsReceipt],
  ["AC-15", "claimRender skips a prepared job after its former deadline", claimSkipsPrepared],
];
