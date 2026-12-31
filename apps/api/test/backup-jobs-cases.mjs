/**
 * Shared media, slot and job backup scenarios, run against whichever
 * TOPIC_STORE the memory suite or the PostgreSQL suite opened.
 *
 * Each case receives `open`, a factory that resolves to a fresh empty store of
 * the suite's own kind, so a case can seed one store, export it and restore
 * into another without the two ever sharing storage. Every fixture is built
 * through the public store API, and every archive is read through
 * exportBackup, so the records themselves are asserted beside the restored
 * reads. Nothing here inspects store internals: a case that passes for memory
 * must mean the same for PostgreSQL.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {
  BACKUP_RECORD_TYPES,
  BackupInvalidError,
} from "../dist/modules/backup/backup-records.js";
import { encodeBackup, summarizeBackup } from "../dist/modules/backup/backup-archive.js";
import { exportRecords, isConflict } from "./backup-store-cases.mjs";
import { markerPair } from "./cut-export-cases.mjs";
import { approvedDecision, eligibleCut, feedback } from "./cut-review-cases.mjs";
import { MOTION_CLIP } from "./motion-lease-cases.mjs";
import { chooseUse, perBeatStills, readyBeatMotion } from "./motion-choice-cases.mjs";
import { motionBody, motionSeed } from "./motion-queue-cases.mjs";
import { queueRequest, readyTake, TINY_AUDIO } from "./narration-store-cases.mjs";
import { JPEG, MP4, PNG, WAV, mediaOf, previewSeed, queueBody } from "./preview-store-cases.mjs";
import { renderSeed } from "./render-store-cases.mjs";
import { conflict } from "./revision-cases.mjs";

/** Yields the given records in order, as an archive or restore consumes them. */
async function* iterate(records) {
  for (const record of records) yield record;
}

/** The fixed export time every archive written by a case carries. */
const CREATED_AT = new Date("2026-12-25T08:00:00.000Z");

/** The records of one type from an export, in the order they were written. */
const recordsOf = (records, type) => records.filter((record) => record.type === type);

/** The decoded byte length of one synthetic import of this MIME type. */
const decodedLength = (mime) => Buffer.from(mediaOf(mime).base64, "base64").length;

/**
 * Seeds one store, exports every record of it and restores the whole archive
 * into a second fresh store. Returns both sides and the records between them.
 */
async function roundTrip(open, seed) {
  const source = await open();
  const seeded = await seed(source);
  const records = await exportRecords(source);
  const target = await open();
  const result = await target.restoreBackup(iterate(records));
  assert.equal(isConflict(result), false, "restoring into an empty store must not conflict");
  return { source, target, seeded, records };
}

/** AC-1 */
async function listMediaRestoresNamesSizesAndRights(open) {
  const { source, target, seeded, records } = await roundTrip(open, async (store) => {
    const topic = { id: randomUUID(), title: "Media library", format: "Both", style: "Color" };
    await store.insert(topic);
    await store.importMedia(topic.id, mediaOf(PNG, "hook.png"));
    await store.importMedia(topic.id, mediaOf(MP4, "footage.mp4"));
    await store.importMedia(topic.id, mediaOf(WAV, "tone.wav"));
    return { topic };
  });

  const expected = await source.listMedia(seeded.topic.id);
  assert.deepEqual(
    expected.map((asset) => [asset.name, asset.mime, asset.size, asset.rights]),
    [
      ["hook.png", PNG, decodedLength(PNG), "Original work"],
      ["footage.mp4", MP4, decodedLength(MP4), "Original work"],
      ["tone.wav", WAV, decodedLength(WAV), "Original work"],
    ],
    "the seed must list its three imports in insertion order",
  );
  assert.equal(recordsOf(records, "media").length, 3, "every import is one media record");

  const restored = await target.listMedia(seeded.topic.id);
  assert.deepEqual(restored, expected);
  assert.deepEqual(
    restored.map((asset) => [asset.name, asset.size, asset.rights]),
    [
      ["hook.png", decodedLength(PNG), "Original work"],
      ["footage.mp4", decodedLength(MP4), "Original work"],
      ["tone.wav", decodedLength(WAV), "Original work"],
    ],
  );
  assert.deepEqual(await target.listMedia(randomUUID()), null, "an absent topic still lists nothing");
}

/** AC-2 */
async function readMediaRestoresSlotAssignments(open) {
  const { source, target, seeded, records } = await roundTrip(open, async (store) => {
    const seed = await previewSeed(store, {
      title: "Slot assignments",
      visuals: [PNG, PNG, JPEG, JPEG, PNG],
    });
    return { seed };
  });
  const { seed } = seeded;

  const expected = await source.readMedia(seed.subject.id, seed.revisionId);
  assert.deepEqual(expected.slots, {
    Hook: seed.visuals[0],
    Setup: seed.visuals[1],
    Change: seed.visuals[2],
    Result: seed.visuals[3],
    Takeaway: seed.visuals[4],
    Audio: seed.audioId,
  });
  assert.equal(recordsOf(records, "slot").length, 6, "every assigned slot is one slot record");

  const restored = await target.readMedia(seed.subject.id, seed.revisionId);
  assert.deepEqual(restored, expected);
  assert.deepEqual(restored.slots, expected.slots);
  assert.deepEqual(
    restored.assets.map((asset) => asset.mime),
    [PNG, JPEG, WAV],
    "the assets keep their insertion order beside the slots",
  );
  // The Post revision of the same topic never had slots, restored or not.
  assert.deepEqual(await target.readMedia(seed.subject.id, seed.postId), null);
}

