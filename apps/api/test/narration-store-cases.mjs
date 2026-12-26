/**
 * Shared narration audition and selection scenarios, run against whichever
 * TOPIC_STORE the memory suite or the PostgreSQL suite opened. Every fixture is
 * built through the public store API and uses synthetic UUIDs, boards and
 * recordings. Board documents come from the studio's own encoder, so the API
 * validation is exercised against the exact text the browser produces.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { saveHead } from "./decision-cases.mjs";
import {
  MAX_AUDIO_BYTES,
  badAudioFixtures,
  multiFrameFlac,
  paddedFlac,
  tinyFlac,
  tinyFlacBase64,
} from "./narration-flac.mjs";
import { conflict } from "./revision-cases.mjs";
import { cleanBrief } from "./save-revision-cases.mjs";

/** The studio's decoder and encoder, the parity reference for the API rules. */
const studio = await import("../../web/app/storyboard.ts");

export const BEATS = ["Hook", "Setup", "Change", "Result", "Takeaway"];

/** How long one running audition's lease stays live without renewal. */
export const NARRATION_LEASE_MS = 20 * 60_000;

/** A canonical lowercase UUID, the shape of every id and lease on the wire. */
export const CANONICAL_UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export const EXAMPLE_SECONDS = [4, 6, 6, 7, 7];
export const EXAMPLE_LINES = {
  Hook: "Try this.",
  Setup: "Here is how it works.",
  Change: "Then one thing changed.",
  Result: "The result is measurable.",
  Takeaway: "Keep the simple path.",
};

/** A tiny synthetic recording as canonical padded base64. */
export const TINY_AUDIO = Buffer.from("synthetic-narration-bytes").toString("base64");

/** The five unselected choices, in scene order. */
export const allUnselected = () => ({
  Hook: null,
  Setup: null,
  Change: null,
  Result: null,
  Takeaway: null,
});

/**
 * The canonical board text the studio encodes for one saved Video revision.
 * Every acceptance case builds its board this way, so a document the API
 * accepted is always one the studio would have written.
 */
export function boardText(lines = EXAMPLE_LINES, style = "Color") {
  const scenes = BEATS.map((beat, index) => ({
    seconds: EXAMPLE_SECONDS[index],
    line: lines[beat],
    caption: `${beat} caption`,
    note: `${beat} note`,
  }));
  const encoded = studio.encodeStoryboard({ style, scenes });
  assert.equal(encoded.ok, true, `the fixture board must encode: ${JSON.stringify(lines)}`);
  return encoded.text;
}

const prefixed = (value) => `VeyraStoryboard/1\n${JSON.stringify(value)}`;

/** One board payload with every key the studio requires. */
function payload(patch = {}) {
  const scenes = BEATS.map((beat, index) => ({
    seconds: EXAMPLE_SECONDS[index],
    line: EXAMPLE_LINES[beat],
    caption: `${beat} caption`,
    note: `${beat} note`,
  }));
  return { style: "Color", scenes, ...patch };
}

/** One scene of a payload, replaced by its fields. */
function withScene(index, patch) {
  const base = payload();
  const scenes = base.scenes.map((scene, at) => (at === index ? { ...scene, ...patch } : scene));
  return { ...base, scenes };
}

/**
 * Documents the studio decoder accepts or refuses, each with the verdict the
 * studio gives it. The memory suite checks the studio decoder and the API
 * decoder against every verdict, and the store cases queue against them, so a
 * board the studio cannot read never becomes narration.
 */
export function boardFixtures() {
  const long = "x".repeat(4000);
  return [
    { name: "the studio encoder's own board", text: boardText(), accepted: true },
    {
      name: "a Documentary board with inner whitespace",
      text: boardText({ ...EXAMPLE_LINES, Hook: "  Try  this.  " }, "Documentary"),
      accepted: true,
    },
    {
      name: "a pretty-printed board with room to spare",
      text: `VeyraStoryboard/1\n${JSON.stringify(payload(), null, 2)}`,
      accepted: true,
    },
    { name: "plain legacy text", text: "Legacy video script", accepted: false },
    { name: "a prefix with no document", text: "VeyraStoryboard/1\n", accepted: false },
    { name: "a truncated document", text: 'VeyraStoryboard/1\n{"style":"Color","scenes":[', accepted: false },
    { name: "a document that is not an object", text: "VeyraStoryboard/1\n[]", accepted: false },
    { name: "a different version prefix", text: `VeyraStoryboard/2\n${JSON.stringify(payload())}`, accepted: false },
    { name: "an unknown style", text: prefixed(payload({ style: "Anime" })), accepted: false },
    { name: "and an extra top-level key", text: prefixed({ ...payload(), voice: "River" }), accepted: false },
    { name: "four scenes", text: prefixed(payload({ scenes: payload().scenes.slice(0, 4) })), accepted: false },
    {
      name: "six scenes",
      text: prefixed(payload({ scenes: [...payload().scenes, payload().scenes[0]] })),
      accepted: false,
    },
    { name: "a scene with an extra key", text: prefixed(withScene(0, { beat: "Hook" })), accepted: false },
    { name: "zero seconds", text: prefixed(withScene(0, { seconds: 0 })), accepted: false },
    { name: "ninety-one seconds", text: prefixed(withScene(4, { seconds: 91 })), accepted: false },
    { name: "fractional seconds", text: prefixed(withScene(1, { seconds: 4.5 })), accepted: false },
    { name: "seconds as a string", text: prefixed(withScene(1, { seconds: "6" })), accepted: false },
    { name: "a blank line", text: prefixed(withScene(2, { line: "   " })), accepted: false },
    { name: "a blank caption", text: prefixed(withScene(3, { caption: "" })), accepted: false },
    { name: "a note that is not a string", text: prefixed(withScene(0, { note: null })), accepted: false },
    { name: "a NUL in the line", text: prefixed(withScene(0, { line: "Try\0this." })), accepted: false },
    {
      name: "an unpaired surrogate in the caption",
      text: prefixed(withScene(1, { caption: "caption \ud800" })),
      accepted: false,
    },
    {
      name: "an unpaired low surrogate in the note",
      text: prefixed(withScene(2, { note: "note \udc00" })),
      accepted: false,
    },
    { name: "a board over the code point limit", text: prefixed(withScene(0, { note: long })), accepted: false },
    {
      name: "a board padded past the limit",
      text: `VeyraStoryboard/1\n${" ".repeat(4000)}${JSON.stringify(payload())}`,
      accepted: false,
    },
  ];
}

/** A Both topic with one saved storyboard Video head and one saved Post head. */
export async function narrationSeed(
  store,
  { title = "Narration topic", lines = EXAMPLE_LINES, style = "Color", text } = {},
) {
  const { subject, brief, kept } = await cleanBrief(store, "Both", title);
  const video = await saveHead(store, subject, "Video", brief, text ?? boardText(lines, style));
  const post = await saveHead(store, subject, "Post", brief, "Post text");
  return {
    subject,
    brief,
    kept,
    revisionId: video.history[0].revision.id,
    postId: post.history[0].revision.id,
    lines,
  };
}

/** Saves a newer Video head over a seeded topic and returns its revision id. */
export async function saveNewVideoHead(store, fixture, { lines = fixture.lines, text } = {}) {
  const view = await saveHead(
    store,
    fixture.subject,
    "Video",
    fixture.brief,
    text ?? boardText(lines),
  );
  return view.history[0].revision.id;
}

/** One queue request for a beat of a seeded board, with its exact saved line. */
export function queueRequest(fixture, beat, overrides = {}) {
  return {
    id: randomUUID(),
    beat,
    line: fixture.lines[beat],
    voice: "River",
    seed: 42,
    ...overrides,
  };
}

/**
 * One ready take seeded through the store's fixture seam, as a finished
 * audition will be once claim and finish exist. Its line defaults to the saved
 * line of the beat, so the default is reusable by any revision of the topic.
 */
export async function readyTake(store, fixture, beat, options = {}) {
  const {
    line = fixture.lines[beat],
    voice = "River",
    seed = 42,
    revisionId = fixture.revisionId,
    id = randomUUID(),
    audio = TINY_AUDIO,
  } = options;
  const take = await store.seedReadyTake(fixture.subject.id, revisionId, {
    id,
    beat,
    line,
    voice,
    seed,
    audio,
  });
  assert.equal(take?.state, "ready", `seeding a ready ${beat} take must succeed`);
  return take;
}

