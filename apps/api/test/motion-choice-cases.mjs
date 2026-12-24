/**
 * Shared motion choice scenarios — promoting one ready clip to a generated MP4
 * and restoring the original still — run against whichever TOPIC_STORE the
 * memory suite or the PostgreSQL suite opened. Every fixture is built through
 * the public store API with synthetic UUIDs, boards, stills and clips; the
 * generated names and the provenance every read derives come from the job
 * relation, never from a filename or a rights string.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {
  MOTION_CLIP,
  MOTION_CLIP_BYTES,
  claimedMotion,
} from "./motion-lease-cases.mjs";
import { motionBody, motionSeed } from "./motion-queue-cases.mjs";
import { boardText, saveNewVideoHead } from "./narration-store-cases.mjs";
import {
  BEATS,
  CANONICAL_UUID,
  JPEG,
  MP4,
  PNG,
  mediaOf,
  previewSeed,
} from "./preview-store-cases.mjs";
import { syntheticMp4 } from "./preview-lease-cases.mjs";
import { approvedDecision, finishReady, setScript } from "./cut-review-cases.mjs";
import { conflict } from "./revision-cases.mjs";

/** The exact six fields of one promoted MP4 asset, sorted. */
const PROMOTED_FIELDS = ["generated", "id", "mime", "name", "rights", "size"];

/** The exact five fields of the derived provenance a promoted clip carries. */
const PROVENANCE_FIELDS = [
  "beat",
  "jobId",
  "revisionId",
  "sourceAssetId",
  "workflow",
];

/** The exact decoded length of one synthetic import of this MIME type. */
const decodedLength = (mime) => Buffer.from(mediaOf(mime).base64, "base64").length;

/** A clone through JSON so a later mutation cannot alias stored state. */
const snap = (value) => JSON.parse(JSON.stringify(value));

/** One clip whose bytes belong to its own beat, never shared with another. */
const beatClip = (payload) =>
  syntheticMp4({ payloads: { mdat: Buffer.from(payload, "latin1") } });

/** One JSON-safe copy of an asset as the store returned it. */
const assetOf = (view, id) => view.assets.find((asset) => asset.id === id);

/**
 * A Color topic whose five visual beats each hold their own imported still, so
 * a choice on one beat can be shown to leave every other beat exactly alone.
 */
export async function perBeatStills(store, { title = "Per-beat stills" } = {}) {
  const seed = await motionSeed(store, { title, visuals: [null, null, null, null, null] });
  const stills = {};
  for (const beat of BEATS) {
    const mime = beat === "Setup" || beat === "Result" ? JPEG : PNG;
    const still = await store.importMedia(
      seed.subject.id,
      mediaOf(mime, `${beat.toLowerCase()}${mime === JPEG ? ".jpg" : ".png"}`),
    );
    const view = await store.setMedia(seed.subject.id, seed.revisionId, {
      slot: beat,
      assetId: still.id,
    });
    assert.equal(view.slots[beat], still.id, `the ${beat} beat must hold its own still`);
    stills[beat] = still.id;
  }
  return { ...seed, stills, visuals: BEATS.map((beat) => stills[beat]) };
}

/** One ready motion job of the named beat on an already seeded topic. */
export async function readyBeatMotion(
  store,
  seed,
  beat = "Hook",
  { clip = MOTION_CLIP, body: patch = {} } = {},
) {
  const body = motionBody(seed, beat, patch);
  const queued = await store.queueMotion(seed.subject.id, seed.revisionId, body);
  assert.equal(queued.state, "queued", `the ${beat} motion must queue`);
  const claim = await store.claimMotion();
  assert.equal(claim?.id, queued.id, `the ${beat} motion must be claimed once`);
  const finished = await store.finishMotion(queued.id, { lease: claim.lease, clipBase64: clip });
  assert.equal(finished.state, "ready", `the ${beat} motion must finish ready`);
  return { seed, body, job: finished, claim };
}

/** One ready motion job on a topic of its own. */
export async function readyMotion(store, options = {}) {
  const claimed = await claimedMotion(store, options);
  const finished = await store.finishMotion(claimed.job.id, {
    lease: claimed.claim.lease,
    clipBase64: options.clip ?? MOTION_CLIP,
  });
  assert.equal(finished.state, "ready", "the motion job must finish ready");
  return { ...claimed, job: finished };
}

/** The exact choice body a creator sends for one action. */
export const chooseUse = (expectedAssetId) => ({ action: "use", expectedAssetId });
export const chooseRestore = (expectedAssetId) => ({
  action: "restore",
  expectedAssetId,
});

