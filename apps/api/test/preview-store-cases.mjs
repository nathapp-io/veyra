/**
 * Shared preview admission and view scenarios, run against whichever
 * TOPIC_STORE the memory suite or the PostgreSQL suite opened. Every fixture is
 * built through the public store API and uses synthetic UUIDs, boards and
 * assets; board documents come from the studio's own encoder, so the exact
 * text the browser produces is what the API freezes.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { saveHead } from "./decision-cases.mjs";
import {
  EXAMPLE_LINES,
  boardText,
  readyTake,
  saveNewVideoHead,
} from "./narration-store-cases.mjs";
import { conflict } from "./revision-cases.mjs";
import { cleanBrief } from "./save-revision-cases.mjs";

/** The five visual beats, Hook through Takeaway, in scene order. */
export const BEATS = ["Hook", "Setup", "Change", "Result", "Takeaway"];

export const PNG = "image/png";
export const JPEG = "image/jpeg";
export const MP4 = "video/mp4";
export const WAV = "audio/wav";

/** A canonical lowercase UUID, the shape every id on the wire must have. */
export const CANONICAL_UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Synthetic private bytes per MIME type; nothing here is real media. */
const BYTES = {
  "image/png": "iVBORw0KGgo=",
  "image/jpeg": "/9j/4AAQSkZJRgABAQ==",
  "video/mp4": "AAAAIGZ0eXBpc29tAAACAGlzb21pc28y",
  "audio/wav": "UklGRiQAAABXQVZFZm10IBAAAAABAAEA",
};

/** One synthetic private import of the given MIME type. */
export function mediaOf(mime, name) {
  return {
    name: name ?? `demo-${mime.split("/")[1]}`,
    mime,
    base64: BYTES[mime],
    approved: true,
    rights: "Original work",
  };
}

/**
 * A Both topic with one saved storyboard Video head and one saved Post head,
 * plus the assets a preview can name: one per MIME type the requested visuals
 * and Audio need. Every visual beat holds its requested MIME type's asset, or
 * stays empty for null; Audio holds the WAV unless `assignAudio` is false.
 */
