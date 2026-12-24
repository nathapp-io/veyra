/**
 * Shared motion admission and view scenarios, run against whichever TOPIC_STORE
 * the memory suite or the PostgreSQL suite opened. Every fixture is built
 * through the public store API and uses synthetic UUIDs, boards and stills;
 * board documents come from the studio's own encoder, so the exact text the
 * browser produces is what the API admits.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { saveHead } from "./decision-cases.mjs";
import { EXAMPLE_LINES, boardText, saveNewVideoHead } from "./narration-store-cases.mjs";
import {
  BEATS,
  CANONICAL_UUID,
  JPEG,
  MP4,
  PNG,
  mediaOf,
} from "./preview-store-cases.mjs";
import { conflict } from "./revision-cases.mjs";
import { cleanBrief } from "./save-revision-cases.mjs";

/** The exact nine fields of one public motion job, sorted. */
const JOB_FIELDS = [
  "assetId",
  "beat",
  "direction",
  "id",
  "revisionId",
  "seed",
  "sourceAssetId",
  "state",
  "workflow",
];

/** The fields that never leave storage, whatever the job's state. */
const PRIVATE_FIELDS = [
  "bytes",
  "candidate",
  "clipBase64",
  "lease",
  "leaseExpiresAt",
  "requestId",
  "requestKey",
  "seq",
  "topicId",
];

/** The direction every synthetic request carries unless a case changes it. */
export const DIRECTION = "Move slowly toward the subject. Keep its shape fixed.";

/**
 * A Both topic with one saved storyboard Video head and one saved Post head,
 * plus a still per visual beat: a PNG or JPEG import assigned to that beat, or
 * an empty beat for null. Nothing is assigned to Audio.
 */
export async function motionSeed(
  store,
  {
    title = "Motion topic",
    style = "Color",
    visuals = [PNG, JPEG, PNG, JPEG, PNG],
    lines = EXAMPLE_LINES,
    text,
  } = {},
) {
  const { subject, brief, kept } = await cleanBrief(store, "Both", title);
  const video = await saveHead(store, subject, "Video", brief, text ?? boardText(lines, style));
  const post = await saveHead(store, subject, "Post", brief, "Post text");
  const revisionId = video.history[0].revision.id;
  const postId = post.history[0].revision.id;
  const assets = {};
  for (const mime of new Set(visuals.filter((mime) => mime !== null))) {
    assets[mime] = await store.importMedia(subject.id, mediaOf(mime));
  }
  const assigned = [];
  for (const [index, slot] of BEATS.entries()) {
    const mime = visuals[index] ?? null;
    if (mime === null) {
      assigned.push(null);
      continue;
    }
    const view = await store.setMedia(subject.id, revisionId, { slot, assetId: assets[mime].id });
    assert.equal(view.revisionId, revisionId, `assigning ${slot} must succeed`);
    assigned.push(assets[mime].id);
  }
  return {
    subject,
    brief,
    kept,
    revisionId,
    postId,
    assets,
    visuals: assigned,
    lines,
  };
}

/** One queue body for a seeded beat: a fresh request id and the saved still. */
export function motionBody(seed, beat = "Hook", overrides = {}) {
  const index = BEATS.indexOf(beat);
  assert.notEqual(index, -1, `the ${beat} beat must be one of the five`);
  return {
    requestId: randomUUID(),
    beat,
    sourceAssetId: seed.visuals[index],
    direction: DIRECTION,
    seed: 42,
    workflow: "wan22-i2v-v1",
    allowTransfer: true,
    ...overrides,
  };
}

/** AC-1 */
async function emptyViewOnANewlySavedVideo(store) {
  const seed = await motionSeed(store, { title: "Fresh motion" });
  const view = await store.readMotion(seed.subject.id, seed.revisionId);
  assert.deepEqual(view, { revisionId: seed.revisionId, jobs: [] });
  assert.deepEqual(Object.keys(view).sort(), ["jobs", "revisionId"]);
  // A second Video revision of the same topic starts empty as well.
  const next = await saveNewVideoHead(store, seed);
  assert.notEqual(next, seed.revisionId);
  assert.deepEqual(await store.readMotion(seed.subject.id, next), {
    revisionId: next,
    jobs: [],
  });
  // The Post revision of that topic has no motion view at all.
  assert.equal(await store.readMotion(seed.subject.id, seed.postId), null);
}

