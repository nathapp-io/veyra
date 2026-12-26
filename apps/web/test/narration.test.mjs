// Browser scenarios for US-006: compare and replace one narration performance
// from the saved Video head. The narration panel is opened explicitly, drafts
// one beat from the saved line, queues, refreshes, plays and chooses takes.
// Requests are answered by synthetic narration fixtures; playback is synthetic
// so no real recording is ever decoded. AC-15 exercises the built
// next.config.mjs rewrite against a loopback API on an isolated port.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createServer as createHttpServer } from "node:http";
import { createServer as createNetServer } from "node:net";
import { fileURLToPath } from "node:url";
import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import {
  studio,
  video,
  both,
  choice,
  ok,
  httpError,
  revisionId,
  revisionEntry,
  revisionView,
} from "./outputs-browser.mjs";
import { STORYBOARD_PREFIX } from "../app/storyboard.ts";
import nextConfig from "../next.config.mjs";

// --- synthetic narration fixtures -----------------------------------------

const TOPIC = video(11, "Narration studio");
const REV = revisionId(401);
// A take reused from an earlier saved revision of the same topic.
const OTHER_REV = revisionId(399);
const BEATS = ["Hook", "Setup", "Change", "Result", "Takeaway"];
const TAKE = (n) => `33333333-3333-4333-8333-${String(n).padStart(12, "0")}`;
const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const MAX_SEED = 2147483647;

// The saved line keeps its surrounding whitespace; the preview and the queue
// body must carry it exactly, never trimmed.
const SAVED_HOOK = " Why? ";
const SCENES = [
  { seconds: 4, line: SAVED_HOOK, caption: "Why", note: "" },
  { seconds: 6, line: "Start.", caption: "Start", note: "" },
  { seconds: 6, line: "Change.", caption: "Change", note: "" },
  { seconds: 7, line: "Result.", caption: "Result", note: "" },
  { seconds: 7, line: "Takeaway.", caption: "Take", note: "" },
];
const boardDocument = (scenes = SCENES) =>
  `${STORYBOARD_PREFIX}${JSON.stringify({ style: "Color", scenes })}`;

const RIVER_DIRECTION =
  "Adult female speaking conversational English in a clear, warm midrange. Lively and matter-of-fact at first, then pleasantly surprised, as if sharing a discovery with a close friend.";
const CEDAR_DIRECTION =
  "Adult male speaking conversational American English, warm lower midrange with a little texture. Relaxed, telling a friend what happened, slightly amused at the unexpected result.";

