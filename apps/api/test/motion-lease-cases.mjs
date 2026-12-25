/**
 * Shared motion lease, finish and candidate scenarios, run against whichever
 * TOPIC_STORE the memory suite or the PostgreSQL suite opened. Every fixture is
 * built through the public store API and uses synthetic UUIDs, boards and
 * stills; the clips are synthetic too: a structurally complete fast-start MP4
 * (ftyp, moov, mdat) that never holds real footage.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { motionBody, motionSeed } from "./motion-queue-cases.mjs";
import { saveNewVideoHead } from "./narration-store-cases.mjs";
import { paddedMp4, mp4Box, syntheticMp4 } from "./preview-lease-cases.mjs";
import { BEATS, CANONICAL_UUID, JPEG, PNG, mediaOf } from "./preview-store-cases.mjs";
import { conflict } from "./revision-cases.mjs";

/** How long one claimed motion attempt holds its lease without renewal. */
export const MOTION_LEASE_MS = 20 * 60_000;

/** The largest clip a motion job may store, decoded: 10 MiB. */
export const MAX_MOTION_CLIP_BYTES = 10 * 1024 * 1024;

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

/** The exact seven fields of one version 1 motion claim, sorted. */
const CLAIM_FIELDS = ["direction", "id", "image", "lease", "seed", "version", "workflow"];

/** The exact decoded bytes of the synthetic import of one MIME type. */
export const bytesOf = (mime) => Buffer.from(mediaOf(mime).base64, "base64");

/** One structurally complete synthetic clip as canonical base64. */
export const MOTION_CLIP = syntheticMp4().toString("base64");

/** The exact decoded bytes of the synthetic clip. */
export const MOTION_CLIP_BYTES = syntheticMp4();

/** One synthetic clip padded with a trailing free box to exactly `bytes`. */
export const paddedClip = (bytes) => paddedMp4(bytes);

/** One MP4 whose mdat carries no payload beyond its own header. */
const headerOnlyMdat = () => syntheticMp4({ payloads: { mdat: Buffer.alloc(0) } });

/** One MP4 whose first box claims to reach past the end of the file. */
const boxBeyondEnd = () => {
  const bytes = Buffer.from(syntheticMp4());
  bytes.writeUInt32BE(bytes.length + 8, 0);
  return bytes;
};

/** One MP4 whose first box is smaller than its own eight-byte header. */
const tinyBox = () =>
  Buffer.concat([Buffer.from([0, 0, 0, 4]), Buffer.from("ftyp", "latin1"), Buffer.alloc(8)]);

/** One clip payload's byte sequence as canonical base64. */
export const base64Of = (bytes) => Buffer.from(bytes).toString("base64");

/** One seeded topic with one queued motion job for the named beat. */
export async function queuedMotion(store, options = {}) {
  const seed = await motionSeed(store, options);
  const beat = options.beat ?? "Hook";
  const body = motionBody(seed, beat, options.body);
  const job = await store.queueMotion(seed.subject.id, seed.revisionId, body);
  assert.equal(job.state, "queued", `the ${options.title ?? "motion"} job must queue`);
  return { seed, body, job };
}

/** One seeded topic with one motion job claimed under a live lease. */
export async function claimedMotion(store, options = {}) {
  const queued = await queuedMotion(store, options);
  const claim = await store.claimMotion();
  assert.ok(claim !== null, "the queued job must be claimed");
  assert.equal(claim.id, queued.job.id, "the queued job is the one leased");
  return { ...queued, claim };
}

/** AC-1 */
async function idleQueueClaimsNothing(store) {
  assert.equal(await store.claimMotion(), null, "a store with no motion jobs claims nothing");
  assert.equal(await store.claimMotion(), null, "an idle queue stays idle");
  const { seed, job } = await queuedMotion(store, { title: "One queued motion" });
  const claim = await store.claimMotion();
  assert.equal(claim.id, job.id);
  // A live lease is not queued work, so the queue is idle again until another
  // beat admits its own job.
  assert.equal(await store.claimMotion(), null, "a running attempt is never claimed again");
  const other = await store.queueMotion(
    seed.subject.id,
    seed.revisionId,
    motionBody(seed, "Setup"),
  );
  const next = await store.claimMotion();
  assert.equal(next.id, other.id, "the newly queued job is claimed");
  assert.notEqual(next.lease, claim.lease, "each claim issues its own lease");
  assert.equal(await store.claimMotion(), null);
}

