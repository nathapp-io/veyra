/**
 * Shared cut export scenarios, run against whichever TOPIC_STORE the memory
 * suite or the PostgreSQL suite opened. Each case starts from a cut approved
 * while it was eligible and then changes exactly one condition the export
 * policy reads, so every acceptance criterion names its own condition. The
 * synthetic pair of one marker is a structurally complete fast-start MP4 and a
 * five-cue WebVTT document whose last cue ends at 15.267 seconds; every
 * marker's bytes differ from every other's, so an export can only answer the
 * job it was asked for.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {
  approvedDecision,
  cutVtt,
  eligibleCut,
  feedback,
  finishReady,
  queueCut,
  setScript,
} from "./cut-review-cases.mjs";
import { boardText, readyTake, saveNewVideoHead } from "./narration-store-cases.mjs";
import { syntheticMp4 } from "./preview-lease-cases.mjs";
import { JPEG, WAV, mediaOf, previewSeed, selectedTakes } from "./preview-store-cases.mjs";
import { conflict } from "./revision-cases.mjs";

/** One structurally complete MP4 whose payload names its marker. */
export function markerMp4(marker) {
  return syntheticMp4({
    payloads: { mdat: Buffer.from(`synthetic-video-${marker}`, "latin1") },
  });
}

/**
 * One five-cue WebVTT document for a marker: the same cue timings every cut
 * has, plus a trailing NOTE block whose text names it.
 */
export function markerVtt(marker) {
  return Buffer.from(`${cutVtt()}\nNOTE\n${marker}\n`, "utf8");
}

/** One artifact pair whose bytes belong to exactly one marker. */
export function markerPair(marker) {
  const mp4Bytes = markerMp4(marker);
  const vttBytes = markerVtt(marker);
  return {
    mp4: mp4Bytes.toString("base64"),
    vtt: vttBytes.toString("base64"),
    mp4Bytes,
    vttBytes,
  };
}

/** The three arguments every cut review call names one cut by. */
const ids = (seed, job) => [seed.subject.id, seed.revisionId, job.id];

/** Both exported artifacts of one cut, read in a settled order. */
async function exportsOf(store, seed, job) {
  const video = await store.exportCut(...ids(seed, job), "video");
  const captions = await store.exportCut(...ids(seed, job), "captions");
  return [video, captions];
}

/** Asserts one condition blocks both artifact exports of an approved cut. */
async function assertBothExportsConflict(store, seed, job, label) {
  assert.deepEqual(
    await exportsOf(store, seed, job),
    [conflict, conflict],
    `${label} must block both artifact exports`,
  );
}

/** The two exact artifacts of one marker, as both exports must return them. */
const pairOf = (pair) => [pair.mp4Bytes, pair.vttBytes];

/** Approves one eligible ready cut and asserts the approval allows export. */
async function approve(store, seed, job) {
  const written = await store.decideCut(...ids(seed, job), approvedDecision);
  assert.equal(written?.decision?.status, "Approved", "the eligible cut must be approved");
  assert.equal(written?.canExport, true, "an approved eligible cut must allow export");
  return written;
}

/** AC-1 */
async function exportReturnsTheApprovedMp4AmongTwoReadyJobs(store) {
  const older = await eligibleCut(store, "Two ready cuts", { pair: markerPair("A") });
  const newerJob = await finishReady(
    store,
    older.seed,
    { kind: "silent" },
    markerPair("B"),
  );
  assert.notEqual(newerJob.id, older.job.id);

  // Only the newest ready cut may be decided, so the newer one is the export.
  assert.deepEqual(
    await store.decideCut(...ids(older.seed, older.job), approvedDecision),
    conflict,
  );
  await approve(store, older.seed, newerJob);
  const bytes = await store.exportCut(...ids(older.seed, newerJob), "video");
  assert.equal(Buffer.isBuffer(bytes), true, "an export is the artifact's raw bytes");
  assert.deepEqual(bytes, markerPair("B").mp4Bytes);
  assert.notDeepEqual(bytes, markerPair("A").mp4Bytes);
  // The superseded cut serves nothing, however it is named.
  assert.deepEqual(await store.exportCut(...ids(older.seed, older.job), "video"), conflict);

  // A second topic's approved cut exports its own bytes, not the first one's.
  const other = await eligibleCut(store, "Another approved cut", { pair: markerPair("C") });
  await approve(store, other.seed, other.job);
  assert.deepEqual(
    await store.exportCut(...ids(other.seed, other.job), "video"),
    markerPair("C").mp4Bytes,
  );

  // The returned bytes are detached: nothing the caller does reaches the row.
  bytes.fill(0);
  assert.deepEqual(
    await store.exportCut(...ids(older.seed, newerJob), "video"),
    markerPair("B").mp4Bytes,
  );
}

