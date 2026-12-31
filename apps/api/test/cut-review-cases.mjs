/**
 * Shared cut review and decision scenarios, run against whichever TOPIC_STORE
 * the memory suite or the PostgreSQL suite opened. Every fixture is built
 * through the public store API, using the studio-encoded storyboard text and
 * structural MP4/WebVTT artifact pairs. The synthetic captions carry five cues
 * at 0, 3, 6, 9 and 12 seconds; the last ends at 15.267 seconds, matching the
 * 458-frame 30 fps render the studio plays.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { boardText, readyTake, saveNewVideoHead } from "./narration-store-cases.mjs";
import {
  BEATS,
  JPEG,
  WAV,
  mediaOf,
  previewSeed,
  queueBody,
  selectedTakes,
} from "./preview-store-cases.mjs";
import { syntheticMp4 } from "./preview-lease-cases.mjs";
import { conflict } from "./revision-cases.mjs";

/** The last cue of the synthetic cut: 15.267 seconds. */
export const CUT_END_MS = 15_267;

/** The exact store result of an otherwise eligible write outside the timeline. */
export const invalidPosition = { invalidPosition: true };

/** The exact body approval posts. */
export const approvedDecision = { status: "Approved" };

/** The exact feedback body a creator sends from the player. */
export function feedback(positionMs, note = "Hold the result longer") {
  return { status: "Changes requested", positionMs, note };
}

/** The seven fields every CutReview projects, sorted. */
const REVIEW_FIELDS = [
  "blockedBy",
  "canDecide",
  "canExport",
  "decision",
  "jobId",
  "revisionId",
  "topicId",
];

/** One WebVTT timestamp with millisecond precision. */
function vttTimestamp(ms) {
  const hours = Math.floor(ms / 3_600_000);
  const minutes = Math.floor((ms % 3_600_000) / 60_000);
  const seconds = Math.floor((ms % 60_000) / 1000);
  const millis = ms % 1000;
  return [hours, minutes, seconds]
    .map((part) => String(part).padStart(2, "0"))
    .join(":")
    .concat(`.${String(millis).padStart(3, "0")}`);
}

/**
 * The five-cue WebVTT document of one synthetic cut. `swapped` reverses the
 * last two cue blocks, and the trailing NOTE block carries timestamps that are
 * not cue timings and must be ignored.
 */
export function cutVtt({ swapped = false, note = true } = {}) {
  const cues = [
    [0, 3000],
    [3000, 6000],
    [6000, 9000],
    [9000, 12_000],
    [12_000, CUT_END_MS],
  ];
  if (swapped) {
    [cues[3], cues[4]] = [cues[4], cues[3]];
  }
  const blocks = cues.map(
    ([start, end], index) =>
      `${vttTimestamp(start)} --> ${vttTimestamp(end)}\n${BEATS[index]} caption`,
  );
  if (note) {
    blocks.push("NOTE\n00:00:20.000 --> 00:00:25.000\nignored timestamp");
  }
  return `WEBVTT\n\n${blocks.join("\n\n")}\n`;
}

/** One synthetic artifact pair accepted by finishPreview, with its exact bytes. */
export function cutPair({ swapped = false, note = true } = {}) {
  const video = syntheticMp4();
  const captions = Buffer.from(cutVtt({ swapped, note }), "utf8");
  return {
    mp4: video.toString("base64"),
    vtt: captions.toString("base64"),
    mp4Bytes: video,
    vttBytes: captions,
  };
}

/** Moves one fresh Video head through the editorial states a script may hold. */
export async function setScript(store, seed, status) {
  if (status === "Draft") return;
  if (status === "Changes requested") {
    await setScript(store, seed, "In review");
    const view = await store.recordDecision(seed.subject.id, "Video", {
      revisionId: seed.revisionId,
      status: "Changes requested",
      note: "Revise the script",
    });
    assert.ok(view?.history, "In review must move to Changes requested");
    return;
  }
  if (status === "In review" || status === "Approved") {
    const view = await store.recordDecision(seed.subject.id, "Video", {
      revisionId: seed.revisionId,
      status: "In review",
    });
    assert.ok(view?.history, "Draft must move to In review");
    if (status === "In review") return;
    const approved = await store.recordDecision(seed.subject.id, "Video", {
      revisionId: seed.revisionId,
      status: "Approved",
    });
    assert.ok(approved?.history, "In review must be Approved");
    return;
  }
  throw new Error(`Unknown script status ${status}`);
}

/** Queues one preview body for a seeded revision and asserts it was admitted. */
export async function queueCut(store, seed, soundtrack) {
  const job = await store.queuePreview(
    seed.subject.id,
    seed.revisionId,
    queueBody(seed, soundtrack),
  );
  assert.equal(job?.state, "queued", "the cut preview must queue");
  return job;
}