export async function previewSeed(
  store,
  {
    title = "Preview topic",
    style = "Color",
    visuals = [PNG, PNG, PNG, PNG, PNG],
    lines = EXAMPLE_LINES,
    text,
    importAudio = true,
    assignAudio = true,
  } = {},
) {
  const { subject, brief, kept } = await cleanBrief(store, "Both", title);
  const video = await saveHead(store, subject, "Video", brief, text ?? boardText(lines, style));
  const post = await saveHead(store, subject, "Post", brief, "Post text");
  const revisionId = video.history[0].revision.id;
  const postId = post.history[0].revision.id;
  const assets = {};
  const wanted = [...visuals.filter((mime) => mime !== null)];
  if (importAudio) wanted.push(WAV);
  for (const mime of new Set(wanted)) {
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
  let audioId = null;
  if (assignAudio && assets[WAV] !== undefined) {
    const view = await store.setMedia(subject.id, revisionId, {
      slot: "Audio",
      assetId: assets[WAV].id,
    });
    assert.equal(view.revisionId, revisionId, "assigning Audio must succeed");
    audioId = assets[WAV].id;
  }
  return {
    subject,
    brief,
    kept,
    revisionId,
    postId,
    assets,
    visuals: assigned,
    audioId,
    lines,
  };
}

/** One queue body for a seeded snapshot: a fresh request id, silent for now. */
export function queueBody(seed, soundtrack, overrides = {}) {
  return {
    requestId: randomUUID(),
    visuals: [...seed.visuals],
    soundtrack,
    ...overrides,
  };
}

/** The five ids of a completed narration choice, in beat order. */
export async function selectedTakes(store, seed) {
  const takes = [];
  for (const beat of BEATS) {
    const take = await readyTake(store, seed, beat);
    const view = await store.selectTake(seed.subject.id, seed.revisionId, {
      beat,
      takeId: take.id,
      expected: null,
    });
    assert.equal(view?.selected?.[beat], take.id, `selecting the ${beat} take must succeed`);
    takes.push(take.id);
  }
  return takes;
}

/** AC-1 */
async function savedVisualsWithMimes(store) {
  const seed = await previewSeed(store, {
    title: "Preview view",
    visuals: [PNG, PNG, JPEG, JPEG, PNG],
  });
  const takes = await selectedTakes(store, seed);
  const view = await store.readPreview(seed.subject.id, seed.revisionId);
  assert.deepEqual(Object.keys(view).sort(), [
    "audioId",
    "lastReady",
    "latest",
    "selected",
    "visualMimes",
    "visuals",
  ]);
  // The saved visual ids in beat order, with their MIME types slot for slot.
  assert.deepEqual(view.visuals, seed.visuals);
  assert.deepEqual(view.visualMimes, [PNG, PNG, JPEG, JPEG, PNG]);
  for (const [index, id] of seed.visuals.entries()) {
    assert.match(id, CANONICAL_UUID, `the ${BEATS[index]} visual must be a canonical UUID`);
    assert.equal(view.visualMimes[index], seed.visuals[index] === seed.assets[PNG].id ? PNG : JPEG);
  }
  // The assigned WAV and the selected takes, in beat order.
  assert.equal(view.audioId, seed.audioId);
  assert.match(view.audioId, CANONICAL_UUID);
  assert.deepEqual(view.selected, takes);
  for (const id of takes) assert.match(id, CANONICAL_UUID);
  // Nothing is queued yet, so there is no latest job and no ready one.
  assert.equal(view.latest, null);
  assert.equal(view.lastReady, null);
  // An absent topic, an absent revision and a Post revision have no view.
  assert.equal(await store.readPreview(randomUUID(), seed.revisionId), null);
  assert.equal(await store.readPreview(seed.subject.id, randomUUID()), null);
  assert.equal(await store.readPreview(seed.subject.id, seed.postId), null);
  assert.equal(await store.readPreview(seed.subject.id, "not-a-uuid"), null);
}

/** AC-2 */
async function admittedOnlyForAnActiveCurrentBoard(store) {
  const archived = await previewSeed(store, { title: "Archived preview" });
  await store.patchTopic(archived.subject.id, { archived: true });
  assert.deepEqual(
    await store.queuePreview(archived.subject.id, archived.revisionId, queueBody(archived, { kind: "silent" })),
    conflict,
    "an archived topic admits nothing",
  );

  const stale = await previewSeed(store, { title: "Stale preview" });
  const head = await saveNewVideoHead(store, stale);
  assert.notEqual(head, stale.revisionId);
  assert.deepEqual(
    await store.queuePreview(stale.subject.id, stale.revisionId, queueBody(stale, { kind: "silent" })),
    conflict,
    "a superseded head admits nothing",
  );

  const legacy = await previewSeed(store, {
    title: "Legacy preview",
    text: "Legacy video script",
    visuals: [null, null, null, null, null],
    assignAudio: false,
  });
  assert.deepEqual(
    await store.queuePreview(legacy.subject.id, legacy.revisionId, queueBody(legacy, { kind: "silent" })),
    conflict,
    "plain legacy text is not a board",
  );

  const damaged = await previewSeed(store, {
    title: "Damaged preview",
    text: 'VeyraStoryboard/1\n{"style":"Color","scenes":[]}',
    visuals: [null, null, null, null, null],
    assignAudio: false,
  });
  assert.deepEqual(
    await store.queuePreview(damaged.subject.id, damaged.revisionId, queueBody(damaged, { kind: "silent" })),
    conflict,
    "a board with no scenes is not a board",
  );

  // None of the refused requests stored a job or a ready result.
  for (const seed of [archived, stale, legacy, damaged]) {
    const view = await store.readPreview(seed.subject.id, seed.revisionId);
    assert.equal(view.latest, null, `${seed.subject.title} must have no latest job`);
    assert.equal(view.lastReady, null, `${seed.subject.title} must have no ready job`);
  }
  // A preview is not reachable through a Post revision or an absent topic.
  assert.equal(
    await store.queuePreview(stale.subject.id, stale.postId, queueBody(stale, { kind: "silent" })),
    null,
  );
  assert.equal(
    await store.queuePreview(randomUUID(), stale.revisionId, queueBody(stale, { kind: "silent" })),
    null,
  );
  assert.equal(
    await store.queuePreview(stale.subject.id, randomUUID(), queueBody(stale, { kind: "silent" })),
    null,
  );
}

/** AC-3 */
async function conflictsOnAChangedVisualAssignment(store) {
  const seed = await previewSeed(store, { title: "Changed visual" });
  const displayed = queueBody(seed, { kind: "silent" });
  const jpeg = await store.importMedia(seed.subject.id, mediaOf(JPEG));
  // The creator reassigns the Result beat after the snapshot was displayed.
  const reassigned = await store.setMedia(seed.subject.id, seed.revisionId, {
    slot: "Result",
    assetId: jpeg.id,
  });
  assert.equal(reassigned.slots.Result, jpeg.id);
  assert.deepEqual(
    await store.queuePreview(seed.subject.id, seed.revisionId, displayed),
    conflict,
    "the displayed snapshot is no longer the saved assignment",
  );
  assert.equal((await store.readPreview(seed.subject.id, seed.revisionId)).latest, null);

  // A cleared beat conflicts with the snapshot that still named its visual.
  const cleared = await previewSeed(store, { title: "Cleared visual", style: "Simple" });
  const before = queueBody(cleared, { kind: "silent" });
  await store.setMedia(cleared.subject.id, cleared.revisionId, { slot: "Hook", assetId: null });
  assert.deepEqual(
    await store.queuePreview(cleared.subject.id, cleared.revisionId, before),
    conflict,
    "a cleared beat conflicts with the snapshot that named it",
  );

  // The snapshot the revision holds now admits, and freezes the new assignment.
  const current = { ...displayed, requestId: randomUUID(), visuals: [seed.visuals[0], seed.visuals[1], seed.visuals[2], jpeg.id, seed.visuals[4]] };
  const job = await store.queuePreview(seed.subject.id, seed.revisionId, current);
  assert.deepEqual(job.visuals, current.visuals);
  assert.equal(job.state, "queued");
}

/** AC-4 */
async function simpleAcceptsEmptyVisualSlots(store) {
  const seed = await previewSeed(store, {
    title: "Simple preview",
    style: "Simple",
    visuals: [null, null, null, null, null],
    assignAudio: false,
  });
  const job = await store.queuePreview(seed.subject.id, seed.revisionId, queueBody(seed, { kind: "silent" }));
  assert.deepEqual(job, {
    id: job.id,
    topicId: seed.subject.id,
    revisionId: seed.revisionId,
    visuals: [null, null, null, null, null],
    soundtrack: { kind: "silent" },
    state: "queued",
    error: null,
  });
  assert.match(job.id, CANONICAL_UUID);
  const view = await store.readPreview(seed.subject.id, seed.revisionId);
  assert.deepEqual(view.visuals, [null, null, null, null, null]);
  assert.deepEqual(view.visualMimes, [null, null, null, null, null]);
  assert.equal(view.audioId, null);
  assert.deepEqual(view.latest, job);
  // The same empty snapshot queues once: an equivalent request shares the job.
  const repeated = await store.queuePreview(seed.subject.id, seed.revisionId, queueBody(seed, { kind: "silent" }));
  assert.equal(repeated.id, job.id);
}

/** AC-5 */
async function colorRequiresEveryVisual(store) {
  for (const missing of BEATS.keys()) {
    const visuals = [PNG, PNG, PNG, PNG, PNG];
    visuals[missing] = null;
    const seed = await previewSeed(store, {
      title: `Color missing ${BEATS[missing]}`,
      visuals,
    });
    assert.deepEqual(
      await store.queuePreview(seed.subject.id, seed.revisionId, queueBody(seed, { kind: "silent" })),
      conflict,
      `Color with an empty ${BEATS[missing]} beat must conflict`,
    );
    assert.equal((await store.readPreview(seed.subject.id, seed.revisionId)).latest, null);
  }
  // A complete Color selection on the same board admits.
  const complete = await previewSeed(store, { title: "Color complete" });
  const job = await store.queuePreview(complete.subject.id, complete.revisionId, queueBody(complete, { kind: "silent" }));
  assert.deepEqual(job.visuals, complete.visuals);
  assert.equal(job.state, "queued");
}

/** AC-6 */
async function documentaryRequiresFootageInEveryBeat(store) {
  const all = await previewSeed(store, {
    title: "Documentary preview",
    style: "Documentary",
    visuals: [MP4, MP4, MP4, MP4, MP4],
  });
  const job = await store.queuePreview(all.subject.id, all.revisionId, queueBody(all, { kind: "silent" }));
  assert.deepEqual(job.visuals, all.visuals);
  assert.equal(job.state, "queued");

  for (const [index, still] of [PNG, JPEG, PNG].entries()) {
    const visuals = [MP4, MP4, MP4, MP4, MP4];
    const slot = [0, 2, 4][index];
    visuals[slot] = still;
    const seed = await previewSeed(store, {
      title: `Documentary still ${BEATS[slot]}`,
      style: "Documentary",
      visuals,
    });
    assert.deepEqual(
      await store.queuePreview(seed.subject.id, seed.revisionId, queueBody(seed, { kind: "silent" })),
      conflict,
      `a ${still} still in the ${BEATS[slot]} footage slot must conflict`,
    );
    assert.equal((await store.readPreview(seed.subject.id, seed.revisionId)).latest, null);
  }

  // An empty footage slot conflicts too: Documentary never falls back to Simple.
  const empty = [MP4, MP4, MP4, MP4, MP4];
  empty[1] = null;
  const missing = await previewSeed(store, {
    title: "Documentary missing footage",
    style: "Documentary",
    visuals: empty,
  });
  assert.deepEqual(
    await store.queuePreview(missing.subject.id, missing.revisionId, queueBody(missing, { kind: "silent" })),
    conflict,
  );
}

/** AC-7 */
async function wavModeQueuesOnlyTheAssignedWav(store) {
  const seed = await previewSeed(store, { title: "WAV preview" });
  // No narration choice exists yet, and the WAV still queues.
  const job = await store.queuePreview(seed.subject.id, seed.revisionId, queueBody(seed, { kind: "wav", assetId: seed.audioId }));
  assert.deepEqual(job.soundtrack, { kind: "wav", assetId: seed.audioId });
  assert.equal(job.state, "queued");

  // Choosing narration takes afterwards changes nothing about the WAV job.
  const takes = await selectedTakes(store, seed);
  const view = await store.readPreview(seed.subject.id, seed.revisionId);
  assert.deepEqual(view.selected, takes);
  assert.deepEqual(view.latest, job);
  assert.deepEqual(view.latest.soundtrack, { kind: "wav", assetId: seed.audioId });

  // Only the assigned WAV: another upload, a visual or an empty Audio slot conflict.
  const other = await store.importMedia(seed.subject.id, mediaOf(WAV, "other.wav"));
  assert.deepEqual(
    await store.queuePreview(seed.subject.id, seed.revisionId, queueBody(seed, { kind: "wav", assetId: other.id })),
    conflict,
    "an unassigned WAV conflicts",
  );
  assert.deepEqual(
    await store.queuePreview(seed.subject.id, seed.revisionId, queueBody(seed, { kind: "wav", assetId: seed.visuals[0] })),
    conflict,
    "a visual asset is not the assigned WAV",
  );
  const unassigned = await previewSeed(store, { title: "WAV preview unassigned", assignAudio: false });
  const spare = await store.importMedia(unassigned.subject.id, mediaOf(WAV, "spare.wav"));
  assert.deepEqual(
    await store.queuePreview(unassigned.subject.id, unassigned.revisionId, queueBody(unassigned, { kind: "wav", assetId: spare.id })),
    conflict,
    "a WAV nobody assigned to the revision conflicts",
  );
  // Nothing about those refusals disturbed the admitted job.
  assert.deepEqual((await store.readPreview(seed.subject.id, seed.revisionId)).latest, job);
}

/** AC-8 */
async function narrationRequiresTheExactSelectedTakes(store) {
  const seed = await previewSeed(store, { title: "Narration preview" });
  const takes = await selectedTakes(store, seed);
  const job = await store.queuePreview(seed.subject.id, seed.revisionId, queueBody(seed, { kind: "narration", takeIds: takes }));
  assert.deepEqual(job.soundtrack, { kind: "narration", takeIds: takes });
  assert.equal(job.state, "queued");

  // The same five takes in another order conflict: the beats are positional.
  const swapped = [takes[1], takes[0], takes[2], takes[3], takes[4]];
  assert.deepEqual(
    await store.queuePreview(seed.subject.id, seed.revisionId, queueBody(seed, { kind: "narration", takeIds: swapped })),
    conflict,
    "a swapped beat order conflicts",
  );
  // A ready take that was never selected conflicts.
  const substitute = await readyTake(store, seed, "Result", { seed: 43 });
  const replaced = [takes[0], takes[1], takes[2], substitute.id, takes[4]];
  assert.deepEqual(
    await store.queuePreview(seed.subject.id, seed.revisionId, queueBody(seed, { kind: "narration", takeIds: replaced })),
    conflict,
    "an unselected take conflicts",
  );
  // Another beat's take in the wrong position conflicts.
  const shifted = [takes[1], takes[1], takes[2], takes[3], takes[4]];
  assert.deepEqual(
    await store.queuePreview(seed.subject.id, seed.revisionId, queueBody(seed, { kind: "narration", takeIds: shifted })),
    conflict,
    "a take of another beat conflicts",
  );

  // A board with one beat unselected cannot queue narration at all.
  const partial = await previewSeed(store, { title: "Partial narration" });
  for (const beat of ["Hook", "Setup", "Change", "Takeaway"]) {
    const take = await readyTake(store, partial, beat);
    await store.selectTake(partial.subject.id, partial.revisionId, { beat, takeId: take.id, expected: null });
  }
  const chosen = (await store.readPreview(partial.subject.id, partial.revisionId)).selected;
  assert.equal(chosen[3], null, "the Result beat has no choice yet");
  const incomplete = [chosen[0], chosen[1], chosen[2], randomUUID(), chosen[4]];
  assert.deepEqual(
    await store.queuePreview(partial.subject.id, partial.revisionId, queueBody(partial, { kind: "narration", takeIds: incomplete })),
    conflict,
    "an unselected beat conflicts",
  );
  // Nothing but the one completed narration was stored.
  assert.deepEqual((await store.readPreview(seed.subject.id, seed.revisionId)).latest, job);
  assert.equal((await store.readPreview(partial.subject.id, partial.revisionId)).latest, null);
}

/** AC-9 */
async function silentModeReadsNoSoundtrackBytes(store) {
  // A topic with no audio asset in its library at all: there are no bytes to read.
  const bare = await previewSeed(store, {
    title: "Silent preview",
    importAudio: false,
    assignAudio: false,
  });
  const library = await store.listMedia(bare.subject.id);
  assert.deepEqual(library.map((asset) => asset.mime), [PNG]);
  const job = await store.queuePreview(bare.subject.id, bare.revisionId, queueBody(bare, { kind: "silent" }));
  assert.deepEqual(job.soundtrack, { kind: "silent" });
  assert.deepEqual(Object.keys(job.soundtrack), ["kind"]);
  assert.equal(job.state, "queued");

  // Explicit silence wins over both an assigned WAV and five ready takes.
  const seeded = await previewSeed(store, { title: "Silent over audio" });
  const takes = await selectedTakes(store, seeded);
  const silent = await store.queuePreview(seeded.subject.id, seeded.revisionId, queueBody(seeded, { kind: "silent" }));
  assert.deepEqual(silent.soundtrack, { kind: "silent" });
  const view = await store.readPreview(seeded.subject.id, seeded.revisionId);
  assert.equal(view.audioId, seeded.audioId);
  assert.deepEqual(view.selected, takes);
  assert.deepEqual(view.latest, silent);
}

/** AC-10 */
async function selectionChangeLeavesFrozenInputsAlone(store) {
  const seed = await previewSeed(store, { title: "Frozen inputs" });
  const takes = await selectedTakes(store, seed);
  const body = queueBody(seed, { kind: "narration", takeIds: takes });
  const job = await store.queuePreview(seed.subject.id, seed.revisionId, body);
  assert.deepEqual(job.soundtrack, { kind: "narration", takeIds: takes });

  // The creator chooses another ready take for the Result beat.
  const other = await readyTake(store, seed, "Result", { seed: 43 });
  const changed = await store.selectTake(seed.subject.id, seed.revisionId, {
    beat: "Result",
    takeId: other.id,
    expected: takes[3],
  });
  assert.equal(changed.selected.Result, other.id);

  const view = await store.readPreview(seed.subject.id, seed.revisionId);
  assert.equal(view.selected[3], other.id, "the view reports the new choice");
  assert.deepEqual(view.latest, job, "the latest job is the frozen one");
  assert.deepEqual(
    view.latest.soundtrack,
    { kind: "narration", takeIds: takes },
    "the frozen job keeps the takes it was queued with",
  );
  assert.deepEqual(view.latest.visuals, seed.visuals);
  // A fresh request freezes the new choice in its own job.
  const next = await store.queuePreview(
    seed.subject.id,
    seed.revisionId,
    queueBody(seed, { kind: "narration", takeIds: [takes[0], takes[1], takes[2], other.id, takes[4]] }),
  );
  assert.notEqual(next.id, job.id);
  assert.deepEqual(next.soundtrack, {
    kind: "narration",
    takeIds: [takes[0], takes[1], takes[2], other.id, takes[4]],
  });
  // The first job is stored with its own inputs, so its replay still answers it.
  assert.deepEqual(await store.queuePreview(seed.subject.id, seed.revisionId, { ...body }), job);
  assert.deepEqual((await store.readPreview(seed.subject.id, seed.revisionId)).latest, next);
}

/** AC-11 */
async function replayAfterAnAssignmentChangeAnswersTheJob(store) {
  const seed = await previewSeed(store, { title: "Replayed preview" });
  const body = queueBody(seed, { kind: "silent" });
  const job = await store.queuePreview(seed.subject.id, seed.revisionId, body);
  assert.equal(job.state, "queued");

  // The assignment changes after the response was lost.
  const jpeg = await store.importMedia(seed.subject.id, mediaOf(JPEG));
  const reassigned = await store.setMedia(seed.subject.id, seed.revisionId, {
    slot: "Hook",
    assetId: jpeg.id,
  });
  assert.equal(reassigned.slots.Hook, jpeg.id);

  // The identical replay answers the original job, and nothing new is stored.
  assert.deepEqual(await store.queuePreview(seed.subject.id, seed.revisionId, { ...body }), job);
  const view = await store.readPreview(seed.subject.id, seed.revisionId);
  assert.deepEqual(view.visuals[0], jpeg.id, "the view reports the saved assignment");
  assert.deepEqual(view.latest, job, "the replayed job is still the latest");
  assert.equal(view.lastReady, null);

  // The old snapshot conflicts for a fresh request id, so replay was the replay.
  assert.deepEqual(
    await store.queuePreview(seed.subject.id, seed.revisionId, queueBody(seed, { kind: "silent" })),
    conflict,
  );
}

/** AC-12 */
async function changedBodyUnderKnownRequestIdConflicts(store) {
  const seed = await previewSeed(store, { title: "Same request id" });
  const body = queueBody(seed, { kind: "silent" });
  const job = await store.queuePreview(seed.subject.id, seed.revisionId, body);

  // A different soundtrack under the same request id conflicts.
  assert.deepEqual(
    await store.queuePreview(seed.subject.id, seed.revisionId, {
      ...body,
      soundtrack: { kind: "wav", assetId: seed.audioId },
    }),
    conflict,
    "a changed soundtrack conflicts under a known request id",
  );
  // That soundtrack is admissible under its own id, so the id was the conflict.
  const wav = await store.queuePreview(
    seed.subject.id,
    seed.revisionId,
    queueBody(seed, { kind: "wav", assetId: seed.audioId }),
  );
  assert.notEqual(wav.id, job.id);
  assert.deepEqual(wav.soundtrack, { kind: "wav", assetId: seed.audioId });

  // A different visual tuple under the same id conflicts as well.
  const jpeg = await store.importMedia(seed.subject.id, mediaOf(JPEG));
  await store.setMedia(seed.subject.id, seed.revisionId, { slot: "Hook", assetId: jpeg.id });
  const renamed = { ...body, visuals: [jpeg.id, ...seed.visuals.slice(1)] };
  assert.deepEqual(
    await store.queuePreview(seed.subject.id, seed.revisionId, renamed),
    conflict,
    "a changed visual tuple conflicts under a known request id",
  );
  // It too admits once its own request id is used.
  const reshaped = await store.queuePreview(
    seed.subject.id,
    seed.revisionId,
    queueBody({ ...seed, visuals: renamed.visuals }, { kind: "silent" }),
  );
  assert.notEqual(reshaped.id, job.id);
  assert.deepEqual(reshaped.visuals, renamed.visuals);

  // The original body replays as the original job whatever else is stored.
  assert.deepEqual(await store.queuePreview(seed.subject.id, seed.revisionId, body), job);
  assert.deepEqual((await store.readPreview(seed.subject.id, seed.revisionId)).latest, reshaped);
}

/** AC-13 */
async function equivalentRequestsShareOneJob(store) {
  const seed = await previewSeed(store, { title: "Equivalent requests" });
  const first = queueBody(seed, { kind: "silent" });
  const second = queueBody(seed, { kind: "silent" });
  assert.notEqual(first.requestId, second.requestId);

  const queued = await Promise.all([
    store.queuePreview(seed.subject.id, seed.revisionId, { ...first }),
    store.queuePreview(seed.subject.id, seed.revisionId, { ...second }),
  ]);
  const replayed = await Promise.all([
    store.queuePreview(seed.subject.id, seed.revisionId, { ...first }),
    store.queuePreview(seed.subject.id, seed.revisionId, { ...second }),
  ]);
  const jobs = [...queued, ...replayed];
  assert.equal(jobs.every((job) => job.state === "queued"), true);
  for (const job of jobs) assert.match(job.id, CANONICAL_UUID);
  assert.equal(new Set(jobs.map((job) => job.id)).size, 1, "one job id for both requests");
  assert.deepEqual(jobs.map((job) => job.id), [queued[0].id, queued[0].id, queued[0].id, queued[0].id]);
  // Both request mappings survive: each replay answered the one job.
  assert.deepEqual((await store.readPreview(seed.subject.id, seed.revisionId)).latest, queued[0]);
}

/** AC-14 */
async function changedSoundtrackQueuesADistinctJob(store) {
  const seed = await previewSeed(store, { title: "Distinct soundtracks" });
  const takes = await selectedTakes(store, seed);
  const silent = await store.queuePreview(seed.subject.id, seed.revisionId, queueBody(seed, { kind: "silent" }));
  const wav = await store.queuePreview(seed.subject.id, seed.revisionId, queueBody(seed, { kind: "wav", assetId: seed.audioId }));
  const narration = await store.queuePreview(seed.subject.id, seed.revisionId, queueBody(seed, { kind: "narration", takeIds: takes }));
  const ids = new Set([silent.id, wav.id, narration.id]);
  assert.equal(ids.size, 3, "each effective soundtrack has its own job");
  assert.deepEqual(
    [silent.soundtrack, wav.soundtrack, narration.soundtrack],
    [
      { kind: "silent" },
      { kind: "wav", assetId: seed.audioId },
      { kind: "narration", takeIds: takes },
    ],
  );
  // Insertion sequence decides the latest job, and each frozen job keeps its own.
  const view = await store.readPreview(seed.subject.id, seed.revisionId);
  assert.deepEqual(view.latest, narration);
  assert.equal(view.lastReady, null);
  // A fresh request id with an unchanged soundtrack shares its job.
  const wavAgain = await store.queuePreview(seed.subject.id, seed.revisionId, queueBody(seed, { kind: "wav", assetId: seed.audioId }));
  assert.equal(wavAgain.id, wav.id);
  assert.equal((await store.readPreview(seed.subject.id, seed.revisionId)).latest.id, narration.id);
}

/** AC-12 */
async function retryAfterATerminalJobQueuesAgain(store) {
  const seed = await previewSeed(store, { title: "Retry preview" });
  const first = queueBody(seed, { kind: "silent" });
  const original = await store.queuePreview(seed.subject.id, seed.revisionId, first);
  // The attempt finishes ready, so the same inputs may be previewed again.
  const ready = await store.seedFinishedPreview(original.id, null);
  assert.deepEqual(ready, { ...original, state: "ready" });

  // The same effective input under a fresh request id is a new job.
  const second = await store.queuePreview(seed.subject.id, seed.revisionId, queueBody(seed, { kind: "silent" }));
  assert.notEqual(second.id, original.id, "a terminal job must not block a retry");
  assert.deepEqual(second.soundtrack, original.soundtrack);
  assert.deepEqual(second.visuals, original.visuals);
  assert.equal(second.state, "queued");
  const view = await store.readPreview(seed.subject.id, seed.revisionId);
  assert.deepEqual(view.latest, second, "the retry is the latest job");
  assert.deepEqual(view.lastReady, ready, "the earlier ready job stays the last ready one");
  // The original request still replays to the original job.
  assert.deepEqual(await store.queuePreview(seed.subject.id, seed.revisionId, { ...first }), ready);

  // A failed attempt is retried the same way, with a new request id.
  const failed = await store.seedFinishedPreview(second.id, "worker");
  assert.deepEqual(failed, { ...second, state: "failed", error: "worker" });
  const third = await store.queuePreview(seed.subject.id, seed.revisionId, queueBody(seed, { kind: "silent" }));
  assert.notEqual(third.id, second.id);
  assert.notEqual(third.id, original.id);
  assert.equal(third.state, "queued");
  const after = await store.readPreview(seed.subject.id, seed.revisionId);
  assert.deepEqual(after.latest, third);
  assert.deepEqual(after.lastReady, ready, "the failed attempt keeps the last ready preview");
  // Only the active job is shared: another equivalent request joins the retry.
  const shared = await store.queuePreview(seed.subject.id, seed.revisionId, queueBody(seed, { kind: "silent" }));
  assert.equal(shared.id, third.id);
}

export const sharedPreviewCases = [
  ["AC-1", "readPreview returns the saved visual ids with their MIME types, WAV and selected takes in beat order", savedVisualsWithMimes],
  ["AC-2", "queuePreview rejects admission for a stale head, archived topic or rejected board", admittedOnlyForAnActiveCurrentBoard],
  ["AC-3", "queuePreview conflicts on a visual assignment changed since the displayed snapshot", conflictsOnAChangedVisualAssignment],
  ["AC-4", "Simple accepts five empty visual slots", simpleAcceptsEmptyVisualSlots],
  ["AC-5", "Color rejects a missing visual", colorRequiresEveryVisual],
  ["AC-6", "Documentary rejects a still in a footage slot", documentaryRequiresFootageInEveryBeat],
  ["AC-7", "WAV mode queues only the assigned WAV irrespective of narration choices", wavModeQueuesOnlyTheAssignedWav],
  ["AC-8", "Narration mode requires the exact five selected ready takes in beat order", narrationRequiresTheExactSelectedTakes],
  ["AC-9", "Silent mode queues without reading soundtrack bytes", silentModeReadsNoSoundtrackBytes],
  ["AC-10", "A selection change after queue leaves the frozen job inputs unchanged", selectionChangeLeavesFrozenInputsAlone],
  ["AC-11", "Replaying a request after an assignment change returns its original job", replayAfterAnAssignmentChangeAnswersTheJob],
  ["AC-12", "Changing the body under a known request ID conflicts", changedBodyUnderKnownRequestIdConflicts],
  ["AC-12", "a retry after a terminal job queues a distinct job under a new request id", retryAfterATerminalJobQueuesAgain],
  ["AC-13", "concurrent equivalent queues and replays of both requests share one job id", equivalentRequestsShareOneJob],
  ["AC-14", "A changed effective soundtrack queues a distinct job", changedSoundtrackQueuesADistinctJob],
];