/** AC-2 */
async function skipsAndFailsStaleQueuedWork(store, clock) {
  clock.set(Date.UTC(2024, 6, 10, 9));
  const seed = await motionSeed(store, {
    title: "Stale queued motion",
    visuals: [PNG, JPEG, PNG, JPEG, PNG],
  });
  const stale = await store.queueMotion(seed.subject.id, seed.revisionId, motionBody(seed, "Hook"));
  const eligible = await store.queueMotion(
    seed.subject.id,
    seed.revisionId,
    motionBody(seed, "Setup", { direction: "  Push in slowly.  ", seed: 7 }),
  );
  // The still the Hook job froze is replaced before the worker claims anything,
  // so the queued Hook job no longer describes the saved board.
  const replacement = await store.importMedia(seed.subject.id, mediaOf(PNG, "replacement.png"));
  const moved = await store.setMedia(seed.subject.id, seed.revisionId, {
    slot: "Hook",
    assetId: replacement.id,
  });
  assert.equal(moved.slots.Hook, replacement.id);

  const claim = await store.claimMotion();
  assert.ok(claim !== null, "the eligible job must still be claimed");
  assert.equal(claim.id, eligible.id, "the oldest eligible job is leased");
  // The claim carries the exact frozen inputs and the exact stored still.
  assert.deepEqual(Object.keys(claim).sort(), CLAIM_FIELDS);
  assert.match(claim.lease, CANONICAL_UUID);
  assert.deepEqual(claim, {
    version: 1,
    id: eligible.id,
    lease: claim.lease,
    workflow: "wan22-i2v-v1",
    direction: "Push in slowly.",
    seed: 7,
    image: { mime: JPEG, base64: mediaOf(JPEG).base64 },
  });
  // The stale job was failed rather than leased, and the eligible one runs.
  assert.deepEqual((await store.readMotion(seed.subject.id, seed.revisionId)).jobs, [
    { ...stale, state: "failed" },
    { ...eligible, state: "running" },
  ]);
  assert.equal(await store.claimMotion(), null, "neither job is claimable now");

  // The other admission rules are rechecked the same way: a queued job of an
  // archived topic and one behind a superseded head are failed, never leased.
  const archived = await motionSeed(store, { title: "Archived queued motion" });
  const archivedJob = await store.queueMotion(
    archived.subject.id,
    archived.revisionId,
    motionBody(archived, "Hook"),
  );
  await store.patchTopic(archived.subject.id, { archived: true });
  const superseded = await motionSeed(store, { title: "Superseded queued motion" });
  const supersededJob = await store.queueMotion(
    superseded.subject.id,
    superseded.revisionId,
    motionBody(superseded, "Hook"),
  );
  const head = await saveNewVideoHead(store, superseded);
  assert.notEqual(head, superseded.revisionId);
  assert.equal(
    await store.claimMotion(),
    null,
    "a queued job of an archived topic or of a superseded head is failed, not leased",
  );
  assert.deepEqual((await store.readMotion(archived.subject.id, archived.revisionId)).jobs, [
    { ...archivedJob, state: "failed" },
  ]);
  assert.deepEqual((await store.readMotion(superseded.subject.id, superseded.revisionId)).jobs, [
    { ...supersededJob, state: "failed" },
  ]);
}

/**
 * The oldest eligible job is leased even when a younger one is queued ahead of
 * it in another beat: insertion order, not beat order, decides.
 */
async function oldestEligibleJobIsLeased(store, clock) {
  clock.set(Date.UTC(2024, 6, 10, 12));
  const seed = await motionSeed(store, { title: "Oldest first" });
  const hook = await store.queueMotion(seed.subject.id, seed.revisionId, motionBody(seed, "Hook"));
  const setup = await store.queueMotion(seed.subject.id, seed.revisionId, motionBody(seed, "Setup"));
  const first = await store.claimMotion();
  assert.equal(first.id, hook.id, "the oldest queued job is leased first");
  assert.equal(first.image.mime, PNG);
  assert.equal(first.image.base64, mediaOf(PNG).base64);
  const second = await store.claimMotion();
  assert.equal(second.id, setup.id, "the next oldest queued job is leased next");
  assert.equal(second.image.mime, JPEG);
  assert.notEqual(second.lease, first.lease);
  assert.equal(await store.claimMotion(), null);
}