/** The public take one queue request produces in the revision's view. */
const queuedTake = (request, revisionId) => ({
  id: request.id,
  revisionId,
  beat: request.beat,
  voice: request.voice,
  seed: request.seed,
  state: "queued",
});

/** AC-1 */
async function firstQueuedTake(store) {
  const fixture = await narrationSeed(store);
  // An unapproved board without any media: no approval, no visual, no audio.
  const video = await store.readRevisions(fixture.subject.id, "Video");
  assert.equal(video.history[0].editorial, undefined);
  const media = await store.readMedia(fixture.subject.id, fixture.revisionId);
  assert.deepEqual(media.slots, { ...allUnselected(), Audio: null });
  assert.deepEqual(media.assets, []);

  const request = queueRequest(fixture, "Hook");
  const view = await store.queueTake(fixture.subject.id, fixture.revisionId, request);
  assert.deepEqual(Object.keys(view).sort(), ["selected", "takes"]);
  assert.deepEqual(view.takes, [queuedTake(request, fixture.revisionId)]);
  assert.deepEqual(Object.keys(view.takes[0]), ["id", "revisionId", "beat", "voice", "seed", "state"]);
  assert.deepEqual(view.selected, allUnselected());
  assert.deepEqual(Object.keys(view.selected), BEATS);
  // The stored view of the same revision is exactly what the queue returned.
  assert.deepEqual(await store.readNarration(fixture.subject.id, fixture.revisionId), view);
}

/** AC-2 */
async function missingRevision(store) {
  const fixture = await narrationSeed(store, { title: "Owned narration" });
  const other = await narrationSeed(store, { title: "Other narration" });
  const request = queueRequest(fixture, "Hook");
  assert.equal(await store.queueTake(fixture.subject.id, randomUUID(), request), null);
  assert.equal(await store.queueTake(fixture.subject.id, other.revisionId, request), null);
  assert.equal(await store.queueTake(fixture.subject.id, fixture.postId, request), null);
  assert.equal(await store.queueTake(randomUUID(), fixture.revisionId, request), null);
  assert.equal(await store.queueTake(fixture.subject.id, "not-a-uuid", request), null);
  // Each null above is about locating the revision: the same request still
  // queues on the owned board, so none of them stored its take id.
  const view = await store.queueTake(fixture.subject.id, fixture.revisionId, request);
  assert.deepEqual(view.takes, [queuedTake(request, fixture.revisionId)]);
  assert.deepEqual((await store.readNarration(other.subject.id, other.revisionId)).takes, []);
}

/** AC-3 */
async function undecodableBoard(store) {
  for (const fixture of boardFixtures().filter((entry) => !entry.accepted)) {
    const seed = await narrationSeed(store, { title: fixture.name, text: fixture.text });
    const request = {
      id: randomUUID(),
      beat: "Hook",
      line: EXAMPLE_LINES.Hook,
      voice: "River",
      seed: 42,
    };
    assert.deepEqual(
      await store.queueTake(seed.subject.id, seed.revisionId, request),
      conflict,
      `${fixture.name} must conflict`,
    );
    assert.deepEqual((await store.readNarration(seed.subject.id, seed.revisionId)).takes, []);
  }
  // The same revision queues once its board is one the studio can read.
  const readable = await narrationSeed(store, { title: "Readable board" });
  const request = queueRequest(readable, "Hook");
  assert.deepEqual(
    (await store.queueTake(readable.subject.id, readable.revisionId, request)).takes,
    [queuedTake(request, readable.revisionId)],
  );
}

/** AC-4 */
async function supersededHead(store) {
  const fixture = await narrationSeed(store, { title: "Superseded head" });
  const request = queueRequest(fixture, "Hook");
  const first = await store.queueTake(fixture.subject.id, fixture.revisionId, request);
  assert.deepEqual(first.takes, [queuedTake(request, fixture.revisionId)]);
  const head = await saveNewVideoHead(store, fixture);
  assert.notEqual(head, fixture.revisionId);

  // The identical retry is refused because the head has moved, and nothing new
  // is stored for it.
  assert.deepEqual(await store.queueTake(fixture.subject.id, fixture.revisionId, request), conflict);
  // A brand new request for the historical board conflicts as well.
  assert.deepEqual(
    await store.queueTake(fixture.subject.id, fixture.revisionId, queueRequest(fixture, "Setup")),
    conflict,
  );
  // The historical revision still reads its own saved board and its own take.
  assert.deepEqual(await store.readNarration(fixture.subject.id, fixture.revisionId), first);
  // The newer head queues its own take with the unchanged saved line.
  const next = queueRequest(fixture, "Hook");
  const queued = await store.queueTake(fixture.subject.id, head, next);
  assert.deepEqual(queued.takes, [queuedTake(next, head)]);
}

/** AC-5 */
async function whitespaceLine(store) {
  const fixture = await narrationSeed(store, { title: "Saved line" });
  const saved = fixture.lines.Hook;
  for (const line of [
    ` ${saved}`,
    `${saved} `,
    saved.replace(" ", "  "),
    saved.replace(/\.$/, ""),
    "",
    `${saved}.`,
  ]) {
    assert.deepEqual(
      await store.queueTake(fixture.subject.id, fixture.revisionId, queueRequest(fixture, "Hook", { line })),
      conflict,
      `the line ${JSON.stringify(line)} differs from the saved one`,
    );
  }
  assert.deepEqual((await store.readNarration(fixture.subject.id, fixture.revisionId)).takes, []);
  // The exact saved line, whitespace included, queues.
  const exact = await store.queueTake(fixture.subject.id, fixture.revisionId, queueRequest(fixture, "Hook"));
  assert.equal(exact.takes[0].state, "queued");

  // A saved line that carries whitespace only matches that exact text.
  const lines = { ...EXAMPLE_LINES, Setup: "  Here  is  the  way.  " };
  const spaced = await narrationSeed(store, { title: "Spaced saved line", lines });
  assert.deepEqual(
    await store.queueTake(spaced.subject.id, spaced.revisionId, queueRequest(spaced, "Setup", { line: "Here  is  the  way." })),
    conflict,
  );
  const request = queueRequest(spaced, "Setup");
  const stored = await store.queueTake(spaced.subject.id, spaced.revisionId, request);
  assert.deepEqual(stored.takes, [queuedTake(request, spaced.revisionId)]);
}

/** AC-6 */
async function concurrentIdentical(store) {
  const fixture = await narrationSeed(store, { title: "One take once" });
  const request = queueRequest(fixture, "Hook");
  const [one, two] = await Promise.all([
    store.queueTake(fixture.subject.id, fixture.revisionId, { ...request }),
    store.queueTake(fixture.subject.id, fixture.revisionId, { ...request }),
  ]);
  const expected = {
    takes: [queuedTake(request, fixture.revisionId)],
    selected: allUnselected(),
  };
  assert.deepEqual(one, expected);
  assert.deepEqual(two, expected);
  // One take persisted, and the identical retry afterwards still finds it.
  assert.deepEqual(await store.readNarration(fixture.subject.id, fixture.revisionId), expected);
  assert.deepEqual(
    await store.queueTake(fixture.subject.id, fixture.revisionId, { ...request }),
    expected,
  );
}