/** AC-2 */
async function captionExportReturnsTheJobsOwnWebVtt(store) {
  const older = await eligibleCut(store, "Caption export", { pair: markerPair("A") });
  const newerJob = await finishReady(
    store,
    older.seed,
    { kind: "silent" },
    markerPair("B"),
  );
  await approve(store, older.seed, newerJob);

  const captions = await store.exportCut(...ids(older.seed, newerJob), "captions");
  assert.equal(Buffer.isBuffer(captions), true, "a caption export is raw bytes");
  assert.deepEqual(captions, markerPair("B").vttBytes);
  assert.notDeepEqual(captions, markerPair("A").vttBytes);
  assert.equal(
    captions.toString("utf8").startsWith("WEBVTT\n"),
    true,
    "the captions are the exact WebVTT document of that job",
  );
  // Both artifacts of the one job come from that same attempt.
  assert.deepEqual(await exportsOf(store, older.seed, newerJob), pairOf(markerPair("B")));
  // The superseded job keeps its own captions and serves neither artifact.
  await assertBothExportsConflict(store, older.seed, older.job, "a superseded cut");
}

/** AC-3 */
async function undecidedCutRejectsExport(store) {
  const { seed, job } = await eligibleCut(store, "Undecided export");
  const review = await store.readCutReview(...ids(seed, job));
  assert.equal(review.canDecide, true, "the undecided eligible cut may be decided");
  assert.equal(review.canExport, false, "an undecided cut may not be exported");
  await assertBothExportsConflict(store, seed, job, "an undecided cut");
}

/** AC-4 */
async function changesRequestedRejectsExport(store) {
  const { seed, job } = await eligibleCut(store, "Feedback export");
  const written = await store.decideCut(...ids(seed, job), feedback(12_340));
  assert.equal(written?.decision?.status, "Changes requested");
  assert.equal(written?.canExport, false, "feedback may not be exported");
  await assertBothExportsConflict(store, seed, job, "changes requested");
  const review = await store.readCutReview(...ids(seed, job));
  assert.equal(review.decision.status, "Changes requested");
  assert.equal(review.canExport, false);
}

/** AC-5 */
async function archivingAfterApprovalBlocksBothDownloads(store) {
  const pair = markerPair("A");
  const { seed, job } = await eligibleCut(store, "Archived after approval", { pair });
  await approve(store, seed, job);
  // The approval exports while the topic is active.
  assert.deepEqual(await store.exportCut(...ids(seed, job), "video"), pair.mp4Bytes);

  const archived = await store.patchTopic(seed.subject.id, { archived: true });
  assert.equal(archived?.id, seed.subject.id, "the topic must be archived");
  await assertBothExportsConflict(store, seed, job, "an archived topic");
  const review = await store.readCutReview(...ids(seed, job));
  assert.equal(review.blockedBy, "archived");
  assert.equal(review.decision?.status, "Approved", "the approval stays readable");
  assert.equal(review.canExport, false);
}

/** AC-6 */
async function newVideoHeadBlocksExportOfTheOldRevision(store) {
  const pair = markerPair("A");
  const { seed, job } = await eligibleCut(store, "New head after approval", { pair });
  await approve(store, seed, job);
  assert.deepEqual(await store.exportCut(...ids(seed, job), "video"), pair.mp4Bytes);

  const head = await saveNewVideoHead(store, seed);
  assert.notEqual(head, seed.revisionId, "the topic must have a newer Video head");
  await assertBothExportsConflict(store, seed, job, "a superseded revision head");
  const review = await store.readCutReview(...ids(seed, job));
  assert.equal(review.blockedBy, "superseded");
  assert.equal(review.decision?.status, "Approved");
  assert.equal(review.canExport, false);
}