/** Claims one queued cut and finishes it with a structurally complete pair. */
async function publishReady(store, job, pair = cutPair()) {
  const claim = await store.claimPreview();
  assert.equal(claim?.id, job.id, "the queued cut must be claimed once");
  const finished = await store.finishPreview(job.id, {
    lease: claim.lease,
    mp4: pair.mp4,
    vtt: pair.vtt,
  });
  assert.equal(finished?.state, "ready", "the cut must finish ready");
  return finished;
}

/** Queues and finishes one cut ready. */
export async function finishReady(store, seed, soundtrack, pair = cutPair()) {
  return publishReady(store, await queueCut(store, seed, soundtrack), pair);
}

/** Seeds a ready cut with chosen artifacts through the fixture seam. */
async function seedReady(store, seed, artifacts) {
  const queued = await queueCut(store, seed, { kind: "silent" });
  const ready = await store.seedFinishedPreview(queued.id, null, artifacts);
  assert.equal(ready?.state, "ready", "the seeded cut must be ready");
  return ready;
}

/** A script-approved topic with one undecided eligible ready cut. */
export async function eligibleCut(store, title, options = {}) {
  const seed = await previewSeed(store, { title, ...(options.seed ?? {}) });
  await setScript(store, seed, options.script ?? "Approved");
  const job = await finishReady(
    store,
    seed,
    options.soundtrack ?? { kind: "silent" },
    options.pair ?? cutPair(),
  );
  return { seed, job };
}

/** The exact undecided eligible projection for a cut. */
function undecided(seed, job) {
  return {
    topicId: seed.subject.id,
    revisionId: seed.revisionId,
    jobId: job.id,
    decision: null,
    canDecide: true,
    canExport: false,
    blockedBy: null,
  };
}

/** Asserts one blocked projection carries the blocker and both flags off. */
function assertBlocked(review, blockedBy) {
  assert.deepEqual(Object.keys(review).sort(), REVIEW_FIELDS);
  assert.equal(review.blockedBy, blockedBy);
  assert.equal(review.canDecide, false, `${blockedBy} must disable decide`);
  assert.equal(review.canExport, false, `${blockedBy} must disable export`);
}

/** Asserts decideCut refuses with a domain conflict and stores nothing. */
async function assertDecisionConflicts(store, seed, job, decision = approvedDecision) {
  assert.deepEqual(
    await store.decideCut(seed.subject.id, seed.revisionId, job.id, decision),
    conflict,
  );
  const review = await store.readCutReview(seed.subject.id, seed.revisionId, job.id);
  assert.equal(review?.decision, null, "a conflicted decision must not be stored");
}

/** Reassigns the Result visual slot to a JPEG upload. */
async function changeResultVisual(store, seed) {
  const jpeg = await store.importMedia(seed.subject.id, mediaOf(JPEG, "replacement.jpg"));
  const view = await store.setMedia(seed.subject.id, seed.revisionId, {
    slot: "Result",
    assetId: jpeg.id,
  });
  assert.equal(view?.slots?.Result, jpeg.id, "the Result visual must be reassigned");
}

/** Reopens the verified claim of the seeded brief, flagging the snapshot. */
async function flagEvidence(store, seed) {
  const updated = await store.setClaimStatus(seed.subject.id, seed.kept.id, "open");
  assert.equal(updated?.status, "open", "the verified claim must reopen");
}

/** AC-1 */
async function cutReviewEligibleProjection(store) {
  const { seed, job } = await eligibleCut(store, "Eligible cut");
  const review = await store.readCutReview(seed.subject.id, seed.revisionId, job.id);
  assert.deepEqual(review, undecided(seed, job));
  assert.deepEqual(Object.keys(review).sort(), REVIEW_FIELDS);
  // A lowercase canonical job id is the only identity; case matches Postgres.
  const upper = await store.readCutReview(
    seed.subject.id.toUpperCase(),
    seed.revisionId.toUpperCase(),
    job.id.toUpperCase(),
  );
  assert.deepEqual(upper, undecided(seed, job));
}

/** AC-2 */
async function cutReviewScriptBlockers(store) {
  for (const script of ["Draft", "In review", "Changes requested"]) {
    const seed = await previewSeed(store, { title: `Script ${script}` });
    await setScript(store, seed, script);
    const job = await finishReady(store, seed, { kind: "silent" });
    const review = await store.readCutReview(seed.subject.id, seed.revisionId, job.id);
    assertBlocked(review, "script");
    assert.equal(review.decision, null);
    assert.equal(review.jobId, job.id);
    assert.equal(review.revisionId, seed.revisionId);
    assert.equal(review.topicId, seed.subject.id);
  }
}

