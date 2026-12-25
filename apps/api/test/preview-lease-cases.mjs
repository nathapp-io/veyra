/**
 * Shared preview lease and artifact scenarios, run against whichever
 * TOPIC_STORE the memory suite or the PostgreSQL suite opened. Every fixture
 * is built through the public store API and uses synthetic UUIDs, boards and
 * media. The artifact pair is synthetic too: a structurally complete fast-start
 * MP4 (ftyp, moov, mdat) and a five-cue WebVTT document, never real media.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { EXAMPLE_LINES, TINY_AUDIO, readyTake, saveNewVideoHead } from "./narration-store-cases.mjs";
import {
  BEATS,
  JPEG,
  PNG,
  WAV,
  mediaOf,
  previewSeed,
  queueBody,
} from "./preview-store-cases.mjs";
import { conflict } from "./revision-cases.mjs";

/** How long one claimed preview attempt holds its lease without renewal. */
export const PREVIEW_LEASE_MS = 60_000;

/** The exact decoded length of one synthetic import of this MIME type. */
export const lengthOf = (mime) => Buffer.from(mediaOf(mime).base64, "base64").length;

/** The exact decoded length of the synthetic narration recording. */
export const TINY_BYTES = Buffer.from(TINY_AUDIO, "base64").length;

/** One ISO base media file format box: 4-byte size, 4-byte type, payload. */
export function mp4Box(type, payload) {
  const header = Buffer.alloc(8);
  header.writeUInt32BE(8 + payload.length, 0);
  header.write(type, 4, "latin1");
  return Buffer.concat([header, payload]);
}

/** The payload of each box a synthetic MP4 can carry. */
const BOX_PAYLOAD = {
  ftyp: Buffer.from("isom\u0000\u0000\u0002\u0000isomiso2", "latin1"),
  moov: mp4Box("mvhd", Buffer.alloc(8)),
  mdat: Buffer.from("synthetic-video-payload", "latin1"),
};

/**
 * One synthetic MP4: the named boxes in order, each with its own payload. The
 * default is the fast-start layout a worker writes: ftyp, then moov, then mdat.
 */
export function syntheticMp4({ types = ["ftyp", "moov", "mdat"], payloads = {} } = {}) {
  return Buffer.concat(
    types.map((type) => mp4Box(type, payloads[type] ?? BOX_PAYLOAD[type] ?? Buffer.alloc(0))),
  );
}

/** One cue block of a WebVTT document, whole seconds from zero. */
const cue = (index, text) =>
  `00:0${index}.000 --> 00:0${index + 1}.000\n${text}`;

/** A five-cue WebVTT document in UTF-8, with an optional trailing extra block. */
export function syntheticVtt({ cues = 5, extra = "" } = {}) {
  const blocks = Array.from({ length: cues }, (_unused, index) =>
    cue(index, `${BEATS[index % BEATS.length]} caption`),
  );
  return `WEBVTT\n\n${blocks.join("\n\n")}\n${extra}`;
}

/** One finish's artifact pair as canonical base64, with its decoded bytes. */
export function artifactPair({ mp4 = {}, vtt = {} } = {}) {
  const video = syntheticMp4(mp4);
  const captions = Buffer.from(syntheticVtt(vtt), "utf8");
  return {
    mp4: video.toString("base64"),
    vtt: captions.toString("base64"),
    mp4Bytes: video,
    vttBytes: captions,
  };
}

/** One valid fast-start MP4 padded with a trailing free box to exactly `bytes`. */
export function paddedMp4(bytes) {
  const base = syntheticMp4();
  const free = bytes - base.length;
  assert.equal(free >= 8, true, "the free box must fit its own header");
  return Buffer.concat([base, mp4Box("free", Buffer.alloc(free - 8))]);
}

/** One five-cue VTT padded with a trailing NOTE block to exactly `bytes`. */
export function paddedVtt(bytes) {
  const base = syntheticVtt();
  const header = "NOTE\n";
  const trailing = "\n";
  const spaces = bytes - Buffer.byteLength(base, "utf8") - header.length - trailing.length;
  assert.equal(spaces > 0, true, "the NOTE block must carry the padding");
  return `${base}${header}${" ".repeat(spaces)}${trailing}`;
}

/** The largest caption document a preview may store, decoded: 64 KiB. */
export const MAX_CAPTION_BYTES = 64 * 1024;

/** One byte sequence as canonical base64. */
const base64 = (bytes) => Buffer.from(bytes).toString("base64");

/** One UTF-8 document as canonical base64. */
const utf8 = (text) => Buffer.from(text, "utf8").toString("base64");

/** One MP4 whose first box claims to reach past the end of the file. */
const boxBeyondEnd = () => {
  const bytes = Buffer.from(syntheticMp4());
  bytes.writeUInt32BE(bytes.length + 8, 0);
  return bytes;
};

/** One MP4 whose first box is smaller than its own eight-byte header. */
const tinyBox = () =>
  Buffer.concat([Buffer.from([0, 0, 0, 4]), Buffer.from("ftyp", "latin1"), BOX_PAYLOAD.ftyp]);

/**
 * One seeded topic with a queued preview. The soundtrack is the silent mode
 * unless the case names one, or `"wav"` for the assigned Audio slot.
 */
export async function queuedPreview(store, options = {}) {
  const seed = await previewSeed(store, options);
  const wanted = options.soundtrack ?? { kind: "silent" };
  const soundtrack = wanted === "wav" ? { kind: "wav", assetId: seed.audioId } : wanted;
  const body = queueBody(seed, soundtrack);
  const job = await store.queuePreview(seed.subject.id, seed.revisionId, body);
  assert.equal(job.state, "queued", `the ${options.title ?? "preview"} snapshot must queue`);
  return { seed, body, job };
}