/** AC-7 */
async function newlyFlaggedBriefBlocksExport(store) {
  const pair = markerPair("A");
  const { seed, job } = await eligibleCut(store, "Flagged after approval", { pair });
  await approve(store, seed, job);
  assert.deepEqual(await store.exportCut(...ids(seed, job), "video"), pair.mp4Bytes);

  const reopened = await store.setClaimStatus(seed.subject.id, seed.kept.id, "open");
  assert.equal(reopened?.status, "open", "the verified claim must reopen");
  await assertBothExportsConflict(store, seed, job, "a newly flagged brief");
  const review = await store.readCutReview(...ids(seed, job));
  assert.equal(review.blockedBy, "evidence");
  assert.equal(review.decision?.status, "Approved");
  assert.equal(review.canExport, false);
}

/** AC-8 */
async function changedVisualSlotBlocksExport(store) {
  const pair = markerPair("A");
  const { seed, job } = await eligibleCut(store, "Changed visual after approval", { pair });
  await approve(store, seed, job);
  assert.deepEqual(await store.exportCut(...ids(seed, job), "video"), pair.mp4Bytes);

  const jpeg = await store.importMedia(seed.subject.id, mediaOf(JPEG, "replacement.jpg"));
  const reassigned = await store.setMedia(seed.subject.id, seed.revisionId, {
    slot: "Result",
    assetId: jpeg.id,
  });
  assert.equal(reassigned?.slots?.Result, jpeg.id, "the Result visual must be reassigned");
  await assertBothExportsConflict(store, seed, job, "a changed visual slot");
  assert.equal((await store.readCutReview(...ids(seed, job))).blockedBy, "inputs");
}

/** AC-9 */
async function replacedAssignedWavBlocksExportOfAWavCut(store) {
  const pair = markerPair("W");
  const seed = await previewSeed(store, { title: "WAV replaced after approval" });
  await setScript(store, seed, "Approved");
  const job = await finishReady(
    store,
    seed,
    { kind: "wav", assetId: seed.audioId },
    pair,
  );
  await approve(store, seed, job);
  assert.deepEqual(await store.exportCut(...ids(seed, job), "video"), pair.mp4Bytes);

  const other = await store.importMedia(seed.subject.id, mediaOf(WAV, "replacement.wav"));
  const reassigned = await store.setMedia(seed.subject.id, seed.revisionId, {
    slot: "Audio",
    assetId: other.id,
  });
  assert.equal(reassigned?.slots?.Audio, other.id, "the Audio slot must be reassigned");
  await assertBothExportsConflict(store, seed, job, "a replaced assigned WAV");
  assert.equal((await store.readCutReview(...ids(seed, job))).blockedBy, "inputs");
}

/** AC-10 */
async function changedSelectedTakeBlocksExportOfANarrationCut(store) {
  const pair = markerPair("N");
  const seed = await previewSeed(store, { title: "Take changed after approval" });
  await setScript(store, seed, "Approved");
  const takes = await selectedTakes(store, seed);
  const job = await finishReady(store, seed, { kind: "narration", takeIds: takes }, pair);
  await approve(store, seed, job);
  assert.deepEqual(await store.exportCut(...ids(seed, job), "video"), pair.mp4Bytes);

  const other = await readyTake(store, seed, "Result", { seed: 43 });
  const reselected = await store.selectTake(seed.subject.id, seed.revisionId, {
    beat: "Result",
    takeId: other.id,
    expected: takes[3],
  });
  assert.equal(reselected?.selected?.Result, other.id, "the Result take must be reselected");
  await assertBothExportsConflict(store, seed, job, "a changed selected take");
  assert.equal((await store.readCutReview(...ids(seed, job))).blockedBy, "inputs");
}