/** AC-2 */
async function admitsStillsInBothEligibleStyles(store) {
  for (const style of ["Color", "Simple"]) {
    for (const mime of [PNG, JPEG]) {
      const seed = await motionSeed(store, {
        title: `${style} ${mime} motion`,
        style,
        visuals: [mime, mime, mime, mime, mime],
      });
      const body = motionBody(seed, "Hook");
      const job = await store.queueMotion(seed.subject.id, seed.revisionId, body);
      assert.deepEqual(Object.keys(job).sort(), JOB_FIELDS, `a ${style} ${mime} still must queue`);
      assert.match(job.id, CANONICAL_UUID);
      assert.deepEqual(job, {
        id: job.id,
        revisionId: seed.revisionId,
        beat: "Hook",
        sourceAssetId: seed.visuals[0],
        direction: DIRECTION,
        seed: 42,
        workflow: "wan22-i2v-v1",
        state: "queued",
        assetId: null,
      });
      // The same request answered a second time is that one job.
      assert.deepEqual(await store.readMotion(seed.subject.id, seed.revisionId), {
        revisionId: seed.revisionId,
        jobs: [job],
      });
    }
  }
}

/** AC-3 */
async function missingTopicsAndForeignRevisionsAreMissing(store) {
  const seed = await motionSeed(store, { title: "Own motion" });
  const other = await motionSeed(store, { title: "Other motion" });
  const body = motionBody(seed, "Hook");
  assert.equal(await store.queueMotion(randomUUID(), seed.revisionId, body), null);
  assert.equal(await store.queueMotion(seed.subject.id, other.revisionId, body), null);
  assert.equal(await store.queueMotion(other.subject.id, seed.revisionId, body), null);
  assert.equal(await store.queueMotion(seed.subject.id, seed.postId, body), null);
  assert.equal(await store.queueMotion(seed.subject.id, randomUUID(), body), null);
  assert.equal(await store.queueMotion(seed.subject.id, "not-a-uuid", body), null);
  // Nothing was admitted anywhere by those refusals.
  assert.deepEqual(await store.readMotion(seed.subject.id, seed.revisionId), {
    revisionId: seed.revisionId,
    jobs: [],
  });
  assert.deepEqual(await store.readMotion(other.subject.id, other.revisionId), {
    revisionId: other.revisionId,
    jobs: [],
  });
  // The identical request on its own revision admits, so absence was the reason.
  const admitted = await store.queueMotion(seed.subject.id, seed.revisionId, body);
  assert.equal(admitted.state, "queued");
}

/** AC-4 */
async function archivedSupersededOrFlaggedRevisionsConflict(store) {
  const archived = await motionSeed(store, { title: "Archived motion" });
  await store.patchTopic(archived.subject.id, { archived: true });
  assert.deepEqual(
    await store.queueMotion(archived.subject.id, archived.revisionId, motionBody(archived)),
    conflict,
    "an archived topic admits nothing",
  );

  const stale = await motionSeed(store, { title: "Superseded motion" });
  const head = await saveNewVideoHead(store, stale);
  assert.notEqual(head, stale.revisionId);
  assert.deepEqual(
    await store.queueMotion(stale.subject.id, stale.revisionId, motionBody(stale)),
    conflict,
    "a superseded head admits nothing",
  );

  const flagged = await motionSeed(store, { title: "Flagged motion" });
  // Losing the verification of the claim the head's brief captured flags it.
  await store.setClaimStatus(flagged.subject.id, flagged.kept.id, "open");
  assert.equal(
    (await store.readRevisions(flagged.subject.id, "Video")).history[0].needsReview,
    true,
  );
  assert.deepEqual(
    await store.queueMotion(flagged.subject.id, flagged.revisionId, motionBody(flagged)),
    conflict,
    "a flagged brief admits nothing",
  );
  // Reverifying leaves the frozen counter behind the live one, so the flag stays.
  await store.setClaimStatus(flagged.subject.id, flagged.kept.id, "verified");
  assert.equal(
    (await store.readRevisions(flagged.subject.id, "Video")).history[0].needsReview,
    true,
  );
  assert.deepEqual(
    await store.queueMotion(flagged.subject.id, flagged.revisionId, motionBody(flagged)),
    conflict,
  );

  // None of the refused requests stored a job.
  for (const seed of [archived, stale, flagged]) {
    assert.deepEqual((await store.readMotion(seed.subject.id, seed.revisionId)).jobs, []);
  }
}