/** AC-3 — archived */
async function archivedRejectsDecision(store) {
  const { seed, job } = await eligibleCut(store, "Archived cut");
  await store.patchTopic(seed.subject.id, { archived: true });
  await assertDecisionConflicts(store, seed, job);
  assertBlocked(
    await store.readCutReview(seed.subject.id, seed.revisionId, job.id),
    "archived",
  );
}

/** AC-3 — superseded by a newer ready cut and by a newer Video head. */
async function supersededRejectsDecision(store) {
  const newerReady = await eligibleCut(store, "Superseded by ready");
  const next = await finishReady(store, newerReady.seed, { kind: "silent" });
  assert.notEqual(next.id, newerReady.job.id);
  await assertDecisionConflicts(store, newerReady.seed, newerReady.job);
  assertBlocked(
    await store.readCutReview(
      newerReady.seed.subject.id,
      newerReady.seed.revisionId,
      newerReady.job.id,
    ),
    "superseded",
  );

  const newerHead = await eligibleCut(store, "Superseded by head");
  const head = await saveNewVideoHead(store, newerHead.seed);
  assert.notEqual(head, newerHead.seed.revisionId);
  await assertDecisionConflicts(store, newerHead.seed, newerHead.job);
  assertBlocked(
    await store.readCutReview(
      newerHead.seed.subject.id,
      newerHead.seed.revisionId,
      newerHead.job.id,
    ),
    "superseded",
  );
}

/** AC-3 — evidence */
async function evidenceRejectsDecision(store) {
  const { seed, job } = await eligibleCut(store, "Flagged cut");
  await flagEvidence(store, seed);
  await assertDecisionConflicts(store, seed, job);
  assertBlocked(
    await store.readCutReview(seed.subject.id, seed.revisionId, job.id),
    "evidence",
  );
}

/** AC-3 — script */
async function scriptRejectsDecision(store) {
  const seed = await previewSeed(store, { title: "Draft cut" });
  await setScript(store, seed, "Draft");
  const job = await finishReady(store, seed, { kind: "silent" });
  await assertDecisionConflicts(store, seed, job);
  assertBlocked(
    await store.readCutReview(seed.subject.id, seed.revisionId, job.id),
    "script",
  );
}

/** AC-3 — inputs: visual, assigned WAV and selected narration take changes. */
async function changedInputsRejectDecision(store) {
  const visual = await eligibleCut(store, "Changed visual input");
  await changeResultVisual(store, visual.seed);
  await assertDecisionConflicts(store, visual.seed, visual.job);
  assertBlocked(
    await store.readCutReview(visual.seed.subject.id, visual.seed.revisionId, visual.job.id),
    "inputs",
  );

  const wavSeed = await previewSeed(store, { title: "Changed WAV input" });
  await setScript(store, wavSeed, "Approved");
  const wavJob = await finishReady(store, wavSeed, {
    kind: "wav",
    assetId: wavSeed.audioId,
  });
  const otherWav = await store.importMedia(
    wavSeed.subject.id,
    mediaOf(WAV, "replacement.wav"),
  );
  const reassigned = await store.setMedia(wavSeed.subject.id, wavSeed.revisionId, {
    slot: "Audio",
    assetId: otherWav.id,
  });
  assert.equal(reassigned?.slots?.Audio, otherWav.id);
  await assertDecisionConflicts(store, wavSeed, wavJob);
  assertBlocked(
    await store.readCutReview(wavSeed.subject.id, wavSeed.revisionId, wavJob.id),
    "inputs",
  );

  const narrationSeed = await previewSeed(store, { title: "Changed narration input" });
  await setScript(store, narrationSeed, "Approved");
  const takes = await selectedTakes(store, narrationSeed);
  const narrationJob = await finishReady(store, narrationSeed, {
    kind: "narration",
    takeIds: takes,
  });
  const otherTake = await readyTake(store, narrationSeed, "Result", { seed: 43 });
  const reselected = await store.selectTake(
    narrationSeed.subject.id,
    narrationSeed.revisionId,
    { beat: "Result", takeId: otherTake.id, expected: takes[3] },
  );
  assert.equal(reselected?.selected?.Result, otherTake.id);
  await assertDecisionConflicts(store, narrationSeed, narrationJob);
  assertBlocked(
    await store.readCutReview(
      narrationSeed.subject.id,
      narrationSeed.revisionId,
      narrationJob.id,
    ),
    "inputs",
  );
}