/** AC-11 */
async function unusedInputChangesPreserveExport(store) {
  // A silent cut ignores the audio slot and the narration choices entirely.
  const silentPair = markerPair("S");
  const silent = await eligibleCut(store, "Silent cut after audio change", {
    pair: silentPair,
  });
  await approve(store, silent.seed, silent.job);
  const newWav = await store.importMedia(
    silent.seed.subject.id,
    mediaOf(WAV, "ignored.wav"),
  );
  const audioView = await store.setMedia(silent.seed.subject.id, silent.seed.revisionId, {
    slot: "Audio",
    assetId: newWav.id,
  });
  assert.equal(audioView?.slots?.Audio, newWav.id, "the Audio slot must be reassigned");
  await selectedTakes(store, silent.seed);
  assert.deepEqual(
    await exportsOf(store, silent.seed, silent.job),
    pairOf(silentPair),
    "a silent cut exports its exact artifacts after audio and narration changes",
  );
  assert.equal((await store.readCutReview(...ids(silent.seed, silent.job))).canExport, true);

  // A WAV cut ignores the narration choices.
  const wavPair = markerPair("W");
  const wavSeed = await previewSeed(store, { title: "WAV cut after narration change" });
  await setScript(store, wavSeed, "Approved");
  const wavJob = await finishReady(
    store,
    wavSeed,
    { kind: "wav", assetId: wavSeed.audioId },
    wavPair,
  );
  await approve(store, wavSeed, wavJob);
  await selectedTakes(store, wavSeed);
  assert.deepEqual(
    await exportsOf(store, wavSeed, wavJob),
    pairOf(wavPair),
    "a WAV cut exports its exact artifacts after narration changes",
  );
  assert.equal((await store.readCutReview(...ids(wavSeed, wavJob))).canExport, true);

  // A narration cut ignores the audio slot.
  const narrationPair = markerPair("N");
  const narrationSeed = await previewSeed(store, {
    title: "Narration cut after audio change",
  });
  await setScript(store, narrationSeed, "Approved");
  const takes = await selectedTakes(store, narrationSeed);
  const narrationJob = await finishReady(
    store,
    narrationSeed,
    { kind: "narration", takeIds: takes },
    narrationPair,
  );
  await approve(store, narrationSeed, narrationJob);
  const spareWav = await store.importMedia(
    narrationSeed.subject.id,
    mediaOf(WAV, "ignored.wav"),
  );
  const narrationAudio = await store.setMedia(
    narrationSeed.subject.id,
    narrationSeed.revisionId,
    { slot: "Audio", assetId: spareWav.id },
  );
  assert.equal(narrationAudio?.slots?.Audio, spareWav.id);
  assert.deepEqual(
    await exportsOf(store, narrationSeed, narrationJob),
    pairOf(narrationPair),
    "a narration cut exports its exact artifacts after an audio change",
  );
}

/** AC-12 */
async function pendingOrFailedReplacementPreservesExport(store) {
  const pair = markerPair("P");
  const pending = await eligibleCut(store, "Pending replacement export", { pair });
  await approve(store, pending.seed, pending.job);

  // A queued replacement changes nothing about the approved last ready cut.
  const queued = await queueCut(store, pending.seed, { kind: "silent" });
  assert.notEqual(queued.id, pending.job.id);
  assert.deepEqual(
    await exportsOf(store, pending.seed, pending.job),
    pairOf(pair),
    "a queued replacement leaves the approved last ready cut exportable",
  );
  assert.deepEqual(
    await exportsOf(store, pending.seed, queued),
    [conflict, conflict],
    "a queued cut exports nothing",
  );

  // Nor does a running attempt of that replacement.
  const claim = await store.claimPreview();
  assert.equal(claim?.id, queued.id);
  assert.deepEqual(await exportsOf(store, pending.seed, pending.job), pairOf(pair));
  assert.deepEqual(
    await exportsOf(store, pending.seed, queued),
    [conflict, conflict],
    "a running cut exports nothing",
  );

  // Nor does the failed replacement, which leaves no artifact at all.
  const failed = await store.finishPreview(queued.id, {
    lease: claim.lease,
    error: "worker",
  });
  assert.equal(failed?.state, "failed");
  assert.deepEqual(
    await exportsOf(store, pending.seed, pending.job),
    pairOf(pair),
    "a failed replacement leaves the approved last ready cut exportable",
  );
  assert.deepEqual(
    await exportsOf(store, pending.seed, queued),
    [conflict, conflict],
    "a failed cut exports nothing",
  );
  assert.equal((await store.readCutReview(...ids(pending.seed, pending.job))).canExport, true);
}