/** AC-5 */
async function undecodableBoardsAndDocumentaryConflict(store) {
  const legacy = await motionSeed(store, {
    title: "Legacy motion",
    text: "Legacy video script",
  });
  assert.deepEqual(
    await store.queueMotion(legacy.subject.id, legacy.revisionId, motionBody(legacy)),
    conflict,
    "plain legacy text is not a board",
  );

  const damaged = await motionSeed(store, {
    title: "Damaged motion",
    text: 'VeyraStoryboard/1\n{"style":"Color","scenes":[]}',
  });
  assert.deepEqual(
    await store.queueMotion(damaged.subject.id, damaged.revisionId, motionBody(damaged)),
    conflict,
    "a board with no scenes is not a board",
  );

  // Documentary never becomes motion, whether its beats hold stills or footage.
  const documentary = await motionSeed(store, {
    title: "Documentary stills",
    style: "Documentary",
  });
  assert.deepEqual(
    await store.queueMotion(documentary.subject.id, documentary.revisionId, motionBody(documentary)),
    conflict,
    "a Documentary still never becomes motion",
  );
  const footage = await motionSeed(store, {
    title: "Documentary footage",
    style: "Documentary",
    visuals: [MP4, MP4, MP4, MP4, MP4],
  });
  assert.deepEqual(
    await store.queueMotion(footage.subject.id, footage.revisionId, motionBody(footage)),
    conflict,
  );

  for (const seed of [legacy, damaged, documentary, footage]) {
    assert.deepEqual((await store.readMotion(seed.subject.id, seed.revisionId)).jobs, []);
  }
  // The identical still on a Color board admits, so the style decided it.
  const color = await motionSeed(store, { title: "Color over stills" });
  const job = await store.queueMotion(color.subject.id, color.revisionId, motionBody(color));
  assert.equal(job.state, "queued");
  assert.deepEqual(job.sourceAssetId, color.visuals[0]);
}