/** AC-1 */
async function oldestQueuedPreviewClaimedOnce(store) {
  // One queued job and two claims racing it: exactly one receives the lease.
  const solo = await queuedPreview(store, { title: "One queued preview" });
  const race = await Promise.all([store.claimPreview(), store.claimPreview()]);
  const winners = race.filter((claim) => claim !== null);
  assert.equal(winners.length, 1, "one queued job must be awarded only once");
  assert.equal(winners[0].id, solo.job.id);
  assert.match(winners[0].lease, /^[0-9a-f-]{36}$/);
  // The awarded job is running, so neither claim can take it again.
  assert.equal(await store.claimPreview(), null);

  // With more than one queued job the oldest is awarded first, and each
  // claim receives its own lease.
  const older = await queuedPreview(store, { title: "Older queued preview" });
  const newer = await queuedPreview(store, { title: "Newer queued preview" });
  const first = await store.claimPreview();
  assert.equal(first.id, older.job.id, "the oldest queued job must be awarded first");
  const second = await store.claimPreview();
  assert.equal(second.id, newer.job.id);
  assert.notEqual(first.lease, second.lease, "each award must hold its own lease");
  assert.equal(await store.claimPreview(), null);
}

/** AC-2 */
async function emptyClaim(store) {
  assert.equal(await store.claimPreview(), null, "a store with no preview claims nothing");
  const { job } = await queuedPreview(store, { title: "Live lease" });
  const claim = await store.claimPreview();
  assert.deepEqual([claim.id, claim.version], [job.id, 1]);
  // Nothing else is queued: a live lease is not claimable again.
  assert.equal(await store.claimPreview(), null, "a live lease cannot be claimed");
  // A failed job is terminal and is never claimed either.
  await store.seedFinishedPreview(job.id, "worker");
  assert.equal(await store.claimPreview(), null, "a failed job cannot be claimed");
}

/** AC-3 */
async function manifestFirstUseOrderAndLengths(store) {
  // The same image fills three beats and a second image the other two: each
  // distinct reference appears once, in first-use order across visuals then
  // audio, with its own MIME type and its exact byte length.
  const seed = await previewSeed(store, {
    title: "Manifest order",
    visuals: [PNG, JPEG, PNG, JPEG, PNG],
  });
  const body = queueBody(seed, { kind: "wav", assetId: seed.audioId });
  const job = await store.queuePreview(seed.subject.id, seed.revisionId, body);
  const claim = await store.claimPreview();
  assert.equal(claim.id, job.id);
  assert.deepEqual(Object.keys(claim).sort(), [
    "board",
    "id",
    "inputs",
    "lease",
    "revisionId",
    "soundtrack",
    "topicId",
    "version",
    "visuals",
  ]);
  assert.equal(claim.version, 1);
  assert.deepEqual([claim.topicId, claim.revisionId], [seed.subject.id, seed.revisionId]);
  assert.deepEqual(claim.visuals, seed.visuals);
  assert.deepEqual(claim.soundtrack, { kind: "wav", assetId: seed.audioId });
  assert.deepEqual(claim.board.style, "Color");
  assert.deepEqual(claim.board.scenes[0], {
    seconds: 4,
    line: EXAMPLE_LINES.Hook,
    caption: "Hook caption",
    note: "Hook note",
  });
  assert.deepEqual(claim.inputs, [
    { source: "media", id: seed.assets[PNG].id, mime: PNG, bytes: lengthOf(PNG) },
    { source: "media", id: seed.assets[JPEG].id, mime: JPEG, bytes: lengthOf(JPEG) },
    { source: "media", id: seed.audioId, mime: WAV, bytes: lengthOf(WAV) },
  ]);
  for (const descriptor of claim.inputs) {
    assert.equal(Number.isInteger(descriptor.bytes), true, "a length must be an integer");
    assert.equal(descriptor.bytes > 0, true, "a length must be positive");
  }
}

/** AC-3 */
async function manifestResolvesBothNamespaces(store) {
  // One UUID names a media asset and a narration take at once: each reference
  // resolves in its own namespace, the media asset once in first-use order
  // ahead of the audio, the take at its beat, with its own type and length.
  const seed = await previewSeed(store, {
    title: "Colliding UUIDs",
    visuals: [PNG, PNG, PNG, PNG, PNG],
  });
  const collision = seed.assets[PNG].id;
  const takes = [];
  for (const beat of BEATS) {
    takes.push(await readyTake(store, seed, beat, { id: beat === "Result" ? collision : randomUUID() }));
  }
  for (const take of takes) {
    const selected = await store.selectTake(seed.subject.id, seed.revisionId, {
      beat: take.beat,
      takeId: take.id,
      expected: null,
    });
    assert.equal(selected.selected[take.beat], take.id, `selecting the ${take.beat} take must succeed`);
  }
  const body = queueBody(seed, { kind: "narration", takeIds: takes.map((take) => take.id) });
  const job = await store.queuePreview(seed.subject.id, seed.revisionId, body);
  const claim = await store.claimPreview();
  assert.equal(claim.id, job.id);
  assert.deepEqual(claim.inputs, [
    { source: "media", id: collision, mime: PNG, bytes: lengthOf(PNG) },
    ...takes.map((take) => ({
      source: "take",
      id: take.id,
      mime: "audio/flac",
      bytes: TINY_BYTES,
    })),
  ]);
  // The colliding pair is described twice, once per namespace, and neither
  // reference is dropped nor repeated by the other's use.
  const colliding = claim.inputs.filter((descriptor) => descriptor.id === collision);
  assert.deepEqual(colliding.map((descriptor) => descriptor.source), ["media", "take"]);
  assert.deepEqual(colliding.map((descriptor) => descriptor.mime), [PNG, "audio/flac"]);
  assert.deepEqual(colliding.map((descriptor) => descriptor.bytes), [lengthOf(PNG), TINY_BYTES]);
}