/** AC-13 */
async function finishBetweenTheTwoExportsConflictsTheSecond(store) {
  const pairA = markerPair("A");
  const older = await eligibleCut(store, "Two exports around a finish", { pair: pairA });
  await approve(store, older.seed, older.job);
  const queuedB = await queueCut(store, older.seed, { kind: "silent" });
  const claim = await store.claimPreview();
  assert.equal(claim?.id, queuedB.id);

  // The video request reads eligibility while A is still the last ready cut.
  assert.deepEqual(
    await store.exportCut(...ids(older.seed, older.job), "video"),
    pairA.mp4Bytes,
  );

  // B is published after that read and before the caption request.
  const pairB = markerPair("B");
  const readyB = await store.finishPreview(queuedB.id, {
    lease: claim.lease,
    mp4: pairB.mp4,
    vtt: pairB.vtt,
  });
  assert.equal(readyB?.state, "ready");

  assert.deepEqual(
    await store.exportCut(...ids(older.seed, older.job), "captions"),
    conflict,
    "the caption request rechecks eligibility and conflicts",
  );
  assert.deepEqual(
    await store.exportCut(...ids(older.seed, older.job), "video"),
    conflict,
    "the file the first request already served conflicts on the next read",
  );
  // B still has to be approved before it can export anything itself.
  assert.deepEqual(await exportsOf(store, older.seed, readyB), [conflict, conflict]);
  const reviewB = await store.readCutReview(...ids(older.seed, readyB));
  assert.equal(reviewB.decision, null, "the new job starts undecided");
  assert.equal(reviewB.canDecide, true);
  await approve(store, older.seed, readyB);
  assert.deepEqual(await exportsOf(store, older.seed, readyB), pairOf(pairB));
}