/** AC-1 */
async function usePromotesTheExactClip(store) {
  const seed = await perBeatStills(store, { title: "Promoted clip" });
  const source = await store.importMedia(seed.subject.id, {
    ...mediaOf(PNG, "hook-still.png"),
    rights: "Creator archive 2019",
  });
  const assigned = await store.setMedia(seed.subject.id, seed.revisionId, {
    slot: "Hook",
    assetId: source.id,
  });
  assert.equal(assigned.slots.Hook, source.id);
  const clip = beatClip("hook-motion-clip");
  const { job } = await readyBeatMotion(store, seed, "Hook", {
    clip: clip.toString("base64"),
    body: { sourceAssetId: source.id },
  });

  const view = await store.chooseMotion(
    seed.subject.id,
    seed.revisionId,
    job.id,
    chooseUse(source.id),
  );
  assert.ok(view !== null && view.conflict !== true, "the use must succeed");
  const generatedId = view.slots.Hook;
  assert.match(generatedId, CANONICAL_UUID);
  assert.notEqual(generatedId, source.id, "the clip is its own derived asset");

  // The exact metadata of one promoted clip: inherited rights, its own name
  // and the complete provenance its job relation derives.
  const generated = assetOf(view, generatedId);
  assert.deepEqual(generated, {
    id: generatedId,
    name: "hook-still-motion.mp4",
    mime: MP4,
    size: clip.length,
    rights: "Creator archive 2019",
    generated: {
      jobId: job.id,
      sourceAssetId: source.id,
      revisionId: seed.revisionId,
      beat: "Hook",
      workflow: "wan22-i2v-v1",
    },
  });
  assert.deepEqual(Object.keys(generated).sort(), PROMOTED_FIELDS);
  assert.deepEqual(Object.keys(generated.generated).sort(), PROVENANCE_FIELDS);
  // No private byte or provider detail ever reaches creator metadata.
  for (const hidden of ["bytes", "lease", "clipBase64", "path"]) {
    assert.equal(hidden in generated, false, `${hidden} must stay private`);
  }
  // The job names its promoted asset and serves the exact clip.
  assert.deepEqual((await store.readMotion(seed.subject.id, seed.revisionId)).jobs, [
    { ...job, assetId: generatedId },
  ]);
  assert.equal(
    (await store.readMotionBytes(seed.subject.id, seed.revisionId, job.id, "clip"))?.equals(clip),
    true,
    "the promoted bytes are the exact clip",
  );
  // The library lists the one promoted asset beside the imports, and the
  // generated provenance is derived from the job, not stored on the import.
  const library = await store.listMedia(seed.subject.id);
  assert.equal(library.filter((asset) => asset.generated !== undefined).length, 1);
  assert.deepEqual(assetOf({ assets: library }, generatedId), generated);
  assert.deepEqual(assetOf(view, source.id), {
    id: source.id,
    name: "hook-still.png",
    mime: PNG,
    size: decodedLength(PNG),
    rights: "Creator archive 2019",
  });
}

/** AC-2 */
async function useLeavesTheSourceAndOtherSlots(store) {
  const seed = await perBeatStills(store, { title: "Untouched neighbours" });
  const sourceBytes = Buffer.from(mediaOf(PNG).base64, "base64");
  const before = await store.readMedia(seed.subject.id, seed.revisionId);
  const libraryBefore = await store.listMedia(seed.subject.id);
  const clip = beatClip("neighbour-clip");
  const { job } = await readyBeatMotion(store, seed, "Hook", {
    clip: clip.toString("base64"),
  });

  const view = await store.chooseMotion(
    seed.subject.id,
    seed.revisionId,
    job.id,
    chooseUse(seed.stills.Hook),
  );
  assert.ok(view !== null && view.conflict !== true, "the use must succeed");
  const generatedId = view.slots.Hook;
  assert.notEqual(generatedId, seed.stills.Hook);

  // Every other slot of the board is exactly as it was, Audio included.
  assert.deepEqual(view.slots, {
    Hook: generatedId,
    Setup: seed.stills.Setup,
    Change: seed.stills.Change,
    Result: seed.stills.Result,
    Takeaway: seed.stills.Takeaway,
    Audio: null,
  });
  // The original source is still stored, still listed and still readable.
  assert.deepEqual(
    assetOf(view, seed.stills.Hook),
    assetOf(before, seed.stills.Hook),
    "the original still keeps its exact metadata",
  );
  assert.equal("generated" in assetOf(view, seed.stills.Hook), false);
  assert.equal(
    (await store.readMotionBytes(seed.subject.id, seed.revisionId, job.id, "source"))?.equals(
      sourceBytes,
    ),
    true,
    "the frozen still stays readable after the promotion",
  );
  // The four untouched beats keep their own stills in the library as well.
  const library = await store.listMedia(seed.subject.id);
  assert.deepEqual(
    library.filter((asset) => libraryBefore.some((role) => role.id === asset.id)),
    libraryBefore,
    "no import changed",
  );
  assert.equal(library.length, libraryBefore.length + 1, "one derived asset was added");
  // The frozen job keeps the still it animated, beside its promoted clip.
  const stored = (await store.readMotion(seed.subject.id, seed.revisionId)).jobs[0];
  assert.equal(stored.sourceAssetId, seed.stills.Hook);
  assert.equal(stored.assetId, generatedId);
}