/** AC-4 */
async function inputsServeTheIndexedBytes(store) {
  const { seed, job } = await queuedPreview(store, {
    title: "Indexed inputs",
    visuals: [PNG, JPEG, PNG, JPEG, PNG],
    soundtrack: "wav",
  });
  const claim = await store.claimPreview();
  assert.equal(claim.id, job.id);
  assert.equal(claim.inputs.length, 3);
  for (const [index, descriptor] of claim.inputs.entries()) {
    const bytes = await store.readPreviewInput(job.id, claim.lease, index);
    assert.equal(Buffer.isBuffer(bytes), true, `input ${index} must be served as bytes`);
    const expected = Buffer.from(mediaOf(descriptor.mime).base64, "base64");
    assert.equal(bytes.equals(expected), true, `input ${index} must be its own bytes`);
    assert.equal(bytes.length, descriptor.bytes);
  }
  // The served bytes are detached from stored state.
  const first = await store.readPreviewInput(job.id, claim.lease, 0);
  first.fill(0);
  assert.equal(
    (await store.readPreviewInput(job.id, claim.lease, 0)).equals(
      Buffer.from(mediaOf(PNG).base64, "base64"),
    ),
    true,
  );
  // The snapshot is frozen: reassigning the Hook slot after the claim changes
  // neither the manifest nor the bytes the lease serves.
  const jpeg = await store.importMedia(seed.subject.id, mediaOf(JPEG, "later.jpg"));
  await store.setMedia(seed.subject.id, seed.revisionId, { slot: "Hook", assetId: jpeg.id });
  assert.equal(
    (await store.readPreviewInput(job.id, claim.lease, 0)).equals(
      Buffer.from(mediaOf(PNG).base64, "base64"),
    ),
    true,
    "the leased snapshot serves its own frozen bytes",
  );
  // An index outside the manifest, an unknown job and a malformed id are
  // absent, and a lease that is not the attempt's own conflicts.
  assert.equal(await store.readPreviewInput(job.id, claim.lease, claim.inputs.length), null);
  assert.equal(await store.readPreviewInput(job.id, claim.lease, -1), null);
  assert.equal(await store.readPreviewInput(job.id, claim.lease, 1.5), null);
  assert.equal(await store.readPreviewInput(randomUUID(), claim.lease, 0), null);
  assert.equal(await store.readPreviewInput("not-a-uuid", claim.lease, 0), null);
  assert.deepEqual(await store.readPreviewInput(job.id, randomUUID(), 0), conflict);
}

/** AC-5 */
async function expiredLeaseLosesInputs(store, clock) {
  clock.set(Date.UTC(2024, 6, 2, 9));
  const { job } = await queuedPreview(store, { title: "Expired input lease" });
  const claim = await store.claimPreview();
  // One millisecond before the deadline the lease still serves its snapshot.
  clock.advance(PREVIEW_LEASE_MS - 1);
  const before = await store.readPreviewInput(job.id, claim.lease, 0);
  assert.equal(Buffer.isBuffer(before), true, "a live lease must serve its inputs");
  // At the deadline the lease is no longer live: nothing is served.
  clock.advance(1);
  for (const index of [0, 1, 2]) {
    assert.deepEqual(
      await store.readPreviewInput(job.id, claim.lease, index),
      conflict,
      `an expired lease must not retrieve input ${index}`,
    );
  }
  // A lease of no attempt at all is refused the same way.
  assert.deepEqual(await store.readPreviewInput(job.id, randomUUID(), 0), conflict);
}

/** AC-6 */
async function renewExtendsSixtySecondsFromRenewal(store, clock) {
  clock.set(Date.UTC(2024, 6, 3, 9));
  const { seed, job } = await queuedPreview(store, { title: "Renewed lease" });
  const claim = await store.claimPreview();
  // Forty seconds after the claim the lease is renewed: the deadline moves to
  // sixty seconds from the renewal, not from the claim.
  clock.advance(40_000);
  assert.equal(await store.renewPreview(job.id, claim.lease), true);
  clock.advance(PREVIEW_LEASE_MS - 1);
  assert.equal(
    (await store.readPreview(seed.subject.id, seed.revisionId)).latest.state,
    "running",
    "the renewed lease stays live a millisecond before its deadline",
  );
  assert.equal(Buffer.isBuffer(await store.readPreviewInput(job.id, claim.lease, 0)), true);
  clock.advance(1);
  assert.equal(
    (await store.readPreview(seed.subject.id, seed.revisionId)).latest.state,
    "interrupted",
    "the renewed lease reaches its deadline sixty seconds after renewal",
  );
  assert.deepEqual(await store.readPreviewInput(job.id, claim.lease, 0), conflict);
  // Only the attempt's own live lease renews: a finished claim, another
  // lease, an unknown job and a queued job all refuse.
  assert.equal(await store.renewPreview(job.id, claim.lease), false, "an expired lease cannot renew");
  assert.equal(await store.renewPreview(job.id, randomUUID()), false);
  assert.equal(await store.renewPreview(randomUUID(), claim.lease), false);
  assert.equal(await store.renewPreview("not-a-uuid", claim.lease), false);
  clock.advance(1000);
  const queued = await queuedPreview(store, { title: "Queued not claimed" });
  assert.equal(await store.renewPreview(queued.job.id, claim.lease), false);
  assert.equal(await store.renewPreview(queued.job.id, randomUUID()), false);
}