/** AC-14 */
async function missingCompanionArtifactBlocksTheRemainingFile(store) {
  const seed = await previewSeed(store, { title: "Half a stored cut" });
  await setScript(store, seed, "Approved");
  const pair = markerPair("H");
  const fixtures = [
    ["no artifact at all", undefined],
    ["a video without captions", { video: pair.mp4Bytes }],
    ["captions without a video", { captions: pair.vttBytes }],
    [
      "a video with unusable captions",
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
    const queued = await queueCut(store, seed, { kind: "silent" });
    const ready = await store.seedFinishedPreview(queued.id, null, artifacts);
    assert.equal(ready?.state, "ready", `${label} must be ready`);
    // The file that is stored is still not served while its companion is not.
    await assertBothExportsConflict(store, seed, ready, label);
    const review = await store.readCutReview(...ids(seed, ready));
    assert.equal(review.blockedBy, "artifacts", `${label} reports the artifacts blocker`);
    assert.equal(review.canExport, false);
    assert.equal(review.canDecide, false);
    // Such a cut can never be approved, so no half-stored cut exports at all.
    assert.deepEqual(await store.decideCut(...ids(seed, ready), approvedDecision), conflict);
  }
}

/** AC-15 */
async function mismatchedExportResolvesNull(store) {
  const pair = markerPair("A");
  const cut = await eligibleCut(store, "Mismatched export", { pair });
  await approve(store, cut.seed, cut.job);
  const other = await eligibleCut(store, "Other topic export", { pair: markerPair("B") });

  const mismatches = [
    [randomUUID(), cut.seed.revisionId, cut.job.id],
    [other.seed.subject.id, cut.seed.revisionId, cut.job.id],
    [cut.seed.subject.id, randomUUID(), cut.job.id],
    [cut.seed.subject.id, cut.seed.postId, cut.job.id],
    [cut.seed.subject.id, cut.seed.revisionId, randomUUID()],
    [cut.seed.subject.id, cut.seed.revisionId, "not-a-uuid"],
    [other.seed.subject.id, other.seed.revisionId, cut.job.id],
    [other.seed.subject.id, cut.seed.revisionId, "not-a-uuid"],
  ];
  for (const [topicId, revisionId, jobId] of mismatches) {
    for (const kind of ["video", "captions"]) {
      assert.equal(
        await store.exportCut(topicId, revisionId, jobId, kind),
        null,
        `${topicId} ${revisionId} ${jobId} ${kind} names no stored cut`,
      );
    }
  }
  // Matching identities still export, whatever case they are written in.
  assert.deepEqual(
    await store.exportCut(
      cut.seed.subject.id.toUpperCase(),
      cut.seed.revisionId.toUpperCase(),
      cut.job.id.toUpperCase(),
      "video",
    ),
    pair.mp4Bytes,
  );
  assert.deepEqual(await exportsOf(store, cut.seed, cut.job), pairOf(pair));
  // The other topic's own approved cut is untouched by the refusals.
  await approve(store, other.seed, other.job);
  assert.deepEqual(
    await store.exportCut(...ids(other.seed, other.job), "captions"),
    markerPair("B").vttBytes,
  );

  // A job of another revision of the same topic names no cut of this one.
  const twoRevisions = await previewSeed(store, {
    title: "Two Video revisions for export",
    style: "Simple",
    visuals: [null, null, null, null, null],
    assignAudio: false,
  });
  await setScript(store, twoRevisions, "Approved");
  const firstJob = await finishReady(
    store,
    twoRevisions,
    { kind: "silent" },
    markerPair("R"),
  );
  const newerRevisionId = await saveNewVideoHead(store, twoRevisions, {
    text: boardText(twoRevisions.lines, "Simple"),
  });
  assert.notEqual(newerRevisionId, twoRevisions.revisionId);
  const secondJob = await finishReady(
    store,
    { ...twoRevisions, revisionId: newerRevisionId },
    { kind: "silent" },
    markerPair("S"),
  );
  assert.equal(
    await store.exportCut(twoRevisions.subject.id, twoRevisions.revisionId, secondJob.id, "video"),
    null,
  );
  assert.equal(
    await store.exportCut(twoRevisions.subject.id, newerRevisionId, firstJob.id, "video"),
    null,
  );
  assert.equal(
    await store.exportCut(twoRevisions.subject.id, newerRevisionId, firstJob.id, "captions"),
    null,
  );
}

export const sharedCutExportCases = [
  ["AC-1", "exportCut returns the exact approved MP4 bytes among two ready jobs", exportReturnsTheApprovedMp4AmongTwoReadyJobs],
  ["AC-2", "caption export returns the exact WebVTT bytes belonging to that same job", captionExportReturnsTheJobsOwnWebVtt],
  ["AC-3", "an undecided cut rejects export with conflict", undecidedCutRejectsExport],
  ["AC-4", "changes requested rejects export with conflict", changesRequestedRejectsExport],
  ["AC-5", "archiving after approval blocks both downloads", archivingAfterApprovalBlocksBothDownloads],
  ["AC-6", "a new Video head blocks export of the old revision", newVideoHeadBlocksExportOfTheOldRevision],
  ["AC-7", "a newly flagged brief blocks export", newlyFlaggedBriefBlocksExport],
  ["AC-8", "a changed visual slot blocks export", changedVisualSlotBlocksExport],
  ["AC-9", "replacing the assigned WAV blocks export of a WAV cut", replacedAssignedWavBlocksExportOfAWavCut],
  ["AC-10", "changing a selected take blocks export of a narration cut", changedSelectedTakeBlocksExportOfANarrationCut],
  ["AC-11", "changing unused inputs preserves export for silent, WAV and narration cuts", unusedInputChangesPreserveExport],
  ["AC-12", "a pending or failed replacement preserves export of the approved lastReady job", pendingOrFailedReplacementPreservesExport],
  ["AC-13", "a finish after the video read conflicts the later caption request", finishBetweenTheTwoExportsConflictsTheSecond],
  ["AC-14", "a missing companion artifact blocks the remaining file", missingCompanionArtifactBlocksTheRemainingFile],
  ["AC-15", "an export for a mismatched topic resolves to null", mismatchedExportResolvesNull],
];