/** AC-3 — artifacts: missing video, absent captions and invalid WebVTT. */
async function brokenArtifactsRejectDecision(store) {
  const seed = await previewSeed(store, { title: "Broken artifacts" });
  await setScript(store, seed, "Approved");
  const pair = cutPair();
  const fixtures = [
    ["missing both", undefined],
    ["missing video", { captions: pair.vttBytes }],
    ["absent captions", { video: pair.mp4Bytes }],
    [
      "invalid WebVTT",
      {
        video: pair.mp4Bytes,
        captions: Buffer.from(
          "WEBVTT\n\n00:00:00.000 --> 00:00:03.000\nHook caption\n\nnot a timing line\n",
          "utf8",
        ),
      },
    ],
  ];
  for (const [label, artifacts] of fixtures) {
    const ready = await seedReady(store, seed, artifacts);
    await assertDecisionConflicts(store, seed, ready);
    const review = await store.readCutReview(seed.subject.id, seed.revisionId, ready.id);
    assertBlocked(review, "artifacts");
    assert.equal(review.decision, null, `${label} must remain undecided`);
  }
}

/** AC-3 — irrelevant audio/narration changes keep a cut eligible. */
async function irrelevantInputChangesStayEligible(store) {
  const silent = await eligibleCut(store, "Silent ignores audio");
  const newWav = await store.importMedia(silent.seed.subject.id, mediaOf(WAV, "other.wav"));
  const audioView = await store.setMedia(silent.seed.subject.id, silent.seed.revisionId, {
    slot: "Audio",
    assetId: newWav.id,
  });
  assert.equal(audioView?.slots?.Audio, newWav.id);
  await selectedTakes(store, silent.seed);
  assert.deepEqual(
    await store.readCutReview(silent.seed.subject.id, silent.seed.revisionId, silent.job.id),
    undecided(silent.seed, silent.job),
  );
  const silentApproved = await store.decideCut(
    silent.seed.subject.id,
    silent.seed.revisionId,
    silent.job.id,
    approvedDecision,
  );
  assert.equal(silentApproved?.canExport, true);

  const wavSeed = await previewSeed(store, { title: "WAV ignores narration" });
  await setScript(store, wavSeed, "Approved");
  const wavJob = await finishReady(store, wavSeed, {
    kind: "wav",
    assetId: wavSeed.audioId,
  });
  await selectedTakes(store, wavSeed);
  assert.deepEqual(
    await store.readCutReview(wavSeed.subject.id, wavSeed.revisionId, wavJob.id),
    undecided(wavSeed, wavJob),
  );

  const narrationSeed = await previewSeed(store, { title: "Narration ignores audio" });
  await setScript(store, narrationSeed, "Approved");
  const takes = await selectedTakes(store, narrationSeed);
  const narrationJob = await finishReady(store, narrationSeed, {
    kind: "narration",
    takeIds: takes,
  });
  const otherWav = await store.importMedia(
    narrationSeed.subject.id,
    mediaOf(WAV, "ignored.wav"),
  );
  const narrationView = await store.setMedia(
    narrationSeed.subject.id,
    narrationSeed.revisionId,
    { slot: "Audio", assetId: otherWav.id },
  );
  assert.equal(narrationView?.slots?.Audio, otherWav.id);
  assert.deepEqual(
    await store.readCutReview(
      narrationSeed.subject.id,
      narrationSeed.revisionId,
      narrationJob.id,
    ),
    undecided(narrationSeed, narrationJob),
  );
  const narrationApproved = await store.decideCut(
    narrationSeed.subject.id,
    narrationSeed.revisionId,
    narrationJob.id,
    approvedDecision,
  );
  assert.equal(narrationApproved?.canExport, true);
}

/** AC-4 */
async function nonreadyCutRejectsDecision(store) {
  const seed = await previewSeed(store, { title: "Nonready cut" });
  await setScript(store, seed, "Approved");
  const queued = await queueCut(store, seed, { kind: "silent" });
  assert.deepEqual(
    await store.decideCut(seed.subject.id, seed.revisionId, queued.id, approvedDecision),
    conflict,
  );
  assert.deepEqual(
    await store.readCutReview(seed.subject.id, seed.revisionId, queued.id),
    conflict,
  );
  const claim = await store.claimPreview();
  assert.equal(claim?.id, queued.id);
  assert.deepEqual(
    await store.decideCut(seed.subject.id, seed.revisionId, queued.id, approvedDecision),
    conflict,
  );
  assert.deepEqual(
    await store.readCutReview(seed.subject.id, seed.revisionId, queued.id),
    conflict,
  );
  const failed = await store.finishPreview(queued.id, {
    lease: claim.lease,
    error: "worker",
  });
  assert.equal(failed?.state, "failed");
  assert.deepEqual(
    await store.decideCut(seed.subject.id, seed.revisionId, queued.id, approvedDecision),
    conflict,
  );
  assert.deepEqual(
    await store.readCutReview(seed.subject.id, seed.revisionId, queued.id),
    conflict,
  );
}