// A minimal decodable 16-bit mono recording (eight silent samples). The API's
// own FLAC fixtures are structural — the shape its validator checks, which a
// browser demuxer refuses to parse — so a browser scenario serves this
// decodable recording on the same audio route and content type. Playback is
// synthetic regardless: the media element never produces sound.
function syntheticRecording() {
  const dataBytes = 16;
  const buffer = Buffer.alloc(44 + dataBytes);
  buffer.write("RIFF", 0, "latin1");
  buffer.writeUInt32LE(36 + dataBytes, 4);
  buffer.write("WAVE", 8, "latin1");
  buffer.write("fmt ", 12, "latin1");
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(8000, 24);
  buffer.writeUInt32LE(16000, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write("data", 36, "latin1");
  buffer.writeUInt32LE(dataBytes, 40);
  return buffer;
}
const TINY_RECORDING = syntheticRecording();

/** One saved Video RevisionView whose head is the example storyboard. */
function videoView(topic, { revision = 401, text = boardDocument() } = {}) {
  return revisionView(topic.id, "Video", {
    history: [
      revisionEntry({
        topicId: topic.id,
        kind: "Video",
        version: 1,
        briefVersion: 1,
        text,
        revision,
        snapshot: 1,
      }),
    ],
    choices: [choice(1)],
  });
}

const videoViews = (topic = TOPIC) => ({ [`${topic.id}:Video`]: videoView(topic) });

/** One public narration view with every beat unselected by default. */
function narrationView({ takes = [], selected = {} } = {}) {
  return {
    takes,
    selected: {
      Hook: null,
      Setup: null,
      Change: null,
      Result: null,
      Takeaway: null,
      ...selected,
    },
  };
}

const take = (n, over = {}) => ({
  id: TAKE(n),
  revisionId: REV,
  beat: "Hook",
  voice: "River",
  seed: 42,
  state: "ready",
  ...over,
});

const narrationPath = (topicId, rev) =>
  `/api/topics/${topicId}/outputs/Video/revisions/${rev}/narration`;
const P = narrationPath(TOPIC.id, REV);
const selectionPath = `${P}/selection`;
const audioPath = (n, rev = REV) => `${narrationPath(TOPIC.id, rev)}/takes/${TAKE(n)}/audio`;

// --- narration request worker --------------------------------------------

/**
 * Answers the narration routes of one scenario and records every request.
 * `reply` decides each answer: an envelope, `{ abort: true }` to fail the
 * connection, or `null` to hold the request open so it never settles.
 */
function narrationWorker() {
  const log = [];
  let answer = () => ok(narrationView());
  const harness = {
    log,
    gets: () => log.filter((entry) => entry.method === "GET"),
    posts: () => log.filter((entry) => entry.method === "POST"),
    reply(next) {
      answer = next;
    },
    async intercept({ route, request, url }) {
      if (!/\/narration(\/|$)/.test(url.pathname)) return false;
      const raw = request.postData() ?? "";
      log.push({ method: request.method(), path: url.pathname, body: raw });
      let reply;
      try {
        reply = await answer({ method: request.method(), path: url.pathname, raw });
      } catch {
        reply = httpError(500);
      }
      if (reply === null) return true;
      try {
        if (reply.abort === true) await route.abort();
        else {
          await route.fulfill({
            status: reply.status ?? 200,
            contentType: reply.contentType ?? "application/json",
            body: reply.body ?? "",
          });
        }
      } catch {
        // The page already abandoned this request.
      }
      return true;
    },
  };
  return harness;
}

// --- page seams -----------------------------------------------------------

/**
 * Synthetic playback: media elements never decode, report or route audio, so
 * every scenario observes play/pause and object URLs deterministically.
 * `__veyraPlaybackFailures` makes the next N play() calls reject.
 */
async function instrument(h) {
  await h.page.evaluate(() => {
    window.__veyraPlayback = [];
    window.__veyraPlaybackFailures = 0;
    window.__veyraUrls = { created: [], revoked: [] };
    HTMLMediaElement.prototype.play = function play() {
      if (window.__veyraPlaybackFailures > 0) {
        window.__veyraPlaybackFailures -= 1;
        window.__veyraPlayback.push({ action: "failed", src: this.src });
        return Promise.reject(new Error("This browser cannot play the recording."));
      }
      window.__veyraPlayback.push({ action: "play", src: this.src });
      return Promise.resolve();
    };
    HTMLMediaElement.prototype.pause = function pause() {
      window.__veyraPlayback.push({ action: "pause", src: this.src });
    };
    const createObjectURL = URL.createObjectURL.bind(URL);
    URL.createObjectURL = (value) => {
      const url = createObjectURL(value);
      window.__veyraUrls.created.push(url);
      return url;
    };
    const revokeObjectURL = URL.revokeObjectURL.bind(URL);
    URL.revokeObjectURL = (url) => {
      window.__veyraUrls.revoked.push(url);
      revokeObjectURL(url);
    };
  });
}

/** Open the built studio, its Outputs panel and the saved Video board. */
async function openBoard(t, narration, { topic = TOPIC, views = videoViews(topic), ...rest } = {}) {
  const h = await studio(t, { active: [topic], views, intercept: narration.intercept, ...rest });
  h.page.setDefaultTimeout(15000);
  await instrument(h);
  await h.openOutputs(topic.id);
  await h.outputs().locator('[data-role="narration"]').waitFor();
  return h;
}

const panel = (h) => h.outputs().locator('[data-role="narration"]');
const preview = (h) => h.outputs().locator('[data-role="narration-preview"]');
const confirmButton = (h) => h.outputs().locator('[data-role="narration-confirm"]');
const refreshButton = (h) => h.outputs().locator('[data-role="narration-refresh"]');
const takeRow = (h, n) =>
  h.outputs().locator(`[data-role="narration-take"][data-take-id="${TAKE(n)}"]`);
const selectionOf = (h, beat) =>
  h.outputs().locator(`[data-role="narration-selection"][data-beat="${beat}"]`);

/** Open the narration panel and wait for its drafted preview. */
async function openNarration(h) {
  await h.outputs().locator('[data-role="narration-open"]').click();
  await preview(h).waitFor();
}

async function previewSeed(h) {
  const text = await preview(h).locator('[data-part="preview-seed"]').textContent();
  assert.match(text ?? "", /^\d+$/);
  const seed = Number(text);
  assert.ok(Number.isInteger(seed) && seed >= 0 && seed <= MAX_SEED, `seed ${seed}`);
  return seed;
}

/**
 * Make the seed generator deterministic: each 32-bit draw yields the next
 * value in `values`, repeating the final value forever. UUID randomness stays
 * real so ids remain distinct.
 */
async function deterministicSeeds(h, values) {
  await h.page.evaluate((sequence) => {
    const original = Crypto.prototype.getRandomValues;
    let index = 0;
    Crypto.prototype.getRandomValues = function getRandomValues(array) {
      if (array instanceof Uint32Array) {
        array[0] = sequence[Math.min(index, sequence.length - 1)];
        index += 1;
        return array;
      }
      return original.call(this, array);
    };
  }, values);
}

/** Every beat's confirmed choice as the panel displays it. */
async function selections(h) {
  const shown = {};
  for (const beat of BEATS) {
    shown[beat] = await selectionOf(h, beat).getAttribute("data-selected");
  }
  return shown;
}

const playingIs = (h, n) =>
  h.page.waitForFunction(
    (id) => {
      const row = document.querySelector(
        `[data-role="narration-take"][data-take-id="${id}"]`,
      );
      return row?.dataset.playing === "true";
    },
    TAKE(n),
  );

/** Polls a Node-side condition until it holds or the deadline passes. */
async function waitUntil(predicate, timeout = 15000) {
  const deadline = Date.now() + timeout;
  for (;;) {
    if (await predicate()) return;
    if (Date.now() > deadline) {
      throw new Error("Timed out waiting for a test condition");
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

const waitingForResponse = (h, path, method) =>
  h.page.waitForResponse((response) => {
    try {
      return (
        new URL(response.url()).pathname === path &&
        response.request().method() === method
      );
    } catch {
      return false;
    }
  });

// --- AC-1 -----------------------------------------------------------------

test("AC-1: opening Narration fetches the saved revision's narration view", async (t) => {
  const narration = narrationWorker();
  const h = await openBoard(t, narration);
  assert.equal(narration.log.length, 0, "nothing loads before the panel is opened");
  await openNarration(h);
  assert.equal(narration.log.length, 1);
  assert.equal(narration.log[0].method, "GET");
  assert.equal(narration.log[0].path, P);
  assert.equal(narration.log[0].path, `/api/topics/${TOPIC.id}/outputs/Video/revisions/${REV}/narration`);
});

// --- AC-2 -----------------------------------------------------------------

test("AC-2: the preview shows the saved beat request despite dirty editor text", async (t) => {
  const narration = narrationWorker();
  const h = await openBoard(t, narration);
  // Dirty the unsaved storyboard draft: the preview must still describe the
  // saved board's line, not what the editor holds right now.
  await h.outputs().locator('[data-role="storyboard-scene-tab"][data-scene="Hook"]').click();
  await h.outputs().locator('[data-role="scene-line"]').fill("A draft line that was never saved");
  await openNarration(h);

  const shown = preview(h);
  assert.equal(await shown.getAttribute("data-beat"), "Hook");
  assert.equal(await shown.getAttribute("data-voice"), "River");
  assert.equal(await shown.locator('[data-part="preview-beat"]').textContent(), "Hook");
  assert.equal(await shown.locator('[data-part="preview-line"]').textContent(), SAVED_HOOK);
  assert.equal(await shown.locator('[data-part="preview-voice"]').textContent(), "River");
  assert.equal(await shown.locator('[data-part="preview-direction"]').textContent(), RIVER_DIRECTION);
  const seed = await previewSeed(h);
  assert.equal(await shown.getAttribute("data-seed"), String(seed));
  const notice = await shown.locator('[data-part="retention-notice"]').textContent();
  assert.match(notice ?? "", /locally/i);
  assert.match(notice ?? "", /private/i);
  assert.match(notice ?? "", /ComfyUI/i);
  assert.match(notice ?? "", /local\s+generation history/i);
  assert.match(notice ?? "", /generated output files/i);
  assert.match(notice ?? "", /does not automatically delete/i);
  // The preview never swallowed the unsaved draft text.
  assert.equal(
    await h.outputs().locator('[data-role="scene-line"]').inputValue(),
    "A draft line that was never saved",
  );

  // Each preset shows its own direction.
  await h.outputs().locator('[data-role="narration-voice"]').selectOption("Cedar");
  assert.equal(await preview(h).locator('[data-part="preview-voice"]').textContent(), "Cedar");
  assert.equal(await preview(h).locator('[data-part="preview-direction"]').textContent(), CEDAR_DIRECTION);
});

test("AC-2: the preview renders repeated spaces and line breaks in the saved line", async (t) => {
  const narration = narrationWorker();
  const savedLine = "  First   line with spaces.\nSecond    line.\n";
  const scenes = SCENES.map((scene, index) =>
    index === 0 ? { ...scene, line: savedLine } : scene,
  );
  const views = {
    [`${TOPIC.id}:Video`]: videoView(TOPIC, {
      text: boardDocument(scenes),
    }),
  };
  const h = await openBoard(t, narration, { views });
  await openNarration(h);
  const rendered = preview(h).locator('[data-part="preview-line"]');
  assert.equal(await rendered.textContent(), savedLine);
  const styles = await rendered.evaluate((element) => {
    const computed = getComputedStyle(element);
    const range = document.createRange();
    range.selectNodeContents(element);
    const node = element.firstChild;
    const text = node?.textContent ?? "";
    const widthOf = (start, end) => {
      if (node === null || start < 0) return 0;
      const measure = document.createRange();
      measure.setStart(node, start);
      measure.setEnd(node, end);
      return measure.getBoundingClientRect().width;
    };
    const tripleStart = text.indexOf("   ");
    const singleStart = text.indexOf("with") - 1;
    return {
      whiteSpace: computed.whiteSpace,
      rects: Array.from(range.getClientRects()).map((rect) => ({
        width: rect.width,
        height: rect.height,
      })),
      tripleSpaceWidth: widthOf(tripleStart, tripleStart + 3),
      singleSpaceWidth: widthOf(singleStart, singleStart + 1),
    };
  });
  assert.match(styles.whiteSpace, /^(pre-wrap|break-spaces)$/);
  assert.ok(
    styles.rects.length >= 2,
    "the saved line breaks must render as separate lines",
  );
  assert.ok(styles.singleSpaceWidth > 0);
  assert.ok(
    styles.tripleSpaceWidth > styles.singleSpaceWidth * 2,
    "repeated spaces must keep their rendered width",
  );
});

// --- AC-3 -----------------------------------------------------------------

test("AC-3: Cancel closes the draft without sending a queue request", async (t) => {
  const narration = narrationWorker();
  const h = await openBoard(t, narration);
  await openNarration(h);
  await h.outputs().locator('[data-role="narration-cancel"]').click();
  await preview(h).waitFor({ state: "detached" });
  assert.equal(narration.posts().length, 0);
  assert.equal(narration.log.length, 1, "only the opening read was sent");
  assert.equal(await h.outputs().locator('[data-role="narration-new"]').count(), 1);
});

// --- AC-4 -----------------------------------------------------------------

test("A3 uses the reference seed across beats and varies a deliberate new take", async (t) => {
  const narration = narrationWorker();
  const posted = [];
  narration.reply(({ method, raw }) => {
    if (method !== "POST") return ok(narrationView());
    const queue = JSON.parse(raw);
    posted.push(queue);
    return ok(narrationView({ takes: [take(1, {
      id: queue.id, beat: queue.beat, voice: queue.voice, seed: queue.seed, state: "queued",
    })] }));
  });
  const h = await openBoard(t, narration);
  await openNarration(h);
  await h.outputs().locator('[data-role="narration-voice"]').selectOption("A3");
  assert.equal(await previewSeed(h), 187);
  assert.match(await preview(h).textContent(), /synthetic reference/i);
  const beat = h.outputs().locator('[data-role="narration-beat"]');
  await beat.selectOption("Setup");
  assert.equal(await previewSeed(h), 187);
  await beat.selectOption("Hook");
  assert.equal(await previewSeed(h), 187);
  await beat.selectOption("Setup");
  assert.equal(await previewSeed(h), 187);
  await confirmButton(h).click();
  await h.outputs().locator('[data-role="narration-take"]').waitFor();
  assert.equal(posted[0].voice, "A3");
  assert.equal(posted[0].seed, 187);
  await h.outputs().locator('[data-role="narration-new"]').click();
  assert.notEqual(await previewSeed(h), 187);
  await beat.selectOption("Change");
  assert.equal(await previewSeed(h), 187);
});

test("AC-4: Confirm posts the exact saved queue body and New take uses a fresh ID and seed", async (t) => {
  const narration = narrationWorker();
  const posted = [];
  narration.reply(({ method, raw }) => {
    if (method !== "POST") return ok(narrationView());
    const queue = JSON.parse(raw);
    posted.push(queue);
    return ok(narrationView({ takes: [take(1, { id: queue.id, seed: queue.seed, state: "queued" })] }));
  });
  const h = await openBoard(t, narration);
  await openNarration(h);
  const firstSeed = await previewSeed(h);
  const firstAnswer = waitingForResponse(h, P, "POST");
  await confirmButton(h).click();
  await firstAnswer;
  await h.outputs().locator('[data-role="narration-take"]').waitFor();

  assert.equal(posted.length, 1);
  const first = posted[0];
  assert.deepEqual(Object.keys(first), ["id", "beat", "line", "voice", "seed"]);
  assert.match(first.id, UUID);
  assert.equal(first.beat, "Hook");
  assert.equal(first.line, SAVED_HOOK, "the saved line travels with its whitespace");
  assert.equal(first.voice, "River");
  assert.equal(first.seed, firstSeed);
  assert.equal(narration.posts()[0].body, JSON.stringify(first));

  // A deliberate new take uses another ID and another seed.
  await h.outputs().locator('[data-role="narration-new"]').click();
  await preview(h).waitFor();
  const secondSeed = await previewSeed(h);
  assert.notEqual(secondSeed, firstSeed);
  const secondAnswer = waitingForResponse(h, P, "POST");
  await confirmButton(h).click();
  await secondAnswer;
  assert.equal(posted.length, 2);
  assert.notEqual(posted[1].id, first.id);
  assert.notEqual(posted[1].seed, first.seed);
  assert.equal(posted[1].line, SAVED_HOOK);
});

test("AC-4: New take excludes the seed already issued even when randomness repeats it", async (t) => {
  const narration = narrationWorker();
  const posted = [];
  narration.reply(({ method, raw }) => {
    if (method !== "POST") return ok(narrationView());
    const queue = JSON.parse(raw);
    posted.push(queue);
    return ok(
      narrationView({
        takes: [take(1, { id: queue.id, seed: queue.seed, state: "queued" })],
      }),
    );
  });
  const h = await openBoard(t, narration);
  // The first issued seed is drawn again when New take asks, so only a seed
  // that remembers the last issued value excludes it and draws another.
  await deterministicSeeds(h, [424242, 424242, 424243]);
  await openNarration(h);
  assert.equal(await previewSeed(h), 424242);
  const firstAnswer = waitingForResponse(h, P, "POST");
  await confirmButton(h).click();
  await firstAnswer;
  await h.outputs().locator('[data-role="narration-take"]').waitFor();
  assert.equal(posted[0].seed, 424242);

  await h.outputs().locator('[data-role="narration-new"]').click();
  await preview(h).waitFor();
  const secondSeed = await previewSeed(h);
  assert.equal(secondSeed, 424243, "the previous seed is excluded");
  assert.notEqual(secondSeed, posted[0].seed);
  const secondAnswer = waitingForResponse(h, P, "POST");
  await confirmButton(h).click();
  await secondAnswer;
  assert.equal(posted[1].seed, 424243);
  assert.notEqual(posted[1].id, posted[0].id);
});

test("AC-4: a timeout with the take absent offers an explicit Retry of the identical body", async (t) => {
  const narration = narrationWorker();
  const bodies = [];
  narration.reply(({ method, raw }) => {
    if (method !== "POST") return ok(narrationView());
    bodies.push(raw);
    // The first admission is never answered: its outcome is uncertain.
    if (bodies.length === 1) return null;
    const queue = JSON.parse(raw);
    return ok(
      narrationView({
        takes: [take(1, { id: queue.id, seed: queue.seed, state: "queued" })],
      }),
    );
  });
  const h = await openBoard(t, narration);
  await h.page.evaluate(() => {
    // Long enough for the request to arrive and for a Retry to be answered.
    window.__veyraNarrationTimeoutMs = 1500;
  });
  await openNarration(h);
  await confirmButton(h).click();

  const retry = h.outputs().locator('[data-role="narration-retry"]');
  await retry.waitFor();
  assert.equal(bodies.length, 1, "the timeout never resubmits on its own");
  assert.equal(narration.gets().length, 2, "the timeout refreshes the view");
  assert.equal(narration.gets()[1].path, P);
  assert.equal(await h.outputs().locator('[data-role="narration-take"]').count(), 0);

  const retried = waitingForResponse(h, P, "POST");
  await retry.click();
  await retried;
  await h.outputs().locator('[data-role="narration-take"]').waitFor();
  assert.equal(bodies.length, 2);
  assert.equal(bodies[1], bodies[0], "Retry repeats the identical body");
  const queue = JSON.parse(bodies[1]);
  assert.equal(narration.gets().length, 2, "a confirmed queue needs no refresh");
  assert.equal(
    await h.outputs().locator('[data-role="narration-take"]').getAttribute("data-take-id"),
    queue.id,
  );
});

test("AC-4: a definitive 409 on Retry clears the waiting request and restores a fresh draft", async (t) => {
  const narration = narrationWorker();
  const bodies = [];
  narration.reply(({ method, raw }) => {
    if (method !== "POST") return ok(narrationView());
    bodies.push(raw);
    // The first admission times out, the explicit Retry is refused for good,
    // and the recovery draft's own confirmation is accepted.
    if (bodies.length === 1) return null;
    if (bodies.length === 2) return httpError(409);
    const queue = JSON.parse(raw);
    return ok(
      narrationView({
        takes: [take(1, { id: queue.id, seed: queue.seed, state: "queued" })],
      }),
    );
  });
  const h = await openBoard(t, narration);
  await h.page.evaluate(() => {
    // Long enough for the request to arrive and for a Retry to be answered.
    window.__veyraNarrationTimeoutMs = 1500;
  });
  await deterministicSeeds(h, [515151, 515151, 515152]);
  await openNarration(h);
  assert.equal(await previewSeed(h), 515151);
  await confirmButton(h).click();

  const retry = h.outputs().locator('[data-role="narration-retry"]');
  await retry.waitFor();
  assert.equal(bodies.length, 1);
  assert.equal(await h.outputs().locator('[data-role="narration-abandon"]').count(), 1);

  const refused = waitingForResponse(h, P, "POST");
  await retry.click();
  await refused;
  await h.outputs().locator('[data-role="narration-problem"]').waitFor();
  assert.equal(bodies.length, 2);
  assert.equal(bodies[1], bodies[0], "Retry repeats the identical body");
  assert.equal(await retry.count(), 0, "a refused request is not offered again");
  assert.equal(await h.outputs().locator('[data-role="narration-abandon"]').count(), 0);
  assert.match(
    (await h.outputs().locator('[data-role="narration-problem"]').textContent()) ?? "",
    /refused/i,
  );
  assert.equal(narration.gets().length, 3, "the 409 refreshes the view");

  const freshButton = h.outputs().locator('[data-role="narration-new"]');
  await freshButton.waitFor();
  await freshButton.click();
  await preview(h).waitFor();
  const freshSeed = await previewSeed(h);
  assert.equal(freshSeed, 515152, "the fresh draft excludes the previous seed");
  assert.notEqual(freshSeed, JSON.parse(bodies[0]).seed);
  const recovered = waitingForResponse(h, P, "POST");
  await confirmButton(h).click();
  await recovered;
  assert.equal(bodies.length, 3);
  const fresh = JSON.parse(bodies[2]);
  assert.notEqual(fresh.id, JSON.parse(bodies[0]).id);
  assert.equal(fresh.seed, freshSeed);
  assert.equal(fresh.line, SAVED_HOOK);
});

test("AC-4: an absent uncertain request can be abandoned without leaving the panel", async (t) => {
  const narration = narrationWorker();
  const bodies = [];
  narration.reply(({ method, raw }) => {
    if (method !== "POST") return ok(narrationView());
    bodies.push(raw);
    if (bodies.length === 1) return null;
    const queue = JSON.parse(raw);
    return ok(
      narrationView({
        takes: [take(1, { id: queue.id, seed: queue.seed, state: "queued" })],
      }),
    );
  });
  const h = await openBoard(t, narration);
  await h.page.evaluate(() => {
    // Long enough for the request to arrive and for a Retry to be answered.
    window.__veyraNarrationTimeoutMs = 1500;
  });
  await deterministicSeeds(h, [616161, 616161, 616162]);
  await openNarration(h);
  assert.equal(await previewSeed(h), 616161);
  await confirmButton(h).click();

  const retry = h.outputs().locator('[data-role="narration-retry"]');
  await retry.waitFor();
  const abandon = h.outputs().locator('[data-role="narration-abandon"]');
  await abandon.waitFor();
  assert.equal(bodies.length, 1);

  await abandon.click();
  await preview(h).waitFor();
  assert.equal(await retry.count(), 0);
  assert.equal(await abandon.count(), 0);
  assert.equal(await previewSeed(h), 616162);
  assert.equal(bodies.length, 1, "abandoning sends nothing");

  const first = JSON.parse(bodies[0]);
  const recovered = waitingForResponse(h, P, "POST");
  await confirmButton(h).click();
  await recovered;
  assert.equal(bodies.length, 2);
  const fresh = JSON.parse(bodies[1]);
  assert.notEqual(fresh.id, first.id);
  assert.equal(fresh.seed, 616162);
});

// --- AC-5 -----------------------------------------------------------------

test("AC-5: repeat submission is suppressed while a queue request is pending", async (t) => {
  const narration = narrationWorker();
  narration.reply(({ method }) => (method === "POST" ? null : ok(narrationView())));
  const h = await openBoard(t, narration);
  await h.page.evaluate(() => {
    window.__veyraNarrationTimeoutMs = 60000;
  });
  await openNarration(h);
  await confirmButton(h).click();
  await h.outputs().locator('[data-role="narration-pending"]').waitFor();
  assert.equal(await confirmButton(h).isDisabled(), true);
  // A second activation before React commits, then a forced click.
  await h.page.evaluate(() => {
    const button = document.querySelector('[data-role="narration-confirm"]');
    button?.click();
    button?.click();
  });
  await confirmButton(h).click({ force: true, timeout: 500 }).catch(() => {});
  // A click resolves before its request reaches the stub, so wait for it.
  await waitUntil(() => narration.posts().length > 0);
  await h.page.waitForTimeout(200);
  assert.equal(narration.posts().length, 1);
  assert.equal(await h.outputs().locator('[data-role="narration-retry"]').count(), 0);
});

test("AC-5: a timeout refresh that already includes the take offers no Retry", async (t) => {
  const narration = narrationWorker();
  let queued = null;
  narration.reply(({ method, raw }) => {
    if (method === "POST") {
      queued = JSON.parse(raw);
      return null;
    }
    return ok(
      narrationView({
        takes:
          queued === null
            ? []
            : [take(1, { id: queued.id, seed: queued.seed, state: "queued" })],
      }),
    );
  });
  const h = await openBoard(t, narration);
  await h.page.evaluate(() => {
    // Long enough for the request to arrive and for a Retry to be answered.
    window.__veyraNarrationTimeoutMs = 1500;
  });
  await openNarration(h);
  await confirmButton(h).click();

  const shown = h.outputs().locator('[data-role="narration-take"]');
  await shown.waitFor();
  assert.equal(await shown.getAttribute("data-take-id"), queued.id);
  assert.equal(await shown.getAttribute("data-state"), "queued");
  assert.equal(narration.posts().length, 1, "the take is shown without resubmitting");
  assert.equal(narration.gets().length, 2);
  assert.equal(await h.outputs().locator('[data-role="narration-retry"]').count(), 0);
});

// --- AC-6 -----------------------------------------------------------------

test("AC-6: manual Refresh shows each of the five take states from the view", async (t) => {
  const narration = narrationWorker();
  const h = await openBoard(t, narration);
  await openNarration(h);
  const states = [
    ["queued", 1, "Queued"],
    ["running", 2, "Running"],
    ["interrupted", 3, "Interrupted"],
    ["failed", 4, "Failed"],
    ["ready", 5, "Ready"],
  ];
  narration.reply(() =>
    ok(
      narrationView({
        takes: states.map(([state], index) =>
          take(index + 1, { state, beat: BEATS[index], seed: 50 + index }),
        ),
      }),
    ),
  );
  const answered = waitingForResponse(h, P, "GET");
  await refreshButton(h).click();
  await answered;
  await h.page.waitForFunction(
    () => document.querySelectorAll('[data-role="narration-take"]').length === 5,
  );
  for (const [state, n, label] of states) {
    const row = takeRow(h, n);
    assert.equal(await row.getAttribute("data-state"), state);
    assert.equal(await row.getAttribute("data-beat"), BEATS[n - 1]);
    assert.equal(await row.locator('[data-part="take-state"]').textContent(), label);
  }
  assert.equal(narration.gets().length, 2);
  // Only a ready take offers playback and a choice.
  assert.equal(await takeRow(h, 5).locator('[data-role="narration-play"]').count(), 1);
  assert.equal(await takeRow(h, 5).locator('[data-role="narration-choose"]').count(), 1);
  assert.equal(await takeRow(h, 4).locator('[data-role="narration-play"]').count(), 0);
  assert.equal(await takeRow(h, 1).locator('[data-role="narration-choose"]').count(), 0);
});

// --- AC-7 -----------------------------------------------------------------

test("AC-7: starting another ready take stops the player already running", async (t) => {
  const narration = narrationWorker();
  narration.reply(({ path }) =>
    path.endsWith("/audio")
      ? { status: 200, contentType: "audio/flac", body: TINY_RECORDING }
      : ok(narrationView({ takes: [take(1, { seed: 11 }), take(2, { seed: 12 })] })),
  );
  const h = await openBoard(t, narration);
  await openNarration(h);
  await takeRow(h, 1).waitFor();
  await takeRow(h, 1).locator('[data-role="narration-play"]').click();
  await playingIs(h, 1);

  await takeRow(h, 2).locator('[data-role="narration-play"]').click();
  await playingIs(h, 2);
  assert.equal(await takeRow(h, 1).getAttribute("data-playing"), "false");
  assert.equal(await takeRow(h, 2).getAttribute("data-playing"), "true");

  const playback = await h.page.evaluate(() => window.__veyraPlayback);
  assert.deepEqual(
    playback.map((entry) => entry.action),
    ["play", "pause", "play"],
  );
  assert.equal(playback[1].src, playback[0].src, "the first player was paused");
  assert.notEqual(playback[2].src, playback[0].src);
  const urls = await h.page.evaluate(() => window.__veyraUrls);
  assert.ok(
    urls.revoked.includes(playback[0].src),
    "the stopped take's temporary URL is revoked",
  );

  // Leaving the panel releases the recording that is still loaded.
  await h.outputs().getByRole("button", { name: "Back to topic", exact: true }).click();
  await h.page.waitForFunction(
    () => document.querySelector('[data-role="narration"]') === null,
  );
  const released = await h.page.evaluate(() => window.__veyraUrls);
  assert.ok(
    released.revoked.includes(playback[2].src),
    "teardown revokes the live recording's temporary URL",
  );
});

// --- AC-8 -----------------------------------------------------------------

test("AC-8: playing a take requests its audio for the saved revision", async (t) => {
  const narration = narrationWorker();
  narration.reply(({ path }) =>
    path.endsWith("/audio")
      ? { status: 200, contentType: "audio/flac", body: TINY_RECORDING }
      : ok(narrationView({ takes: [take(7, { seed: 71 })] })),
  );
  const h = await openBoard(t, narration);
  await openNarration(h);
  await takeRow(h, 7).waitFor();
  await takeRow(h, 7).locator('[data-role="narration-play"]').click();
  await playingIs(h, 7);

  const audioRequests = h.requests.filter((entry) =>
    entry.path.includes("/narration/takes/"),
  );
  assert.equal(audioRequests.length, 1);
  assert.equal(audioRequests[0].method, "GET");
  assert.equal(audioRequests[0].path, audioPath(7));
  assert.equal(
    audioRequests[0].path,
    `/api/topics/${TOPIC.id}/outputs/Video/revisions/${REV}/narration/takes/${TAKE(7)}/audio`,
  );
  const playback = await h.page.evaluate(() => window.__veyraPlayback);
  assert.equal(playback.length, 1);
  assert.equal(playback[0].action, "play");
  assert.match(playback[0].src, /^blob:/);
  const urls = await h.page.evaluate(() => window.__veyraUrls);
  assert.deepEqual(urls.created, [playback[0].src]);
});

// --- AC-9 -----------------------------------------------------------------

test("AC-9: a playback failure keeps the alternative takes playable", async (t) => {
  const narration = narrationWorker();
  narration.reply(({ path }) =>
    path.endsWith("/audio")
      ? { status: 200, contentType: "audio/flac", body: TINY_RECORDING }
      : ok(narrationView({ takes: [take(1, { seed: 81 }), take(2, { seed: 82 })] })),
  );
  const h = await openBoard(t, narration);
  await openNarration(h);
  await takeRow(h, 1).waitFor();
  await h.page.evaluate(() => {
    window.__veyraPlaybackFailures = 1;
  });
  await takeRow(h, 1).locator('[data-role="narration-play"]').click();

  const error = h.outputs().locator('[data-role="narration-playback-error"]');
  await error.waitFor();
  assert.match((await error.textContent()) ?? "", /could not be played/i);
  assert.equal(await takeRow(h, 1).getAttribute("data-playing"), "false");

  // The alternative take is still offered and plays.
  const alternative = takeRow(h, 2).locator('[data-role="narration-play"]');
  assert.equal(await alternative.isEnabled(), true);
  await alternative.click();
  await playingIs(h, 2);
  assert.equal(await takeRow(h, 1).getAttribute("data-playing"), "false");

  // The failed take stays available for another attempt.
  assert.equal(await takeRow(h, 1).locator('[data-role="narration-play"]').isEnabled(), true);
  await takeRow(h, 1).locator('[data-role="narration-play"]').click();
  await playingIs(h, 1);
});

// --- AC-10 ----------------------------------------------------------------

test("AC-10: choosing a reused take posts the selection for its beat", async (t) => {
  const narration = narrationWorker();
  const reused = take(2, { revisionId: OTHER_REV, seed: 21 });
  const own = take(1, { seed: 22 });
  narration.reply(({ method, raw }) => {
    if (method !== "POST") return ok(narrationView({ takes: [own, reused] }));
    const body = JSON.parse(raw);
    return ok(
      narrationView({ takes: [own, reused], selected: { [body.beat]: body.takeId } }),
    );
  });
  const h = await openBoard(t, narration);
  await openNarration(h);
  await takeRow(h, 2).waitFor();
  assert.equal(
    await takeRow(h, 2).locator('[data-part="take-source"]').textContent(),
    `Reused from revision ${OTHER_REV}`,
  );
  assert.equal(await takeRow(h, 1).locator('[data-part="take-source"]').count(), 0);
  assert.deepEqual(await selections(h), {
    Hook: "",
    Setup: "",
    Change: "",
    Result: "",
    Takeaway: "",
  });

  const answered = waitingForResponse(h, selectionPath, "POST");
  await takeRow(h, 2).locator('[data-role="narration-choose"]').click();
  await answered;
  await h.page.waitForFunction(
    (id) =>
      document.querySelector('[data-role="narration-selection"][data-beat="Hook"]')
        ?.dataset.selected === id,
    reused.id,
  );
  assert.equal(narration.posts().length, 1);
  assert.equal(narration.posts()[0].path, selectionPath);
  const body = JSON.parse(narration.posts()[0].body);
  assert.deepEqual(Object.keys(body), ["beat", "takeId", "expected"]);
  assert.deepEqual(body, { beat: "Hook", takeId: reused.id, expected: null });
  assert.deepEqual(await selections(h), {
    Hook: reused.id,
    Setup: "",
    Change: "",
    Result: "",
    Takeaway: "",
  });
});

// --- AC-11 ----------------------------------------------------------------

test("AC-11: a confirmed switch shows only the changed beat after a reload", async (t) => {
  const narration = narrationWorker();
  const hookOne = take(1, { beat: "Hook", seed: 31 });
  const setup = take(2, { beat: "Setup", seed: 32 });
  const hookTwo = take(3, { beat: "Hook", seed: 33 });
  const takes = [hookOne, setup, hookTwo];
  const initial = narrationView({
    takes,
    selected: { Hook: hookOne.id, Setup: setup.id },
  });
  const switched = narrationView({
    takes,
    selected: { Hook: hookTwo.id, Setup: setup.id },
  });
  let gets = 0;
  narration.reply(({ method }) => {
    if (method === "POST") return ok(switched);
    gets += 1;
    return ok(gets === 1 ? initial : switched);
  });
  const h = await openBoard(t, narration);
  await openNarration(h);
  await takeRow(h, 3).waitFor();
  assert.deepEqual(await selections(h), {
    Hook: hookOne.id,
    Setup: setup.id,
    Change: "",
    Result: "",
    Takeaway: "",
  });

  const answered = waitingForResponse(h, selectionPath, "POST");
  await takeRow(h, 3).locator('[data-role="narration-choose"]').click();
  await answered;
  await h.page.waitForFunction(
    (id) =>
      document.querySelector('[data-role="narration-selection"][data-beat="Hook"]')
        ?.dataset.selected === id,
    hookTwo.id,
  );
  const expected = {
    Hook: hookTwo.id,
    Setup: setup.id,
    Change: "",
    Result: "",
    Takeaway: "",
  };
  assert.deepEqual(await selections(h), expected);
  assert.equal(JSON.parse(narration.posts()[0].body).expected, hookOne.id);
  assert.equal(await takeRow(h, 3).locator('[data-role="narration-choose"]').isDisabled(), true);
  assert.equal(await takeRow(h, 1).locator('[data-role="narration-choose"]').isEnabled(), true);

  // After a manual reload the same confirmed choice is still what is shown.
  const reloaded = waitingForResponse(h, P, "GET");
  await refreshButton(h).click();
  await reloaded;
  await h.page.waitForFunction(
    (id) =>
      document.querySelector('[data-role="narration-selection"][data-beat="Hook"]')
        ?.dataset.selected === id,
    hookTwo.id,
  );
  assert.deepEqual(await selections(h), expected);
  assert.equal(narration.posts().length, 1, "reloading never switches a take");
});

// --- AC-12 ----------------------------------------------------------------

test("AC-12: a refused selection refreshes the view before any choice is marked", async (t) => {
  const narration = narrationWorker();
  const hookOne = take(1, { seed: 41 });
  const hookTwo = take(2, { seed: 42 });
  const truth = narrationView({ takes: [hookOne, hookTwo], selected: { Hook: hookTwo.id } });
  let gets = 0;
  narration.reply(({ method }) => {
    if (method === "POST") return httpError(409);
    gets += 1;
    return ok(gets === 1 ? narrationView({ takes: [hookOne, hookTwo] }) : truth);
  });
  const h = await openBoard(t, narration);
  await openNarration(h);
  await takeRow(h, 1).waitFor();
  const answered = waitingForResponse(h, selectionPath, "POST");
  await takeRow(h, 1).locator('[data-role="narration-choose"]').click();
  await answered;
  await h.outputs().locator('[data-role="narration-problem"]').waitFor();
  await h.page.waitForFunction(
    (id) =>
      document.querySelector('[data-role="narration-selection"][data-beat="Hook"]')
        ?.dataset.selected === id,
    hookTwo.id,
  );
  assert.equal(narration.gets().length, 2, "a conflict refreshes before presenting a choice");
  assert.equal(narration.gets()[1].path, P);
  assert.deepEqual(await selections(h), {
    Hook: hookTwo.id,
    Setup: "",
    Change: "",
    Result: "",
    Takeaway: "",
  });
  assert.deepEqual(JSON.parse(narration.posts()[0].body), {
    beat: "Hook",
    takeId: hookOne.id,
    expected: null,
  });
});

test("AC-12: an ambiguous selection refreshes the view before any choice is marked", async (t) => {
  const narration = narrationWorker();
  const hookOne = take(1, { seed: 51 });
  const hookTwo = take(2, { seed: 52 });
  const truth = narrationView({ takes: [hookOne, hookTwo], selected: { Hook: hookTwo.id } });
  let gets = 0;
  narration.reply(({ method }) => {
    if (method === "POST") return { abort: true };
    gets += 1;
    return ok(gets === 1 ? narrationView({ takes: [hookOne, hookTwo] }) : truth);
  });
  const h = await openBoard(t, narration);
  await openNarration(h);
  await takeRow(h, 1).waitFor();
  const answered = h.page.waitForEvent("requestfailed", (request) => {
    try {
      return new URL(request.url()).pathname === selectionPath;
    } catch {
      return false;
    }
  });
  await takeRow(h, 1).locator('[data-role="narration-choose"]').click();
  await answered;
  await h.outputs().locator('[data-role="narration-problem"]').waitFor();
  await h.page.waitForFunction(
    (id) =>
      document.querySelector('[data-role="narration-selection"][data-beat="Hook"]')
        ?.dataset.selected === id,
    hookTwo.id,
  );
  assert.equal(narration.gets().length, 2, "an ambiguous write refreshes before presenting a choice");
  assert.deepEqual(await selections(h), {
    Hook: hookTwo.id,
    Setup: "",
    Change: "",
    Result: "",
    Takeaway: "",
  });
  assert.equal(narration.posts().length, 1, "an ambiguous choice is never resent automatically");
});

// --- AC-13 ----------------------------------------------------------------

test("AC-13: a delayed response for the previous revision never alters the active panel", async (t) => {
  const narration = narrationWorker();
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const stale = narrationView({
    takes: [take(9, { seed: 91 })],
    selected: { Hook: TAKE(9) },
  });
  let gets = 0;
  narration.reply(async () => {
    gets += 1;
    if (gets === 1) return ok(narrationView());
    await gate;
    return ok(stale);
  });
  const h = await openBoard(t, narration);
  await openNarration(h);
  // A refresh whose answer is held back while the saved head moves on.
  await refreshButton(h).click();
  await h.outputs().locator('[data-role="narration-pending"]').waitFor();
  // The pending notice can show before the refresh reaches the stub.
  await waitUntil(() => narration.gets().length === 2);

  await h.outputs().locator('[data-role="storyboard-scene-tab"][data-scene="Hook"]').click();
  await h.outputs().locator('[data-role="scene-line"]').fill("A newly saved hook");
  const saved = waitingForResponse(
    h,
    `/api/topics/${TOPIC.id}/outputs/Video/revisions`,
    "POST",
  );
  await h.outputs().locator('[data-role="outputs-save"]').click();
  await saved;
  const nextRevision = h.fixture.view(TOPIC.id, "Video").history[0].revision.id;
  await h.page.waitForFunction(
    (rev) =>
      document.querySelector('[data-role="narration"]')?.dataset.revisionId === rev,
    nextRevision,
  );

  release();
  await h.page.waitForTimeout(400);
  const active = panel(h);
  assert.equal(await active.getAttribute("data-revision-id"), nextRevision);
  assert.equal(await active.locator('[data-role="narration-take"]').count(), 0);
  assert.equal(await active.locator('[data-role="narration-preview"]').count(), 0);
  assert.equal(await active.locator('[data-role="narration-selection"]').count(), 0);
  assert.equal(await active.locator('[data-role="narration-unknown"]').count(), 0);
  assert.equal(await active.locator('[data-role="narration-open"]').count(), 1);
});

// --- AC-14 ----------------------------------------------------------------

test("AC-14: Post editing stays usable while narration is unavailable", async (t) => {
  const narration = narrationWorker();
  narration.reply(() => httpError(503));
  const topic = both(21, "Both studio");
  const views = {
    [`${topic.id}:Post`]: revisionView(topic.id, "Post", {
      history: [
        revisionEntry({
          topicId: topic.id,
          kind: "Post",
          version: 1,
          briefVersion: 1,
          text: "First saved post",
          revision: 501,
          snapshot: 1,
        }),
      ],
      choices: [choice(1)],
    }),
    [`${topic.id}:Video`]: videoView(topic),
  };
  const h = await studio(t, {
    active: [topic],
    views,
    intercept: narration.intercept,
  });
  h.page.setDefaultTimeout(15000);
  await instrument(h);
  await h.openOutputs(topic.id);

  // The Video board offers narration; its service is down.
  await h.outputs()
    .locator('[data-role="outputs-kinds"]')
    .getByRole("button", { name: "Video", exact: true })
    .click();
  await h.outputs().locator('[data-role="narration-open"]').click();
  await h.outputs().locator('[data-role="narration-unknown"]').waitFor();
  assert.equal(await h.outputs().locator('[data-role="narration-take"]').count(), 0);
  assert.equal(narration.log.length, 1);

  // The Post editor is untouched by the narration failure and still saves.
  await h.outputs()
    .locator('[data-role="outputs-kinds"]')
    .getByRole("button", { name: "Post", exact: true })
    .click();
  const draft = h.outputs().locator('[data-role="outputs-draft"]');
  await draft.waitFor();
  await draft.fill("A revised companion post");
  const saved = waitingForResponse(
    h,
    `/api/topics/${topic.id}/outputs/Post/revisions`,
    "POST",
  );
  await h.outputs().locator('[data-role="outputs-save"]').click();
  await saved;
  await h.page.waitForFunction(
    () =>
      document.querySelector('[data-role="saved-review"] [data-part="revision-text"]')
        ?.textContent === "A revised companion post",
  );
  assert.equal(await draft.inputValue(), "A revised companion post");
});

// --- AC-15 ----------------------------------------------------------------

const webRoot = fileURLToPath(new URL("../", import.meta.url));
const nextBin = fileURLToPath(
  new URL("../../../node_modules/next/dist/bin/next", import.meta.url),
);

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = createNetServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

test("AC-15: the proxy forwards narration creator routes and never worker routes", async () => {
  const rules = await nextConfig.rewrites();
  const narrationRules = rules.filter((rule) => rule.source.includes("/narration"));
  assert.deepEqual(
    narrationRules.map((rule) => rule.source).sort(),
    [
      "/api/topics/:id/outputs/Video/revisions/:revisionId/narration",
      "/api/topics/:id/outputs/Video/revisions/:revisionId/narration/selection",
      "/api/topics/:id/outputs/Video/revisions/:revisionId/narration/takes/:takeId/audio",
    ],
  );
  for (const rule of narrationRules) {
    assert.equal(
      rule.destination,
      rule.source.replace("/api", "http://127.0.0.1:8080"),
    );
  }
  assert.equal(rules.some((rule) => rule.source.includes("narration-jobs")), false);

  // A private build on isolated ports, so the rewrite destination is the
  // loopback API this scenario starts and nothing else answers.
  const apiPort = await freePort();
  const webPort = await freePort();
  const apiLog = [];
  const api = createHttpServer((request, response) => {
    const chunks = [];
    request.on("data", (chunk) => chunks.push(chunk));
    request.on("end", () => {
      const body = Buffer.concat(chunks).toString("utf8");
      apiLog.push({ method: request.method, path: request.url, body });
      if (request.method === "GET" && request.url.endsWith("/audio")) {
        response.writeHead(200, { "content-type": "audio/flac", "cache-control": "no-store" });
        response.end(TINY_RECORDING);
        return;
      }
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ ret: 0, data: narrationView() }));
    });
  });
  await new Promise((resolve) => api.listen(apiPort, "127.0.0.1", resolve));
  const project = mkdtempSync(join(webRoot, ".next-narration-"));
  const studioProcess = { current: null };
  try {
    for (const entry of ["app", "proxy.ts", "next.config.mjs", "package.json", "tsconfig.json"]) {
      cpSync(join(webRoot, entry), join(project, entry), { recursive: true });
    }
    const env = { ...process.env, VEYRA_TEST_API_PORT: String(apiPort) };
    delete env.VEYRA_TEST_DIST_DIR;
    delete env.VEYRA_DATABASE_URL;
    const build = spawnSync(process.execPath, [nextBin, "build", "--webpack"], {
      cwd: project,
      env,
      encoding: "utf8",
    });
    assert.equal(build.status, 0, build.stdout + build.stderr);
    studioProcess.current = spawn(
      process.execPath,
      [nextBin, "start", "--hostname", "127.0.0.1", "--port", String(webPort)],
      { cwd: project, env, stdio: ["ignore", "pipe", "pipe"] },
    );
    let output = "";
    studioProcess.current.stdout.setEncoding("utf8").on("data", (chunk) => (output += chunk));
    studioProcess.current.stderr.setEncoding("utf8").on("data", (chunk) => (output += chunk));
    const base = `http://127.0.0.1:${webPort}`;
    const deadline = Date.now() + 60000;
    for (;;) {
      if (studioProcess.current.exitCode !== null) {
        throw new Error(`The isolated studio failed to start.\n${output}`);
      }
      try {
        const response = await fetch(base);
        if (response.ok) break;
      } catch {
        // Not listening yet.
      }
      if (Date.now() > deadline) {
        throw new Error(`The isolated studio did not answer in time.\n${output}`);
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }

    const prefix = `/topics/${TOPIC.id}/outputs/Video/revisions/${REV}/narration`;
    const queue = { id: TAKE(1), beat: "Hook", line: SAVED_HOOK, voice: "River", seed: 42 };
    const selection = { beat: "Hook", takeId: TAKE(2), expected: null };

    const read = await fetch(`${base}/api${prefix}`);
    assert.equal(read.status, 200);
    assert.deepEqual(await read.json(), { ret: 0, data: narrationView() });

    const queued = await fetch(`${base}/api${prefix}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(queue),
    });
    assert.equal(queued.status, 200);
    const chosen = await fetch(`${base}/api${prefix}/selection`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(selection),
    });
    assert.equal(chosen.status, 200);
    const audio = await fetch(`${base}/api${prefix}/takes/${TAKE(2)}/audio`);
    assert.equal(audio.status, 200);
    assert.equal(audio.headers.get("content-type"), "audio/flac");
    assert.equal(audio.headers.get("cache-control"), "no-store");
    assert.equal(
      Buffer.from(await audio.arrayBuffer()).toString("base64"),
      TINY_RECORDING.toString("base64"),
    );

    // The worker routes are not proxied: the API never sees them.
    for (const workerPath of [
      "/api/narration-jobs/claim",
      `/api/narration-jobs/${TAKE(1)}/finish`,
    ]) {
      const response = await fetch(`${base}${workerPath}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      });
      assert.equal(response.status, 404, workerPath);
    }

    assert.deepEqual(
      apiLog.map((entry) => `${entry.method} ${entry.path}`),
      [
        `GET ${prefix}`,
        `POST ${prefix}`,
        `POST ${prefix}/selection`,
        `GET ${prefix}/takes/${TAKE(2)}/audio`,
      ],
    );
    assert.equal(apiLog[1].body, JSON.stringify(queue));
    assert.equal(apiLog[2].body, JSON.stringify(selection));
  } finally {
    studioProcess.current?.kill();
    await new Promise((resolve) => api.close(resolve));
    rmSync(project, { recursive: true, force: true });
  }
});