/** AC-3 */
async function exportCutReturnsTheSameMp4(open) {
  const pair = markerPair("A");
  const { source, target, seeded } = await roundTrip(open, async (store) => {
    const { seed, job } = await eligibleCut(store, "Approved cut backup", { pair });
    const approved = await store.decideCut(seed.subject.id, seed.revisionId, job.id, approvedDecision);
    assert.equal(approved?.canExport, true, "the seeded cut must be approved");
    return { seed, job };
  });
  const ids = [seeded.seed.subject.id, seeded.seed.revisionId, seeded.job.id];

  const expected = await source.exportCut(...ids, "video");
  assert.deepEqual(expected, pair.mp4Bytes, "the source exports its own approved MP4");

  const restored = await target.exportCut(...ids, "video");
  assert.equal(Buffer.isBuffer(restored), true, "a restored export is the artifact's raw bytes");
  assert.deepEqual(restored, pair.mp4Bytes);
  assert.deepEqual(restored, expected);
  // The captions of the same cut come back from the same restored pair.
  assert.deepEqual(await target.exportCut(...ids, "captions"), pair.vttBytes);
  assert.equal((await target.readCutReview(...ids)).canExport, true);
}

/** AC-4 */
async function readCutReviewReturnsTheRecordedDecision(open) {
  const decision = feedback(12_340, "Hold the result longer");
  const { source, target, seeded, records } = await roundTrip(open, async (store) => {
    const { seed, job } = await eligibleCut(store, "Decided cut backup");
    const written = await store.decideCut(seed.subject.id, seed.revisionId, job.id, decision);
    assert.equal(written?.decision?.status, "Changes requested", "the cut must store its feedback");
    return { seed, job };
  });
  const ids = [seeded.seed.subject.id, seeded.seed.revisionId, seeded.job.id];

  const expected = await source.readCutReview(...ids);
  assert.deepEqual(expected.decision, decision);
  assert.equal(expected.canDecide, false, "a decided cut may not be decided twice");

  const recorded = recordsOf(records, "previewDecision");
  assert.equal(recorded.length, 1, "one recorded decision is one previewDecision record");
  assert.deepEqual(recorded[0].row, {
    jobId: seeded.job.id,
    status: "Changes requested",
    note: "Hold the result longer",
    positionMs: 12_340,
  });

  const restored = await target.readCutReview(...ids);
  assert.deepEqual(restored, expected);
  assert.deepEqual(restored.decision, decision);
  assert.deepEqual(await target.decideCut(...ids, approvedDecision), conflict);
}

/** AC-5 */
async function readNarrationKeepsTheSelectedTake(open) {
  const { source, target, seeded } = await roundTrip(open, async (store) => {
    const seed = await previewSeed(store, { title: "Selected takes" });
    const hook = await readyTake(store, seed, "Hook");
    const result = await readyTake(store, seed, "Result", { seed: 43 });
    const chosenHook = await store.selectTake(seed.subject.id, seed.revisionId, {
      beat: "Hook",
      takeId: hook.id,
      expected: null,
    });
    assert.equal(chosenHook?.selected?.Hook, hook.id, "the Hook take must be selected");
    const chosenResult = await store.selectTake(seed.subject.id, seed.revisionId, {
      beat: "Result",
      takeId: result.id,
      expected: null,
    });
    assert.equal(chosenResult?.selected?.Result, result.id, "the Result take must be selected");
    return { seed, hook, result };
  });
  const { seed, hook, result } = seeded;

  const expected = await source.readNarration(seed.subject.id, seed.revisionId);
  assert.equal(expected.selected.Hook, hook.id);
  assert.equal(expected.selected.Result, result.id);
  assert.equal(expected.selected.Setup, null, "an unselected beat stays empty");

  const restored = await target.readNarration(seed.subject.id, seed.revisionId);
  assert.deepEqual(restored, expected);
  assert.equal(restored.selected.Hook, hook.id, "the restored view selects the backed-up Hook take");
  assert.equal(restored.selected.Result, result.id);
}

/** AC-6 */
async function readTakeAudioReturnsTheSameRecordings(open) {
  const audio = Buffer.from("synthetic-restored-narration-bytes", "utf8").toString("base64");
  const { source, target, seeded, records } = await roundTrip(open, async (store) => {
    const seed = await previewSeed(store, { title: "Recorded take" });
    const setup = await readyTake(store, seed, "Setup", { audio });
    await readyTake(store, seed, "Change");
    return { seed, setup };
  });
  const { seed, setup } = seeded;

  const expected = await source.readTakeAudio(seed.subject.id, seed.revisionId, setup.id);
  assert.deepEqual(expected, Buffer.from(audio, "base64"), "the source serves its own recording");

  const takes = recordsOf(records, "narrationTake");
  assert.equal(takes.length, 2, "every take is one narrationTake record");
  assert.deepEqual(
    takes.map((take) => take.row.state),
    ["ready", "ready"],
  );
  // The recording travels once, and only the take that holds bytes carries them.
  assert.deepEqual(
    takes.map((take) => take.row.audioBase64),
    [audio, TINY_AUDIO],
  );

  const restored = await target.readTakeAudio(seed.subject.id, seed.revisionId, setup.id);
  assert.equal(Buffer.isBuffer(restored), true, "a restored audio read is raw bytes");
  assert.deepEqual(restored, expected);
  assert.deepEqual(restored.toString("base64"), audio);
}