/** AC-7 */
async function expiryProjectsInterrupted(store, clock) {
  clock.set(Date.UTC(2024, 6, 4, 9));
  const { seed, job } = await queuedPreview(store, { title: "Interrupted projection" });
  assert.deepEqual((await store.readPreview(seed.subject.id, seed.revisionId)).latest, job);
  const claim = await store.claimPreview();
  assert.equal(claim.id, job.id);
  const running = { ...job, state: "running" };
  assert.deepEqual((await store.readPreview(seed.subject.id, seed.revisionId)).latest, running);
  clock.advance(PREVIEW_LEASE_MS - 1);
  assert.deepEqual((await store.readPreview(seed.subject.id, seed.revisionId)).latest, running);
  // The deadline is reached, not passed: at exactly expiry the projection is
  // interrupted, and no lease or deadline ever leaves storage.
  clock.advance(1);
  const expired = await store.readPreview(seed.subject.id, seed.revisionId);
  assert.deepEqual(expired.latest, { ...job, state: "interrupted" });
  assert.deepEqual(Object.keys(expired.latest).sort(), [
    "error",
    "id",
    "revisionId",
    "soundtrack",
    "state",
    "topicId",
    "visuals",
  ]);
  assert.equal(expired.latest.error, null);
  assert.equal(expired.lastReady, null);
  // A newer job is unaffected by an older attempt's deadline.
  clock.advance(1000);
  const next = await queuedPreview(store, { title: "Unaffected" });
  assert.equal(
    (await store.readPreview(next.seed.subject.id, next.seed.revisionId)).latest.state,
    "queued",
  );
}

/** AC-8 */
async function reclaimRotatesLeaseAndKeepsInputs(store, clock) {
  clock.set(Date.UTC(2024, 6, 5, 9));
  const { seed, job } = await queuedPreview(store, { title: "Reclaimed preview" });
  const first = await store.claimPreview();
  assert.equal(first.id, job.id);
  const before = await store.readPreviewInput(job.id, first.lease, 0);
  // The lease reaches its deadline and the same job is claimed again.
  clock.advance(PREVIEW_LEASE_MS);
  const second = await store.claimPreview();
  assert.ok(second, "an expired attempt must be reclaimable");
  assert.equal(second.id, job.id);
  assert.notEqual(second.lease, first.lease, "a reclaim must rotate the lease");
  assert.deepEqual(second.inputs, first.inputs, "a reclaim must preserve the manifest inputs");
  assert.deepEqual(second.board, first.board);
  assert.deepEqual(second.visuals, first.visuals);
  assert.deepEqual(second.soundtrack, first.soundtrack);
  assert.deepEqual(
    [second.topicId, second.revisionId, second.version],
    [first.topicId, first.revisionId, 1],
  );
  // The rotated lease serves the same frozen bytes.
  const after = await store.readPreviewInput(job.id, second.lease, 0);
  assert.equal(after.equals(before), true, "a reclaim serves the same frozen bytes");
  // The reclaimed attempt runs under its new lease for a full lease term.
  assert.equal((await store.readPreview(seed.subject.id, seed.revisionId)).latest.state, "running");
  assert.equal(await store.claimPreview(), null, "a live rotated lease is not claimed again");
  clock.advance(PREVIEW_LEASE_MS - 1);
  assert.equal((await store.readPreview(seed.subject.id, seed.revisionId)).latest.state, "running");
  clock.advance(1);
  assert.equal((await store.readPreview(seed.subject.id, seed.revisionId)).latest.state, "interrupted");
}

/** AC-8 */
async function abandonedJobStopsBeingReclaimed(store, clock) {
  clock.set(Date.UTC(2024, 6, 5, 12));
  const abandoned = await queuedPreview(store, { title: "Abandoned preview" });
  const waiting = await queuedPreview(store, { title: "Waiting preview" });
  const leases = new Set();
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    const claim = await store.claimPreview();
    assert.equal(claim?.id, abandoned.job.id, `attempt ${attempt} must take the oldest job`);
    leases.add(claim.lease);
    // A renewal belongs to the same attempt and does not use another one up.
    assert.equal(await store.renewPreview(claim.id, claim.lease), true);
    clock.advance(PREVIEW_LEASE_MS);
  }
  assert.equal(leases.size, 3);
  // The third lease ended without a finish, so the job behind it gets its turn.
  const next = await store.claimPreview();
  assert.equal(next?.id, waiting.job.id, "an abandoned job must not block the queue");
  const view = await store.readPreview(abandoned.seed.subject.id, abandoned.seed.revisionId);
  assert.deepEqual(view.latest, { ...abandoned.job, state: "failed", error: "worker" });
  // The failure is terminal: the last lease finishes nothing, no later claim
  // takes the job, and it stays failed.
  for (const lease of leases) {
    assert.deepEqual(
      await store.finishPreview(abandoned.job.id, { lease, error: "media" }),
      conflict,
    );
  }
  assert.equal(await store.claimPreview(), null);
  clock.advance(PREVIEW_LEASE_MS);
  assert.equal((await store.claimPreview())?.id, waiting.job.id);
  assert.deepEqual(
    (await store.readPreview(abandoned.seed.subject.id, abandoned.seed.revisionId)).latest,
    view.latest,
  );
}

/** AC-8 */
async function lastAbandonedJobLeavesTheQueueEmpty(store, clock) {
  clock.set(Date.UTC(2024, 6, 5, 15));
  const { seed, job } = await queuedPreview(store, { title: "Only preview" });
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    assert.equal((await store.claimPreview())?.id, job.id);
    clock.advance(PREVIEW_LEASE_MS);
  }
  assert.equal(await store.claimPreview(), null);
  assert.equal((await store.readPreview(seed.subject.id, seed.revisionId)).latest.state, "failed");
}