/** AC-5 */
async function jobOutsideRevisionResolvesNull(store) {
  const seed = await previewSeed(store, {
    title: "Two Video revisions",
    style: "Simple",
    visuals: [null, null, null, null, null],
    assignAudio: false,
  });
  await setScript(store, seed, "Approved");
  const firstJob = await finishReady(store, seed, { kind: "silent" });
  const newerRevisionId = await saveNewVideoHead(store, seed, {
    text: boardText(seed.lines, "Simple"),
  });
  assert.notEqual(newerRevisionId, seed.revisionId);
  const newerSeed = { ...seed, revisionId: newerRevisionId };
  const secondJob = await finishReady(store, newerSeed, { kind: "silent" });

  const other = await eligibleCut(store, "Other topic cut");
  const nullCases = [
    [seed.subject.id, seed.revisionId, secondJob.id],
    [seed.subject.id, newerRevisionId, firstJob.id],
    [seed.subject.id, seed.postId, firstJob.id],
    [seed.subject.id, randomUUID(), firstJob.id],
    [seed.subject.id, seed.revisionId, randomUUID()],
    [randomUUID(), seed.revisionId, firstJob.id],
    [other.seed.subject.id, other.seed.revisionId, firstJob.id],
    [seed.subject.id, seed.revisionId, "not-a-uuid"],
  ];
  for (const [topicId, revisionId, jobId] of nullCases) {
    assert.equal(await store.readCutReview(topicId, revisionId, jobId), null);
    assert.equal(
      await store.decideCut(topicId, revisionId, jobId, approvedDecision),
      null,
    );
  }
  // Matching identities still resolve after every refusal: the older
  // revision reads as superseded and the newer one as a script blocker.
  assertBlocked(
    await store.readCutReview(seed.subject.id, seed.revisionId, firstJob.id),
    "superseded",
  );
  assertBlocked(
    await store.readCutReview(seed.subject.id, newerRevisionId, secondJob.id),
    "script",
  );
}

/** AC-6 */
async function zeroTimestampPersists(store) {
  const { seed, job } = await eligibleCut(store, "Feedback at zero");
  const decision = feedback(0);
  const written = await store.decideCut(
    seed.subject.id,
    seed.revisionId,
    job.id,
    decision,
  );
  assert.deepEqual(written, {
    topicId: seed.subject.id,
    revisionId: seed.revisionId,
    jobId: job.id,
    decision,
    canDecide: false,
    canExport: false,
    blockedBy: null,
  });
  assert.equal(written.decision.positionMs, 0);
  assert.deepEqual(
    await store.readCutReview(seed.subject.id, seed.revisionId, job.id),
    written,
  );
}

/** AC-7 */
async function swappedCueBlocksReachLastCueEnd(store) {
  const pair = cutPair({ swapped: true, note: true });
  const { seed, job } = await eligibleCut(store, "Swapped cue blocks", { pair });
  const decision = feedback(CUT_END_MS);
  const written = await store.decideCut(
    seed.subject.id,
    seed.revisionId,
    job.id,
    decision,
  );
  assert.deepEqual(written, {
    topicId: seed.subject.id,
    revisionId: seed.revisionId,
    jobId: job.id,
    decision,
    canDecide: false,
    canExport: false,
    blockedBy: null,
  });
  assert.deepEqual(
    await store.readCutReview(seed.subject.id, seed.revisionId, job.id),
    written,
  );
}

/** AC-8 */
async function beyondCueEndIsInvalidPosition(store) {
  const { seed, job } = await eligibleCut(store, "Beyond cue end");
  assert.deepEqual(
    await store.decideCut(
      seed.subject.id,
      seed.revisionId,
      job.id,
      feedback(CUT_END_MS + 1),
    ),
    invalidPosition,
  );
  const undecidedAfter = await store.readCutReview(
    seed.subject.id,
    seed.revisionId,
    job.id,
  );
  assert.deepEqual(undecidedAfter, undecided(seed, job));
  // The exact inclusive boundary succeeds.
  const atEnd = await store.decideCut(
    seed.subject.id,
    seed.revisionId,
    job.id,
    feedback(CUT_END_MS),
  );
  assert.equal(atEnd?.decision?.positionMs, CUT_END_MS);
}