/** AC-3 */
async function restoreReturnsThePhotoAndKeepsTheClip(store) {
  const seed = await perBeatStills(store, { title: "Restore keeps the clip" });
  const clip = beatClip("restored-clip");
  const { job } = await readyBeatMotion(store, seed, "Hook", {
    clip: clip.toString("base64"),
  });
  const used = await store.chooseMotion(
    seed.subject.id,
    seed.revisionId,
    job.id,
    chooseUse(seed.stills.Hook),
  );
  const generatedId = used.slots.Hook;

  const restored = await store.chooseMotion(
    seed.subject.id,
    seed.revisionId,
    job.id,
    chooseRestore(generatedId),
  );
  assert.ok(restored !== null && restored.conflict !== true, "the restore must succeed");
  assert.equal(restored.slots.Hook, seed.stills.Hook, "the original photo is selected again");
  assert.deepEqual(restored.slots, {
    Hook: seed.stills.Hook,
    Setup: seed.stills.Setup,
    Change: seed.stills.Change,
    Result: seed.stills.Result,
    Takeaway: seed.stills.Takeaway,
    Audio: null,
  });
  // The promoted clip stays in the library with its bytes and provenance, and
  // the job keeps its promoted asset reference after the restore.
  const generated = assetOf(restored, generatedId);
  assert.deepEqual(generated, {
    id: generatedId,
    name: "hook-motion.mp4",
    mime: MP4,
    size: clip.length,
    rights: "Original work",
    generated: {
      jobId: job.id,
      sourceAssetId: seed.stills.Hook,
      revisionId: seed.revisionId,
      beat: "Hook",
      workflow: "wan22-i2v-v1",
    },
  });
  assert.equal(
    (await store.readMotionBytes(seed.subject.id, seed.revisionId, job.id, "clip"))?.equals(clip),
    true,
    "the promoted bytes stay readable after a restore",
  );
  assert.deepEqual((await store.readMotion(seed.subject.id, seed.revisionId)).jobs, [
    { ...job, assetId: generatedId },
  ]);
}

/** AC-4 */
async function secondUseReusesThePromotedAsset(store) {
  const seed = await perBeatStills(store, { title: "Second use" });
  const { job } = await readyBeatMotion(store, seed, "Hook");
  const first = await store.chooseMotion(
    seed.subject.id,
    seed.revisionId,
    job.id,
    chooseUse(seed.stills.Hook),
  );
  const generatedId = first.slots.Hook;
  const libraryAfterFirst = await store.listMedia(seed.subject.id);
  const restored = await store.chooseMotion(
    seed.subject.id,
    seed.revisionId,
    job.id,
    chooseRestore(generatedId),
  );
  assert.equal(restored.slots.Hook, seed.stills.Hook);

  const second = await store.chooseMotion(
    seed.subject.id,
    seed.revisionId,
    job.id,
    chooseUse(seed.stills.Hook),
  );
  assert.ok(second !== null && second.conflict !== true, "the second use must succeed");
  assert.equal(second.slots.Hook, generatedId, "the same promoted asset is reused");
  assert.deepEqual(
    await store.listMedia(seed.subject.id),
    libraryAfterFirst,
    "no second library entry is created",
  );
  assert.equal(
    second.assets.filter((asset) => asset.generated !== undefined).length,
    1,
    "the topic derives one clip for one job",
  );
  assert.deepEqual((await store.readMotion(seed.subject.id, seed.revisionId)).jobs, [
    { ...job, assetId: generatedId },
  ]);
}

/** AC-5 */
async function staleExpectedOrDifferentSourceConflicts(store) {
  const seed = await perBeatStills(store, { title: "Guarded use" });
  const { job } = await readyBeatMotion(store, seed, "Hook");
  const before = snap(await store.readMedia(seed.subject.id, seed.revisionId));
  const library = snap(await store.listMedia(seed.subject.id));

  // A choice that names a slot the beat never held, or another beat's still,
  // conflicts and promotes nothing.
  for (const [label, choice] of [
    ["an unknown slot", chooseUse(randomUUID())],
    ["another beat's still", chooseUse(seed.stills.Setup)],
    ["a null expected slot", { action: "use", expectedAssetId: null }],
    ["an unknown action", { action: "publish", expectedAssetId: seed.stills.Hook }],
    ["a non-uuid expected slot", { action: "use", expectedAssetId: "not-a-uuid" }],
  ]) {
    assert.deepEqual(
      await store.chooseMotion(seed.subject.id, seed.revisionId, job.id, choice),
      conflict,
      `${label} must conflict`,
    );
  }
  // Nothing was ever promoted, so there is nothing a restore could undo.
  assert.deepEqual(
    await store.chooseMotion(
      seed.subject.id,
      seed.revisionId,
      job.id,
      chooseRestore(seed.stills.Hook),
    ),
    conflict,
    "a restore needs a promoted clip",
  );
  assert.deepEqual(snap(await store.readMedia(seed.subject.id, seed.revisionId)), before);
  assert.deepEqual(snap(await store.listMedia(seed.subject.id)), library);

  // After a use the still is no longer the saved slot, so the stale
  // expectation of a second use and of a restore both conflict.
  const used = await store.chooseMotion(
    seed.subject.id,
    seed.revisionId,
    job.id,
    chooseUse(seed.stills.Hook),
  );
  const generatedId = used.slots.Hook;
  assert.deepEqual(
    await store.chooseMotion(
      seed.subject.id,
      seed.revisionId,
      job.id,
      chooseUse(seed.stills.Hook),
    ),
    conflict,
    "a stale expected slot conflicts",
  );
  assert.deepEqual(
    await store.chooseMotion(
      seed.subject.id,
      seed.revisionId,
      job.id,
      chooseRestore(seed.stills.Hook),
    ),
    conflict,
    "a restore naming the source instead of the promoted clip conflicts",
  );
  assert.equal((await store.readMedia(seed.subject.id, seed.revisionId)).slots.Hook, generatedId);

  // The beat holds another still than the one the job animated: a use naming
  // the saved slot is still a different source and conflicts.
  const replacement = await store.importMedia(seed.subject.id, mediaOf(JPEG, "replacement.jpg"));
  const moved = await store.setMedia(seed.subject.id, seed.revisionId, {
    slot: "Hook",
    assetId: replacement.id,
  });
  assert.equal(moved.slots.Hook, replacement.id);
  assert.deepEqual(
    await store.chooseMotion(
      seed.subject.id,
      seed.revisionId,
      job.id,
      chooseUse(replacement.id),
    ),
    conflict,
    "a different source conflicts even at the saved slot",
  );
  assert.deepEqual(
    await store.chooseMotion(
      seed.subject.id,
      seed.revisionId,
      job.id,
      chooseRestore(generatedId),
    ),
    conflict,
    "the promoted clip is no longer the saved slot",
  );
  assert.equal((await store.readMedia(seed.subject.id, seed.revisionId)).slots.Hook, replacement.id);
}