/** AC-7 */
async function reusedId(store) {
  const fixture = await narrationSeed(store, { title: "Reused take id" });
  const other = await narrationSeed(store, { title: "Reused elsewhere" });
  const request = queueRequest(fixture, "Hook");
  const first = await store.queueTake(fixture.subject.id, fixture.revisionId, request);
  assert.deepEqual(first.takes, [queuedTake(request, fixture.revisionId)]);

  // The same id with any other input conflicts.
  for (const changed of [
    { beat: "Setup", line: fixture.lines.Setup },
    { beat: "Hook", line: `${request.line} Again` },
    { beat: "Hook", voice: "Cedar" },
    { beat: "Hook", seed: 43 },
    { beat: "Hook", seed: 0 },
  ]) {
    assert.deepEqual(
      await store.queueTake(fixture.subject.id, fixture.revisionId, { ...request, ...changed }),
      conflict,
      `${JSON.stringify(changed)} reuses the take id`,
    );
  }
  // The identical request still dedupes to the one take.
  assert.deepEqual(await store.queueTake(fixture.subject.id, fixture.revisionId, { ...request }), first);
  // Another topic cannot use the id, even on its own current board.
  assert.deepEqual(await store.queueTake(other.subject.id, other.revisionId, request), conflict);
  assert.deepEqual((await store.readNarration(other.subject.id, other.revisionId)).takes, []);
  // Neither can a later revision of the same topic.
  const head = await saveNewVideoHead(store, fixture);
  assert.deepEqual(await store.queueTake(fixture.subject.id, head, request), conflict);
  assert.deepEqual((await store.readNarration(fixture.subject.id, head)).takes, []);

  // Two topics queueing one id at the same moment: exactly one wins.
  const left = await narrationSeed(store, { title: "Concurrent left" });
  const right = await narrationSeed(store, { title: "Concurrent right" });
  const shared = { id: randomUUID(), beat: "Hook", line: EXAMPLE_LINES.Hook, voice: "River", seed: 7 };
  const results = await Promise.all([
    store.queueTake(left.subject.id, left.revisionId, { ...shared }),
    store.queueTake(right.subject.id, right.revisionId, { ...shared }),
  ]);
  const winners = results.filter((result) => result.conflict !== true);
  assert.equal(winners.length, 1, "one topic must admit the shared id");
  assert.deepEqual(results.filter((result) => result.conflict === true), [conflict]);
  assert.deepEqual(winners[0].takes, [queuedTake(shared, results[0] === winners[0] ? left.revisionId : right.revisionId)]);
  const [admitted, refused] = results[0] === winners[0] ? [left, right] : [right, left];
  assert.deepEqual(
    (await store.readNarration(admitted.subject.id, admitted.revisionId)).takes.map((take) => take.id),
    [shared.id],
  );
  assert.deepEqual((await store.readNarration(refused.subject.id, refused.revisionId)).takes, []);
}

/** AC-8 (order of the visible set; PostgreSQL adds the reconnect and history) */
async function orderedVisibleSet(store, clock) {
  clock.set(Date.UTC(2024, 2, 1, 9));
  const fixture = await narrationSeed(store, { title: "Ordered view" });
  // A ready take of this revision is its own, ordered by when it was seeded.
  const own = await readyTake(store, fixture, "Takeaway");
  clock.advance(1000);
  const hook = queueRequest(fixture, "Hook");
  await store.queueTake(fixture.subject.id, fixture.revisionId, hook);
  clock.advance(1000);
  // Two takes admitted in one instant order by their ids.
  const twins = [queueRequest(fixture, "Setup"), queueRequest(fixture, "Change")]
    .sort((left, right) => (left.id < right.id ? -1 : 1));
  for (const twin of twins) await store.queueTake(fixture.subject.id, fixture.revisionId, twin);

  const view = await store.readNarration(fixture.subject.id, fixture.revisionId);
  assert.deepEqual(
    view.takes.map((take) => take.id),
    [own.id, hook.id, ...twins.map((twin) => twin.id)],
  );
  assert.deepEqual(view.takes.map((take) => take.state), ["ready", "queued", "queued", "queued"]);
  // A later revision reuses the ready take, ordered by its own queue time too.
  clock.advance(1000);
  const head = await saveNewVideoHead(store, fixture);
  const later = queueRequest(fixture, "Hook");
  await store.queueTake(fixture.subject.id, head, later);
  const historical = await store.readNarration(fixture.subject.id, fixture.revisionId);
  assert.deepEqual(historical, view);
  const next = await store.readNarration(fixture.subject.id, head);
  assert.deepEqual(next.takes.map((take) => take.id), [own.id, later.id]);
}

/** AC-9 */
async function crossRevisionVisibility(store) {
  const earlier = await narrationSeed(store, { title: "Earlier board" });
  const reusable = await readyTake(store, earlier, "Hook");
  const unfinished = queueRequest(earlier, "Setup");
  await store.queueTake(earlier.subject.id, earlier.revisionId, unfinished);
  const changedWords = { ...EXAMPLE_LINES, Takeaway: "A different ending." };
  const replaced = await readyTake(store, earlier, "Takeaway");
  const foreign = await narrationSeed(store, { title: "Foreign board" });
  const otherTopic = await readyTake(store, foreign, "Hook");

  const head = await saveNewVideoHead(store, earlier, { lines: changedWords });
  const view = await store.readNarration(earlier.subject.id, head);
  // Only the ready take of the same beat and the identical saved line is
  // offered: nothing unfinished, nothing whose words changed, nothing foreign.
  assert.deepEqual(view.takes, [reusable]);
  assert.equal(view.takes.some((take) => take.id === unfinished.id), false);
  assert.equal(view.takes.some((take) => take.id === replaced.id), false);
  assert.equal(view.takes.some((take) => take.id === otherTopic.id), false);
  assert.deepEqual(view.selected, allUnselected());

  // The earlier revision still shows every one of its own takes, in state.
  const own = await store.readNarration(earlier.subject.id, earlier.revisionId);
  assert.deepEqual(
    own.takes.map((take) => take.id).sort(),
    [reusable.id, replaced.id, unfinished.id].sort(),
  );
  assert.deepEqual(
    own.takes.map((take) => take.state).sort(),
    ["queued", "ready", "ready"],
  );
}

/** AC-10 */
async function newRevisionUnselected(store) {
  const fixture = await narrationSeed(store, { title: "Newer revision" });
  const hook = await readyTake(store, fixture, "Hook");
  const setup = await readyTake(store, fixture, "Setup");
  const head = await saveNewVideoHead(store, fixture);

  const view = await store.readNarration(fixture.subject.id, head);
  // The reusable takes are offered, and the new revision has chosen none yet.
  assert.deepEqual(view.takes.map((take) => take.id).sort(), [hook.id, setup.id].sort());
  assert.deepEqual(view.selected, allUnselected());
  // Choosing one on the head leaves the earlier revision's own choices alone.
  const chosen = await store.selectTake(fixture.subject.id, head, {
    beat: "Hook",
    takeId: hook.id,
    expected: null,
  });
  assert.equal(chosen.selected.Hook, hook.id);
  assert.deepEqual((await store.readNarration(fixture.subject.id, fixture.revisionId)).selected, allUnselected());
}

/** AC-11 */
async function switchBeats(store) {
  const fixture = await narrationSeed(store, { title: "Switch one beat" });
  const first = await readyTake(store, fixture, "Hook");
  const second = await readyTake(store, fixture, "Hook", { seed: 43 });
  const setup = await readyTake(store, fixture, "Setup");
  const head = await saveNewVideoHead(store, fixture);

  const hookChosen = await store.selectTake(fixture.subject.id, head, {
    beat: "Hook",
    takeId: first.id,
    expected: null,
  });
  assert.deepEqual(hookChosen.selected, { ...allUnselected(), Hook: first.id });
  const setupChosen = await store.selectTake(fixture.subject.id, head, {
    beat: "Setup",
    takeId: setup.id,
    expected: null,
  });
  assert.deepEqual(setupChosen.selected, {
    Hook: first.id,
    Setup: setup.id,
    Change: null,
    Result: null,
    Takeaway: null,
  });

  // Switching the Hook to the other earlier ready take keeps the Setup choice
  // and leaves the other three beats unselected.
  const switched = await store.selectTake(fixture.subject.id, head, {
    beat: "Hook",
    takeId: second.id,
    expected: first.id,
  });
  assert.deepEqual(switched.selected, {
    Hook: second.id,
    Setup: setup.id,
    Change: null,
    Result: null,
    Takeaway: null,
  });
  assert.deepEqual(await store.readNarration(fixture.subject.id, head), switched);
  // Both takes are still offered: a switch never removes a performance.
  assert.deepEqual(
    switched.takes.map((take) => take.id).sort(),
    [first.id, second.id, setup.id].sort(),
  );
}

/** AC-12 */
async function invalidCandidates(store) {
  const earlier = await narrationSeed(store, { title: "Candidate board" });
  const hook = await readyTake(store, earlier, "Hook");
  const ending = await readyTake(store, earlier, "Takeaway");
  const foreign = await narrationSeed(store, { title: "Foreign candidate" });
  const foreignHook = await readyTake(store, foreign, "Hook");
  const head = await saveNewVideoHead(store, earlier, {
    lines: { ...EXAMPLE_LINES, Takeaway: "A different ending." },
  });
  const ownQueued = queueRequest(earlier, "Hook");
  await store.queueTake(earlier.subject.id, head, ownQueued);

  // A foreign take, an unknown id, another beat and a take whose words this
  // revision no longer holds are all missing from this revision's view.
  for (const [name, request] of [
    ["a foreign topic's take", { beat: "Hook", takeId: foreignHook.id }],
    ["an unknown take", { beat: "Hook", takeId: randomUUID() }],
    ["a take of another beat", { beat: "Setup", takeId: hook.id }],
    ["a take of changed words", { beat: "Takeaway", takeId: ending.id }],
  ]) {
    assert.equal(
      await store.selectTake(earlier.subject.id, head, { ...request, expected: null }),
      null,
      `${name} must be missing`,
    );
  }
  // This revision's own queued take is visible but has not finished.
  assert.deepEqual(
    await store.selectTake(earlier.subject.id, head, {
      beat: "Hook",
      takeId: ownQueued.id,
      expected: null,
    }),
    conflict,
  );
  // Nothing was chosen by any of the refused requests.
  const view = await store.readNarration(earlier.subject.id, head);
  assert.deepEqual(view.selected, allUnselected());
  assert.deepEqual(view.takes.map((take) => take.id).sort(), [hook.id, ownQueued.id].sort());
}