/** AC-9 */
async function combinedBlockersReportHighestPriority(store) {
  // archived beats superseded
  const archived = await eligibleCut(store, "Archived and superseded");
  await finishReady(store, archived.seed, { kind: "silent" });
  await store.patchTopic(archived.seed.subject.id, { archived: true });
  assertBlocked(
    await store.readCutReview(
      archived.seed.subject.id,
      archived.seed.revisionId,
      archived.job.id,
    ),
    "archived",
  );

  // superseded beats evidence
  const superseded = await eligibleCut(store, "Superseded and evidence");
  await finishReady(store, superseded.seed, { kind: "silent" });
  await flagEvidence(store, superseded.seed);
  assertBlocked(
    await store.readCutReview(
      superseded.seed.subject.id,
      superseded.seed.revisionId,
      superseded.job.id,
    ),
    "superseded",
  );

  // evidence beats script
  const evidence = await previewSeed(store, { title: "Evidence and script" });
  await setScript(store, evidence, "Draft");
  const evidenceJob = await finishReady(store, evidence, { kind: "silent" });
  await flagEvidence(store, evidence);
  assertBlocked(
    await store.readCutReview(evidence.subject.id, evidence.revisionId, evidenceJob.id),
    "evidence",
  );

  // script beats inputs
  const script = await previewSeed(store, { title: "Script and inputs" });
  await setScript(store, script, "Draft");
  const scriptJob = await finishReady(store, script, { kind: "silent" });
  await changeResultVisual(store, script);
  assertBlocked(
    await store.readCutReview(script.subject.id, script.revisionId, scriptJob.id),
    "script",
  );

  // inputs beats artifacts
  const inputs = await previewSeed(store, { title: "Inputs and artifacts" });
  await setScript(store, inputs, "Approved");
  const inputsJob = await seedReady(store, inputs, undefined);
  await changeResultVisual(store, inputs);
  assertBlocked(
    await store.readCutReview(inputs.subject.id, inputs.revisionId, inputsJob.id),
    "inputs",
  );

  // all six at once reports archived
  const all = await previewSeed(store, { title: "All six blockers" });
  await setScript(store, all, "Draft");
  const allJob = await seedReady(store, all, undefined);
  await saveNewVideoHead(store, all);
  await flagEvidence(store, all);
  await changeResultVisual(store, all);
  await store.patchTopic(all.subject.id, { archived: true });
  assertBlocked(
    await store.readCutReview(all.subject.id, all.revisionId, allJob.id),
    "archived",
  );
}

/** AC-10 */
async function approvalPersists(store) {
  const { seed, job } = await eligibleCut(store, "Approved cut");
  const written = await store.decideCut(
    seed.subject.id,
    seed.revisionId,
    job.id,
    approvedDecision,
  );
  const expected = {
    topicId: seed.subject.id,
    revisionId: seed.revisionId,
    jobId: job.id,
    decision: approvedDecision,
    canDecide: false,
    canExport: true,
    blockedBy: null,
  };
  assert.deepEqual(written, expected);
  assert.deepEqual(
    await store.readCutReview(seed.subject.id, seed.revisionId, job.id),
    expected,
  );
}

/** AC-11 */
async function concurrentDecisionsStoreOneWinner(store) {
  const { seed, job } = await eligibleCut(store, "Concurrent decisions");
  const results = await Promise.all([
    store.decideCut(seed.subject.id, seed.revisionId, job.id, approvedDecision),
    store.decideCut(seed.subject.id, seed.revisionId, job.id, feedback(12_340)),
  ]);
  const winners = results.filter(
    (result) => result !== null && result.conflict !== true && result.invalidPosition !== true,
  );
  const conflicts = results.filter((result) => result?.conflict === true);
  assert.equal(winners.length, 1, "exactly one concurrent decision must succeed");
  assert.equal(conflicts.length, 1, "the other concurrent decision must conflict");
  assert.deepEqual(
    await store.readCutReview(seed.subject.id, seed.revisionId, job.id),
    winners[0],
  );
}

/** AC-12 */
async function secondDecisionConflicts(store) {
  const { seed, job } = await eligibleCut(store, "Decided once");
  const first = await store.decideCut(
    seed.subject.id,
    seed.revisionId,
    job.id,
    approvedDecision,
  );
  assert.equal(first?.canExport, true);
  assert.deepEqual(
    await store.decideCut(seed.subject.id, seed.revisionId, job.id, approvedDecision),
    conflict,
  );
  assert.deepEqual(
    await store.readCutReview(seed.subject.id, seed.revisionId, job.id),
    first,
  );
}