/** AC-6 */
async function restoreConflictsWhenThePromotedClipIsReplaced(store) {
  const seed = await perBeatStills(store, { title: "Replaced promoted clip" });
  const { job } = await readyBeatMotion(store, seed, "Hook");
  const used = await store.chooseMotion(
    seed.subject.id,
    seed.revisionId,
    job.id,
    chooseUse(seed.stills.Hook),
  );
  const generatedId = used.slots.Hook;
  // An ordinary import replaces the promoted clip in the beat.
  const other = await store.importMedia(seed.subject.id, mediaOf(MP4, "other-clip.mp4"));
  const moved = await store.setMedia(seed.subject.id, seed.revisionId, {
    slot: "Hook",
    assetId: other.id,
  });
  assert.equal(moved.slots.Hook, other.id, "ordinary footage still replaces a clip");

  // Both the displayed slot and the promoted id conflict, leaving the
  // replacement in place and the promoted asset in the library.
  assert.deepEqual(
    await store.chooseMotion(seed.subject.id, seed.revisionId, job.id, chooseRestore(other.id)),
    conflict,
    "a restore of a promoted clip that is no longer saved conflicts",
  );
  assert.deepEqual(
    await store.chooseMotion(
      seed.subject.id,
      seed.revisionId,
      job.id,
      chooseRestore(generatedId),
    ),
    conflict,
    "the stale promoted id conflicts as well",
  );
  const after = await store.readMedia(seed.subject.id, seed.revisionId);
  assert.equal(after.slots.Hook, other.id, "the replaced beat is untouched");
  assert.deepEqual(assetOf(after, generatedId), assetOf(moved, generatedId));
  assert.deepEqual((await store.readMotion(seed.subject.id, seed.revisionId)).jobs, [
    { ...job, assetId: generatedId },
  ]);
}