/** AC-6 */
async function ineligibleSourcesConflict(store) {
  // A cleared beat conflicts with the still it displayed before.
  const cleared = await motionSeed(store, { title: "Cleared beat" });
  const before = motionBody(cleared, "Hook");
  const unset = await store.setMedia(cleared.subject.id, cleared.revisionId, {
    slot: "Hook",
    assetId: null,
  });
  assert.equal(unset.slots.Hook, null);
  assert.deepEqual(
    await store.queueMotion(cleared.subject.id, cleared.revisionId, before),
    conflict,
    "an empty slot admits nothing",
  );

  const seed = await motionSeed(store, { title: "Ineligible source" });
  const other = await motionSeed(store, { title: "Foreign still" });
  assert.deepEqual(
    await store.queueMotion(
      seed.subject.id,
      seed.revisionId,
      motionBody(seed, "Hook", { sourceAssetId: other.visuals[0] }),
    ),
    conflict,
    "a still imported on another topic conflicts",
  );
  assert.deepEqual(
    await store.queueMotion(
      seed.subject.id,
      seed.revisionId,
      motionBody(seed, "Hook", { sourceAssetId: seed.visuals[1] }),
    ),
    conflict,
    "another beat's still conflicts",
  );
  const spare = await store.importMedia(seed.subject.id, mediaOf(JPEG, "spare.jpg"));
  assert.deepEqual(
    await store.queueMotion(
      seed.subject.id,
      seed.revisionId,
      motionBody(seed, "Hook", { sourceAssetId: spare.id }),
    ),
    conflict,
    "an unassigned still conflicts",
  );

  // A beat reassigned after the request was displayed conflicts with the still
  // it showed before, and the new assignment admits under its own request.
  const moved = await store.setMedia(seed.subject.id, seed.revisionId, {
    slot: "Hook",
    assetId: spare.id,
  });
  assert.equal(moved.slots.Hook, spare.id);
  assert.deepEqual(
    await store.queueMotion(seed.subject.id, seed.revisionId, motionBody(seed, "Hook")),
    conflict,
    "a changed selection conflicts",
  );

  // Footage assigned to a beat is never a still.
  const clip = await store.importMedia(seed.subject.id, mediaOf(MP4, "clip.mp4"));
  const assigned = await store.setMedia(seed.subject.id, seed.revisionId, {
    slot: "Setup",
    assetId: clip.id,
  });
  assert.equal(assigned.slots.Setup, clip.id);
  assert.deepEqual(
    await store.queueMotion(
      seed.subject.id,
      seed.revisionId,
      motionBody(seed, "Setup", { sourceAssetId: clip.id }),
    ),
    conflict,
    "assigned MP4 footage is not a still",
  );

  assert.deepEqual((await store.readMotion(seed.subject.id, seed.revisionId)).jobs, []);
  const job = await store.queueMotion(
    seed.subject.id,
    seed.revisionId,
    motionBody(seed, "Hook", { sourceAssetId: spare.id }),
  );
  assert.equal(job.state, "queued");
  assert.equal(job.sourceAssetId, spare.id);
}

/** AC-7 */
async function orderedViewScopedToOneRevisionWithoutPrivateFields(store) {
  const seed = await motionSeed(store, { title: "Ordered motion" });
  const first = await store.queueMotion(seed.subject.id, seed.revisionId, motionBody(seed, "Hook"));
  const second = await store.queueMotion(seed.subject.id, seed.revisionId, motionBody(seed, "Setup"));
  const third = await store.queueMotion(seed.subject.id, seed.revisionId, motionBody(seed, "Change"));
  const view = await store.readMotion(seed.subject.id, seed.revisionId);
  assert.deepEqual(view, { revisionId: seed.revisionId, jobs: [first, second, third] });
  assert.deepEqual(
    view.jobs.map((job) => job.beat),
    ["Hook", "Setup", "Change"],
    "jobs read oldest first",
  );
  for (const job of view.jobs) {
    assert.deepEqual(Object.keys(job).sort(), JOB_FIELDS);
    for (const hidden of PRIVATE_FIELDS) {
      assert.equal(hidden in job, false, `${hidden} must stay private`);
    }
  }

  // A newer head of the same topic keeps its own, separate history.
  const next = await saveNewVideoHead(store, seed);
  const still = await store.importMedia(seed.subject.id, mediaOf(PNG, "second-head.png"));
  const assigned = await store.setMedia(seed.subject.id, next, {
    slot: "Hook",
    assetId: still.id,
  });
  assert.equal(assigned.slots.Hook, still.id);
  const later = await store.queueMotion(
    seed.subject.id,
    next,
    motionBody(seed, "Hook", { sourceAssetId: still.id }),
  );
  assert.deepEqual(await store.readMotion(seed.subject.id, next), {
    revisionId: next,
    jobs: [later],
  });
  assert.deepEqual(
    await store.readMotion(seed.subject.id, seed.revisionId),
    { revisionId: seed.revisionId, jobs: [first, second, third] },
    "the superseded revision keeps its own jobs",
  );

  // Neither an absent topic, a foreign revision nor a Post revision has a view.
  assert.equal(await store.readMotion(randomUUID(), seed.revisionId), null);
  assert.equal(await store.readMotion(seed.subject.id, randomUUID()), null);
  assert.equal(await store.readMotion(seed.subject.id, seed.postId), null);
  assert.equal(await store.readMotion("not-a-uuid", seed.revisionId), null);
}