/** AC-3 */
async function concurrentClaimsGrantOneLease(store, clock) {
  clock.set(Date.UTC(2024, 6, 11, 9));
  const { seed, job } = await queuedMotion(store, { title: "One lease per job" });
  const results = await Promise.all([store.claimMotion(), store.claimMotion()]);
  const winners = results.filter((claim) => claim !== null);
  assert.equal(winners.length, 1, "one queued job is granted to one claim only");
  assert.equal(results.filter((claim) => claim === null).length, 1);
  assert.equal(winners[0].id, job.id);
  assert.match(winners[0].lease, CANONICAL_UUID);
  // The leased attempt is running and no claim can start it again.
  assert.equal(await store.claimMotion(), null);
  assert.deepEqual((await store.readMotion(seed.subject.id, seed.revisionId)).jobs, [
    { ...job, state: "running" },
  ]);
}

/** AC-4 */
async function runningUntilTheBoundary(store, clock) {
  clock.set(Date.UTC(2024, 6, 12, 9));
  const { seed, job } = await claimedMotion(store, { title: "Lease boundary" });
  assert.deepEqual((await store.readMotion(seed.subject.id, seed.revisionId)).jobs, [
    { ...job, state: "running" },
  ]);
  // One millisecond before the deadline the attempt still runs.
  clock.advance(MOTION_LEASE_MS - 1);
  assert.deepEqual(
    (await store.readMotion(seed.subject.id, seed.revisionId)).jobs,
    [{ ...job, state: "running" }],
    "a millisecond before its deadline the attempt is still running",
  );
  // The deadline is reached, not passed: at exactly twenty minutes the
  // attempt projects as interrupted, and no lease ever leaves storage.
  clock.advance(1);
  const expired = await store.readMotion(seed.subject.id, seed.revisionId);
  assert.deepEqual(expired.jobs, [{ ...job, state: "interrupted" }]);
  assert.deepEqual(Object.keys(expired.jobs[0]).sort(), JOB_FIELDS);
  for (const hidden of ["lease", "leaseExpiresAt", "requestId", "requestKey", "seq", "topicId"]) {
    assert.equal(hidden in expired.jobs[0], false, `${hidden} must stay private`);
  }
  // A newer attempt of another beat keeps its own full lease.
  const next = await queueAndClaimSecondBeat(store, seed);
  assert.equal(
    (await store.readMotion(seed.subject.id, seed.revisionId)).jobs.filter(
      (row) => row.state === "running",
    ).length,
    1,
    "one expired attempt does not affect another beat's lease",
  );
  assert.equal(next.claim.id, next.job.id);
}

/** A second beat queued and claimed on the same revision while the first runs. */
async function queueAndClaimSecondBeat(store, seed) {
  const job = await store.queueMotion(seed.subject.id, seed.revisionId, motionBody(seed, "Setup"));
  assert.equal(job.state, "queued");
  const claim = await store.claimMotion();
  assert.equal(claim.id, job.id);
  return { job, claim };
}

/** AC-5 */
async function queueAndClaimReconcileExpiredWork(store, clock) {
  clock.set(Date.UTC(2024, 6, 13, 9));
  const { seed, job: first, claim: firstClaim } = await claimedMotion(store, {
    title: "Reconciled motion",
  });
  // Twenty minutes later the beat admits a fresh deliberate request without any
  // readMotion in between: the expired attempt was reconciled as interrupted.
  clock.advance(MOTION_LEASE_MS);
  const second = await store.queueMotion(seed.subject.id, seed.revisionId, motionBody(seed, "Hook"));
  assert.notEqual(second.id, first.id, "a fresh request is its own job");
  assert.equal(second.state, "queued");
  assert.deepEqual((await store.readMotion(seed.subject.id, seed.revisionId)).jobs, [
    { ...first, state: "interrupted" },
    second,
  ]);
  // The second attempt runs out its own lease, and claimMotion reconciles that
  // without a read as well: nothing queued is left, so nothing is claimed.
  const secondClaim = await store.claimMotion();
  assert.equal(secondClaim.id, second.id);
  clock.advance(MOTION_LEASE_MS);
  assert.equal(await store.claimMotion(), null, "an expired attempt is not claimable work");
  assert.deepEqual((await store.readMotion(seed.subject.id, seed.revisionId)).jobs, [
    { ...first, state: "interrupted" },
    { ...second, state: "interrupted" },
  ]);
  assert.notEqual(firstClaim.lease, secondClaim.lease, "each attempt held its own lease");
}