/** AC-7 */
async function nonreadyJobsAndForeignPaths(store) {
  const seed = await perBeatStills(store, { title: "Nonready choice" });
  const body = motionBody(seed, "Hook");
  const queued = await store.queueMotion(seed.subject.id, seed.revisionId, body);
  const before = snap(await store.readMedia(seed.subject.id, seed.revisionId));
  const library = snap(await store.listMedia(seed.subject.id));

  // A queued job has no clip to choose, for either action.
  for (const choice of [chooseUse(seed.stills.Hook), chooseRestore(seed.stills.Hook)]) {
    assert.deepEqual(
      await store.chooseMotion(seed.subject.id, seed.revisionId, queued.id, choice),
      conflict,
    );
  }
  // A running attempt keeps its clip private, so it cannot be chosen either.
  const claim = await store.claimMotion();
  assert.equal(claim.id, queued.id);
  for (const choice of [chooseUse(seed.stills.Hook), chooseRestore(seed.stills.Hook)]) {
    assert.deepEqual(
      await store.chooseMotion(seed.subject.id, seed.revisionId, queued.id, choice),
      conflict,
    );
  }
  // A failed job never holds a clip.
  const failed = await store.finishMotion(queued.id, { lease: claim.lease, clipBase64: null });
  assert.equal(failed.state, "failed");
  for (const choice of [chooseUse(seed.stills.Hook), chooseRestore(seed.stills.Hook)]) {
    assert.deepEqual(
      await store.chooseMotion(seed.subject.id, seed.revisionId, queued.id, choice),
      conflict,
    );
  }
  assert.deepEqual(snap(await store.readMedia(seed.subject.id, seed.revisionId)), before);
  assert.deepEqual(snap(await store.listMedia(seed.subject.id)), library);

  // Foreign job paths resolve to null: another topic, another topic's
  // revision, the Post revision, a newer head, an unknown job and malformed
  // ids of any kind.
  const { job } = await readyBeatMotion(store, seed, "Hook");
  const other = await perBeatStills(store, { title: "Other choice topic" });
  const head = await saveNewVideoHead(store, seed);
  assert.notEqual(head, seed.revisionId);
  const nullCases = [
    [other.subject.id, other.revisionId, job.id],
    [seed.subject.id, other.revisionId, job.id],
    [other.subject.id, seed.revisionId, job.id],
    [seed.subject.id, seed.postId, job.id],
    [seed.subject.id, head, job.id],
    [seed.subject.id, seed.revisionId, randomUUID()],
    [seed.subject.id, seed.revisionId, "not-a-uuid"],
    [randomUUID(), seed.revisionId, job.id],
    [seed.subject.id, randomUUID(), job.id],
    [seed.subject.id, "not-a-uuid", job.id],
    ["not-a-uuid", seed.revisionId, job.id],
  ];
  for (const [topicId, revisionId, jobId] of nullCases) {
    for (const choice of [chooseUse(seed.stills.Hook), chooseRestore(seed.stills.Hook)]) {
      assert.equal(
        await store.chooseMotion(topicId, revisionId, jobId, choice),
        null,
        `${jobId} must not be choosable through ${topicId}/${revisionId}`,
      );
    }
  }
  // The matching path still answers, so the refusals above were identity
  // rather than the job: the old head is superseded and conflicts, and the
  // newer head holds its own jobs.
  assert.deepEqual(
    await store.chooseMotion(
      seed.subject.id,
      seed.revisionId,
      job.id,
      chooseUse(seed.stills.Hook),
    ),
    conflict,
    "a superseded head conflicts",
  );
  const next = await store.importMedia(seed.subject.id, mediaOf(PNG, "next-head.png"));
  await store.setMedia(seed.subject.id, head, { slot: "Hook", assetId: next.id });
  const nextBody = motionBody({ ...seed, revisionId: head }, "Hook");
  const nextJob = await store.queueMotion(seed.subject.id, head, {
    ...nextBody,
    sourceAssetId: next.id,
  });
  assert.equal(nextJob.state, "queued");
  const nextClaim = await store.claimMotion();
  assert.equal(nextClaim.id, nextJob.id);
  const nextReady = await store.finishMotion(nextJob.id, {
    lease: nextClaim.lease,
    clipBase64: MOTION_CLIP,
  });
  assert.equal(nextReady.state, "ready");
  const chosen = await store.chooseMotion(
    seed.subject.id,
    head,
    nextJob.id,
    chooseUse(next.id),
  );
  assert.ok(chosen !== null && chosen.conflict !== true, "the newer head's own job chooses");
  assert.notEqual(chosen.slots.Hook, next.id);
}

/** AC-8 */
async function ineligibleRevisionsConflict(store) {
  const cases = [
    [
      "an archived topic",
      async (seed) => store.patchTopic(seed.subject.id, { archived: true }),
    ],
    [
      "a superseded head",
      async (seed) => saveNewVideoHead(store, seed),
    ],
    [
      "a verification loss",
      async (seed) => store.setClaimStatus(seed.subject.id, seed.kept.id, "open"),
    ],
  ];
  for (const [label, ineligible] of cases) {
    const seed = await perBeatStills(store, { title: `Ineligible ${label}` });
    const { job } = await readyBeatMotion(store, seed, "Hook");
    await ineligible(seed);
    assert.deepEqual(
      await store.chooseMotion(
        seed.subject.id,
        seed.revisionId,
        job.id,
        chooseUse(seed.stills.Hook),
      ),
      conflict,
      `${label} admits no use`,
    );
    assert.deepEqual(
      await store.chooseMotion(
        seed.subject.id,
        seed.revisionId,
        job.id,
        chooseRestore(seed.stills.Hook),
      ),
      conflict,
      `${label} admits no restore`,
    );
  }
  // Reverifying leaves the frozen counter behind the live one, so the flag and
  // its refusal stay.
  const flagged = await perBeatStills(store, { title: "Reverified flag" });
  const flaggedJob = (await readyBeatMotion(store, flagged, "Hook")).job;
  await store.setClaimStatus(flagged.subject.id, flagged.kept.id, "open");
  await store.setClaimStatus(flagged.subject.id, flagged.kept.id, "verified");
  assert.deepEqual(
    await store.chooseMotion(
      flagged.subject.id,
      flagged.revisionId,
      flaggedJob.id,
      chooseUse(flagged.stills.Hook),
    ),
    conflict,
    "a reverified brief stays flagged",
  );

  // A restore is refused on an ineligible revision as well, keeping the
  // promoted clip in the saved slot.
  const archived = await perBeatStills(store, { title: "Archived restore" });
  const archivedJob = (await readyBeatMotion(store, archived, "Hook")).job;
  const promoted = await store.chooseMotion(
    archived.subject.id,
    archived.revisionId,
    archivedJob.id,
    chooseUse(archived.stills.Hook),
  );
  const generatedId = promoted.slots.Hook;
  await store.patchTopic(archived.subject.id, { archived: true });
  assert.deepEqual(
    await store.chooseMotion(
      archived.subject.id,
      archived.revisionId,
      archivedJob.id,
      chooseRestore(generatedId),
    ),
    conflict,
    "an archived topic admits no restore",
  );
  assert.equal(
    (await store.readMedia(archived.subject.id, archived.revisionId)).slots.Hook,
    generatedId,
  );

  const superseded = await perBeatStills(store, { title: "Superseded restore" });
  const supersededJob = (await readyBeatMotion(store, superseded, "Hook")).job;
  const supersededPromoted = await store.chooseMotion(
    superseded.subject.id,
    superseded.revisionId,
    supersededJob.id,
    chooseUse(superseded.stills.Hook),
  );
  const supersededGenerated = supersededPromoted.slots.Hook;
  const head = await saveNewVideoHead(store, superseded);
  assert.notEqual(head, superseded.revisionId);
  assert.deepEqual(
    await store.chooseMotion(
      superseded.subject.id,
      superseded.revisionId,
      supersededJob.id,
      chooseRestore(supersededGenerated),
    ),
    conflict,
    "a superseded head admits no restore",
  );
  assert.equal(
    (await store.readMedia(superseded.subject.id, superseded.revisionId)).slots.Hook,
    supersededGenerated,
  );
}