/** AC-13 */
async function historicalHeadSelection(store) {
  const fixture = await narrationSeed(store, { title: "Historical head" });
  const hook = await readyTake(store, fixture, "Hook");
  const head = await saveNewVideoHead(store, fixture);
  assert.notEqual(head, fixture.revisionId);

  // The candidate is one of the historical revision's own ready takes, so the
  // only thing refusing the selection is the new head.
  assert.deepEqual(
    await store.selectTake(fixture.subject.id, fixture.revisionId, {
      beat: "Hook",
      takeId: hook.id,
      expected: null,
    }),
    conflict,
  );
  assert.deepEqual(
    (await store.readNarration(fixture.subject.id, fixture.revisionId)).selected,
    allUnselected(),
  );
}

/** AC-14 */
async function racingSelections(store) {
  const fixture = await narrationSeed(store, { title: "Selection race" });
  const first = await readyTake(store, fixture, "Hook");
  const second = await readyTake(store, fixture, "Hook", { seed: 43 });
  const head = await saveNewVideoHead(store, fixture);

  const results = await Promise.all([
    store.selectTake(fixture.subject.id, head, { beat: "Hook", takeId: first.id, expected: null }),
    store.selectTake(fixture.subject.id, head, { beat: "Hook", takeId: second.id, expected: null }),
  ]);
  const winners = results.filter((result) => result.conflict !== true);
  assert.equal(winners.length, 1, "exactly one selection must win the beat");
  assert.deepEqual(results.filter((result) => result.conflict === true), [conflict]);
  const winner = winners[0];
  assert.deepEqual(winner.selected, { ...allUnselected(), Hook: winner.selected.Hook });
  assert.equal([first.id, second.id].includes(winner.selected.Hook), true);
  // The stored view agrees with the single winner and nothing else changed.
  assert.deepEqual(await store.readNarration(fixture.subject.id, head), winner);
}

/** AC-15 */
async function audioSlotUnchanged(store) {
  const fixture = await narrationSeed(store, { title: "Supplied audio" });
  const head = await saveNewVideoHead(store, fixture);
  const first = await readyTake(store, fixture, "Hook");
  const second = await readyTake(store, fixture, "Hook", { seed: 43 });
  const audio = await store.importMedia(fixture.subject.id, {
    name: "tone.wav",
    mime: "audio/wav",
    base64: "UklGRg==",
    approved: true,
    rights: "Original work",
  });
  const visual = await store.importMedia(fixture.subject.id, {
    name: "plate.png",
    mime: "image/png",
    base64: "iVBORw0KGgo=",
    approved: true,
    rights: "Original work",
  });
  await store.setMedia(fixture.subject.id, head, { slot: "Audio", assetId: audio.id });
  await store.setMedia(fixture.subject.id, head, { slot: "Hook", assetId: visual.id });
  const before = await store.readMedia(fixture.subject.id, head);
  assert.equal(before.slots.Audio, audio.id);

  await store.selectTake(fixture.subject.id, head, {
    beat: "Hook",
    takeId: first.id,
    expected: null,
  });
  const switched = await store.selectTake(fixture.subject.id, head, {
    beat: "Hook",
    takeId: second.id,
    expected: first.id,
  });
  assert.equal(switched.selected.Hook, second.id);
  // Switching back to the first take leaves the supplied slots untouched.
  const back = await store.selectTake(fixture.subject.id, head, {
    beat: "Hook",
    takeId: first.id,
    expected: second.id,
  });
  assert.equal(back.selected.Hook, first.id);
  assert.deepEqual(await store.readMedia(fixture.subject.id, head), before);
  // Choosing narration never records an editorial decision either.
  const video = await store.readRevisions(fixture.subject.id, "Video");
  assert.equal(video.history[0].editorial, undefined);
}

/** Rechoosing the stored take with the matching expected choice changes nothing. */
async function reselectUnchanged(store) {
  const fixture = await narrationSeed(store, { title: "Reselect" });
  const hook = await readyTake(store, fixture, "Hook");
  const chosen = await store.selectTake(fixture.subject.id, fixture.revisionId, {
    beat: "Hook",
    takeId: hook.id,
    expected: null,
  });
  assert.equal(chosen.selected.Hook, hook.id);
  assert.deepEqual(
    await store.selectTake(fixture.subject.id, fixture.revisionId, {
      beat: "Hook",
      takeId: hook.id,
      expected: hook.id,
    }),
    chosen,
  );
  // An expected choice that is not the stored one conflicts, whichever it is.
  for (const expected of [null, randomUUID()]) {
    assert.deepEqual(
      await store.selectTake(fixture.subject.id, fixture.revisionId, {
        beat: "Hook",
        takeId: hook.id,
        expected,
      }),
      conflict,
    );
  }
  // So does a different candidate under a stale expectation.
  const other = await readyTake(store, fixture, "Hook", { seed: 43 });
  const stored = await store.readNarration(fixture.subject.id, fixture.revisionId);
  assert.deepEqual(stored.takes.map((take) => take.id).sort(), [hook.id, other.id].sort());
  assert.equal(stored.selected.Hook, hook.id);
  assert.deepEqual(
    await store.selectTake(fixture.subject.id, fixture.revisionId, {
      beat: "Hook",
      takeId: other.id,
      expected: null,
    }),
    conflict,
  );
  assert.deepEqual(await store.readNarration(fixture.subject.id, fixture.revisionId), stored);
}

/** A board the studio cannot read offers no takes and five null choices. */
async function legacyBoardView(store) {
  const fixture = await narrationSeed(store, { title: "Legacy board", text: "Legacy video script" });
  const readable = await narrationSeed(store, { title: "Readable beside it" });
  const reusable = await readyTake(store, readable, "Hook");
  const view = await store.readNarration(fixture.subject.id, fixture.revisionId);
  assert.deepEqual(view, { takes: [], selected: allUnselected() });
  // No ready take can match a board whose saved lines cannot be read.
  assert.equal(view.takes.some((take) => take.id === reusable.id), false);
  // Choosing a performance conflicts, since nothing says which words a beat holds.
  assert.deepEqual(
    await store.selectTake(fixture.subject.id, fixture.revisionId, {
      beat: "Hook",
      takeId: reusable.id,
      expected: null,
    }),
    conflict,
  );
}

/** A missing, foreign or Post revision has no narration at all. */
async function missingNarration(store) {
  const fixture = await narrationSeed(store, { title: "Narration owner" });
  const other = await narrationSeed(store, { title: "Narration neighbour" });
  const hook = await readyTake(store, fixture, "Hook");
  assert.equal(await store.readNarration(randomUUID(), fixture.revisionId), null);
  assert.equal(await store.readNarration(fixture.subject.id, other.revisionId), null);
  assert.equal(await store.readNarration(fixture.subject.id, fixture.postId), null);
  assert.equal(await store.readNarration(fixture.subject.id, "not-a-uuid"), null);
  // The owned Video revision still reads, so the nulls are about location.
  assert.deepEqual((await store.readNarration(fixture.subject.id, fixture.revisionId)).takes, [hook]);
  // Selection is refused the same way, and knows no candidates off the topic.
  for (const [topicId, revisionId] of [
    [randomUUID(), fixture.revisionId],
    [fixture.subject.id, other.revisionId],
    [fixture.subject.id, fixture.postId],
    [fixture.subject.id, "not-a-uuid"],
  ]) {
    assert.equal(
      await store.selectTake(topicId, revisionId, { beat: "Hook", takeId: hook.id, expected: null }),
      null,
    );
  }
}