/** AC-6 */
async function finishRequiresTheLiveLease(store, clock) {
  clock.set(Date.UTC(2024, 6, 15, 9));
  const { seed, job, claim } = await claimedMotion(store, { title: "Lease guard" });
  // A lease that is not this attempt's own conflicts and leaves it running.
  assert.deepEqual(
    await store.finishMotion(job.id, { lease: randomUUID(), clipBase64: MOTION_CLIP }),
    conflict,
    "another lease can never finish the attempt",
  );
  assert.deepEqual((await store.readMotion(seed.subject.id, seed.revisionId)).jobs, [
    { ...job, state: "running" },
  ]);
  // A millisecond before its deadline the attempt's own lease still finishes.
  clock.advance(MOTION_LEASE_MS - 1);
  assert.deepEqual(
    await store.finishMotion(job.id, { lease: claim.lease, clipBase64: MOTION_CLIP }),
    { ...job, state: "ready" },
    "a lease one millisecond before its deadline is live",
  );

  // A second attempt runs out its lease without any read in between: the same
  // lease conflicts and stores nothing.
  const second = await queueAndClaimSecondBeat(store, seed);
  clock.advance(MOTION_LEASE_MS);
  assert.deepEqual(
    await store.finishMotion(second.job.id, {
      lease: second.claim.lease,
      clipBase64: MOTION_CLIP,
    }),
    conflict,
    "an expired lease conflicts even before any read",
  );
  assert.deepEqual(
    await store.finishMotion(second.job.id, { lease: second.claim.lease, clipBase64: null }),
    conflict,
    "a failure report from an expired lease conflicts as well",
  );
  assert.deepEqual((await store.readMotion(seed.subject.id, seed.revisionId)).jobs, [
    { ...job, state: "ready" },
    { ...second.job, state: "interrupted" },
  ]);
}

/** AC-7 */
async function concurrentFinishesYieldOneTerminal(store, clock) {
  clock.set(Date.UTC(2024, 6, 16, 9));
  const { seed, job, claim } = await claimedMotion(store, { title: "One terminal finish" });
  const results = await Promise.all([
    store.finishMotion(job.id, { lease: claim.lease, clipBase64: MOTION_CLIP }),
    store.finishMotion(job.id, { lease: claim.lease, clipBase64: null }),
  ]);
  const terminal = results.filter((result) => result.conflict !== true);
  assert.equal(terminal.length, 1, "one finish must win the terminal transition");
  assert.deepEqual(results.filter((result) => result.conflict === true), [conflict]);
  const state = terminal[0].state;
  assert.equal(state === "ready" || state === "failed", true, `unexpected state ${state}`);
  // The finish exposes the nine job fields only, and the stored job agrees.
  assert.deepEqual(Object.keys(terminal[0]).sort(), JOB_FIELDS);
  assert.deepEqual((await store.readMotion(seed.subject.id, seed.revisionId)).jobs, [terminal[0]]);
  // The job is terminal: no lease finishes it again, whatever it carries.
  assert.deepEqual(
    await store.finishMotion(job.id, { lease: claim.lease, clipBase64: MOTION_CLIP }),
    conflict,
  );
  assert.deepEqual(
    await store.finishMotion(job.id, { lease: claim.lease, clipBase64: null }),
    conflict,
  );
  assert.equal(await store.claimMotion(), null, "a terminal job is never claimed again");
}