/** AC-8 */
async function abandonedJobsAreFailedInQueueOrder(store, clock) {
  clock.set(Date.UTC(2024, 6, 5, 18));
  const older = await queuedPreview(store, { title: "Older preview" });
  const newer = await queuedPreview(store, { title: "Newer preview" });
  const held = await store.claimPreview();
  assert.equal(held?.id, older.job.id);
  // The older attempt stays live while the newer job is abandoned three times.
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    assert.equal((await store.claimPreview())?.id, newer.job.id);
    for (let half = 0; half < 2; half += 1) {
      clock.advance(PREVIEW_LEASE_MS / 2);
      assert.equal(await store.renewPreview(held.id, held.lease), true);
    }
  }
  clock.advance(PREVIEW_LEASE_MS);
  // Both are claimable now: the older one is awarded, and the newer one is
  // only looked at once a claim reaches it.
  assert.equal((await store.claimPreview())?.id, older.job.id);
  const state = async () =>
    (await store.readPreview(newer.seed.subject.id, newer.seed.revisionId)).latest.state;
  assert.equal(await state(), "interrupted");
  assert.equal(await store.claimPreview(), null);
  assert.equal(await state(), "failed");
}

/** AC-9 */
async function replacedLeaseIsRefused(store, clock) {
  clock.set(Date.UTC(2024, 6, 6, 9));
  const { seed, job } = await queuedPreview(store, { title: "Replaced lease" });
  const first = await store.claimPreview();
  clock.advance(PREVIEW_LEASE_MS);
  const second = await store.claimPreview();
  assert.notEqual(second.lease, first.lease, "the reclaim must rotate the lease");
  const artifacts = artifactPair();
  // The replaced lease can neither renew, nor retrieve inputs, nor finish.
  assert.equal(await store.renewPreview(job.id, first.lease), false);
  assert.deepEqual(await store.readPreviewInput(job.id, first.lease, 0), conflict);
  assert.deepEqual(await store.finishPreview(job.id, { lease: first.lease, ...artifacts }), conflict);
  assert.deepEqual(await store.finishPreview(job.id, { lease: first.lease, error: "worker" }), conflict);
  // Nothing was stored by the refused finishes: the attempt still runs under
  // the rotated lease and no artifact is playable.
  const view = await store.readPreview(seed.subject.id, seed.revisionId);
  assert.deepEqual(view.latest, { ...job, state: "running" });
  assert.equal(view.lastReady, null);
  for (const kind of ["video", "captions"]) {
    assert.equal(await store.readPreviewMedia(seed.subject.id, seed.revisionId, job.id, kind), null);
  }
  // The rotated lease still owns the job and can finish it.
  assert.equal(await store.renewPreview(job.id, second.lease), true);
  const finished = await store.finishPreview(job.id, { lease: second.lease, ...artifacts });
  assert.deepEqual(finished, { ...job, state: "ready" });
}

/** AC-10 */
async function completionMakesBothArtifactsVisible(store) {
  const { seed, job } = await queuedPreview(store, { title: "Completed preview" });
  const claim = await store.claimPreview();
  const artifacts = artifactPair();
  const finished = await store.finishPreview(job.id, { lease: claim.lease, ...artifacts });
  assert.deepEqual(finished, { ...job, state: "ready" });
  assert.equal(finished.error, null);
  // Both artifacts are served, byte for byte, for the owning topic and revision.
  const video = await store.readPreviewMedia(seed.subject.id, seed.revisionId, job.id, "video");
  const captions = await store.readPreviewMedia(seed.subject.id, seed.revisionId, job.id, "captions");
  assert.equal(video?.equals(artifacts.mp4Bytes), true, "the stored MP4 must be exact");
  assert.equal(captions?.equals(artifacts.vttBytes), true, "the stored captions must be exact");
  // The served bytes are detached from stored state.
  video.fill(0);
  assert.equal(
    (await store.readPreviewMedia(seed.subject.id, seed.revisionId, job.id, "video")).equals(
      artifacts.mp4Bytes,
    ),
    true,
  );
  // The view reports the finished job as both the latest and the last ready.
  const view = await store.readPreview(seed.subject.id, seed.revisionId);
  assert.deepEqual(view.latest, finished);
  assert.deepEqual(view.lastReady, finished);
  // The job is terminal: nothing claims it, renews it or finishes it again.
  assert.equal(await store.renewPreview(job.id, claim.lease), false);
  assert.equal(await store.claimPreview(), null);
  assert.deepEqual(await store.finishPreview(job.id, { lease: claim.lease, ...artifacts }), conflict);
  assert.deepEqual(await store.finishPreview(job.id, { lease: claim.lease, error: "worker" }), conflict);
  assert.equal(
    (await store.readPreviewMedia(seed.subject.id, seed.revisionId, job.id, "video")).equals(
      artifacts.mp4Bytes,
    ),
    true,
    "a refused finish must leave the stored artifact alone",
  );
}

/** AC-12 */
async function concurrentFinishesTransitionOnce(store) {
  const { seed, job } = await queuedPreview(store, { title: "Finished once" });
  const claim = await store.claimPreview();
  const artifacts = artifactPair();
  const results = await Promise.all([
    store.finishPreview(job.id, { lease: claim.lease, ...artifacts }),
    store.finishPreview(job.id, { lease: claim.lease, error: "worker" }),
  ]);
  const terminal = results.filter((result) => result.conflict !== true);
  assert.equal(terminal.length, 1, "one finish must win the terminal transition");
  assert.deepEqual(results.filter((result) => result.conflict === true), [conflict]);
  const state = terminal[0].state;
  assert.equal(state === "ready" || state === "failed", true, `unexpected terminal state ${state}`);
  // The stored job and its artifacts agree with the one winner.
  const view = await store.readPreview(seed.subject.id, seed.revisionId);
  assert.deepEqual(view.latest, terminal[0]);
  const video = await store.readPreviewMedia(seed.subject.id, seed.revisionId, job.id, "video");
  const captions = await store.readPreviewMedia(seed.subject.id, seed.revisionId, job.id, "captions");
  if (state === "ready") {
    assert.equal(video?.equals(artifacts.mp4Bytes), true);
    assert.equal(captions?.equals(artifacts.vttBytes), true);
  } else {
    assert.equal(video, null, "a failed finish must store no artifact");
    assert.equal(captions, null, "a failed finish must store no captions");
  }
}