/** Returned views are detached from stored state. */
async function detachedView(store) {
  const fixture = await narrationSeed(store, { title: "Detached view" });
  const hook = await readyTake(store, fixture, "Hook");
  const chosen = await store.selectTake(fixture.subject.id, fixture.revisionId, {
    beat: "Hook",
    takeId: hook.id,
    expected: null,
  });
  const expected = structuredClone(chosen);
  chosen.takes[0].state = "failed";
  chosen.takes[0].id = randomUUID();
  chosen.selected.Hook = null;
  chosen.selected.Takeaway = randomUUID();
  assert.deepEqual(await store.readNarration(fixture.subject.id, fixture.revisionId), expected);
  const queued = await store.queueTake(
    fixture.subject.id,
    fixture.revisionId,
    queueRequest(fixture, "Setup"),
  );
  queued.takes.push({ ...hook, id: randomUUID() });
  const reread = await store.readNarration(fixture.subject.id, fixture.revisionId);
  assert.equal(reread.takes.length, 2);
  assert.equal(reread.selected.Hook, hook.id);
}

/** Mixed-case UUIDs address the same topic, revision and take. */
async function mixedCaseIds(store) {
  const fixture = await narrationSeed(store, { title: "Mixed case" });
  const hook = await readyTake(store, fixture, "Hook");
  const request = queueRequest(fixture, "Setup", { id: randomUUID().toUpperCase() });
  const queued = await store.queueTake(
    fixture.subject.id.toUpperCase(),
    fixture.revisionId.toUpperCase(),
    request,
  );
  const admitted = queued.takes.find((take) => take.seed === request.seed && take.beat === request.beat);
  assert.equal(admitted.id, request.id.toLowerCase());
  assert.equal(admitted.revisionId, fixture.revisionId);
  const chosen = await store.selectTake(
    fixture.subject.id.toUpperCase(),
    fixture.revisionId.toUpperCase(),
    { beat: "Hook", takeId: hook.id.toUpperCase(), expected: null },
  );
  assert.equal(chosen.selected.Hook, hook.id);
  assert.deepEqual(
    await store.readNarration(fixture.subject.id, fixture.revisionId),
    chosen,
  );
  // The identical upper-cased request dedupes instead of queueing a second.
  assert.deepEqual(
    await store.queueTake(fixture.subject.id, fixture.revisionId, request),
    chosen,
  );
}

/** The fixture seam keeps take ids unique across the whole store. */
async function seedReusesId(store) {
  const fixture = await narrationSeed(store, { title: "Seed once" });
  const hook = await readyTake(store, fixture, "Hook");
  assert.deepEqual(
    await store.seedReadyTake(fixture.subject.id, fixture.revisionId, {
      id: hook.id,
      beat: "Hook",
      line: fixture.lines.Hook,
      voice: "River",
      seed: 99,
      audio: TINY_AUDIO,
    }),
    conflict,
  );
  // A queued take cannot reuse the id either, in this topic or another.
  const other = await narrationSeed(store, { title: "Seed elsewhere" });
  const request = queueRequest(other, "Hook", { id: hook.id });
  assert.deepEqual(await store.queueTake(other.subject.id, other.revisionId, request), conflict);
  assert.equal(
    await store.seedReadyTake(fixture.subject.id, randomUUID(), {
      id: randomUUID(),
      beat: "Hook",
      line: fixture.lines.Hook,
      voice: "River",
      seed: 1,
      audio: TINY_AUDIO,
    }),
    null,
  );
  assert.equal(
    await store.seedReadyTake(fixture.subject.id, fixture.postId, {
      id: randomUUID(),
      beat: "Hook",
      line: fixture.lines.Hook,
      voice: "River",
      seed: 1,
      audio: TINY_AUDIO,
    }),
    null,
  );
}

/** Values the wire rejects before a store: neither store admits them. */
async function unstorableInput(store) {
  const fixture = await narrationSeed(store, { title: "Unstorable input" });
  for (const changed of [
    { voice: "Siri" },
    { seed: -1 },
    { seed: 2147483648 },
    { seed: 4.5 },
    { beat: "Audio" },
  ]) {
    assert.deepEqual(
      await store.queueTake(fixture.subject.id, fixture.revisionId, {
        ...queueRequest(fixture, "Hook"),
        ...changed,
      }),
      conflict,
      `${JSON.stringify(changed)} cannot be stored`,
    );
  }
  assert.deepEqual((await store.readNarration(fixture.subject.id, fixture.revisionId)).takes, []);
  assert.deepEqual(
    await store.seedReadyTake(fixture.subject.id, fixture.revisionId, {
      id: randomUUID(),
      beat: "Hook",
      line: fixture.lines.Hook,
      voice: "Cedar",
      seed: 1.5,
      audio: TINY_AUDIO,
    }),
    conflict,
  );
}

/**
 * A seeded board with one queued take that a claim turns into a running
 * attempt, so the finish cases start from the state a worker's claim made.
 */
async function claimedTake(store, { title = "Claimed take", beat = "Hook", options = {} } = {}) {
  const fixture = await narrationSeed(store, { title });
  const request = queueRequest(fixture, beat, options);
  const queued = await store.queueTake(fixture.subject.id, fixture.revisionId, request);
  assert.deepEqual(queued.takes.map((take) => take.id), [request.id]);
  const claim = await store.claimTake();
  assert.equal(claim?.id, request.id, `the queued ${beat} take must be claimable`);
  return { fixture, request, claim };
}

/** AC-1 */
async function claimNothing(store) {
  // Nothing was ever admitted, so there is nothing to claim.
  assert.equal(await store.claimTake(), null);
  // A finished take is not queued work either.
  const fixture = await narrationSeed(store, { title: "Nothing to claim" });
  await readyTake(store, fixture, "Hook");
  assert.equal(await store.claimTake(), null);
}

/** AC-2 */
async function oldestQueuedClaim(store, clock) {
  clock.set(Date.UTC(2024, 4, 1, 8));
  const fixture = await narrationSeed(store, { title: "Oldest queued" });
  const first = queueRequest(fixture, "Hook");
  await store.queueTake(fixture.subject.id, fixture.revisionId, first);
  clock.advance(1000);
  const second = queueRequest(fixture, "Setup", { voice: "A3", seed: 187 });
  await store.queueTake(fixture.subject.id, fixture.revisionId, second);
  clock.advance(1000);
  // Two takes admitted in one instant order by their ids.
  const twins = [queueRequest(fixture, "Change"), queueRequest(fixture, "Result")]
    .sort((left, right) => (left.id < right.id ? -1 : 1));
  for (const twin of twins) await store.queueTake(fixture.subject.id, fixture.revisionId, twin);

  // A new revision rewrites every line: the lines already admitted stay
  // frozen, and the queue they belong to is untouched.
  const rewritten = {
    Hook: "A rewritten hook.",
    Setup: "A rewritten setup.",
    Change: "A rewritten change.",
    Result: "A rewritten result.",
    Takeaway: "A rewritten takeaway.",
  };
  const head = await saveNewVideoHead(store, fixture, { lines: rewritten });
  assert.notEqual(head, fixture.revisionId);

  const oldest = await store.claimTake();
  assert.deepEqual(Object.keys(oldest).sort(), ["id", "lease", "line", "seed", "version", "voice"]);
  assert.deepEqual(oldest, {
    version: 1,
    id: first.id,
    lease: oldest.lease,
    line: EXAMPLE_LINES.Hook,
    voice: "River",
    seed: first.seed,
  });
  assert.match(oldest.lease, CANONICAL_UUID);
  // The remaining claims follow queue time then id, each with its frozen line.
  const rest = [];
  for (;;) {
    const claim = await store.claimTake();
    if (claim === null) break;
    rest.push(claim);
  }
  assert.deepEqual(rest.map((claim) => claim.id), [second.id, ...twins.map((twin) => twin.id)]);
  assert.equal(rest[0].voice, "A3");
  assert.equal(rest[0].seed, 187);
  assert.deepEqual(rest.map((claim) => claim.line), [
    EXAMPLE_LINES.Setup,
    ...twins.map((twin) => twin.line),
  ]);
  // Every claimed take holds its own lease.
  assert.equal(new Set([oldest, ...rest].map((claim) => claim.lease)).size, 4);
  assert.equal(await store.claimTake(), null);
  // The historical revision still reports its four running attempts.
  const view = await store.readNarration(fixture.subject.id, fixture.revisionId);
  assert.deepEqual(view.takes.map((take) => [take.id, take.state]), [
    [first.id, "running"],
    [second.id, "running"],
    ...twins.map((twin) => [twin.id, "running"]),
  ]);
  // A take queued on the new head freezes the words that board holds now.
  const fresh = { id: randomUUID(), beat: "Hook", line: rewritten.Hook, voice: "Cedar", seed: 7 };
  await store.queueTake(fixture.subject.id, head, fresh);
  const claimed = await store.claimTake();
  assert.deepEqual(claimed, {
    version: 1,
    id: fresh.id,
    lease: claimed.lease,
    line: rewritten.Hook,
    voice: "Cedar",
    seed: 7,
  });
}