/** AC-7 */
async function listMediaReportsThePromotedClip(open) {
  const { source, target, seeded } = await roundTrip(open, async (store) => {
    const seed = await perBeatStills(store, { title: "Promoted clip backup" });
    const { job } = await readyBeatMotion(store, seed, "Hook");
    const view = await store.chooseMotion(
      seed.subject.id,
      seed.revisionId,
      job.id,
      chooseUse(seed.stills.Hook),
    );
    assert.ok(view !== null && view.conflict !== true, "the clip must promote");
    return { seed, job, generatedId: view.slots.Hook };
  });
  const { seed, job, generatedId } = seeded;

  const expected = await source.listMedia(seed.subject.id);
  const derived = expected.find((asset) => asset.generated !== undefined);
  assert.equal(derived?.id, generatedId, "the seed promoted exactly one derived asset");
  assert.deepEqual(derived.generated, {
    jobId: job.id,
    sourceAssetId: seed.stills.Hook,
    revisionId: seed.revisionId,
    beat: "Hook",
    workflow: "wan22-i2v-v1",
  });

  const restored = await target.listMedia(seed.subject.id);
  assert.deepEqual(restored, expected);
  const promoted = restored.find((asset) => asset.id === generatedId);
  assert.equal(promoted.generated?.jobId, job.id, "the restored clip keeps its provenance");
  assert.deepEqual(promoted.generated, derived.generated);
  assert.equal(
    restored.filter((asset) => asset.generated !== undefined).length,
    1,
    "an import never becomes derived by the restore",
  );
  // The clip the job promoted is still served from the restored asset.
  assert.deepEqual(
    await target.readMotionBytes(seed.subject.id, seed.revisionId, job.id, "clip"),
    await source.readMotionBytes(seed.subject.id, seed.revisionId, job.id, "clip"),
  );
}

/** AC-8 */
async function runningRenderExportsInterruptedAndReadsInterrupted(open) {
  const { source, target, seeded, records } = await roundTrip(open, async (store) => {
    const seed = await renderSeed(store, { title: "Running render backup" });
    const job = await store.queueRender(seed.subject.id, seed.revisionId, seed.slots);
    assert.equal(job.state, "queued");
    const claim = await store.claimRender();
    assert.equal(claim?.id, job.id, "the queued render job must be claimed");
    const reported = await store.reportRender(job.id, claim.lease, 50);
    assert.equal(reported.state, "running", "a reported step keeps the job running");
    assert.equal(reported.progress, 50);
    return { seed, job };
  });
  const { seed, job } = seeded;

  const renderJobs = recordsOf(records, "renderJob");
  assert.equal(renderJobs.length, 1, "one admitted job is one renderJob record");
  assert.equal(renderJobs[0].row.state, "interrupted", "a running job is written as interrupted");
  assert.equal(renderJobs[0].row.progress, 50, "its last progress travels with it");
  assert.equal("lease" in renderJobs[0].row, false, "no record carries a lease");
  assert.equal("leaseExpiresAt" in renderJobs[0].row, false, "no record carries a lease deadline");

  const live = await source.readRender(seed.subject.id, seed.revisionId);
  assert.equal(live.job.state, "running", "the source still reads its live attempt");

  const restored = await target.readRender(seed.subject.id, seed.revisionId);
  assert.equal(restored.job.state, "interrupted", "the restored job reads as interrupted");
  assert.equal(restored.job.progress, 50, "with the progress it was interrupted at");
  assert.equal(restored.job.id, job.id);
  assert.deepEqual(restored.job.slots, seed.slots);
  assert.equal(restored.job.receipt, null);
}

/** AC-9 */
async function claimRenderReclaimsTheRestoredInterruptedJob(open) {
  const { target, seeded } = await roundTrip(open, async (store) => {
    const seed = await renderSeed(store, { title: "Reclaimed render backup" });
    const job = await store.queueRender(seed.subject.id, seed.revisionId, seed.slots);
    const claim = await store.claimRender();
    assert.equal(claim?.id, job.id);
    const reported = await store.reportRender(job.id, claim.lease, 50);
    assert.equal(reported.progress, 50);
    return { seed, job, lease: claim.lease };
  });
  const { seed, job, lease } = seeded;

  const claimed = await target.claimRender();
  assert.ok(claimed !== null, "a restored interrupted render job is claimed again");
  assert.equal(claimed.id, job.id, "the next claim takes the restored job");
  assert.notEqual(claimed.lease, lease, "the reclaimed attempt issues its own lease");
  assert.match(claimed.lease, /^[0-9a-f-]{36}$/);
  assert.equal(claimed.version, 1);
  assert.deepEqual(claimed.slots, seed.slots, "the frozen slots travel unchanged");

  const after = await target.readRender(seed.subject.id, seed.revisionId);
  assert.equal(after.job.state, "running", "the job is running under the new claim");
  assert.equal(after.job.progress, 0, "a fresh attempt restarts at zero progress");
  assert.equal(await target.claimRender(), null, "the claimed job is no longer claimable");
}