/** AC-13 */
async function failedJobKeepsPreviousLastReady(store, clock) {
  clock.set(Date.UTC(2024, 6, 7, 9));
  const { seed, job: first } = await queuedPreview(store, { title: "Last ready kept" });
  const firstClaim = await store.claimPreview();
  const artifacts = artifactPair();
  const ready = await store.finishPreview(first.id, { lease: firstClaim.lease, ...artifacts });
  assert.equal(ready.state, "ready");

  // The same effective inputs may be previewed again under a new request id.
  clock.advance(1000);
  const retry = await store.queuePreview(
    seed.subject.id,
    seed.revisionId,
    queueBody(seed, { kind: "silent" }),
  );
  assert.notEqual(retry.id, first.id, "a terminal job must not block an explicit retry");
  const claim = await store.claimPreview();
  assert.equal(claim.id, retry.id);
  const failed = await store.finishPreview(retry.id, { lease: claim.lease, error: "duration" });
  assert.deepEqual(failed, { ...retry, state: "failed", error: "duration" });

  // The failed attempt is the latest job, and the ready preview before it is
  // still the one that plays.
  const view = await store.readPreview(seed.subject.id, seed.revisionId);
  assert.deepEqual(view.latest, failed);
  assert.deepEqual(view.lastReady, ready);
  assert.equal(
    (await store.readPreviewMedia(seed.subject.id, seed.revisionId, first.id, "video")).equals(
      artifacts.mp4Bytes,
    ),
    true,
    "the last ready preview must stay playable",
  );
  // The failure stored no bytes and released its lease.
  for (const kind of ["video", "captions"]) {
    assert.equal(await store.readPreviewMedia(seed.subject.id, seed.revisionId, retry.id, kind), null);
  }
  assert.equal(await store.renewPreview(retry.id, claim.lease), false);
  assert.equal(await store.claimPreview(), null);
}

/** AC-14 */
async function mediaVisibility(store) {
  const seed = await previewSeed(store, { title: "Media visibility" });
  const queued = await store.queuePreview(
    seed.subject.id,
    seed.revisionId,
    queueBody(seed, { kind: "silent" }),
  );
  // Nothing is served while the attempt is only queued.
  for (const kind of ["video", "captions"]) {
    assert.equal(await store.readPreviewMedia(seed.subject.id, seed.revisionId, queued.id, kind), null);
  }
  const claim = await store.claimPreview();
  // Nor while it is running under its lease.
  for (const kind of ["video", "captions"]) {
    assert.equal(await store.readPreviewMedia(seed.subject.id, seed.revisionId, queued.id, kind), null);
  }
  const artifacts = artifactPair();
  const ready = await store.finishPreview(queued.id, { lease: claim.lease, ...artifacts });
  assert.equal(ready.state, "ready");

  // The owning topic and revision read both artifacts.
  for (const [kind, bytes] of [
    ["video", artifacts.mp4Bytes],
    ["captions", artifacts.vttBytes],
  ]) {
    const served = await store.readPreviewMedia(seed.subject.id, seed.revisionId, queued.id, kind);
    assert.equal(served?.equals(bytes), true, `the owning revision must read its ${kind}`);
  }
  // Another topic sees nothing of this one, however it spells the ids.
  const other = await previewSeed(store, { title: "Other media topic" });
  for (const kind of ["video", "captions"]) {
    assert.equal(await store.readPreviewMedia(other.subject.id, other.revisionId, queued.id, kind), null);
    assert.equal(await store.readPreviewMedia(other.subject.id, seed.revisionId, queued.id, kind), null);
    assert.equal(await store.readPreviewMedia(seed.subject.id, other.revisionId, queued.id, kind), null);
  }
  // A Post revision of the owning topic never serves a preview.
  assert.equal(await store.readPreviewMedia(seed.subject.id, seed.postId, queued.id, "video"), null);
  // A newer Video head of the same topic does not inherit the older revision's
  // preview, while the historical revision keeps playing its own.
  const head = await saveNewVideoHead(store, seed);
  assert.equal(await store.readPreviewMedia(seed.subject.id, head, queued.id, "video"), null);
  const historical = await store.readPreviewMedia(seed.subject.id, seed.revisionId, queued.id, "video");
  assert.equal(historical?.equals(artifacts.mp4Bytes), true, "a historical revision keeps its own preview");
  // An unknown job, a malformed id and an absent revision serve nothing.
  for (const [topicId, revisionId, jobId] of [
    [seed.subject.id, seed.revisionId, randomUUID()],
    [seed.subject.id, seed.revisionId, "not-a-uuid"],
    [randomUUID(), seed.revisionId, queued.id],
    [seed.subject.id, randomUUID(), queued.id],
  ]) {
    assert.equal(await store.readPreviewMedia(topicId, revisionId, jobId, "video"), null);
  }
}

