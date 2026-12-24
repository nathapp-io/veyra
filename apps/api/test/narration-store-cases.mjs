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
import { conflict } from "./revision-cases.mjs";
import { cleanBrief } from "./save-revision-cases.mjs";

/** The studio's decoder and encoder, the parity reference for the API rules. */
const studio = await import("../../web/app/storyboard.ts");

export const BEATS = ["Hook", "Setup", "Change", "Result", "Takeaway"];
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

export const sharedNarrationCases = [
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
];