/** AC-10 */
async function claimTakeSkipsARestoredInterruptedTake(open) {
  const { target, seeded, records } = await roundTrip(open, async (store) => {
    const seed = await previewSeed(store, { title: "Interrupted take backup" });
    const request = queueRequest(seed, "Hook", { voice: "C3", speed: 80 });
    const queued = await store.queueTake(seed.subject.id, seed.revisionId, request);
    assert.deepEqual(queued.takes.map((take) => take.state), ["queued"]);
    const claim = await store.claimTake();
    assert.equal(claim?.id, request.id, "the queued take must be claimed");
    return { seed, request, takeId: request.id };
  });
  const { seed, takeId } = seeded;

  const takes = recordsOf(records, "narrationTake");
  assert.equal(takes.length, 1);
  assert.equal(takes[0].row.speed, 80);
  assert.equal(takes[0].row.state, "interrupted", "a running take is written as interrupted");
  assert.equal(takes[0].row.audioBase64, null, "an unfinished take carries no recording");

  assert.equal(await target.claimTake(), null, "an interrupted take is never claimed again");
  const restored = await target.readNarration(seed.subject.id, seed.revisionId);
  assert.equal(restored.takes[0].speed, 80);
  assert.deepEqual(
    restored.takes.map((take) => [take.id, take.state]),
    [[takeId, "interrupted"]],
  );
  assert.deepEqual(restored.selected, {
    Hook: null,
    Setup: null,
    Change: null,
    Result: null,
    Takeaway: null,
  });
}

/** AC-11 */
async function queuedPreviewStaysQueuedAndIsClaimed(open) {
  const { target, seeded, records } = await roundTrip(open, async (store) => {
    const seed = await previewSeed(store, { title: "Queued preview backup" });
    const body = queueBody(seed, { kind: "silent" });
    const job = await store.queuePreview(seed.subject.id, seed.revisionId, body);
    assert.equal(job.state, "queued");
    return { seed, job };
  });
  const { seed, job } = seeded;

  const previewJobs = recordsOf(records, "previewJob");
  assert.equal(previewJobs.length, 1);
  assert.equal(previewJobs[0].row.state, "queued", "a queued job stays queued");

  const claimed = await target.claimPreview();
  assert.ok(claimed !== null, "the restored queued job is claimable");
  assert.equal(claimed.id, job.id);
  assert.equal(claimed.version, 1);
  assert.equal(claimed.revisionId, seed.revisionId);
  assert.deepEqual(claimed.visuals, seed.visuals);
  assert.deepEqual(claimed.soundtrack, { kind: "silent" });
  assert.deepEqual(claimed.board.style, "Color");
  // The manifest resolves the restored media: the one PNG every beat holds.
  assert.deepEqual(claimed.inputs, [
    { source: "media", id: seed.assets[PNG].id, mime: PNG, bytes: decodedLength(PNG) },
  ]);
  assert.equal(await target.claimPreview(), null, "a live attempt is not claimed twice");
}

/** AC-12 */
async function runningPreviewExportsInterruptedAndIsReclaimed(open) {
  const { target, seeded, records } = await roundTrip(open, async (store) => {
    const seed = await previewSeed(store, { title: "Running preview backup" });
    const body = queueBody(seed, { kind: "silent" });
    const job = await store.queuePreview(seed.subject.id, seed.revisionId, body);
    const claim = await store.claimPreview();
    assert.equal(claim?.id, job.id, "the queued preview must be claimed");
    return { seed, job, lease: claim.lease, board: claim.board };
  });
  const { seed, job, lease, board } = seeded;

  const previewJobs = recordsOf(records, "previewJob");
  assert.equal(previewJobs.length, 1);
  assert.equal(previewJobs[0].row.state, "interrupted", "a running job is written as interrupted");
  assert.equal(
    JSON.stringify(records).includes(lease),
    false,
    "the source lease appears nowhere in the archive",
  );

  const claimed = await target.claimPreview();
  assert.ok(claimed !== null, "a restored interrupted preview job is claimed again");
  assert.equal(claimed.id, job.id);
  assert.notEqual(claimed.lease, lease, "the reclaimed attempt issues its own lease");
  assert.deepEqual(claimed.visuals, job.visuals);
  assert.deepEqual(claimed.soundtrack, job.soundtrack);
  assert.deepEqual(claimed.board, board, "the frozen board travels with the job");
}

/** AC-13 */
async function runningMotionExportsInterruptedAndIsNotClaimed(open) {
  const { target, seeded, records } = await roundTrip(open, async (store) => {
    const seed = await motionSeed(store, { title: "Running motion backup" });
    const body = motionBody(seed, "Hook");
    const job = await store.queueMotion(seed.subject.id, seed.revisionId, body);
    assert.equal(job.state, "queued");
    const claim = await store.claimMotion();
    assert.equal(claim?.id, job.id, "the queued motion job must be claimed");
    return { seed, job };
  });
  const { seed, job } = seeded;

  const motionJobs = recordsOf(records, "motionJob");
  assert.equal(motionJobs.length, 1);
  assert.equal(motionJobs[0].row.state, "interrupted", "a running motion job is written as interrupted");
  assert.equal("lease" in motionJobs[0].row, false, "no record carries a lease");

  assert.equal(await target.claimMotion(), null, "a restored interrupted motion job is never claimed");
  const view = await target.readMotion(seed.subject.id, seed.revisionId);
  assert.deepEqual(
    view.jobs.map((entry) => [entry.id, entry.state]),
    [[job.id, "interrupted"]],
  );
}