/** A returned claim is detached from stored state. */
async function claimIsDetachedFromStoredState(store, clock) {
  clock.set(Date.UTC(2024, 6, 9, 9));
  const { seed, job } = await queuedPreview(store, {
    title: "Detached claim",
    visuals: [PNG, JPEG, PNG, JPEG, PNG],
  });
  const claim = await store.claimPreview();
  const expected = structuredClone(claim);
  claim.board.scenes[0].line = "Rewritten";
  claim.board.scenes[0].seconds = 90;
  claim.visuals[0] = randomUUID();
  claim.soundtrack.kind = "wav";
  claim.inputs[0].bytes = 1;
  claim.inputs.push({ source: "media", id: randomUUID(), mime: PNG, bytes: 1 });
  // The job the claim reported is still the job the store holds, and the
  // lease the claim returned is still the live one.
  const view = await store.readPreview(seed.subject.id, seed.revisionId);
  assert.deepEqual(view.latest, { ...job, state: "running" });
  assert.equal(
    (await store.readPreviewInput(job.id, expected.lease, 0)).length,
    expected.inputs[0].bytes,
  );
  // A reclaim of the same job builds its manifest from the stored row again.
  clock.advance(PREVIEW_LEASE_MS);
  const reclaimed = await store.claimPreview();
  assert.deepEqual(reclaimed.board, expected.board);
  assert.deepEqual(reclaimed.visuals, expected.visuals);
  assert.deepEqual(reclaimed.soundtrack, expected.soundtrack);
  assert.deepEqual(reclaimed.inputs, expected.inputs);
}

/** AC-14 */
async function unfinishedJobServesNoMedia(store) {
  const { seed, job } = await queuedPreview(store, { title: "Unfinished media" });
  assert.equal(await store.readPreviewMedia(seed.subject.id, seed.revisionId, job.id, "video"), null);
  const claim = await store.claimPreview();
  const artifacts = artifactPair();
  assert.equal((await store.finishPreview(job.id, { lease: claim.lease, ...artifacts })).state, "ready");
  // A second job of the same revision, not yet finished, serves nothing while
  // the ready job beside it keeps serving its own pair.
  const next = await store.queuePreview(
    seed.subject.id,
    seed.revisionId,
    queueBody(seed, { kind: "wav", assetId: seed.audioId }),
  );
  assert.equal(await store.readPreviewMedia(seed.subject.id, seed.revisionId, next.id, "video"), null);
  assert.equal(await store.readPreviewMedia(seed.subject.id, seed.revisionId, next.id, "captions"), null);
  const served = await store.readPreviewMedia(seed.subject.id, seed.revisionId, job.id, "captions");
  assert.equal(served?.equals(artifacts.vttBytes), true);
}

/** AC-10 */
async function refusesMalformedArtifacts(store) {
  const { seed, job } = await queuedPreview(store, { title: "Malformed artifacts" });
  const claim = await store.claimPreview();
  const good = artifactPair();
  const { mp4, vtt } = good;
  const notUtf8 = Buffer.concat([Buffer.from("WEBVTT\n\n", "latin1"), Buffer.from([0xff, 0xfe])]);
  const refused = [
    ["an empty MP4", { mp4: "", vtt }],
    ["an empty caption document", { mp4, vtt: "" }],
    ["MP4 data that is not base64", { mp4: "not base64 !!", vtt }],
    ["caption data that is not base64", { mp4, vtt: "%%%%" }],
    ["unpadded MP4 base64", { mp4: mp4.replace(/=+$/, ""), vtt }],
    ["a finish with no artifacts at all", {}],
    ["a missing caption document", { mp4 }],
    ["an MP4 path instead of bytes", { path: "/tmp/preview.mp4", vtt }],
    ["an MP4 URL instead of bytes", { url: "http://127.0.0.1/preview.mp4", vtt }],
    ["an MP4 box past the end of the file", { mp4: base64(boxBeyondEnd()), vtt }],
    ["an MP4 box smaller than its own header", { mp4: base64(tinyBox()), vtt }],
    ["a truncated MP4 box", { mp4: base64(syntheticMp4().subarray(0, 21)), vtt }],
    ["an MP4 without ftyp", { mp4: base64(syntheticMp4({ types: ["moov", "mdat"] })), vtt }],
    ["an MP4 without moov", { mp4: base64(syntheticMp4({ types: ["ftyp", "mdat"] })), vtt }],
    ["an MP4 without mdat", { mp4: base64(syntheticMp4({ types: ["ftyp", "moov"] })), vtt }],
    ["captions that are not UTF-8", { mp4, vtt: base64(notUtf8) }],
    ["captions without a WEBVTT header", { mp4, vtt: utf8("00:00.000 --> 00:01.000\nHook caption\n") }],
    ["a cue with one arrow", { mp4, vtt: utf8("WEBVTT\n\n00:00.000 -> 00:01.000\nHook\n") }],
    ["a cue with no arrow", { mp4, vtt: utf8("WEBVTT\n\n00:00.000 00:01.000\nHook\n") }],
    ["a cue that ends where it starts", { mp4, vtt: utf8("WEBVTT\n\n00:01.000 --> 00:01.000\nHook\n") }],
    ["a cue that ends before it starts", { mp4, vtt: utf8("WEBVTT\n\n00:05.000 --> 00:01.000\nHook\n") }],
    ["a cue whose seconds pass fifty-nine", { mp4, vtt: utf8("WEBVTT\n\n00:00.000 --> 00:01.999x\nHook\n") }],
    ["a cue whose minutes pass fifty-nine", { mp4, vtt: utf8("WEBVTT\n\n00:61.000 --> 01:02.000\nHook\n") }],
    ["an identifier with no timing line", { mp4, vtt: utf8("WEBVTT\n\nhook\nNot a timing line\n") }],
    ["a block that is not a cue", { mp4, vtt: utf8("WEBVTT\n\nHook caption\n") }],
    ["a caption document with no cues", { mp4, vtt: utf8("WEBVTT\n\nNOTE nothing to show\n") }],
  ];
  for (const [name, payload] of refused) {
    assert.deepEqual(
      await store.finishPreview(job.id, { lease: claim.lease, ...payload }),
      { invalid: true },
      `${name} must be refused`,
    );
  }
  // A failure report that also carries artifacts, and a failure code outside
  // the sanitized five, are not finishes either.
  assert.deepEqual(
    await store.finishPreview(job.id, { lease: claim.lease, error: "worker", mp4, vtt }),
    { invalid: true },
  );
  assert.deepEqual(
    await store.finishPreview(job.id, { lease: claim.lease, error: "exploded" }),
    { invalid: true },
  );
  // None of the refusals stored anything or ended the attempt.
  const view = await store.readPreview(seed.subject.id, seed.revisionId);
  assert.deepEqual(view.latest, { ...job, state: "running" });
  assert.equal(view.lastReady, null);
  for (const kind of ["video", "captions"]) {
    assert.equal(await store.readPreviewMedia(seed.subject.id, seed.revisionId, job.id, kind), null);
  }
  // The leased attempt still finishes once its artifacts are well formed.
  assert.deepEqual(await store.finishPreview(job.id, { lease: claim.lease, ...good }), {
    ...job,
    state: "ready",
  });
}