/** AC-13 */
async function newReadyCutStartsUndecided(store) {
  const first = await eligibleCut(store, "Feedback then new cut");
  const firstDecision = await store.decideCut(
    first.seed.subject.id,
    first.seed.revisionId,
    first.job.id,
    approvedDecision,
  );
  assert.equal(firstDecision?.decision?.status, "Approved");

  const secondJob = await finishReady(store, first.seed, { kind: "silent" });
  assert.notEqual(secondJob.id, first.job.id);
  const review = await store.readCutReview(
    first.seed.subject.id,
    first.seed.revisionId,
    secondJob.id,
  );
  assert.deepEqual(review, {
    topicId: first.seed.subject.id,
    revisionId: first.seed.revisionId,
    jobId: secondJob.id,
    decision: null,
    canDecide: true,
    canExport: false,
    blockedBy: null,
  });
  // Its first feedback exceeds the cue end and is refused, storing nothing.
  assert.deepEqual(
    await store.decideCut(
      first.seed.subject.id,
      first.seed.revisionId,
      secondJob.id,
      feedback(CUT_END_MS + 1),
    ),
    invalidPosition,
  );
  assert.deepEqual(
    await store.readCutReview(first.seed.subject.id, first.seed.revisionId, secondJob.id),
    review,
  );
  // The earlier job keeps its own decision, now superseded.
  const earlier = await store.readCutReview(
    first.seed.subject.id,
    first.seed.revisionId,
    first.job.id,
  );
  assert.deepEqual(earlier.decision, approvedDecision);
  assertBlocked(earlier, "superseded");
  assert.equal(earlier.decision.status, "Approved");
}

/** AC-14 */
async function acceptedDecisionSurvivesLaterFinish(store) {
  const { seed, job } = await eligibleCut(store, "Accepted before supersede");
  const accepted = await store.decideCut(
    seed.subject.id,
    seed.revisionId,
    job.id,
    approvedDecision,
  );
  assert.equal(accepted?.canExport, true);
  const next = await finishReady(store, seed, { kind: "silent" });
  assert.notEqual(next.id, job.id);
  const retained = await store.readCutReview(seed.subject.id, seed.revisionId, job.id);
  assert.deepEqual(retained, {
    topicId: seed.subject.id,
    revisionId: seed.revisionId,
    jobId: job.id,
    decision: approvedDecision,
    canDecide: false,
    canExport: false,
    blockedBy: "superseded",
  });
  const fresh = await store.readCutReview(seed.subject.id, seed.revisionId, next.id);
  assert.deepEqual(fresh, undecided(seed, next));
}

/** AC-15 */
async function decisionLeavesRevisionViewsUnchanged(store) {
  const snapshot = (value) => JSON.parse(JSON.stringify(value));
  for (const [title, decision] of [
    ["Snapshot approval", approvedDecision],
    ["Snapshot feedback", feedback(12_340)],
  ]) {
    const { seed, job } = await eligibleCut(store, title);
    const postBefore = snapshot(await store.readRevisions(seed.subject.id, "Post"));
    const videoBefore = snapshot(await store.readRevisions(seed.subject.id, "Video"));
    const result = await store.decideCut(
      seed.subject.id,
      seed.revisionId,
      job.id,
      decision,
    );
    assert.equal(result?.blockedBy, null);
    assert.deepEqual(await store.readRevisions(seed.subject.id, "Post"), postBefore);
    assert.deepEqual(await store.readRevisions(seed.subject.id, "Video"), videoBefore);
    assert.equal(videoBefore.history[0].editorial.status, "Approved");
  }
}

/** SPEC-029 R5: the queue reads the newest finished render and its decision. */
async function progressNamesTheNewestReadyCut(store) {
  const { seed, job } = await eligibleCut(store, "Progress cut");
  const cut = async () =>
    (await store.progress()).find((row) => row.id === seed.subject.id).Video.cut;
  assert.deepEqual(await cut(), { id: job.id, status: null });
  await store.decideCut(seed.subject.id, seed.revisionId, job.id, feedback(12_340));
  assert.deepEqual(await cut(), { id: job.id, status: "Changes requested" });
  const next = await finishReady(store, seed, { kind: "silent" });
  assert.deepEqual(await cut(), { id: next.id, status: null }, "a new render starts undecided");
  await queueCut(store, seed, { kind: "silent" });
  assert.equal((await cut()).id, next.id, "a render under way is not finished");
  await store.decideCut(seed.subject.id, seed.revisionId, next.id, approvedDecision);
  assert.deepEqual(await cut(), { id: next.id, status: "Approved" });
}