/** AC-14 */
async function claimedRenderLeaseNeverReachesTheArchive(open) {
  const source = await open();
  const seed = await renderSeed(source, { title: "Lease secrecy" });
  const job = await source.queueRender(seed.subject.id, seed.revisionId, seed.slots);
  const claim = await source.claimRender();
  assert.equal(claim?.id, job.id, "the queued render job must be claimed");
  assert.match(claim.lease, /^[0-9a-f-]{36}$/, "a claim carries a fresh lease value");
  // The live lease is readable by the store's own lookup, so the claim was real.
  assert.equal((await source.readRender(seed.subject.id, seed.revisionId)).job.state, "running");

  const records = await exportRecords(source);
  const renderJobs = recordsOf(records, "renderJob");
  assert.equal(renderJobs.length, 1);
  assert.equal(JSON.stringify(records).includes(claim.lease), false, "the lease value is absent");
  assert.equal(
    records.some((record) => Object.keys(record.row).includes("lease")),
    false,
    "no record row carries a lease key",
  );
  assert.equal(
    records.some((record) => Object.keys(record.row).includes("leaseExpiresAt")),
    false,
    "no record row carries a lease deadline key",
  );
  assert.equal(
    renderJobs[0].row.state,
    "interrupted",
    "the running job is archived as interrupted instead of with its lease",
  );
}

/** AC-15 */
async function replayedPreviewRequestAnswersItsRestoredJob(open) {
  const { target, seeded } = await roundTrip(open, async (store) => {
    const seed = await previewSeed(store, { title: "Replayed after restore" });
    const body = queueBody(seed, { kind: "silent" });
    const job = await store.queuePreview(seed.subject.id, seed.revisionId, body);
    assert.equal(job.state, "queued");
    return { seed, body, job };
  });
  const { seed, body, job } = seeded;

  const replayed = await target.queuePreview(seed.subject.id, seed.revisionId, { ...body });
  assert.deepEqual(replayed, job, "the replayed request answers the job it created before");
  assert.equal(replayed.id, job.id);
  // The restored request identity is real: a changed body under it conflicts.
  assert.deepEqual(
    await target.queuePreview(seed.subject.id, seed.revisionId, {
      ...body,
      soundtrack: { kind: "wav", assetId: seed.audioId },
    }),
    conflict,
    "a changed body under the restored request id conflicts",
  );
  // The changed soundtrack still queues under its own request id, so the
  // restored request id was the conflict.
  const wavJob = await target.queuePreview(
    seed.subject.id,
    seed.revisionId,
    queueBody(seed, { kind: "wav", assetId: seed.audioId }),
  );
  assert.notEqual(wavJob.id, job.id);
  assert.deepEqual((await target.readPreview(seed.subject.id, seed.revisionId)).latest, wavJob);
}

/**
 * A restored queued render job keeps its queued state: the archive is not the
 * only input a job's state travels through, and the claim order follows the
 * creation time the record carries.
 */
async function queuedRenderStaysQueued(open) {
  const { target, seeded, records } = await roundTrip(open, async (store) => {
    const seed = await renderSeed(store, { title: "Queued render backup" });
    const job = await store.queueRender(seed.subject.id, seed.revisionId, seed.slots);
    return { seed, job };
  });
  const { seed, job } = seeded;

  const renderJobs = recordsOf(records, "renderJob");
  assert.equal(renderJobs.length, 1);
  assert.equal(renderJobs[0].row.state, "queued");
  assert.equal(renderJobs[0].row.progress, 0);
  assert.equal(renderJobs[0].row.receipt, null);

  const read = await target.readRender(seed.subject.id, seed.revisionId);
  assert.deepEqual(read.job, job, "a queued job restores exactly as it was archived");
  const claimed = await target.claimRender();
  assert.equal(claimed?.id, job.id, "the restored queued job is the next one claimed");
}

/**
 * A ready motion candidate keeps its clip bytes in a motionCandidate record,
 * so a restored ready job still serves the clip it was archived with.
 */
async function readyMotionCandidateRestoresItsBytes(open) {
  const { source, target, seeded, records } = await roundTrip(open, async (store) => {
    const seed = await motionSeed(store, { title: "Ready motion candidate" });
    const body = motionBody(seed, "Change", { seed: 11 });
    const queued = await store.queueMotion(seed.subject.id, seed.revisionId, body);
    const claim = await store.claimMotion();
    assert.equal(claim?.id, queued.id);
    const ready = await store.finishMotion(queued.id, {
      lease: claim.lease,
      clipBase64: MOTION_CLIP,
    });
    assert.equal(ready.state, "ready");
    return { seed, job: ready };
  });
  const { seed, job } = seeded;

  const candidates = recordsOf(records, "motionCandidate");
  assert.equal(candidates.length, 1, "one ready candidate is one motionCandidate record");
  assert.equal(candidates[0].row.jobId, job.id);
  assert.equal(candidates[0].row.bytesBase64, MOTION_CLIP);
  assert.equal(recordsOf(records, "motionJob")[0].row.state, "ready");

  const expected = await source.readMotionBytes(seed.subject.id, seed.revisionId, job.id, "clip");
  assert.equal(expected.toString("base64"), MOTION_CLIP);
  assert.deepEqual(
    await target.readMotionBytes(seed.subject.id, seed.revisionId, job.id, "clip"),
    expected,
  );
  assert.deepEqual((await target.readMotion(seed.subject.id, seed.revisionId)).jobs, [job]);
  assert.equal(await target.claimMotion(), null, "a ready candidate is never claimed again");
}

/**
 * A ready preview job keeps both of its artifacts in previewArtifact records,
 * so the restored job serves the exact MP4 and captions it was archived with.
 */