/** AC-8 */
async function nullClipMarksFailed(store, clock) {
  clock.set(Date.UTC(2024, 6, 17, 9));
  const { seed, body, job, claim } = await claimedMotion(store, { title: "Failed clip" });
  const failed = await store.finishMotion(job.id, { lease: claim.lease, clipBase64: null });
  assert.deepEqual(failed, { ...job, state: "failed" });
  assert.deepEqual(Object.keys(failed).sort(), JOB_FIELDS);
  assert.equal(failed.assetId, null);
  // Replaying the original request answers the failed job, not a new one.
  assert.deepEqual(await store.queueMotion(seed.subject.id, seed.revisionId, { ...body }), failed);
  assert.deepEqual((await store.readMotion(seed.subject.id, seed.revisionId)).jobs, [failed]);
  // A fresh deliberate request for the beat is admitted under its own id.
  const retry = await store.queueMotion(seed.subject.id, seed.revisionId, motionBody(seed, "Hook"));
  assert.notEqual(retry.id, job.id);
  assert.equal(retry.state, "queued");
  assert.deepEqual((await store.readMotion(seed.subject.id, seed.revisionId)).jobs, [
    failed,
    retry,
  ]);
  // Only the fresh job is claimed: the failure holds no live lease.
  const next = await store.claimMotion();
  assert.equal(next.id, retry.id);
  assert.equal(await store.claimMotion(), null);
}

/** AC-9 */
async function refusesMalformedClips(store, clock) {
  clock.set(Date.UTC(2024, 6, 18, 9));
  const { seed, job, claim } = await claimedMotion(store, { title: "Malformed clip" });
  const refused = [
    ["non-base64 text", "not base64 !!"],
    ["text outside the base64 alphabet", "%%%%"],
    ["unpadded base64", MOTION_CLIP.replace(/=+$/, "")],
    ["an empty clip", ""],
    ["a path instead of bytes", "/tmp/motion-clip.mp4"],
    ["a URL instead of bytes", "http://127.0.0.1/motion-clip.mp4"],
    ["a number instead of text", 42],
    ["a missing clip field", undefined],
    ["an MP4 box past the end of the file", base64Of(boxBeyondEnd())],
    ["an MP4 box smaller than its own header", base64Of(tinyBox())],
    ["a truncated MP4 box", base64Of(syntheticMp4().subarray(0, 21))],
    ["an MP4 without ftyp", base64Of(syntheticMp4({ types: ["moov", "mdat"] }))],
    ["an MP4 without moov", base64Of(syntheticMp4({ types: ["ftyp", "mdat"] }))],
    ["an MP4 without mdat", base64Of(syntheticMp4({ types: ["ftyp", "moov"] }))],
    ["a header-only mdat", base64Of(headerOnlyMdat())],
    ["a box past the end after a valid mdat", base64Of(truncatedTail())],
  ];
  for (const [name, clipBase64] of refused) {
    assert.deepEqual(
      await store.finishMotion(job.id, { lease: claim.lease, clipBase64 }),
      { invalid: true },
      `${name} must be refused`,
    );
  }
  // None of the refusals ended the attempt or stored anything.
  assert.deepEqual((await store.readMotion(seed.subject.id, seed.revisionId)).jobs, [
    { ...job, state: "running" },
  ]);
  // The lease is still live, so the well-formed clip finishes the attempt.
  assert.deepEqual(
    await store.finishMotion(job.id, { lease: claim.lease, clipBase64: MOTION_CLIP }),
    { ...job, state: "ready" },
  );
}

/** One valid fast-start clip followed by a box whose size passes the file end. */
function truncatedTail() {
  const tail = mp4Box("free", Buffer.alloc(8));
  tail.writeUInt32BE(tail.length + 16, 0);
  return Buffer.concat([syntheticMp4(), tail]);
}

/** AC-10 */
async function clipSizeLimit(store, clock) {
  clock.set(Date.UTC(2024, 6, 19, 9));
  const { seed, job, claim } = await claimedMotion(store, { title: "Clip limit" });
  // One byte past the documented decoded limit is refused without consuming
  // the live lease.
  const over = paddedClip(MAX_MOTION_CLIP_BYTES + 1);
  assert.equal(over.length, MAX_MOTION_CLIP_BYTES + 1);
  assert.deepEqual(
    await store.finishMotion(job.id, { lease: claim.lease, clipBase64: over.toString("base64") }),
    { tooLarge: true },
  );
  assert.deepEqual((await store.readMotion(seed.subject.id, seed.revisionId)).jobs, [
    { ...job, state: "running" },
  ]);
  // The clip at exactly ten mebibytes is stored and finishes the attempt.
  const atLimit = paddedClip(MAX_MOTION_CLIP_BYTES);
  assert.equal(atLimit.length, MAX_MOTION_CLIP_BYTES);
  const finished = await store.finishMotion(job.id, {
    lease: claim.lease,
    clipBase64: atLimit.toString("base64"),
  });
  assert.deepEqual(finished, { ...job, state: "ready" });
  // The metadata read carries no candidate bytes at any size.
  assert.deepEqual((await store.readMotion(seed.subject.id, seed.revisionId)).jobs, [finished]);
}