/** AC-9 */
async function racingUsesPromoteOnce(store) {
  const seed = await perBeatStills(store, { title: "Racing use" });
  const { job } = await readyBeatMotion(store, seed, "Hook");
  const results = await Promise.all([
    store.chooseMotion(seed.subject.id, seed.revisionId, job.id, chooseUse(seed.stills.Hook)),
    store.chooseMotion(seed.subject.id, seed.revisionId, job.id, chooseUse(seed.stills.Hook)),
  ]);
  const winners = results.filter((result) => result !== null && result.conflict !== true);
  assert.equal(winners.length, 1, "one racing use request must promote");
  assert.deepEqual(
    results.filter((result) => result?.conflict === true),
    [conflict],
    "the other racing use request must conflict",
  );
  const generatedId = winners[0].slots.Hook;
  const library = await store.listMedia(seed.subject.id);
  assert.deepEqual(
    library.filter((asset) => asset.generated !== undefined).map((asset) => asset.id),
    [generatedId],
    "exactly one promotion is stored",
  );
  assert.deepEqual((await store.readMotion(seed.subject.id, seed.revisionId)).jobs, [
    { ...job, assetId: generatedId },
  ]);
  assert.equal(
    (await store.readMedia(seed.subject.id, seed.revisionId)).slots.Hook,
    generatedId,
  );
}

/** AC-10 */
async function rejectsGenericAssignmentOfADerivedAsset(store) {
  const seed = await perBeatStills(store, { title: "Derived asset guard" });
  const { job } = await readyBeatMotion(store, seed, "Hook");
  const used = await store.chooseMotion(
    seed.subject.id,
    seed.revisionId,
    job.id,
    chooseUse(seed.stills.Hook),
  );
  const generatedId = used.slots.Hook;
  const before = snap(await store.readMedia(seed.subject.id, seed.revisionId));
  const library = snap(await store.listMedia(seed.subject.id));

  // Neither the same beat, another beat nor even the Audio slot of the same
  // revision may be assigned the derived asset.
  for (const slot of ["Hook", "Change", "Setup", "Audio"]) {
    assert.deepEqual(
      await store.setMedia(seed.subject.id, seed.revisionId, { slot, assetId: generatedId }),
      conflict,
      `the ${slot} slot must refuse the derived asset`,
    );
  }
  // A newer Color head of the same topic refuses it as well, and so does a
  // Documentary board: provenance, not the MIME type, decides.
  const colorHead = await saveNewVideoHead(store, seed, {
    text: boardText(seed.lines, "Color"),
  });
  const documentaryHead = await saveNewVideoHead(store, seed, {
    text: boardText(seed.lines, "Documentary"),
  });
  for (const revisionId of [colorHead, documentaryHead]) {
    for (const slot of ["Hook", "Change"]) {
      assert.deepEqual(
        await store.setMedia(seed.subject.id, revisionId, { slot, assetId: generatedId }),
        conflict,
        `a new revision's ${slot} slot must refuse the derived asset`,
      );
    }
    assert.deepEqual(await store.readMedia(seed.subject.id, revisionId).then((view) => view.slots), {
      Hook: null,
      Setup: null,
      Change: null,
      Result: null,
      Takeaway: null,
      Audio: null,
    });
  }
  // Nothing was assigned anywhere and the library is unchanged.
  assert.deepEqual(snap(await store.readMedia(seed.subject.id, seed.revisionId)), before);
  assert.deepEqual(snap(await store.listMedia(seed.subject.id)), library);
}

/** AC-11 */
async function stillAcceptsOrdinaryFootageImports(store) {
  const seed = await perBeatStills(store, { title: "Footage still selectable" });
  const { job } = await readyBeatMotion(store, seed, "Hook");
  const used = await store.chooseMotion(
    seed.subject.id,
    seed.revisionId,
    job.id,
    chooseUse(seed.stills.Hook),
  );
  const generatedId = used.slots.Hook;
  // An ordinary imported MP4 assignment is admitted, as it always was.
  const footage = await store.importMedia(seed.subject.id, mediaOf(MP4, "footage.mp4"));
  const assigned = await store.setMedia(seed.subject.id, seed.revisionId, {
    slot: "Change",
    assetId: footage.id,
  });
  assert.ok(assigned !== null && assigned.conflict !== true, "footage must assign");
  assert.equal(assigned.slots.Change, footage.id);
  assert.deepEqual(assetOf(assigned, footage.id), {
    id: footage.id,
    name: "footage.mp4",
    mime: MP4,
    size: decodedLength(MP4),
    rights: "Original work",
  });
  assert.equal(
    "generated" in assetOf(assigned, footage.id),
    false,
    "an import is never provenance",
  );
  // The derived clip is still refused beside the footage, and the footage
  // reports no provenance of its own.
  assert.deepEqual(
    await store.setMedia(seed.subject.id, seed.revisionId, {
      slot: "Setup",
      assetId: generatedId,
    }),
    conflict,
    "the derived clip is still refused beside the footage",
  );
  const library = await store.listMedia(seed.subject.id);
  assert.equal(
    "generated" in library.find((asset) => asset.id === footage.id),
    false,
    "ordinary footage reports no provenance of its own",
  );
}