async function readyPreviewArtifactsRestoreTheirBytes(open) {
  const pair = markerPair("R");
  const { source, target, seeded, records } = await roundTrip(open, async (store) => {
    const seed = await previewSeed(store, { title: "Ready preview artifacts" });
    const body = queueBody(seed, { kind: "silent" });
    const job = await store.queuePreview(seed.subject.id, seed.revisionId, body);
    const claim = await store.claimPreview();
    assert.equal(claim?.id, job.id);
    const ready = await store.finishPreview(job.id, {
      lease: claim.lease,
      mp4: pair.mp4,
      vtt: pair.vtt,
    });
    assert.equal(ready.state, "ready");
    return { seed, job: ready };
  });
  const { seed, job } = seeded;

  const artifacts = recordsOf(records, "previewArtifact");
  assert.deepEqual(
    artifacts.map((record) => [record.row.kind, record.row.jobId]),
    [
      ["video", job.id],
      ["captions", job.id],
    ],
  );
  assert.equal(recordsOf(records, "previewJob")[0].row.state, "ready");

  for (const kind of ["video", "captions"]) {
    const expected = await source.readPreviewMedia(seed.subject.id, seed.revisionId, job.id, kind);
    assert.deepEqual(
      await target.readPreviewMedia(seed.subject.id, seed.revisionId, job.id, kind),
      expected,
      `the restored ${kind} artifact is the archived one`,
    );
  }
  assert.deepEqual((await target.readPreview(seed.subject.id, seed.revisionId)).lastReady, job);
}

/**
 * Insertion order is observable on both job types: a row admitted after a
 * restore sorts after every restored row, so a claim still takes the older one.
 */
async function newRowsSortAfterRestoredRows(open) {
  const { target, seeded } = await roundTrip(open, async (store) => {
    const preview = await previewSeed(store, { title: "Ordered preview after restore" });
    const previewJob = await store.queuePreview(
      preview.subject.id,
      preview.revisionId,
      queueBody(preview, { kind: "silent" }),
    );
    assert.equal(previewJob.state, "queued");
    const motion = await motionSeed(store, { title: "Ordered motion after restore" });
    const motionJob = await store.queueMotion(
      motion.subject.id,
      motion.revisionId,
      motionBody(motion, "Hook"),
    );
    assert.equal(motionJob.state, "queued");
    return { preview, previewJob, motion, motionJob };
  });
  const { preview, previewJob, motion, motionJob } = seeded;

  // A restored preview job is claimed before one queued after the restore.
  const laterPreview = await target.queuePreview(
    preview.subject.id,
    preview.revisionId,
    queueBody(preview, { kind: "wav", assetId: preview.audioId }),
  );
  assert.notEqual(laterPreview.id, previewJob.id);
  const claimedPreview = await target.claimPreview();
  assert.equal(claimedPreview?.id, previewJob.id, "the restored preview job is claimed first");
  assert.deepEqual(
    (await target.readPreview(preview.subject.id, preview.revisionId)).latest,
    laterPreview,
    "the preview job queued after the restore is the latest one",
  );

  // The same holds for motion jobs: the restored queued one is claimed first.
  const laterMotion = await target.queueMotion(
    motion.subject.id,
    motion.revisionId,
    motionBody(motion, "Setup"),
  );
  assert.notEqual(laterMotion.id, motionJob.id);
  assert.deepEqual(
    (await target.readMotion(motion.subject.id, motion.revisionId)).jobs.map((job) => job.id),
    [motionJob.id, laterMotion.id],
    "a motion job queued after a restore reads after the restored ones",
  );
  assert.equal(
    (await target.claimMotion())?.id,
    motionJob.id,
    "the restored queued motion job is claimed before the later one",
  );
}

/**
 * Preview jobs are archived in one insertion order across the whole store: two
 * topics whose jobs were queued in the reverse of the order the topics were
 * created restore so the first queued job is still the first one claimed.
 */
async function previewJobsRestoreInGlobalInsertionOrder(open) {
  const { target, seeded, records } = await roundTrip(open, async (store) => {
    const older = await previewSeed(store, { title: "Older preview topic" });
    const newer = await previewSeed(store, { title: "Newer preview topic" });
    // The topic created second queues its job first, so topic order and
    // insertion order disagree.
    const newerJob = await store.queuePreview(
      newer.subject.id,
      newer.revisionId,
      queueBody(newer, { kind: "silent" }),
    );
    const olderJob = await store.queuePreview(
      older.subject.id,
      older.revisionId,
      queueBody(older, { kind: "silent" }),
    );
    assert.equal(newerJob.state, "queued");
    assert.equal(olderJob.state, "queued");
    return { older, newer, newerJob, olderJob };
  });
  const { older, newer, newerJob, olderJob } = seeded;

  assert.deepEqual(
    recordsOf(records, "previewJob").map((record) => record.row.id),
    [newerJob.id, olderJob.id],
    "the archive carries the jobs in the order they were queued, not by topic",
  );

  const first = await target.claimPreview();
  assert.equal(first?.id, newerJob.id, "the first queued job is claimed first after a restore");
  const second = await target.claimPreview();
  assert.equal(second?.id, olderJob.id, "the job queued second is claimed second");
  assert.equal(await target.claimPreview(), null, "no other preview job is claimable");
  assert.deepEqual(
    (await target.readPreview(newer.subject.id, newer.revisionId)).latest?.id,
    newerJob.id,
  );
  assert.deepEqual(
    (await target.readPreview(older.subject.id, older.revisionId)).latest?.id,
    olderJob.id,
  );
}

/**
 * Motion jobs keep the same global insertion order: a job queued before
 * another, whatever their topics, is the claim the worker receives first.
 */