/** AC-8 */
async function replayAfterASlotChangeAnswersTheJob(store) {
  const seed = await motionSeed(store, { title: "Replayed motion" });
  const body = motionBody(seed, "Hook");
  const job = await store.queueMotion(seed.subject.id, seed.revisionId, body);
  assert.equal(job.state, "queued");

  // The creator reassigns the beat after the response was lost.
  const moved = await store.importMedia(seed.subject.id, mediaOf(JPEG, "moved.jpg"));
  const reassigned = await store.setMedia(seed.subject.id, seed.revisionId, {
    slot: "Hook",
    assetId: moved.id,
  });
  assert.equal(reassigned.slots.Hook, moved.id);

  // The identical replay answers the original job and stores nothing new.
  assert.deepEqual(await store.queueMotion(seed.subject.id, seed.revisionId, { ...body }), job);
  assert.deepEqual(await store.readMotion(seed.subject.id, seed.revisionId), {
    revisionId: seed.revisionId,
    jobs: [job],
  });
  // The still the replay named is no longer the saved selection, so the same
  // payload under a fresh request id conflicts.
  assert.deepEqual(
    await store.queueMotion(seed.subject.id, seed.revisionId, motionBody(seed, "Hook")),
    conflict,
  );
}

/** AC-9 */
async function changedPayloadUnderAUsedRequestIdConflicts(store) {
  const seed = await motionSeed(store, { title: "Same request id" });
  const body = motionBody(seed, "Hook");
  const job = await store.queueMotion(seed.subject.id, seed.revisionId, body);
  assert.equal(job.state, "queued");

  // Padding is not a changed payload: the normalized input is identical.
  assert.deepEqual(
    await store.queueMotion(seed.subject.id, seed.revisionId, {
      ...body,
      direction: `  ${body.direction}  `,
    }),
    job,
    "a padded direction is the identical normalized request",
  );
  // Each changed field conflicts under the used request id.
  assert.deepEqual(
    await store.queueMotion(seed.subject.id, seed.revisionId, {
      ...body,
      direction: "Move slowly away from the subject.",
    }),
    conflict,
    "a changed direction conflicts",
  );
  assert.deepEqual(
    await store.queueMotion(seed.subject.id, seed.revisionId, { ...body, seed: 43 }),
    conflict,
    "a changed seed conflicts",
  );
  assert.deepEqual(
    await store.queueMotion(seed.subject.id, seed.revisionId, {
      ...body,
      beat: "Setup",
      sourceAssetId: seed.visuals[1],
    }),
    conflict,
    "a changed beat conflicts",
  );
  assert.deepEqual(
    await store.queueMotion(seed.subject.id, seed.revisionId, {
      ...body,
      sourceAssetId: seed.visuals[1],
    }),
    conflict,
    "a changed source conflicts",
  );

  // The original body still replays the original job after every refusal.
  assert.deepEqual(await store.queueMotion(seed.subject.id, seed.revisionId, { ...body }), job);
  assert.deepEqual((await store.readMotion(seed.subject.id, seed.revisionId)).jobs, [job]);

  // The trimmed direction is what the job stores and replays under.
  const padded = motionBody(seed, "Setup", { direction: "  Push in slowly.  " });
  const trimmed = await store.queueMotion(seed.subject.id, seed.revisionId, padded);
  assert.equal(trimmed.direction, "Push in slowly.");
  assert.deepEqual(
    await store.queueMotion(seed.subject.id, seed.revisionId, padded),
    trimmed,
    "the same padded request replays its own job",
  );
}

/** AC-10 */
async function concurrentIdenticalRequestsAdmitOneJob(store) {
  const seed = await motionSeed(store, { title: "Same request twice" });
  const body = motionBody(seed, "Hook");
  const results = await Promise.all([
    store.queueMotion(seed.subject.id, seed.revisionId, { ...body }),
    store.queueMotion(seed.subject.id, seed.revisionId, { ...body }),
  ]);
  for (const job of results) {
    assert.ok(job !== null && job.conflict !== true, "both calls must answer a job");
    assert.equal(job.state, "queued");
    assert.match(job.id, CANONICAL_UUID);
  }
  assert.equal(results[0].id, results[1].id, "one persisted job for both calls");
  assert.deepEqual(results[0], results[1]);
  assert.deepEqual(await store.readMotion(seed.subject.id, seed.revisionId), {
    revisionId: seed.revisionId,
    jobs: [results[0]],
  });
  // A later replay answers that same job as well.
  assert.deepEqual(await store.queueMotion(seed.subject.id, seed.revisionId, { ...body }), results[0]);
}