/** AC-13 */
async function finishLeavesMediaUnchanged(store, clock) {
  clock.set(Date.UTC(2024, 6, 20, 9));
  const { seed, job, claim } = await claimedMotion(store, { title: "Untouched media after finish" });
  const media = await store.readMedia(seed.subject.id, seed.revisionId);
  const library = await store.listMedia(seed.subject.id);
  const finished = await store.finishMotion(job.id, { lease: claim.lease, clipBase64: MOTION_CLIP });
  assert.deepEqual(finished, { ...job, state: "ready" });
  // The library, every slot and the saved view are exactly as they were.
  assert.deepEqual(await store.readMedia(seed.subject.id, seed.revisionId), media);
  assert.deepEqual(await store.listMedia(seed.subject.id), library);
  const after = await store.readMedia(seed.subject.id, seed.revisionId);
  assert.equal(after.assets.length, media.assets.length, "a finish derives no asset");
  assert.equal(
    after.assets.some((asset) => "generated" in asset),
    false,
    "a ready clip is not generated provenance until the creator uses it",
  );
  assert.equal(finished.assetId, null, "the promoted asset id stays null until first use");
  assert.equal(after.slots.Hook, seed.visuals[0], "the beat keeps its still");
}

/** AC-14 */
async function sourceChangeIsNotReplacedByFinish(store, clock) {
  clock.set(Date.UTC(2024, 6, 21, 9));
  const { seed, job, claim } = await claimedMotion(store, {
    title: "Changed source during inference",
  });
  // The creator reassigns the beat while the worker renders.
  const replacement = await store.importMedia(seed.subject.id, mediaOf(JPEG, "replacement.jpg"));
  const moved = await store.setMedia(seed.subject.id, seed.revisionId, {
    slot: "Hook",
    assetId: replacement.id,
  });
  assert.equal(moved.slots.Hook, replacement.id);
  // The finish is still accepted for the work it did, and changes no slot.
  const finished = await store.finishMotion(job.id, { lease: claim.lease, clipBase64: MOTION_CLIP });
  assert.deepEqual(finished, { ...job, state: "ready" });
  assert.equal(finished.assetId, null, "a finish promotes nothing");
  assert.equal(finished.sourceAssetId, job.sourceAssetId, "the job keeps the still it froze");
  assert.notEqual(finished.sourceAssetId, replacement.id);
  const after = await store.readMedia(seed.subject.id, seed.revisionId);
  assert.equal(after.slots.Hook, replacement.id, "the new selection is never replaced");
  assert.deepEqual(after.assets, moved.assets);
  assert.deepEqual(after.slots, moved.slots);
}

/** AC-11 */
async function readsSourceAndCandidateBytes(store, clock) {
  clock.set(Date.UTC(2024, 6, 22, 9));
  const { seed, job } = await queuedMotion(store, { title: "Motion bytes" });
  const source = bytesOf(PNG);
  // The frozen still is readable as soon as the job exists, so the creator can
  // compare it with the clip the attempt later produces.
  const beforeClaim = await store.readMotionBytes(seed.subject.id, seed.revisionId, job.id, "source");
  assert.equal(beforeClaim?.equals(source), true, "the original still reads once the job exists");
  assert.equal(await store.readMotionBytes(seed.subject.id, seed.revisionId, job.id, "clip"), null);

  const claim = await store.claimMotion();
  assert.equal(claim.id, job.id);
  assert.equal((await store.readMotionBytes(seed.subject.id, seed.revisionId, job.id, "source"))?.equals(source), true);
  const finished = await store.finishMotion(job.id, { lease: claim.lease, clipBase64: MOTION_CLIP });
  assert.deepEqual(finished, { ...job, state: "ready" });
  // The ready job serves its source still and its exact candidate clip.
  const still = await store.readMotionBytes(seed.subject.id, seed.revisionId, job.id, "source");
  assert.equal(still?.equals(source), true, "the original still stays readable after the clip arrives");
  const clip = await store.readMotionBytes(seed.subject.id, seed.revisionId, job.id, "clip");
  assert.equal(clip?.equals(MOTION_CLIP_BYTES), true, "the exact candidate clip is served");
  // The bytes the claim served and the bytes stored are the same still.
  assert.equal(claim.image.base64, mediaOf(PNG).base64);
  // Every read is a detached copy: the caller's bytes share no memory.
  clip.fill(0);
  assert.equal(
    (await store.readMotionBytes(seed.subject.id, seed.revisionId, job.id, "clip"))?.equals(
      MOTION_CLIP_BYTES,
    ),
    true,
    "the stored clip is untouched by a caller's copy",
  );
  still.fill(0);
  assert.equal(
    (await store.readMotionBytes(seed.subject.id, seed.revisionId, job.id, "source"))?.equals(
      source,
    ),
    true,
    "the stored still is untouched by a caller's copy",
  );
}