async function motionJobsRestoreInGlobalInsertionOrder(open) {
  const { target, seeded, records } = await roundTrip(open, async (store) => {
    const older = await motionSeed(store, { title: "Older motion topic" });
    const newer = await motionSeed(store, { title: "Newer motion topic" });
    const newerJob = await store.queueMotion(
      newer.subject.id,
      newer.revisionId,
      motionBody(newer, "Hook"),
    );
    const olderJob = await store.queueMotion(
      older.subject.id,
      older.revisionId,
      motionBody(older, "Hook"),
    );
    assert.equal(newerJob.state, "queued");
    assert.equal(olderJob.state, "queued");
    return { older, newer, newerJob, olderJob };
  });
  const { newer, older, newerJob, olderJob } = seeded;

  assert.deepEqual(
    recordsOf(records, "motionJob").map((record) => record.row.id),
    [newerJob.id, olderJob.id],
    "the archive carries the motion jobs in the order they were queued",
  );

  const first = await target.claimMotion();
  assert.equal(first?.id, newerJob.id, "the first queued motion job is claimed first");
  const second = await target.claimMotion();
  assert.equal(second?.id, olderJob.id, "the job queued second is claimed second");
  assert.equal(await target.claimMotion(), null, "no other motion job is claimable");
  // The restored view of each topic reads its own job.
  assert.deepEqual(
    (await target.readMotion(newer.subject.id, newer.revisionId)).jobs.map((job) => job.id),
    [newerJob.id],
  );
  assert.deepEqual(
    (await target.readMotion(older.subject.id, older.revisionId)).jobs.map((job) => job.id),
    [olderJob.id],
  );
}

/**
 * Restoring a whole archive and then archiving again yields the same records,
 * so no restored row loses or reshapes a field on the way through.
 */
async function restoredStoreExportsTheSameRecords(open) {
  const { target, records } = await roundTrip(open, richSeed);
  assert.deepEqual(await exportRecords(target), records);
}

/**
 * Every exported record of one installation holding a row of every type
 * encodes into an archive the codec and its validator accept: exact row keys,
 * canonical base64 bytes, UTC timestamps, grouped types and satisfied
 * references.
 */
async function exportedRecordsFormAValidArchive(open) {
  const source = await open();
  await source.createBrand({ name: "Synthetic brand", voice: "Calm.", readers: "", examples: [], avoidWords: [], avoidTopics: "" });
  await richSeed(source);
  const records = await exportRecords(source);
  const summary = await summarizeBackup(encodeBackup(iterate(records), CREATED_AT));
  assert.equal(summary.format, "VeyraBackup/1");
  assert.equal(summary.createdAt, CREATED_AT.toISOString());
  assert.equal(summary.records, records.length);
  assert.deepEqual(summary.counts, tally(records));
  assert.deepEqual(Object.keys(summary.counts), [...BACKUP_RECORD_TYPES]);
  for (const type of BACKUP_RECORD_TYPES) {
    assert.ok(summary.counts[type] > 0, `a rich installation must export at least one ${type}`);
  }
}

/**
 * The export snapshots the media and jobs when iteration starts: an asset
 * imported and a job admitted after the first record was pulled are absent
 * from that export and present in the next one.
 */
async function snapshotCoversMediaAndJobsWhenIterationStarts(open) {
  const source = await open();
  const seed = await previewSeed(source, { title: "Snapshot boundary" });
  const iterator = source.exportBackup()[Symbol.asyncIterator]();
  const first = await iterator.next();
  assert.equal(first.value.type, "topic", "the first record is a topic");
  // A media import and a preview job admitted after the snapshot was taken.
  const late = await source.importMedia(seed.subject.id, mediaOf(JPEG, "late.jpg"));
  const lateJob = await source.queuePreview(
    seed.subject.id,
    seed.revisionId,
    queueBody(seed, { kind: "wav", assetId: seed.audioId }),
  );
  assert.equal(lateJob.state, "queued");
  const rest = [];
  for (;;) {
    const next = await iterator.next();
    if (next.done) break;
    rest.push(next.value);
  }
  const records = [first.value, ...rest];
  assert.equal(
    records.some((record) => record.type === "media" && record.row.id === late.id),
    false,
    "a media import after iteration started must not appear in that export",
  );
  assert.equal(
    records.some((record) => record.type === "previewJob" && record.row.id === lateJob.id),
    false,
    "a job admitted after iteration started must not appear in that export",
  );
  // The next export of the same store carries both.
  const after = await exportRecords(source);
  assert.equal(after.some((record) => record.type === "media" && record.row.id === late.id), true);
  assert.equal(after.some((record) => record.type === "previewJob" && record.row.id === lateJob.id), true);
}

/** One installation holding at least one row of every record type. */
async function richSeed(store) {
  const seed = await previewSeed(store, { title: "Rich installation" });
  // A ready take and its selection.
  const take = await readyTake(store, seed, "Hook");
  const chosen = await store.selectTake(seed.subject.id, seed.revisionId, {
    beat: "Hook",
    takeId: take.id,
    expected: null,
  });
  assert.equal(chosen?.selected?.Hook, take.id);
  // A ready preview job with both artifacts, and the request that queued it.
  const pair = markerPair("S");
  const queued = await store.queuePreview(
    seed.subject.id,
    seed.revisionId,
    queueBody(seed, { kind: "silent" }),
  );
  const claim = await store.claimPreview();
  assert.equal(claim?.id, queued.id);
  const ready = await store.finishPreview(queued.id, {
    lease: claim.lease,
    mp4: pair.mp4,
    vtt: pair.vtt,
  });
  assert.equal(ready.state, "ready");
  // A ready motion job with its unpromoted candidate clip.
  const { job: motionJob } = await eligibleMotion(store, seed);
  // A queued render job on a topic of its own.
  const render = await renderSeed(store, { title: "Rich render" });
  const renderJob = await store.queueRender(render.subject.id, render.revisionId, render.slots);
  assert.equal(renderJob.state, "queued");
  // An approved cut with its recorded decision.
  const cut = await eligibleCut(store, "Rich cut", { pair: markerPair("T") });
  const approved = await store.decideCut(
    cut.seed.subject.id,
    cut.seed.revisionId,
    cut.job.id,
    approvedDecision,
  );
  assert.equal(approved?.canExport, true);
  return { seed, motionJob, render, renderJob, cut };
}