/** AC-11 */
async function concurrentDistinctRequestsAdmitOneLiveJob(store) {
  const seed = await motionSeed(store, { title: "One live job" });
  const results = await Promise.all([
    store.queueMotion(seed.subject.id, seed.revisionId, motionBody(seed, "Hook")),
    store.queueMotion(seed.subject.id, seed.revisionId, motionBody(seed, "Hook")),
  ]);
  const admitted = results.filter((result) => result !== null && result.conflict !== true);
  const refused = results.filter((result) => result.conflict === true);
  assert.equal(admitted.length, 1, "exactly one deliberate request must be admitted");
  assert.deepEqual(refused, [conflict], "the other request must conflict");
  assert.equal(admitted[0].state, "queued");
  assert.deepEqual(await store.readMotion(seed.subject.id, seed.revisionId), {
    revisionId: seed.revisionId,
    jobs: [admitted[0]],
  });
  // A further deliberate request for the same beat conflicts while it is live.
  assert.deepEqual(
    await store.queueMotion(seed.subject.id, seed.revisionId, motionBody(seed, "Hook")),
    conflict,
  );
}

/** AC-12 */
async function anotherBeatAdmitsWhileTheFirstIsQueued(store) {
  const seed = await motionSeed(store, { title: "Two beats" });
  const hook = await store.queueMotion(seed.subject.id, seed.revisionId, motionBody(seed, "Hook"));
  const setup = await store.queueMotion(seed.subject.id, seed.revisionId, motionBody(seed, "Setup"));
  assert.equal(hook.state, "queued");
  assert.equal(setup.state, "queued");
  assert.notEqual(hook.id, setup.id);
  assert.deepEqual([hook.beat, setup.beat], ["Hook", "Setup"]);
  assert.deepEqual((await store.readMotion(seed.subject.id, seed.revisionId)).jobs, [hook, setup]);
  // Every remaining beat of the board admits on its own as well.
  for (const beat of ["Change", "Result", "Takeaway"]) {
    const job = await store.queueMotion(seed.subject.id, seed.revisionId, motionBody(seed, beat));
    assert.equal(job.state, "queued", `the ${beat} beat must admit`);
  }
  assert.equal((await store.readMotion(seed.subject.id, seed.revisionId)).jobs.length, 5);
}

/** AC-13 */
async function queueingLeavesTheMediaViewUnchanged(store) {
  const seed = await motionSeed(store, { title: "Untouched media" });
  const before = await store.readMedia(seed.subject.id, seed.revisionId);
  const library = await store.listMedia(seed.subject.id);
  assert.deepEqual(before.slots, {
    Hook: seed.visuals[0],
    Setup: seed.visuals[1],
    Change: seed.visuals[2],
    Result: seed.visuals[3],
    Takeaway: seed.visuals[4],
    Audio: null,
  });
  const job = await store.queueMotion(seed.subject.id, seed.revisionId, motionBody(seed, "Hook"));
  assert.equal(job.state, "queued");
  // The saved assignments and the library are exactly as they were.
  assert.deepEqual(await store.readMedia(seed.subject.id, seed.revisionId), before);
  assert.deepEqual(await store.listMedia(seed.subject.id), library);
  // Queueing derived no asset and replaced no selection.
  const after = await store.readMedia(seed.subject.id, seed.revisionId);
  assert.equal(after.assets.length, before.assets.length);
  assert.equal(after.assets.some((asset) => "generated" in asset), false);
  assert.equal(after.slots.Hook, seed.visuals[0]);
}

/**
 * The request shape: the five beat names, a trimmed 1-500 code point direction
 * without NUL or unpaired surrogates, an integer seed from 0 through
 * 2147483647, the pinned workflow and the literal consent. A request the
 * storage representation cannot hold is refused, never admitted.
 */