/** AC-10 at the decoded caption cap: 64 KiB is stored, one byte more is refused. */
async function captionLimitBoundary(store) {
  const { seed, job } = await queuedPreview(store, { title: "Caption limit" });
  const claim = await store.claimPreview();
  const { mp4 } = artifactPair();
  const over = paddedVtt(MAX_CAPTION_BYTES + 1);
  assert.equal(Buffer.byteLength(over, "utf8"), MAX_CAPTION_BYTES + 1);
  assert.deepEqual(
    await store.finishPreview(job.id, { lease: claim.lease, mp4, vtt: utf8(over) }),
    { tooLarge: true },
  );
  const atLimit = paddedVtt(MAX_CAPTION_BYTES);
  assert.equal(Buffer.byteLength(atLimit, "utf8"), MAX_CAPTION_BYTES);
  const finished = await store.finishPreview(job.id, {
    lease: claim.lease,
    mp4,
    vtt: utf8(atLimit),
  });
  assert.deepEqual(finished, { ...job, state: "ready" });
  const captions = await store.readPreviewMedia(seed.subject.id, seed.revisionId, job.id, "captions");
  assert.equal(captions?.equals(Buffer.from(atLimit, "utf8")), true);
}

/** A padded MP4 with a trailing free box and a NOTE block in the captions is accepted. */
async function acceptsPaddedArtifacts(store) {
  const { seed, job } = await queuedPreview(store, { title: "Padded artifacts" });
  const claim = await store.claimPreview();
  // A real fast-start file may carry a free box after mdat, and captions may
  // carry a NOTE block: neither is a malformed artifact.
  const video = paddedMp4(syntheticMp4().length + 64);
  const captions = Buffer.from(syntheticVtt({ extra: "NOTE\npadding note\n" }), "utf8");
  const finished = await store.finishPreview(job.id, {
    lease: claim.lease,
    mp4: video.toString("base64"),
    vtt: captions.toString("base64"),
  });
  assert.deepEqual(finished, { ...job, state: "ready" });
  const served = await store.readPreviewMedia(seed.subject.id, seed.revisionId, job.id, "video");
  assert.equal(served?.equals(video), true);
}

export const sharedPreviewLeaseCases = [
  ["AC-1", "Concurrent claimPreview calls award the oldest queued job only once", oldestQueuedPreviewClaimedOnce],
  ["AC-2", "An empty claim returns null", emptyClaim],
  ["AC-3", "the claim describes each frozen source and ID pair once in first-use order with its exact byte length", manifestFirstUseOrderAndLengths],
  ["AC-3", "the claim describes each source and ID pair once across a UUID collision in both namespaces", manifestResolvesBothNamespaces],
  ["AC-4", "readPreviewInput serves only the indexed bytes from the leased snapshot", inputsServeTheIndexedBytes],
  ["AC-5", "An expired lease cannot retrieve inputs", expiredLeaseLosesInputs],
  ["AC-6", "renewPreview extends a live lease to 60 seconds from renewal", renewExtendsSixtySecondsFromRenewal],
  ["AC-7", "At exactly expiry readPreview projects interrupted", expiryProjectsInterrupted],
  ["AC-8", "Reclaim rotates the lease and preserves the manifest inputs", reclaimRotatesLeaseAndKeepsInputs],
  ["AC-8", "A job abandoned three times fails and the next job is claimed", abandonedJobStopsBeingReclaimed],
  ["AC-8", "Abandoned jobs are failed only when a claim reaches them", abandonedJobsAreFailedInQueueOrder],
  ["AC-8", "The last abandoned job fails and leaves nothing to claim", lastAbandonedJobLeavesTheQueueEmpty],
  ["AC-8", "a returned claim is detached from stored state", claimIsDetachedFromStoredState],
  ["AC-9", "The replaced lease cannot renew or finish", replacedLeaseIsRefused],
  ["AC-10", "A valid completion makes both artifacts visible together", completionMakesBothArtifactsVisible],
  ["AC-12", "Concurrent finishes allow only one terminal transition", concurrentFinishesTransitionOnce],
  ["AC-13", "A failed job retains the previous lastReady in readPreview", failedJobKeepsPreviousLastReady],
  ["AC-14", "readPreviewMedia hides cross-topic, wrong-revision and unfinished artifacts", mediaVisibility],
  ["AC-14", "an unfinished job serves no media while a ready job beside it still does", unfinishedJobServesNoMedia],
  ["finish", "finishPreview rejects empty, malformed or dodged artifacts before storage", refusesMalformedArtifacts],
  ["finish", "finishPreview accepts captions at the 64 KiB decoded limit and refuses one byte more", captionLimitBoundary],
  ["finish", "finishPreview accepts a trailing free box and a NOTE block", acceptsPaddedArtifacts],
];