/** The count of records of every type in one export. */
function tally(records) {
  const counts = {};
  for (const type of BACKUP_RECORD_TYPES) counts[type] = 0;
  for (const record of records) counts[record.type] += 1;
  return counts;
}

/** One ready motion job whose clip was never promoted, seeded through the API. */
async function eligibleMotion(store, seed) {
  const body = motionBody(seed, "Hook");
  const queued = await store.queueMotion(seed.subject.id, seed.revisionId, body);
  const claim = await store.claimMotion();
  assert.equal(claim?.id, queued.id);
  const ready = await store.finishMotion(queued.id, {
    lease: claim.lease,
    clipBase64: MOTION_CLIP,
  });
  assert.equal(ready.state, "ready");
  return { body, job: ready };
}

/**
 * A job record naming a revision the archive never carried fails the restore
 * with the fixed reference reason and leaves the store holding no topic.
 */
async function aJobRecordWithAMissingReferenceFailsTheRestore(open) {
  const source = await open();
  const seed = await previewSeed(source, { title: "Damaged archive" });
  await source.queuePreview(seed.subject.id, seed.revisionId, queueBody(seed, { kind: "silent" }));
  const records = await exportRecords(source);
  const tampered = records.map((record) =>
    record.type === "previewJob"
      ? { ...record, row: { ...record.row, revisionId: randomUUID() } }
      : record,
  );

  const target = await open();
  let caught = null;
  try {
    await target.restoreBackup(iterate(tampered));
  } catch (error) {
    caught = error;
  }
  assert.ok(caught instanceof BackupInvalidError, "the restore must reject with the archive error");
  assert.equal(caught.reason, "reference", "the fixed reason names the broken reference");
  assert.deepEqual(await target.list(), [], "a failed restore leaves no topic");
  assert.deepEqual(await target.list(true), []);
}

export const sharedBackupJobCases = [
  ["AC-1", "restored listMedia returns the same names, sizes and rights", listMediaRestoresNamesSizesAndRights],
  ["AC-2", "restored readMedia returns the same slot assignments", readMediaRestoresSlotAssignments],
  ["AC-3", "exportCut of the restored approved cut returns the same MP4 bytes", exportCutReturnsTheSameMp4],
  ["AC-4", "readCutReview returns the recorded cut decision after a restore", readCutReviewReturnsTheRecordedDecision],
  ["AC-5", "readNarration keeps the take selected before the backup", readNarrationKeepsTheSelectedTake],
  ["AC-6", "readTakeAudio returns the same recording bytes", readTakeAudioReturnsTheSameRecordings],
  ["AC-7", "listMedia reports a promoted clip as derived with its provenance", listMediaReportsThePromotedClip],
  ["AC-8", "a running render job exports interrupted and reads interrupted with its progress", runningRenderExportsInterruptedAndReadsInterrupted],
  ["AC-9", "claimRender reclaims the restored interrupted render job", claimRenderReclaimsTheRestoredInterruptedJob],
  ["AC-10", "claimTake never returns a restored interrupted take", claimTakeSkipsARestoredInterruptedTake],
  ["AC-11", "a queued preview job exports queued and is claimed after a restore", queuedPreviewStaysQueuedAndIsClaimed],
  ["AC-12", "a running preview job exports interrupted and is reclaimed after a restore", runningPreviewExportsInterruptedAndIsReclaimed],
  ["AC-13", "a running motion job exports interrupted and is never claimed after a restore", runningMotionExportsInterruptedAndIsNotClaimed],
  ["AC-14", "the claimed render lease appears nowhere in the exported records", claimedRenderLeaseNeverReachesTheArchive],
  ["AC-15", "a repeated queuePreview request answers its restored job", replayedPreviewRequestAnswersItsRestoredJob],
  ["supporting", "a queued render job restores as queued", queuedRenderStaysQueued],
  ["supporting", "a ready motion candidate restores its clip bytes", readyMotionCandidateRestoresItsBytes],
  ["supporting", "a ready preview job restores both artifact bytes", readyPreviewArtifactsRestoreTheirBytes],
  ["supporting", "a job admitted after a restore sorts after every restored row", newRowsSortAfterRestoredRows],
  ["supporting", "preview jobs restore in one insertion order across topics", previewJobsRestoreInGlobalInsertionOrder],
  ["supporting", "motion jobs restore in one insertion order across topics", motionJobsRestoreInGlobalInsertionOrder],
  ["supporting", "a restored store exports the same records again", restoredStoreExportsTheSameRecords],
  ["supporting", "the exported records of a rich installation form a valid archive", exportedRecordsFormAValidArchive],
  ["supporting", "an import or job admitted after iteration starts is absent from that export", snapshotCoversMediaAndJobsWhenIterationStarts],
  ["supporting", "a job record naming an absent revision fails the restore", aJobRecordWithAMissingReferenceFailsTheRestore],
];