test("Continuous uses all saved lines, freezes speed, and prepares a private WAV without assigning it", async (t) => {
  const narration = narrationWorker();
  const saved = SCENES.map((scene) => scene.line).join(" ");
  const ready = take(7, { beat: "Continuous", voice: "C3", speed: 80 });
  narration.reply(({ path }) => path === audioPath(7)
    ? { status: 200, contentType: "audio/flac", body: TINY_RECORDING }
    : ok(narrationView({ takes: [ready] })));
  const media = [];
  const h = await openBoard(t, narration, {
    intercept: async (args) => {
      if (!args.url.pathname.endsWith("/media")) return narration.intercept(args);
      media.push(args.request.method());
      await args.route.fulfill(ok({
        revisionId: REV, assets: [],
        slots: Object.fromEntries([...BEATS, "Audio"].map((slot) => [slot, null])),
      }));
      return true;
    },
  });
  await openNarration(h);
  const voices = panel(h).locator("#narration-voice");
  assert.deepEqual(await voices.locator("option").allTextContents(),
    ["Puck", "Heart", "River", "Cedar", "A3", "C3", "D"]);
  await panel(h).locator("#narration-beat").selectOption("Continuous");
  await voices.selectOption("C3");
  const speed = panel(h).locator("#narration-speed");
  assert.equal(await speed.inputValue(), "80");
  assert.equal(await preview(h).locator('[data-part="preview-line"]').textContent(), saved);
  await speed.press("ArrowRight");
  await confirmButton(h).click();
  await panel(h).locator('[data-role="narration-new"]').waitFor();
  const queued = JSON.parse(narration.posts()[0].body);
  assert.equal(queued.speed, 85);
  assert.equal(queued.line, saved);
  assert.equal(queued.beat, "Continuous");
  assert.equal(queued.voice, "C3");
  assert.equal(await takeRow(h, 7).locator('[data-role="narration-choose"]').count(), 0);
  const prepare = takeRow(h, 7).locator('[data-role="narration-wav"]');
  await prepare.click();
  const name = h.outputs().locator('[data-role="media-audio-name"]');
  await name.waitFor();
  assert.ok((await name.textContent()).includes("C3-" + TAKE(7) + ".wav"));
  const rights = h.outputs().locator('[data-role="media-rights"]');
  await rights.fill("Keep my draft");
  await prepare.click();
  await panel(h).locator('[data-role="narration-problem"]').waitFor();
  assert.equal(await rights.inputValue(), "Keep my draft");
  assert.deepEqual(media, ["GET"]);
});