/** AC-3 */
async function simultaneousClaims(store) {
  const fixture = await narrationSeed(store, { title: "Claim once" });
  const request = queueRequest(fixture, "Hook");
  await store.queueTake(fixture.subject.id, fixture.revisionId, request);
  const [one, two] = await Promise.all([store.claimTake(), store.claimTake()]);
  const granted = [one, two].filter((claim) => claim !== null);
  assert.equal(granted.length, 1, "one caller must receive the lease");
  assert.equal(granted[0].id, request.id);
  assert.equal(granted[0].version, 1);
  // Nothing is left to claim, and the one stored attempt is the running one.
  assert.equal(await store.claimTake(), null);
  const view = await store.readNarration(fixture.subject.id, fixture.revisionId);
  assert.deepEqual(view.takes.map((take) => [take.id, take.state]), [[request.id, "running"]]);
  assert.deepEqual(view.selected, allUnselected());
}

/** AC-4 */
async function claimProjectsRunning(store, clock) {
  clock.set(Date.UTC(2024, 4, 2, 8));
  const { fixture, request, claim } = await claimedTake(store, { title: "Running before deadline" });
  // One millisecond before the twenty minute deadline the attempt is running.
  clock.advance(NARRATION_LEASE_MS - 1);
  const view = await store.readNarration(fixture.subject.id, fixture.revisionId);
  assert.deepEqual(view.takes, [
    {
      id: request.id,
      revisionId: fixture.revisionId,
      beat: request.beat,
      voice: request.voice,
      seed: request.seed,
      state: "running",
    },
  ]);
  // The lease that made it run stays private to storage.
  assert.equal("lease" in view.takes[0], false);
  assert.equal("leaseExpiresAt" in view.takes[0], false);
  assert.deepEqual(view.selected, allUnselected());
  assert.match(claim.lease, CANONICAL_UUID);
}

/** AC-5 */
async function expiryProjectsInterrupted(store, clock) {
  clock.set(Date.UTC(2024, 4, 2, 9));
  const { fixture, request } = await claimedTake(store, { title: "Expiry projection" });
  clock.advance(NARRATION_LEASE_MS - 1);
  assert.equal(
    (await store.readNarration(fixture.subject.id, fixture.revisionId)).takes[0].state,
    "running",
  );
  // Exactly at the deadline the attempt projects as interrupted.
  clock.advance(1);
  const view = await store.readNarration(fixture.subject.id, fixture.revisionId);
  assert.deepEqual(view.takes, [
    {
      id: request.id,
      revisionId: fixture.revisionId,
      beat: request.beat,
      voice: request.voice,
      seed: request.seed,
      state: "interrupted",
    },
  ]);
  // Long after the deadline it is still interrupted, never queued again.
  clock.advance(NARRATION_LEASE_MS * 4);
  assert.equal(
    (await store.readNarration(fixture.subject.id, fixture.revisionId)).takes[0].state,
    "interrupted",
  );
}

/** AC-6 */
async function claimSkipsInterrupted(store, clock) {
  clock.set(Date.UTC(2024, 4, 3, 8));
  const { fixture, request: expired } = await claimedTake(store, { title: "Interrupted work" });
  clock.advance(NARRATION_LEASE_MS);
  assert.equal(
    (await store.readNarration(fixture.subject.id, fixture.revisionId)).takes[0].state,
    "interrupted",
  );
  // Interrupted work is never claimed again, however long it has waited.
  assert.equal(await store.claimTake(), null);
  clock.advance(NARRATION_LEASE_MS * 4);
  assert.equal(await store.claimTake(), null);
  // Fresh queued work beside it is what the next claim takes instead.
  const fresh = queueRequest(fixture, "Hook", { seed: 43 });
  await store.queueTake(fixture.subject.id, fixture.revisionId, fresh);
  const claim = await store.claimTake();
  assert.equal(claim.id, fresh.id);
  assert.equal(claim.seed, 43);
  assert.equal(claim.line, fresh.line);
  assert.equal(await store.claimTake(), null);
  // The skipped attempt was neither resubmitted nor claimed a second time.
  const view = await store.readNarration(fixture.subject.id, fixture.revisionId);
  assert.deepEqual(view.takes.map((take) => [take.id, take.state]), [
    [expired.id, "interrupted"],
    [fresh.id, "running"],
  ]);
  assert.deepEqual(view.selected, allUnselected());
}

/** AC-7 */
async function finishForeignLease(store, clock) {
  clock.set(Date.UTC(2024, 5, 1, 8));
  const fixture = await narrationSeed(store, { title: "Foreign lease" });
  const hook = queueRequest(fixture, "Hook");
  await store.queueTake(fixture.subject.id, fixture.revisionId, hook);
  clock.advance(1000);
  const setup = queueRequest(fixture, "Setup");
  await store.queueTake(fixture.subject.id, fixture.revisionId, setup);
  const hookClaim = await store.claimTake();
  const setupClaim = await store.claimTake();
  assert.equal(hookClaim.id, hook.id);
  assert.equal(setupClaim.id, setup.id);

  // Each attempt refuses the other's lease and stores nothing.
  assert.deepEqual(
    await store.finishTake(hook.id, { lease: setupClaim.lease, audio: tinyFlacBase64() }),
    conflict,
  );
  assert.deepEqual(
    await store.finishTake(setup.id, { lease: hookClaim.lease, audio: null }),
    conflict,
  );
  // A lease nobody minted conflicts, and a take nobody stored is missing.
  assert.deepEqual(await store.finishTake(hook.id, { lease: randomUUID(), audio: null }), conflict);
  assert.equal(await store.finishTake(randomUUID(), { lease: hookClaim.lease, audio: null }), null);
  assert.equal(await store.finishTake("not-a-uuid", { lease: hookClaim.lease, audio: null }), null);
  // Both attempts are still running under their own leases, with no bytes.
  let view = await store.readNarration(fixture.subject.id, fixture.revisionId);
  assert.deepEqual(view.takes.map((take) => take.state), ["running", "running"]);
  assert.equal(await store.readTakeAudio(fixture.subject.id, fixture.revisionId, hook.id), null);
  // Each attempt still finishes under its own lease.
  assert.equal(
    (await store.finishTake(hook.id, { lease: hookClaim.lease, audio: tinyFlacBase64() })).state,
    "ready",
  );
  assert.equal(
    (await store.finishTake(setup.id, { lease: setupClaim.lease, audio: null })).state,
    "failed",
  );
  view = await store.readNarration(fixture.subject.id, fixture.revisionId);
  assert.deepEqual(view.takes.map((take) => [take.id, take.state]), [
    [hook.id, "ready"],
    [setup.id, "failed"],
  ]);
}

/** AC-9 */
async function finishOnce(store, clock) {
  clock.set(Date.UTC(2024, 5, 1, 9));
  const { fixture, request, claim } = await claimedTake(store, { title: "Finish once" });
  const recording = tinyFlacBase64();
  // Two finishes of one lease, one with a recording and one failure report,
  // race for the single terminal transition.
  const [one, two] = await Promise.all([
    store.finishTake(request.id, { lease: claim.lease, audio: recording }),
    store.finishTake(request.id, { lease: claim.lease, audio: null }),
  ]);
  const finished = [one, two].filter((result) => result.conflict !== true);
  assert.equal(finished.length, 1, "one finish must store the terminal outcome");
  assert.deepEqual([one, two].filter((result) => result.conflict === true), [conflict]);
  const terminal = finished[0].state;
  assert.ok(terminal === "ready" || terminal === "failed", `unexpected terminal state ${terminal}`);
  // A later finish of the same lease changes nothing, whichever it carries.
  assert.deepEqual(
    await store.finishTake(request.id, { lease: claim.lease, audio: recording }),
    conflict,
  );
  assert.deepEqual(await store.finishTake(request.id, { lease: claim.lease, audio: null }), conflict);
  const view = await store.readNarration(fixture.subject.id, fixture.revisionId);
  assert.deepEqual(view.takes, [finished[0]]);
  // Only the ready outcome keeps a recording to play.
  const audio = await store.readTakeAudio(fixture.subject.id, fixture.revisionId, request.id);
  if (terminal === "ready") assert.deepEqual(audio, tinyFlac());
  else assert.equal(audio, null);
}