/** Supporting policy: a pending or failed replacement leaves A available. */
async function pendingOrFailedReplacementPreservesCut(store) {
  const pending = await eligibleCut(store, "Pending replacement");
  const readyInLibrary = async (seed) => {
    const row = (await store.progress()).find(item => item.id === seed.subject.id);
    assert.equal(row.Video.previewReady, true);
  };
  const queued = await queueCut(store, pending.seed, { kind: "silent" });
  await readyInLibrary(pending.seed);
  assert.notEqual(queued.id, pending.job.id);
  assert.deepEqual(
    await store.readCutReview(
      pending.seed.subject.id,
      pending.seed.revisionId,
      pending.job.id,
    ),
    undecided(pending.seed, pending.job),
  );
  const claim = await store.claimPreview();
  assert.equal(claim?.id, queued.id);
  await readyInLibrary(pending.seed);
  assert.deepEqual(
    await store.readCutReview(
      pending.seed.subject.id,
      pending.seed.revisionId,
      pending.job.id,
    ),
    undecided(pending.seed, pending.job),
  );
  const approved = await store.decideCut(
    pending.seed.subject.id,
    pending.seed.revisionId,
    pending.job.id,
    approvedDecision,
  );
  assert.equal(approved?.canExport, true);

  const failed = await eligibleCut(store, "Failed replacement");
  const failedQueued = await queueCut(store, failed.seed, { kind: "silent" });
  const failedClaim = await store.claimPreview();
  assert.equal(failedClaim?.id, failedQueued.id);
  const failedJob = await store.finishPreview(failedQueued.id, {
    lease: failedClaim.lease,
    error: "worker",
  });
  assert.equal(failedJob?.state, "failed");
  await readyInLibrary(failed.seed);
  assert.deepEqual(
    await store.readCutReview(
      failed.seed.subject.id,
      failed.seed.revisionId,
      failed.job.id,
    ),
    undecided(failed.seed, failed.job),
  );
  const stillApproved = await store.decideCut(
    failed.seed.subject.id,
    failed.seed.revisionId,
    failed.job.id,
    approvedDecision,
  );
  assert.equal(stillApproved?.canExport, true);
}

export const sharedCutReviewCases = [
  ["AC-1", "readCutReview projects the exact undecided eligible ready cut", cutReviewEligibleProjection],
  ["AC-2", "a ready cut on Draft, In review or Changes requested reports the script blocker", cutReviewScriptBlockers],
  ["AC-3", "an archived topic rejects decideCut as conflict", archivedRejectsDecision],
  ["AC-3", "a newer ready cut or newer Video head rejects decideCut as conflict", supersededRejectsDecision],
  ["AC-3", "flagged evidence rejects decideCut as conflict", evidenceRejectsDecision],
  ["AC-3", "an unapproved script rejects decideCut as conflict", scriptRejectsDecision],
  ["AC-3", "changed visual, WAV or narration inputs reject decideCut as conflict", changedInputsRejectDecision],
  ["AC-3", "missing video, absent captions or invalid WebVTT reject decideCut as conflict", brokenArtifactsRejectDecision],
  ["AC-3", "irrelevant audio and narration changes leave a cut eligible", irrelevantInputChangesStayEligible],
  ["AC-4", "a nonready job rejects decideCut and readCutReview as conflicts", nonreadyCutRejectsDecision],
  ["AC-5", "a job outside the requested revision resolves to null", jobOutsideRevisionResolvesNull],
  ["AC-6", "a timestamp at zero persists on reread with the submitted feedback", zeroTimestampPersists],
  ["AC-7", "a position at 15267 ms succeeds with the last two cue blocks swapped", swappedCueBlocksReachLastCueEnd],
  ["AC-8", "one millisecond beyond the cue end returns invalidPosition", beyondCueEndIsInvalidPosition],
  ["AC-9", "combined blockers report only the highest priority blocker", combinedBlockersReportHighestPriority],
  ["AC-10", "after approval a fresh readCutReview returns Approved", approvalPersists],
  ["AC-11", "concurrent approval and feedback produce exactly one decision", concurrentDecisionsStoreOneWinner],
  ["AC-12", "a second decision conflicts even for identical approval", secondDecisionConflicts],
  ["AC-13", "a new ready job with identical inputs starts undecided after invalid feedback", newReadyCutStartsUndecided],
  ["AC-14", "a later finish retains the accepted decision on superseded A", acceptedDecisionSurvivesLaterFinish],
  ["AC-15", "decideCut leaves the Post and Video revision views unchanged", decisionLeavesRevisionViewsUnchanged],
  ["SPEC-029", "library progress names the newest ready cut and its decision", progressNamesTheNewestReadyCut],
  ["US-002", "a pending or failed replacement preserves the last ready cut", pendingOrFailedReplacementPreservesCut],
];