/** AC-12 */
async function servesThePromotedClipBytes(store) {
  const seed = await perBeatStills(store, { title: "Bytes after promotion" });
  const clip = beatClip("promoted-bytes");
  const sourceBytes = Buffer.from(mediaOf(PNG).base64, "base64");
  const { job } = await readyBeatMotion(store, seed, "Hook", {
    clip: clip.toString("base64"),
  });
  assert.equal(
    (await store.readMotionBytes(seed.subject.id, seed.revisionId, job.id, "clip"))?.equals(clip),
    true,
    "the ready candidate is served",
  );
  const used = await store.chooseMotion(
    seed.subject.id,
    seed.revisionId,
    job.id,
    chooseUse(seed.stills.Hook),
  );
  assert.notEqual(used.slots.Hook, seed.stills.Hook);
  // After the promotion the job serves the very same clip from its promoted
  // asset, and the still it animated is unchanged.
  assert.equal(
    (await store.readMotionBytes(seed.subject.id, seed.revisionId, job.id, "clip"))?.equals(clip),
    true,
    "the promoted bytes are the same clip",
  );
  assert.equal(
    (await store.readMotionBytes(seed.subject.id, seed.revisionId, job.id, "source"))?.equals(
      sourceBytes,
    ),
    true,
  );
  const promoted = assetOf(await store.readMedia(seed.subject.id, seed.revisionId), used.slots.Hook);
  assert.equal(promoted.size, clip.length, "the promoted asset holds the exact clip length");
}

/** AC-13 */
async function previewAcceptsThePromotedClip(store) {
  const seed = await previewSeed(store, { title: "Preview admits the clip" });
  const { job } = await readyBeatMotion(store, seed, "Hook");
  const used = await store.chooseMotion(
    seed.subject.id,
    seed.revisionId,
    job.id,
    chooseUse(seed.visuals[0]),
  );
  const generatedId = used.slots.Hook;
  assert.notEqual(generatedId, seed.visuals[0]);

  const visuals = [
    used.slots.Hook,
    used.slots.Setup,
    used.slots.Change,
    used.slots.Result,
    used.slots.Takeaway,
  ];
  const queued = await store.queuePreview(seed.subject.id, seed.revisionId, {
    requestId: randomUUID(),
    visuals,
    soundtrack: { kind: "silent" },
  });
  assert.ok(queued !== null && queued.conflict !== true, "the new visual id must be admitted");
  assert.equal(queued.state, "queued");
  assert.deepEqual(queued.visuals, visuals);
  // The claim names the clip as its own input with the exact stored length and
  // serves the very same bytes.
  const claim = await store.claimPreview();
  assert.equal(claim?.id, queued.id);
  const index = claim.inputs.findIndex((input) => input.id === generatedId);
  assert.notEqual(index, -1, "the confirmed clip is one of the frozen inputs");
  assert.deepEqual(claim.inputs[index], {
    source: "media",
    id: generatedId,
    mime: MP4,
    bytes: MOTION_CLIP_BYTES.length,
  });
  assert.equal(
    (await store.readPreviewInput(claim.id, claim.lease, index))?.equals(MOTION_CLIP_BYTES),
    true,
    "the claim serves the exact promoted clip bytes",
  );
}