/** AC-10 */
async function failedKeepsSelection(store, clock) {
  clock.set(Date.UTC(2024, 5, 2, 8));
  const fixture = await narrationSeed(store, { title: "Failed keeps choice" });
  const chosen = await readyTake(store, fixture, "Hook", { audio: tinyFlacBase64() });
  const selected = await store.selectTake(fixture.subject.id, fixture.revisionId, {
    beat: "Hook",
    takeId: chosen.id,
    expected: null,
  });
  assert.equal(selected.selected.Hook, chosen.id);

  clock.advance(1000);
  const retry = queueRequest(fixture, "Hook", { seed: 43 });
  await store.queueTake(fixture.subject.id, fixture.revisionId, retry);
  const claim = await store.claimTake();
  assert.equal(claim.id, retry.id);
  const failed = await store.finishTake(retry.id, { lease: claim.lease, audio: null });
  assert.deepEqual(failed, {
    id: retry.id,
    revisionId: fixture.revisionId,
    beat: "Hook",
    voice: retry.voice,
    seed: retry.seed,
    state: "failed",
  });
  assert.deepEqual(Object.keys(failed).sort(), ["beat", "id", "revisionId", "seed", "state", "voice"]);
  // The earlier choice stands, the failed attempt stores no bytes and the
  // recording of the chosen take still plays.
  const view = await store.readNarration(fixture.subject.id, fixture.revisionId);
  assert.equal(view.selected.Hook, chosen.id);
  assert.deepEqual(view.takes.map((take) => [take.id, take.state]), [
    [chosen.id, "ready"],
    [retry.id, "failed"],
  ]);
  assert.equal(await store.readTakeAudio(fixture.subject.id, fixture.revisionId, retry.id), null);
  assert.deepEqual(await store.readTakeAudio(fixture.subject.id, fixture.revisionId, chosen.id), tinyFlac());
  // Nothing was retried in place, and the supplied Audio slot is untouched.
  assert.equal(await store.claimTake(), null);
  assert.deepEqual((await store.readMedia(fixture.subject.id, fixture.revisionId)).slots, {
    ...allUnselected(),
    Audio: null,
  });
}

/** AC-11 */
async function readyStoresRecording(store, clock) {
  clock.set(Date.UTC(2024, 5, 3, 8));
  const { fixture, request, claim } = await claimedTake(store, {
    title: "Ready recording",
    beat: "Takeaway",
  });
  // A running attempt has nothing to play yet.
  assert.equal(await store.readTakeAudio(fixture.subject.id, fixture.revisionId, request.id), null);
  const finished = await store.finishTake(request.id, {
    lease: claim.lease,
    audio: tinyFlacBase64(),
  });
  assert.deepEqual(finished, {
    id: request.id,
    revisionId: fixture.revisionId,
    beat: "Takeaway",
    voice: request.voice,
    seed: request.seed,
    state: "ready",
  });
  assert.deepEqual(Object.keys(finished).sort(), ["beat", "id", "revisionId", "seed", "state", "voice"]);
  // The stored bytes are the recording the finish carried, byte for byte.
  assert.deepEqual(await store.readTakeAudio(fixture.subject.id, fixture.revisionId, request.id), tinyFlac());
  // The bytes a caller receives are its own copy: mutating them must not
  // reach the stored recording.
  const detached = await store.readTakeAudio(fixture.subject.id, fixture.revisionId, request.id);
  detached.fill(0);
  assert.deepEqual(await store.readTakeAudio(fixture.subject.id, fixture.revisionId, request.id), tinyFlac());
  const view = await store.readNarration(fixture.subject.id, fixture.revisionId);
  assert.deepEqual(view.takes, [finished]);
  assert.deepEqual(view.selected, allUnselected());
  // The finished attempt holds no lease any more: it cannot be finished again.
  assert.deepEqual(
    await store.finishTake(request.id, { lease: claim.lease, audio: null }),
    conflict,
  );
  assert.deepEqual(await store.readTakeAudio(fixture.subject.id, fixture.revisionId, request.id), tinyFlac());
}

/** AC-11 */
async function audioLimit(store, clock) {
  clock.set(Date.UTC(2024, 5, 3, 9));
  const { fixture, request, claim } = await claimedTake(store, { title: "Audio limit" });
  // Every payload that is not a complete FLAC recording inside the decoded
  // limit is refused, and the attempt keeps running with nothing to play.
  for (const [name, audio] of badAudioFixtures()) {
    assert.deepEqual(
      await store.finishTake(request.id, { lease: claim.lease, audio }),
      { invalid: true },
      `${name} must be refused`,
    );
  }
  assert.equal(await store.readTakeAudio(fixture.subject.id, fixture.revisionId, request.id), null);
  let view = await store.readNarration(fixture.subject.id, fixture.revisionId);
  assert.equal(view.takes[0].state, "running");
  // The boundary fixture is exactly 4 MiB and is admitted under the live lease.
  const boundary = paddedFlac(MAX_AUDIO_BYTES);
  assert.equal(boundary.length, MAX_AUDIO_BYTES);
  const finished = await store.finishTake(request.id, {
    lease: claim.lease,
    audio: boundary.toString("base64"),
  });
  assert.equal(finished.state, "ready");
  const stored = await store.readTakeAudio(fixture.subject.id, fixture.revisionId, request.id);
  assert.equal(stored?.length, MAX_AUDIO_BYTES);
  assert.equal(stored.equals(boundary), true, "the stored recording must be the exact bytes");
  view = await store.readNarration(fixture.subject.id, fixture.revisionId);
  assert.equal(view.takes[0].state, "ready");
}

/** AC-14 */
async function absentAudio(store, clock) {
  clock.set(Date.UTC(2024, 5, 4, 8));
  const earlier = await narrationSeed(store, { title: "Audio visibility" });
  const hook = await readyTake(store, earlier, "Hook", { audio: tinyFlacBase64() });
  const ending = await readyTake(store, earlier, "Takeaway", { audio: tinyFlacBase64() });
  // A queued take has nothing to play, and neither has an attempt that ended
  // failed.
  const queued = queueRequest(earlier, "Setup");
  await store.queueTake(earlier.subject.id, earlier.revisionId, queued);
  assert.equal(await store.readTakeAudio(earlier.subject.id, earlier.revisionId, queued.id), null);
  clock.advance(1000);
  const claim = await store.claimTake();
  assert.equal(claim.id, queued.id);
  assert.equal((await store.finishTake(queued.id, { lease: claim.lease, audio: null })).state, "failed");
  assert.equal(await store.readTakeAudio(earlier.subject.id, earlier.revisionId, queued.id), null);
  // A new revision with an unchanged Hook line plays the earlier recording, and
  // not one recorded for words the board no longer holds.
  const head = await saveNewVideoHead(store, earlier, {
    lines: { ...EXAMPLE_LINES, Takeaway: "A different ending." },
  });
  assert.deepEqual(await store.readTakeAudio(earlier.subject.id, head, hook.id), tinyFlac());
  assert.equal(await store.readTakeAudio(earlier.subject.id, head, ending.id), null);
  // The earlier revision still plays its own Takeaway recording.
  assert.deepEqual(await store.readTakeAudio(earlier.subject.id, earlier.revisionId, ending.id), tinyFlac());
  // Another topic, another revision, an absent topic, a Post revision and
  // malformed ids have no audio at all.
  const foreign = await narrationSeed(store, { title: "Foreign audio" });
  const foreignHook = await readyTake(store, foreign, "Hook");
  assert.deepEqual(
    await store.readTakeAudio(foreign.subject.id, foreign.revisionId, foreignHook.id),
    Buffer.from(TINY_AUDIO, "base64"),
  );
  for (const [name, topicId, revisionId, takeId] of [
    ["another topic's take", foreign.subject.id, foreign.revisionId, hook.id],
    ["another topic's revision", earlier.subject.id, foreign.revisionId, hook.id],
    ["an absent topic", randomUUID(), earlier.revisionId, hook.id],
    ["a Post revision", earlier.subject.id, earlier.postId, hook.id],
    ["an unknown take", earlier.subject.id, earlier.revisionId, randomUUID()],
    ["a malformed take id", earlier.subject.id, earlier.revisionId, "not-a-uuid"],
    ["a malformed revision id", earlier.subject.id, "not-a-uuid", hook.id],
  ]) {
    assert.equal(
      await store.readTakeAudio(topicId, revisionId, takeId),
      null,
      `${name} must have no audio`,
    );
  }
}