/** AC-12 */
async function refusesNonreadyAndForeignPaths(store, clock) {
  clock.set(Date.UTC(2024, 6, 23, 9));
  const seed = await motionSeed(store, {
    title: "Guarded motion bytes",
    visuals: [PNG, JPEG, PNG, JPEG, PNG],
  });
  const other = await motionSeed(store, { title: "Other motion topic" });
  const hook = await store.queueMotion(seed.subject.id, seed.revisionId, motionBody(seed, "Hook"));
  // A queued job serves its still and never a clip.
  assert.equal(await store.readMotionBytes(seed.subject.id, seed.revisionId, hook.id, "clip"), null);
  const hookClaim = await store.claimMotion();
  assert.equal(hookClaim.id, hook.id);
  // A running attempt keeps its clip private.
  assert.equal(await store.readMotionBytes(seed.subject.id, seed.revisionId, hook.id, "clip"), null);
  // A failure stores no clip at all, while its still stays readable.
  const failed = await store.finishMotion(hook.id, { lease: hookClaim.lease, clipBase64: null });
  assert.equal(failed.state, "failed");
  assert.equal(await store.readMotionBytes(seed.subject.id, seed.revisionId, hook.id, "clip"), null);
  assert.equal(
    (await store.readMotionBytes(seed.subject.id, seed.revisionId, hook.id, "source"))?.equals(
      bytesOf(PNG),
    ),
    true,
  );

  // A second beat's ready clip is its own bytes, and its own still is its own.
  const setup = await store.queueMotion(seed.subject.id, seed.revisionId, motionBody(seed, "Setup"));
  const setupClaim = await store.claimMotion();
  assert.equal(setupClaim.id, setup.id);
  const clip = syntheticMp4({ payloads: { mdat: Buffer.from("setup-clip-payload") } });
  const ready = await store.finishMotion(setup.id, {
    lease: setupClaim.lease,
    clipBase64: clip.toString("base64"),
  });
  assert.equal(ready.state, "ready");
  assert.equal(
    (await store.readMotionBytes(seed.subject.id, seed.revisionId, setup.id, "clip"))?.equals(clip),
    true,
  );
  assert.equal(
    (await store.readMotionBytes(seed.subject.id, seed.revisionId, setup.id, "source"))?.equals(
      bytesOf(JPEG),
    ),
    true,
  );

  // Foreign job paths serve nothing of either kind: another topic, another
  // topic's revision, a newer head of this one, the Post revision, an unknown
  // job and malformed ids.
  const head = await saveNewVideoHead(store, seed);
  assert.notEqual(head, seed.revisionId);
  for (const kind of ["source", "clip"]) {
    for (const [topicId, revisionId, jobId] of [
      [other.subject.id, seed.revisionId, setup.id],
      [seed.subject.id, other.revisionId, setup.id],
      [seed.subject.id, head, setup.id],
      [seed.subject.id, seed.postId, setup.id],
      [seed.subject.id, seed.revisionId, randomUUID()],
      [seed.subject.id, seed.revisionId, "not-a-uuid"],
      [randomUUID(), seed.revisionId, setup.id],
      [seed.subject.id, randomUUID(), setup.id],
    ]) {
      assert.equal(
        await store.readMotionBytes(topicId, revisionId, jobId, kind),
        null,
        `${kind} of ${jobId} must not be served through ${topicId}/${revisionId}`,
      );
    }
  }
  // The superseded revision still reads its own job's bytes, so the refusals
  // above were ownership rather than supersession.
  const historical = await store.readMotionBytes(seed.subject.id, seed.revisionId, setup.id, "clip");
  assert.equal(historical?.equals(clip), true, "a historical revision keeps its own clip");
}