async function unstorableRequestsConflict(store) {
  const seed = await motionSeed(store, { title: "Request shape" });
  const accepted = await store.queueMotion(
    seed.subject.id,
    seed.revisionId,
    motionBody(seed, "Hook", { direction: "😀".repeat(500), seed: 2147483647 }),
  );
  assert.equal(accepted.state, "queued", "500 code points and the largest seed must admit");
  assert.equal(accepted.direction, "😀".repeat(500));
  assert.equal(accepted.seed, 2147483647);

  const refusals = [
    ["a 501 code point direction", { direction: "😀".repeat(501) }],
    ["a blank direction", { direction: "   " }],
    ["a NUL in the direction", { direction: "Push\0in" }],
    ["an unpaired surrogate in the direction", { direction: "Push in \ud800" }],
    ["a negative seed", { seed: -1 }],
    ["a seed past the 32-bit limit", { seed: 2147483648 }],
    ["a fractional seed", { seed: 1.5 }],
    ["a seed that is not a number", { seed: "42" }],
    ["the Audio slot as a beat", { beat: "Audio" }],
    ["a beat in another case", { beat: "hook" }],
    ["another workflow version", { workflow: "wan22-i2v-v2" }],
    ["refused consent", { allowTransfer: false }],
    ["a request id that is not a UUID", { requestId: "not-a-uuid" }],
    ["a source id that is not a UUID", { sourceAssetId: "not-a-uuid" }],
  ];
  for (const [name, patch] of refusals) {
    assert.deepEqual(
      await store.queueMotion(seed.subject.id, seed.revisionId, motionBody(seed, "Setup", patch)),
      conflict,
      `${name} must conflict`,
    );
  }
  // The request shape is checked before the revision is looked up, so a body
  // no job may store conflicts for a revision that is not even there.
  assert.deepEqual(
    await store.queueMotion(randomUUID(), randomUUID(), motionBody(seed, "Setup", { seed: 1.5 })),
    conflict,
    "a malformed request refuses before any lookup",
  );
  // Only the one admissible request is stored.
  assert.deepEqual((await store.readMotion(seed.subject.id, seed.revisionId)).jobs, [accepted]);
}

export const sharedMotionCases = [
  ["AC-1", "readMotion returns an empty view for a newly saved Video", emptyViewOnANewlySavedVideo],
  ["AC-2", "queueMotion returns queued metadata for PNG and JPEG stills in Color and Simple", admitsStillsInBothEligibleStyles],
  ["AC-3", "queueMotion returns null for a missing topic, a foreign revision or a Post revision", missingTopicsAndForeignRevisionsAreMissing],
  ["AC-4", "queueMotion conflicts for an archived topic, a superseded head or a flagged brief", archivedSupersededOrFlaggedRevisionsConflict],
  ["AC-5", "queueMotion conflicts for an undecodable board and for Documentary", undecodableBoardsAndDocumentaryConflict],
  ["AC-6", "queueMotion conflicts for an empty slot, a foreign still, a changed selection or assigned footage", ineligibleSourcesConflict],
  ["AC-7", "readMotion returns jobs oldest first, scoped to one revision and without private fields", orderedViewScopedToOneRevisionWithoutPrivateFields],
  ["AC-8", "a replay after an assignment change answers the original job", replayAfterASlotChangeAnswersTheJob],
  ["AC-9", "a changed direction, seed, beat or source under a used request id conflicts", changedPayloadUnderAUsedRequestIdConflicts],
  ["AC-10", "concurrent identical requests with one request id return one job", concurrentIdenticalRequestsAdmitOneJob],
  ["AC-11", "concurrent distinct requests for one beat admit one live job", concurrentDistinctRequestsAdmitOneLiveJob],
  ["AC-12", "another beat admits while the first is queued", anotherBeatAdmitsWhileTheFirstIsQueued],
  ["AC-13", "queueMotion leaves the saved MediaView and the library unchanged", queueingLeavesTheMediaViewUnchanged],
  ["request", "a request the storage cannot hold conflicts", unstorableRequestsConflict],
];