/** AC-14 */
async function cutEligibilityFollowsUseAndExactRestore(store) {
  const seed = await previewSeed(store, { title: "Cut after use" });
  await setScript(store, seed, "Approved");
  const job = await finishReady(store, seed, { kind: "silent" });
  const approved = await store.decideCut(
    seed.subject.id,
    seed.revisionId,
    job.id,
    approvedDecision,
  );
  assert.equal(approved?.canExport, true, "the still cut is exportable first");
  const exported = await store.exportCut(seed.subject.id, seed.revisionId, job.id, "video");
  assert.ok(Buffer.isBuffer(exported) && exported.length > 0, "the approved cut exports");

  // The same revision now uses a generated clip on its Hook beat.
  const { job: motionJob } = await readyBeatMotion(store, seed, "Hook");
  const used = await store.chooseMotion(
    seed.subject.id,
    seed.revisionId,
    motionJob.id,
    chooseUse(seed.visuals[0]),
  );
  const generatedId = used.slots.Hook;
  assert.notEqual(generatedId, seed.visuals[0]);
  const blocked = await store.readCutReview(seed.subject.id, seed.revisionId, job.id);
  assert.equal(blocked.blockedBy, "inputs", "the still cut is blocked by the new selection");
  assert.equal(blocked.canExport, false);
  assert.equal(blocked.canDecide, false);
  assert.deepEqual(blocked.decision, approvedDecision, "the approval itself is retained");
  assert.deepEqual(
    await store.exportCut(seed.subject.id, seed.revisionId, job.id, "video"),
    conflict,
    "a blocked cut exports nothing",
  );

  // Restoring exactly the still the cut froze makes it eligible again, with
  // nothing else changed.
  const restored = await store.chooseMotion(
    seed.subject.id,
    seed.revisionId,
    motionJob.id,
    chooseRestore(generatedId),
  );
  assert.equal(restored.slots.Hook, seed.visuals[0]);
  const eligible = await store.readCutReview(seed.subject.id, seed.revisionId, job.id);
  assert.equal(eligible.blockedBy, null, "the exact restore makes the cut eligible again");
  assert.equal(eligible.canExport, true);
  assert.deepEqual(eligible.decision, approvedDecision);
  assert.deepEqual(
    await store.exportCut(seed.subject.id, seed.revisionId, job.id, "video"),
    exported,
    "the export is the same artifact it was",
  );
}

/** AC-15 */
async function approvedPostSurvivesTheChoice(store) {
  const seed = await perBeatStills(store, { title: "Approved post untouched" });
  await store.recordDecision(seed.subject.id, "Post", {
    revisionId: seed.postId,
    status: "In review",
  });
  const approved = await store.recordDecision(seed.subject.id, "Post", {
    revisionId: seed.postId,
    status: "Approved",
  });
  assert.equal(approved.history[0].editorial.status, "Approved");
  const snapshot = snap(await store.readRevisions(seed.subject.id, "Post"));

  const { job } = await readyBeatMotion(store, seed, "Hook");
  const used = await store.chooseMotion(
    seed.subject.id,
    seed.revisionId,
    job.id,
    chooseUse(seed.stills.Hook),
  );
  assert.notEqual(used.slots.Hook, seed.stills.Hook);
  assert.deepEqual(
    await store.readRevisions(seed.subject.id, "Post"),
    snapshot,
    "the approved Post revision and its decision are unchanged",
  );
  const restored = await store.chooseMotion(
    seed.subject.id,
    seed.revisionId,
    job.id,
    chooseRestore(used.slots.Hook),
  );
  assert.equal(restored.slots.Hook, seed.stills.Hook);
  assert.deepEqual(await store.readRevisions(seed.subject.id, "Post"), snapshot);
  // The Video history keeps its one saved revision: a choice saves nothing.
  const video = await store.readRevisions(seed.subject.id, "Video");
  assert.equal(video.history.length, 1);
  assert.equal(video.history[0].revision.id, seed.revisionId);
}

export const sharedMotionChoiceCases = [
  [
    "AC-1",
    "chooseMotion use promotes the exact ready clip to a generated MP4 with inherited rights and complete provenance",
    usePromotesTheExactClip,
  ],
  [
    "AC-2",
    "chooseMotion leaves the original source readable and every other slot unchanged",
    useLeavesTheSourceAndOtherSlots,
  ],
  [
    "AC-3",
    "chooseMotion restore returns the original photo and keeps the promoted clip bytes",
    restoreReturnsThePhotoAndKeepsTheClip,
  ],
  [
    "AC-4",
    "a second chooseMotion use after a restore reuses the promoted asset without another library entry",
    secondUseReusesThePromotedAsset,
  ],
  [
    "AC-5",
    "chooseMotion rejects a stale expected slot or a different source",
    staleExpectedOrDifferentSourceConflicts,
  ],
  [
    "AC-6",
    "chooseMotion restore conflicts when another asset replaced the promoted clip",
    restoreConflictsWhenThePromotedClipIsReplaced,
  ],
  [
    "AC-7",
    "chooseMotion rejects nonready jobs and returns null for foreign job paths",
    nonreadyJobsAndForeignPaths,
  ],
  [
    "AC-8",
    "chooseMotion conflicts after archival, head replacement or verification loss",
    ineligibleRevisionsConflict,
  ],
  [
    "AC-9",
    "racing chooseMotion use requests on one original slot yield one promotion",
    racingUsesPromoteOnce,
  ],
  [
    "AC-10",
    "setMedia rejects a generic assignment of a derived asset, cross-revision and Documentary included",
    rejectsGenericAssignmentOfADerivedAsset,
  ],
  [
    "AC-11",
    "setMedia still accepts ordinary imported MP4 footage",
    stillAcceptsOrdinaryFootageImports,
  ],
  [
    "AC-12",
    "readMotionBytes serves the same clip after promotion",
    servesThePromotedClipBytes,
  ],
  [
    "AC-13",
    "queuePreview accepts the newly confirmed visual id and claims its exact bytes",
    previewAcceptsThePromotedClip,
  ],
  [
    "AC-14",
    "readCutReview blocks the still cut after use and permits it again after an exact restore",
    cutEligibilityFollowsUseAndExactRestore,
  ],
  [
    "AC-15",
    "an approved Post revision and its decision are unchanged by a choice",
    approvedPostSurvivesTheChoice,
  ],
];