/** AC-11 */
async function multiFrameAudio(store, clock) {
  clock.set(Date.UTC(2024, 5, 3, 10));
  const { fixture, request, claim } = await claimedTake(store, { title: "Several frames" });
  const recording = multiFrameFlac();
  // A recording of several frames is a complete file too: every frame after its
  // metadata is walked, not just the first.
  const finished = await store.finishTake(request.id, {
    lease: claim.lease,
    audio: recording.toString("base64"),
  });
  assert.equal(finished.state, "ready");
  const stored = await store.readTakeAudio(fixture.subject.id, fixture.revisionId, request.id);
  assert.equal(stored?.equals(recording), true, "the stored recording must be the exact bytes");
  // A second take whose recording stops in the middle of its second frame is
  // refused and stays running without bytes to play.
  clock.advance(1000);
  const broken = queueRequest(fixture, "Hook");
  await store.queueTake(fixture.subject.id, fixture.revisionId, broken);
  const brokenClaim = await store.claimTake();
  assert.equal(brokenClaim.id, broken.id);
  const truncated = Buffer.concat([recording.subarray(0, 4 + 4 + 34 + 12), Buffer.from([0xff, 0xf8])]);
  assert.deepEqual(
    await store.finishTake(broken.id, { lease: brokenClaim.lease, audio: truncated.toString("base64") }),
    { invalid: true },
  );
  assert.equal(await store.readTakeAudio(fixture.subject.id, fixture.revisionId, broken.id), null);
  const view = await store.readNarration(fixture.subject.id, fixture.revisionId);
  assert.deepEqual(view.takes.map((take) => [take.id, take.state]), [
    [request.id, "ready"],
    [broken.id, "running"],
  ]);
  // The live lease still finishes the second take with a complete recording.
  const finishedSecond = await store.finishTake(broken.id, {
    lease: brokenClaim.lease,
    audio: tinyFlacBase64(),
  });
  assert.equal(finishedSecond.state, "ready");
}

async function continuousTake(store) {
  const fixture = await narrationSeed(store);
  const { subject, revisionId, lines } = fixture;
  const line = BEATS.map((beat) => lines[beat]).join(" ");
  const request = queueRequest(fixture, "Continuous", { line, voice: "C3", speed: 80 });
  const queue = (body) => store.queueTake(subject.id, revisionId, body);
  assert.deepEqual(await queue({ ...request, line: lines.Hook }), conflict);
  assert.deepEqual(await queue({ ...request, speed: 74 }), conflict);
  const view = await queue(request);
  assert.equal(view.takes[0].speed, 80);
  assert.deepEqual(view.selected, allUnselected());
  assert.deepEqual(await queue(request), view);
  assert.deepEqual(await queue({ ...request, speed: 90 }), conflict);
  const claim = await store.claimTake();
  assert.equal(claim.line, line);
  assert.equal(claim.speed, 80);
  const ready = await store.finishTake(request.id, { lease: claim.lease, audio: tinyFlacBase64() });
  assert.equal(ready.beat, "Continuous");
  assert.equal(ready.speed, 80);
  assert.deepEqual(await store.readTakeAudio(subject.id, revisionId, request.id), tinyFlac());
  const newer = await saveNewVideoHead(store, fixture, { lines: { ...lines, Setup: "Changed." } });
  assert.deepEqual((await store.readNarration(subject.id, newer)).takes, []);
}

async function inheritVideoInputs(store) {
  const f = await narrationSeed(store);
  const id = f.subject.id;
  const audio = await store.importMedia(id, {
    name: "test.wav", mime: "audio/wav", base64: "UklGRgAAAABXQVZF", rights: "Synthetic", approved: true,
  });
  await store.setMedia(id, f.revisionId, { slot: "Audio", assetId: audio.id });
  const selected = {};
  for (const beat of BEATS) {
    const take = await readyTake(store, f, beat);
    await store.selectTake(id, f.revisionId, { beat, takeId: take.id, expected: null });
    selected[beat] = take.id;
  }
  const changed = { ...f.lines, Setup: f.lines.Setup + " " };
  const next = await saveNewVideoHead(store, f, { lines: changed });
  assert.deepEqual((await store.readNarration(id, next)).selected, { ...selected, Setup: null });
  assert.equal((await store.readMedia(id, next)).slots.Audio, audio.id);
  await store.setMedia(id, next, { slot: "Audio", assetId: null });
  const third = await saveNewVideoHead(store, f);
  assert.deepEqual((await store.readNarration(id, third)).selected, { ...selected, Setup: null });
  assert.equal((await store.readMedia(id, third)).slots.Audio, null);
  assert.deepEqual((await store.readNarration(id, f.revisionId)).selected, selected);
  assert.equal((await store.readMedia(id, f.revisionId)).slots.Audio, audio.id);
}

export const sharedNarrationCases = [
  ["Inheritance", "copy current slots and retain only unchanged chosen lines", inheritVideoInputs],
  ["Continuous", "freeze all five lines and keep tempo through delivery", continuousTake],
  ["AC-1", "queueTake returns a view with one queued take on an unapproved board without media", firstQueuedTake],
  ["AC-2", "queueTake is null for an absent, foreign or Post revision", missingRevision],
  ["AC-3", "queueTake conflicts on legacy text and every malformed board", undecodableBoard],
  ["AC-4", "queueTake conflicts on a superseded head even for an identical retry", supersededHead],
  ["AC-5", "queueTake conflicts on a line that differs from the saved one by whitespace", whitespaceLine],
  ["AC-6", "concurrent identical queueTake calls persist one take", concurrentIdentical],
  ["AC-7", "reusing a take id for another input or scope conflicts", reusedId],
  ["AC-8", "readNarration orders the visible set by queue time then id", orderedVisibleSet],
  ["AC-9", "readNarration offers another revision's take only when ready with the same words", crossRevisionVisibility],
  ["AC-10", "readNarration shows five null choices for a new revision with reusable takes", newRevisionUnselected],
  ["AC-11", "selectTake switches one beat and preserves the other choices", switchBeats],
  ["AC-12", "selectTake refuses a foreign, mismatched or unfinished candidate", invalidCandidates],
  ["AC-13", "selectTake conflicts on a historical head", historicalHeadSelection],
  ["AC-14", "two concurrent selections of one unselected beat yield one winner", racingSelections],
  ["AC-15", "switching takes leaves the supplied Audio slot and editorial status unchanged", audioSlotUnchanged],
  ["reselect", "rechoosing the stored take with the matching expected choice changes nothing", reselectUnchanged],
  ["legacy", "a board the studio cannot read offers no takes and five null choices", legacyBoardView],
  ["missing", "a missing, foreign or Post revision has no narration", missingNarration],
  ["detached", "returned views are detached from stored state", detachedView],
  ["ids", "mixed-case UUIDs address the same topic, revision and take", mixedCaseIds],
  ["seed", "the fixture seam keeps take ids unique across the store", seedReusesId],
  ["input", "values the wire rejects are never admitted by either store", unstorableInput],
  ["AC-1", "claimTake is null with no queued work", claimNothing],
  ["AC-2", "claimTake returns the version 1 claim for the oldest queued take with its frozen line", oldestQueuedClaim],
  ["AC-3", "simultaneous claimTake calls for one queued take grant one lease", simultaneousClaims],
  ["AC-4", "readNarration projects a claimed take as running before its deadline", claimProjectsRunning],
  ["AC-5", "readNarration projects an attempt as interrupted exactly at expiry", expiryProjectsInterrupted],
  ["AC-6", "claimTake skips interrupted work and takes the next queued take", claimSkipsInterrupted],
  ["AC-7", "finishTake conflicts on a lease that belongs to another take", finishForeignLease],
  ["AC-9", "two finishes of one lease permit only the first terminal transition", finishOnce],
  ["AC-10", "finishTake with null audio fails the take without changing the choice", failedKeepsSelection],
  ["AC-11", "finishTake with valid audio stores the recording of a ready take", readyStoresRecording],
  ["AC-11", "finishTake refuses audio that is not a complete FLAC recording inside 4 MiB", audioLimit],
  ["AC-11", "finishTake accepts a complete recording of several frames", multiFrameAudio],
  ["AC-14", "readTakeAudio is null for an invisible or nonready take", absentAudio],
];