/** AC-15 */
async function neverResubmitsInterruptedJobs(store, clock) {
  clock.set(Date.UTC(2024, 6, 14, 9));
  const { seed, job } = await claimedMotion(store, { title: "Interrupted never claimed" });
  clock.advance(MOTION_LEASE_MS);
  assert.equal(await store.claimMotion(), null, "an expired attempt is never claimed again");
  assert.deepEqual((await store.readMotion(seed.subject.id, seed.revisionId)).jobs, [
    { ...job, state: "interrupted" },
  ]);
  // However long the interrupted row sits there, it is never resubmitted.
  clock.advance(MOTION_LEASE_MS * 4);
  assert.equal(await store.claimMotion(), null, "an interrupted attempt is never resubmitted");
  assert.deepEqual((await store.readMotion(seed.subject.id, seed.revisionId)).jobs, [
    { ...job, state: "interrupted" },
  ]);
  // A fresh deliberate request is the only thing the beat ever renders again.
  const retry = await store.queueMotion(seed.subject.id, seed.revisionId, motionBody(seed, "Hook"));
  assert.equal(retry.state, "queued");
  const claim = await store.claimMotion();
  assert.equal(claim.id, retry.id, "only the new deliberate job is claimed");
  assert.notEqual(claim.id, job.id);
  assert.equal(await store.claimMotion(), null);
  assert.deepEqual((await store.readMotion(seed.subject.id, seed.revisionId)).jobs, [
    { ...job, state: "interrupted" },
    { ...retry, state: "running" },
  ]);
}

export const sharedMotionLeaseCases = [
  ["AC-1", "claimMotion returns null for an idle queue", idleQueueClaimsNothing],
  [
    "AC-2",
    "claimMotion fails stale queued work and leases the oldest eligible job with the exact frozen still",
    skipsAndFailsStaleQueuedWork,
  ],
  ["AC-2", "claimMotion leases the oldest eligible job in insertion order", oldestEligibleJobIsLeased],
  ["AC-3", "concurrent claimMotion calls on one job grant a single lease", concurrentClaimsGrantOneLease],
  ["AC-4", "readMotion shows running before the deadline and interrupted at twenty minutes", runningUntilTheBoundary],
  ["AC-5", "queueMotion and claimMotion each reconcile expired work without a prior read", queueAndClaimReconcileExpiredWork],
  ["AC-6", "finishMotion conflicts on a wrong or expired lease without an intervening read", finishRequiresTheLiveLease],
  ["AC-7", "concurrent finishMotion calls for one lease yield one terminal result", concurrentFinishesYieldOneTerminal],
  ["AC-8", "finishMotion with null marks failed, replays the failure and admits a fresh request", nullClipMarksFailed],
  ["AC-9", "finishMotion refuses malformed base64, a truncated box or a header-only mdat without consuming the lease", refusesMalformedClips],
  ["AC-10", "finishMotion accepts a 10 MiB clip and refuses one byte more", clipSizeLimit],
  ["AC-13", "a successful finishMotion leaves listMedia and readMedia unchanged", finishLeavesMediaUnchanged],
  ["AC-14", "a source change during inference is not replaced by a successful finish", sourceChangeIsNotReplacedByFinish],
  [
    "AC-11",
    "readMotionBytes returns the original source and the exact ready candidate for their kinds",
    readsSourceAndCandidateBytes,
  ],
  ["AC-12", "readMotionBytes refuses nonready clips and foreign job paths", refusesNonreadyAndForeignPaths],
  ["AC-15", "claimMotion never resubmits an interrupted job", neverResubmitsInterruptedJobs],
];

export { headerOnlyMdat, boxBeyondEnd, tinyBox, mp4Box, syntheticMp4, BEATS, conflict };
