// Browser scenarios for US-006: offer launch controls in the studio. The
// Outputs panel shows one copyable launcher command beside an eligible saved
// Post head and beside the displayed actionable ready cut in VideoPreview.
// Copying never launches a listener or sends data; malformed IDs and stale
// targets never produce a command. The built studio is driven on a free
// loopback port with every /api/topics response answered by fixtures.
import test from "node:test";
import assert from "node:assert/strict";
import {
  studio,
  post,
  both,
  ok,
  httpError,
  choice,
  revisionId,
  snapshotId,
  revisionEntry,
  revisionView,
  inReview,
  approved,
  changesRequested,
} from "./outputs-browser.mjs";
import { STORYBOARD_PREFIX } from "../app/storyboard.ts";
import { parseArguments } from "../review/cli.mjs";

// --- synthetic fixtures ----------------------------------------------------

const jobId = (n) =>
  `44444444-4444-4444-8444-${String(n).padStart(12, "0")}`;
const assetId = (n) =>
  `55555555-5555-4555-8555-${String(n).padStart(12, "0")}`;
const takeId = (n) =>
  `33333333-3333-4333-8333-${String(n).padStart(12, "0")}`;

const A = assetId(1);
const W = assetId(9);
const VISUALS = [A, A, A, A, A];
const VISUAL_MIMES = ["image/png", "image/png", "image/png", "image/png", "image/png"];
const SELECTED = [1, 2, 3, 4, 5].map(takeId);

const SCENES = [
  { seconds: 4, line: "Why?", caption: "Why", note: "" },
  { seconds: 6, line: "Start.", caption: "Start", note: "" },
  { seconds: 6, line: "Change.", caption: "Change", note: "" },
  { seconds: 7, line: "Result.", caption: "Result", note: "" },
  { seconds: 7, line: "Takeaway.", caption: "Take", note: "" },
];
const boardText = (style = "Color") =>
  `${STORYBOARD_PREFIX}${JSON.stringify({ style, scenes: SCENES })}`;

const VIDEO_REVISION = revisionId(401);
const VIDEO_VERSION = 2;

const makeJob = (job, topicId, rev, state = "ready") => ({
  id: job,
  topicId,
  revisionId: rev,
  visuals: [...VISUALS],
  soundtrack: { kind: "silent" },
  state,
  error: null,
});

const makePreviewView = ({ latest, lastReady = null } = {}) => ({
  visuals: [...VISUALS],
  visualMimes: [...VISUAL_MIMES],
  audioId: W,
  selected: [...SELECTED],
  // The studio refuses a lastReady cut without a confirmed latest job.
  latest: latest === undefined ? lastReady : latest,
  lastReady,
});

const makeReview = (topicId, rev, job, over = {}) => ({
  topicId,
  revisionId: rev,
  jobId: job,
  decision: null,
  canDecide: true,
  canExport: false,
  blockedBy: null,
  ...over,
});

function videoView(topic, { revision = 401, version = VIDEO_VERSION } = {}) {
  return revisionView(topic.id, "Video", {
    history: [
      revisionEntry({
        topicId: topic.id,
        kind: "Video",
        version,
        briefVersion: 1,
        text: boardText(),
        revision,
      }),
    ],
    choices: [choice(1)],
  });
}

function postView(
  topic,
  {
    version = 2,
    revision = version,
    editorial = inReview(),
    needsReview = false,
    text = "Saved Post body",
    older = [],
  } = {},
) {
  return revisionView(topic.id, "Post", {
    history: [
      revisionEntry({
        topicId: topic.id,
        kind: "Post",
        version,
        briefVersion: 1,
        text,
        revision,
        needsReview,
        editorial: editorial === null ? undefined : editorial,
      }),
      ...older,
    ],
    choices: [choice(1)],
  });
}

// --- harness --------------------------------------------------------------

async function fulfill(route, reply) {
  await route.fulfill({
    status: reply?.status ?? 200,
    contentType: reply?.contentType ?? "application/json",
    headers: reply?.headers,
    body: reply?.body ?? "",
  });
}

/**
 * Open the built studio with the shared fixture plus Video preview/review,
 * artifacts and media routes. Tests may mutate `previewsMap` and `reviewsMap`
 * to model a changed cut, a newer render or a delayed answer.
 */
async function launchStudio(t, options = {}) {
  const {
    previews = {},
    reviews = {},
    mediaStub = false,
    intercept: customIntercept,
    ...studioOptions
  } = options;
  const previewLog = [];
  const reviewLog = [];
  const exportLog = [];
  const previewsMap = new Map(Object.entries(previews));
  const reviewsMap = new Map(Object.entries(reviews));

  const resolveReply = async (entry, context) => {
    if (entry === undefined) return httpError(404);
    const value =
      typeof entry === "function" ? await entry(context) : entry;
    if (value === null || value === undefined) return httpError(404);
    if (
      typeof value === "object" &&
      (Object.hasOwn(value, "body") || typeof value.status === "number")
    ) {
      return value;
    }
    return ok(value);
  };

  const h = await studio(t, {
    ...studioOptions,
    intercept: async (context) => {
      const { route, request, url } = context;
      if (customIntercept) {
        const handled = await customIntercept({
          ...context,
          fulfill: (reply) => fulfill(route, reply),
          previewsMap,
          reviewsMap,
        });
        if (handled === true) return true;
      }
      const pathname = url.pathname;
      const method = request.method();

      const reviewMatch =
        /^\/api\/topics\/([^/]+)\/outputs\/Video\/revisions\/([^/]+)\/previews\/([^/]+)\/review$/.exec(
          pathname,
        );
      if (reviewMatch) {
        const [, topicId, rev, job] = reviewMatch;
        reviewLog.push({ method, path: pathname, topicId, rev, job });
        if (method !== "GET") {
          await fulfill(route, httpError(404));
          return true;
        }
        const reply = await resolveReply(
          reviewsMap.get(`${topicId}:${rev}:${job}`),
          { topicId, rev, job },
        );
        await fulfill(route, reply);
        return true;
      }

      const mediaMatch =
        /^\/api\/topics\/([^/]+)\/outputs\/Video\/revisions\/([^/]+)\/previews\/([^/]+)\/(video|captions)$/.exec(
          pathname,
        );
      if (mediaMatch) {
        const kind = mediaMatch[4];
        if (method !== "GET") {
          await fulfill(route, httpError(404));
          return true;
        }
        if (kind === "video") {
          await route.fulfill({
            status: 206,
            headers: {
              "Content-Type": "video/mp4",
              "Content-Range": "bytes 0-7/999",
              "Accept-Ranges": "bytes",
              "Cache-Control": "no-store",
            },
            body: Buffer.from("synthetic"),
          });
        } else {
          await route.fulfill({
            status: 200,
            headers: {
              "Content-Type": "text/vtt; charset=utf-8",
              "Cache-Control": "no-store",
            },
            body: "WEBVTT\n\n00:00:00.000 --> 00:00:15.267\nCut\n",
          });
        }
        return true;
      }

      const exportMatch =
        /^\/api\/topics\/([^/]+)\/outputs\/Video\/revisions\/([^/]+)\/previews\/([^/]+)\/export\/(video|captions)$/.exec(
          pathname,
        );
      if (exportMatch) {
        const [, , , job, kind] = exportMatch;
        exportLog.push({ method, path: pathname, job, kind });
        if (method !== "GET") {
          await fulfill(route, httpError(404));
          return true;
        }
        const bytes = Buffer.from(
          kind === "video" ? `synthetic-mp4-${job}` : "WEBVTT\n",
          "utf8",
        );
        const extension = kind === "video" ? "mp4" : "vtt";
        await route.fulfill({
          status: 200,
          headers: {
            "Content-Type":
              kind === "video" ? "video/mp4" : "text/vtt; charset=utf-8",
            "Content-Disposition": `attachment; filename="veyra-${job}.${extension}"`,
            "Content-Length": String(bytes.length),
            "Cache-Control": "no-store",
          },
          body: bytes,
        });
        return true;
      }

      const previewMatch =
        /^\/api\/topics\/([^/]+)\/outputs\/Video\/revisions\/([^/]+)\/previews$/.exec(
          pathname,
        );
      if (previewMatch) {
        const [, topicId, rev] = previewMatch;
        previewLog.push({ method, path: pathname, topicId, rev });
        if (method !== "GET") {
          await fulfill(route, httpError(404));
          return true;
        }
        const reply = await resolveReply(previewsMap.get(`${topicId}:${rev}`), {
          topicId,
          rev,
        });
        await fulfill(route, reply);
        return true;
      }

      const childMatch =
        /^\/api\/topics\/([^/]+)\/outputs\/Video\/revisions\/([^/]+)\/(media|narration)$/.exec(
          pathname,
        );
      if (childMatch && method === "GET") {
        const rev = childMatch[2];
        const kind = childMatch[3];
        if (kind === "media") {
          await fulfill(
            route,
            ok({
              revisionId: rev,
              assets: [],
              slots: {
                Hook: null,
                Setup: null,
                Change: null,
                Result: null,
                Takeaway: null,
                Audio: null,
              },
            }),
          );
        } else {
          await fulfill(
            route,
            ok({
              takes: [],
              selected: {
                Hook: null,
                Setup: null,
                Change: null,
                Result: null,
                Takeaway: null,
              },
            }),
          );
        }
        return true;
      }
      return false;
    },
  });
  if (mediaStub) await installMediaStub(h.page);
  return { ...h, previewLog, reviewLog, exportLog, previewsMap, reviewsMap };
}

/** Replace media metadata so a ready video reports loaded duration at once. */
async function installMediaStub(page, duration = 15.267) {
  await page.evaluate((seconds) => {
    if (window.__veyraMedia) return;
    const state = { loaded: false, duration: seconds, currentTime: 0, paused: true };
    window.__veyraMedia = state;
    const proto = window.HTMLMediaElement.prototype;
    const define = (name, descriptor) => {
      try {
        Object.defineProperty(proto, name, { configurable: true, ...descriptor });
      } catch {
        // A locked-down prototype keeps its native accessor.
      }
    };
    define("readyState", { get: () => (state.loaded ? 4 : 0) });
    define("duration", { get: () => (state.loaded ? state.duration : NaN) });
    define("paused", { get: () => state.paused });
    define("currentTime", {
      get: () => state.currentTime,
      set: (value) => {
        state.currentTime = Number(value);
      },
    });
    define("pause", {
      value: function pause() {
        state.paused = true;
        this.dispatchEvent(new Event("pause"));
      },
    });
    define("play", {
      value: function play() {
        state.paused = false;
        this.dispatchEvent(new Event("play"));
        return Promise.resolve();
      },
    });
    const events = (video, names) => {
      for (const name of names) {
        video.dispatchEvent(new Event(name, { bubbles: true }));
      }
    };
    const start = (video) => {
      const src = video.getAttribute("src");
      if (!src || video.__veyraSrc === src) return;
      video.__veyraSrc = src;
      state.loaded = false;
      state.currentTime = 0;
      state.paused = true;
      events(video, ["emptied"]);
      setTimeout(() => {
        if (video.__veyraSrc !== src) return;
        state.loaded = true;
        state.duration = seconds;
        events(video, [
          "durationchange",
          "loadedmetadata",
          "loadeddata",
          "canplay",
        ]);
      }, 0);
    };
    const scan = (root) => {
      if (root instanceof window.HTMLVideoElement) start(root);
      else if (root && typeof root.querySelectorAll === "function") {
        root.querySelectorAll("video").forEach(start);
      }
    };
    const observer = new MutationObserver((records) => {
      for (const record of records) {
        if (record.type === "attributes") {
          if (record.target instanceof window.HTMLVideoElement) start(record.target);
        } else {
          for (const node of record.addedNodes) {
            if (node.nodeType === 1) scan(node);
          }
        }
      }
    });
    observer.observe(document.documentElement, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["src"],
    });
    scan(document.documentElement);
  }, duration);
}

async function stubClipboard(page, { fail = false } = {}) {
  await page.evaluate((shouldFail) => {
    window.__copied = [];
    const clipboard = {
      writeText: async (text) => {
        if (shouldFail) throw new Error("clipboard denied");
        window.__copied.push(String(text));
      },
    };
    const defineOn = (target) => {
      try {
        Object.defineProperty(target, "clipboard", {
          configurable: true,
          get: () => clipboard,
        });
        return true;
      } catch {
        return false;
      }
    };
    if (!defineOn(navigator)) defineOn(Object.getPrototypeOf(navigator));
  }, fail);
}

const copiedTexts = (page) =>
  page.evaluate(() => window.__copied ?? []);

async function waitCopied(page, count = 1) {
  await page.waitForFunction(
    (expected) => (window.__copied ?? []).length >= expected,
    count,
  );
}

async function waitOutputsIdle(page) {
  await page.waitForFunction(() => {
    const outputs = document.querySelector('[data-role="outputs"]');
    if (outputs === null) return false;
    const text = outputs.textContent ?? "";
    return (
      !text.includes("Loading revisions") && !text.includes("Refreshing revisions")
    );
  });
}

async function openOutputsFor(h, topicId, kind) {
  const loaded = h.page.waitForResponse((response) => {
    const url = new URL(response.url());
    return (
      url.pathname === `/api/topics/${topicId}/outputs/${kind}/revisions` &&
      response.request().method() === "GET"
    );
  });
  await h.openOutputs(topicId);
  await loaded;
  await h.outputs().waitFor();
  await waitOutputsIdle(h.page);
}

const launchRoot = (h) => h.outputs().locator('[data-role="review-launch"]');

async function waitLaunch(h, count = 1) {
  await h.page.waitForFunction(
    (expected) =>
      document.querySelectorAll('[data-role="review-launch"]').length === expected,
    count,
  );
}

async function commandText(launch) {
  return (await launch.locator('[data-role="review-launch-command"]').innerText()).trim();
}

async function openPreview(h) {
  const token = h.page.waitForResponse((response) => {
    const url = new URL(response.url());
    return (
      /\/outputs\/Video\/revisions\/[^/]+\/previews$/.test(url.pathname) &&
      response.request().method() === "GET"
    );
  });
  await h.outputs().locator('[data-role="video-preview-open"]').click();
  await token;
}

async function waitReviewReady(page, job = null) {
  await page.waitForFunction(
    (expected) => {
      const el = document.querySelector('[data-role="video-preview-review"]');
      return (
        el !== null &&
        el.dataset.state === "ready" &&
        (expected === null || el.dataset.jobId === expected)
      );
    },
    job,
  );
}

async function waitReviewState(page, state) {
  await page.waitForFunction(
    (expected) => {
      const el = document.querySelector('[data-role="video-preview-review"]');
      return el !== null && el.dataset.state === expected;
    },
    state,
  );
}

async function waitUntil(predicate, timeout = 8000) {
  const deadline = Date.now() + timeout;
  for (;;) {
    if (await predicate()) return;
    if (Date.now() > deadline) throw new Error("Timed out waiting for a condition");
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

function gate() {
  let release;
  const promise = new Promise((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

/** Assert a copied command is exactly what the US-003 launcher accepts. */
function acceptedTarget(command, expected) {
  const tokens = command.trim().split(/\s+/);
  assert.deepEqual(tokens.slice(0, 3), ["bun", "run", "review"]);
  const args = tokens.slice(3);
  const parsed = parseArguments(args);
  assert.deepEqual(parsed, expected, `the launcher accepts ${command}`);
  return args;
}

// --- AC-1 -----------------------------------------------------------------

test("AC-1: the eligible saved Post head exposes its launch command with confirmed IDs and revision", async (t) => {
  const topic = post(1001, "Post launch studio");
  const view = postView(topic, {
    version: 3,
    revision: 3,
    older: [
      revisionEntry({
        topicId: topic.id,
        kind: "Post",
        version: 2,
        briefVersion: 1,
        text: "Earlier saved body",
        revision: 2,
        editorial: inReview(),
      }),
    ],
  });
  const h = await launchStudio(t, { active: [topic], views: { [`${topic.id}:Post`]: view } });
  await h.waitForCollection([topic.id]);
  await openOutputsFor(h, topic.id, "Post");
  const headRow = h.outputs().locator(
    `[data-role="outputs-history"] > li[data-revision-id="${revisionId(3)}"]`,
  );
  const launch = headRow.locator('[data-role="review-launch"]');
  await launch.waitFor();
  assert.equal(await launchRoot(h).count(), 1, "only the saved head offers a launch");
  assert.equal(await launch.getAttribute("data-kind"), "post");
  assert.equal(await launch.getAttribute("data-topic-id"), topic.id);
  assert.equal(await launch.getAttribute("data-revision-id"), revisionId(3));
  assert.equal(await launch.getAttribute("data-revision-number"), "3");
  assert.match(await launch.innerText(), /Revision r3/);
  const command = await commandText(launch);
  assert.equal(command, `bun run review --post ${topic.id} ${revisionId(3)}`);
  acceptedTarget(command, {
    kind: "Post",
    topicId: topic.id,
    revisionId: revisionId(3),
  });
});

// --- AC-2 -----------------------------------------------------------------

test("AC-2: copy from a dirty Post editor uses only the --post command for the saved head and keeps the draft", async (t) => {
  const topic = post(1002, "Dirty Post launch");
  const h = await launchStudio(t, {
    active: [topic],
    views: { [`${topic.id}:Post`]: postView(topic, { version: 2, revision: 2 }) },
  });
  await h.waitForCollection([topic.id]);
  await openOutputsFor(h, topic.id, "Post");
  const draft = h.outputs().locator('[data-role="outputs-draft"]');
  await draft.fill("Unsaved launch draft");
  const beforePosts = h.requests.filter((entry) => entry.method === "POST").length;
  await stubClipboard(h.page);
  const launch = launchRoot(h);
  await launch.locator('[data-role="review-launch-copy"]').click();
  await waitCopied(h.page);
  const [copied] = await copiedTexts(h.page);
  assert.equal(copied, `bun run review --post ${topic.id} ${revisionId(2)}`);
  assert.ok(!copied.includes("Unsaved launch draft"), "clipboard excludes unsaved text");
  const args = acceptedTarget(copied, {
    kind: "Post",
    topicId: topic.id,
    revisionId: revisionId(2),
  });
  assert.deepEqual(args, ["--post", topic.id, revisionId(2)]);
  assert.ok(!args.includes("--cut"));
  assert.equal(await draft.inputValue(), "Unsaved launch draft", "draft is preserved");
  assert.equal(
    h.requests.filter((entry) => entry.method === "POST").length,
    beforePosts,
    "copying never saves a revision",
  );
});

// --- AC-3 -----------------------------------------------------------------

test("AC-3: Draft, flagged, decided or unconfirmed Post heads offer no actionable command", async (t) => {
  const cases = [
    { name: "Draft", options: { editorial: null } },
    { name: "flagged In review", options: { needsReview: true } },
    { name: "Approved", options: { editorial: approved() } },
    { name: "Changes requested", options: { editorial: changesRequested("Fix the units") } },
  ];
  for (let index = 0; index < cases.length; index += 1) {
    const entry = cases[index];
    const topic = post(1010 + index, `Ineligible Post ${entry.name}`);
    const h = await launchStudio(t, {
      active: [topic],
      views: {
        [`${topic.id}:Post`]: postView(topic, { version: 2, revision: 2, ...entry.options }),
      },
    });
    await h.waitForCollection([topic.id]);
    await openOutputsFor(h, topic.id, "Post");
    await h.outputs().locator('[data-role="saved-review"]').waitFor();
    assert.equal(
      await launchRoot(h).count(),
      0,
      `${entry.name} head exposes no launch control`,
    );
    assert.ok(
      !(await h.outputs().innerText()).includes("bun run review"),
      `${entry.name} head shows no command`,
    );
  }

  // An unconfirmed head: a failed save blocks the panel from offering the
  // previously confirmed In review head until a manual Reload confirms it.
  const unconfirmed = post(1020, "Unconfirmed Post launch");
  let failSave = true;
  const h = await launchStudio(t, {
    active: [unconfirmed],
    views: {
      [`${unconfirmed.id}:Post`]: postView(unconfirmed, { version: 2, revision: 2 }),
    },
    intercept: async ({ request, url, fulfill: reply }) => {
      if (
        failSave &&
        request.method() === "POST" &&
        url.pathname === `/api/topics/${unconfirmed.id}/outputs/Post/revisions`
      ) {
        await reply(httpError(409));
        return true;
      }
      return false;
    },
  });
  await h.waitForCollection([unconfirmed.id]);
  await openOutputsFor(h, unconfirmed.id, "Post");
  await waitLaunch(h);
  await h.outputs().locator('[data-role="outputs-draft"]').fill("Unconfirmed new text");
  await h.outputs().locator('[data-role="outputs-save"]').click();
  await h.outputs().locator('[data-role="outputs-save-blocked"]').waitFor();
  assert.equal(await launchRoot(h).count(), 0, "a blocked save hides the launch");
  assert.ok(!(await h.outputs().innerText()).includes("bun run review"));
  failSave = false;
  const reloaded = h.page.waitForResponse((response) => {
    const url = new URL(response.url());
    return (
      url.pathname === `/api/topics/${unconfirmed.id}/outputs/Post/revisions` &&
      response.request().method() === "GET"
    );
  });
  await h.outputs().locator('[data-role="outputs-save-error"] button').click();
  await reloaded;
  await waitLaunch(h);
  assert.equal(
    await commandText(launchRoot(h)),
    `bun run review --post ${unconfirmed.id} ${revisionId(2)}`,
  );
});

// --- AC-4 -----------------------------------------------------------------

test("AC-4: an archived eligible Post follows the same launch rules as V07", async (t) => {
  const eligible = post(1030, "Archived In review");
  const draft = post(1031, "Archived Draft");
  const archivedViews = {
    [`${eligible.id}:Post`]: postView(eligible, { version: 2, revision: 2 }),
    [`${draft.id}:Post`]: postView(draft, { version: 1, revision: 1, editorial: null }),
  };
  let h = await launchStudio(t, {
    archived: [eligible, draft],
    views: archivedViews,
  });
  await h.waitForCollection([]);
  await h.showCollection("Archive");
  await h.waitForCollection([eligible.id, draft.id]);
  await openOutputsFor(h, eligible.id, "Post");
  await waitLaunch(h);
  const launch = launchRoot(h);
  assert.equal(await launch.getAttribute("data-topic-id"), eligible.id);
  assert.equal(await launch.getAttribute("data-revision-id"), revisionId(2));
  assert.match(await launch.innerText(), /Revision r2/);
  assert.equal(
    await commandText(launch),
    `bun run review --post ${eligible.id} ${revisionId(2)}`,
  );
  await h.closeDetail();
  await openOutputsFor(h, draft.id, "Post");
  await h.outputs().locator('[data-role="saved-review"]').waitFor();
  assert.equal(await launchRoot(h).count(), 0, "an archived Draft head offers no launch");
  h = null;
});

// --- AC-5 -----------------------------------------------------------------

test("AC-5: an actionable lastReady cut supplies the matching cut launch control with version and full job ID", async (t) => {
  const topic = { id: "66666666-6666-4666-8666-000000001040", title: "Cut launch", format: "Video", style: "Color" };
  const job = jobId(1401);
  const h = await launchStudio(t, {
    active: [topic],
    views: { [`${topic.id}:Video`]: videoView(topic) },
    previews: {
      [`${topic.id}:${VIDEO_REVISION}`]: makePreviewView({
        lastReady: makeJob(job, topic.id, VIDEO_REVISION),
      }),
    },
    reviews: {
      [`${topic.id}:${VIDEO_REVISION}:${job}`]: makeReview(topic.id, VIDEO_REVISION, job),
    },
  });
  await h.waitForCollection([topic.id]);
  await openOutputsFor(h, topic.id, "Video");
  await h.outputs().locator('[data-role="video-preview-open"]').waitFor();
  await openPreview(h);
  await waitReviewReady(h.page, job);
  const reviewSection = h.outputs().locator('[data-role="video-preview-review"]');
  const launch = reviewSection.locator('[data-role="review-launch"]');
  await launch.waitFor();
  assert.equal(await launchRoot(h).count(), 1);
  assert.equal(await launch.getAttribute("data-kind"), "cut");
  assert.equal(await launch.getAttribute("data-topic-id"), topic.id);
  assert.equal(await launch.getAttribute("data-revision-id"), VIDEO_REVISION);
  assert.equal(await launch.getAttribute("data-revision-number"), "2");
  assert.equal(await launch.getAttribute("data-job-id"), job);
  const text = await launch.innerText();
  assert.match(text, /Revision r2/);
  assert.ok(text.includes(`Cut ${job}`), `shows the full job ID: ${text}`);
  const command = await commandText(launch);
  assert.equal(command, `bun run review --cut ${topic.id} ${VIDEO_REVISION} ${job}`);
  acceptedTarget(command, {
    kind: "Video",
    topicId: topic.id,
    revisionId: VIDEO_REVISION,
    jobId: job,
  });
});

// --- AC-6 -----------------------------------------------------------------

test("AC-6: copy with a newer pending render uses the displayed lastReady cut", async (t) => {
  const topic = { id: "66666666-6666-4666-8666-000000001050", title: "Pending render launch", format: "Video", style: "Color" };
  const ready = jobId(1501);
  const pending = jobId(1502);
  const h = await launchStudio(t, {
    active: [topic],
    views: { [`${topic.id}:Video`]: videoView(topic, { revision: 402 }) },
    previews: {
      [`${topic.id}:${revisionId(402)}`]: makePreviewView({
        latest: makeJob(pending, topic.id, revisionId(402), "queued"),
        lastReady: makeJob(ready, topic.id, revisionId(402), "ready"),
      }),
    },
    reviews: {
      [`${topic.id}:${revisionId(402)}:${ready}`]: makeReview(topic.id, revisionId(402), ready),
    },
  });
  await h.waitForCollection([topic.id]);
  await openOutputsFor(h, topic.id, "Video");
  await openPreview(h);
  await waitReviewReady(h.page, ready);
  await stubClipboard(h.page);
  const launch = launchRoot(h);
  assert.equal(await launch.getAttribute("data-job-id"), ready);
  await launch.locator('[data-role="review-launch-copy"]').click();
  await waitCopied(h.page);
  const [copied] = await copiedTexts(h.page);
  assert.equal(copied, `bun run review --cut ${topic.id} ${revisionId(402)} ${ready}`);
  assert.ok(!copied.includes(pending), "the pending render is never pinned");
  const args = acceptedTarget(copied, {
    kind: "Video",
    topicId: topic.id,
    revisionId: revisionId(402),
    jobId: ready,
  });
  assert.deepEqual(args, ["--cut", topic.id, revisionId(402), ready]);
});

// --- AC-7 -----------------------------------------------------------------

test("AC-7: an unresolved, blocked, decided or mismatched cut review exposes no actionable command", async (t) => {
  const blockers = ["archived", "superseded", "evidence", "script", "inputs", "artifacts"];
  const caseTopicId = (n) =>
    `66666666-6666-4666-8666-${String(1100 + n).padStart(12, "0")}`;

  const openCase = async (n, reviewEntry) => {
    const topic = {
      id: caseTopicId(n),
      title: `No launch cut ${n}`,
      format: "Video",
      style: "Color",
    };
    const job = jobId(1600 + n);
    const h = await launchStudio(t, {
      active: [topic],
      views: { [`${topic.id}:Video`]: videoView(topic) },
      previews: {
        [`${topic.id}:${VIDEO_REVISION}`]: makePreviewView({
          lastReady: makeJob(job, topic.id, VIDEO_REVISION),
        }),
      },
      reviews: {
        [`${topic.id}:${VIDEO_REVISION}:${job}`]: reviewEntry,
      },
    });
    await h.waitForCollection([topic.id]);
    await openOutputsFor(h, topic.id, "Video");
    await openPreview(h);
    return { h, topic, job };
  };

  // Positive control: an actionable, undecided, unblocked cut does show one,
  // so the absences below prove eligibility refused each state.
  {
    const n = 20;
    const topicId = caseTopicId(n);
    const job = jobId(1600 + n);
    const { h } = await openCase(
      n,
      ok(makeReview(topicId, VIDEO_REVISION, job)),
    );
    await waitReviewReady(h.page, job);
    await waitLaunch(h);
    assert.equal(
      await commandText(launchRoot(h)),
      `bun run review --cut ${topicId} ${VIDEO_REVISION} ${job}`,
    );
  }

  // Unresolved: the review read is still in flight.
  {
    const hold = gate();
    const topicId = caseTopicId(0);
    const job = jobId(1600);
    const { h } = await openCase(0, async () => {
      await hold.promise;
      return ok(makeReview(topicId, VIDEO_REVISION, job));
    });
    await waitReviewState(h.page, "loading");
    assert.equal(await launchRoot(h).count(), 0, "an unresolved cut has no command");
    assert.ok(!(await h.outputs().innerText()).includes("bun run review"));
    hold.release();
    await waitReviewReady(h.page, job);
  }

  // Failed read.
  {
    const { h } = await openCase(1, httpError(503));
    await waitReviewState(h.page, "failed");
    assert.equal(await launchRoot(h).count(), 0, "a failed read has no command");
  }

  // Blocked.
  for (let index = 0; index < blockers.length; index += 1) {
    const blocker = blockers[index];
    const n = 2 + index;
    const topicId = `66666666-6666-4666-8666-${String(1100 + n).padStart(12, "0")}`;
    const job = jobId(1600 + n);
    const { h } = await openCase(
      n,
      ok(makeReview(topicId, VIDEO_REVISION, job, {
        canDecide: false,
        canExport: false,
        blockedBy: blocker,
      })),
    );
    await waitReviewReady(h.page, job);
    assert.equal(await launchRoot(h).count(), 0, `${blocker} cut has no command`);
  }

  // Decided: Approved and Changes requested.
  const decided = [
    { name: "Approved", decision: { status: "Approved" }, canExport: true },
    {
      name: "Changes requested",
      decision: { status: "Changes requested", note: "Hold", positionMs: 1000 },
      canExport: false,
    },
  ];
  for (let index = 0; index < decided.length; index += 1) {
    const n = 10 + index;
    const topicId = `66666666-6666-4666-8666-${String(1100 + n).padStart(12, "0")}`;
    const job = jobId(1600 + n);
    const item = decided[index];
    const { h } = await openCase(
      n,
      ok(makeReview(topicId, VIDEO_REVISION, job, {
        decision: item.decision,
        canDecide: false,
        canExport: item.canExport,
        blockedBy: null,
      })),
    );
    await waitReviewReady(h.page, job);
    assert.equal(await launchRoot(h).count(), 0, `${item.name} cut has no command`);
  }

  // Mismatched review identity: a response for another cut is invalid.
  {
    const n = 12;
    const topicId = `66666666-6666-4666-8666-${String(1100 + n).padStart(12, "0")}`;
    const { h } = await openCase(
      n,
      ok(makeReview(topicId, VIDEO_REVISION, jobId(1999))),
    );
    await waitReviewState(h.page, "failed");
    assert.equal(await launchRoot(h).count(), 0, "a mismatched review exposes no command");
    assert.ok(!(await h.outputs().innerText()).includes("bun run review"));
  }
});

// --- AC-8 -----------------------------------------------------------------

test("AC-8: changing the displayed cut clears the old control even when its review arrives late", async (t) => {
  const topic = { id: "66666666-6666-4666-8666-000000001210", title: "Cut change launch", format: "Video", style: "Color" };
  const jobA = jobId(1211);
  const jobB = jobId(1212);
  const gateA = gate();
  const gateB = gate();
  let aReads = 0;
  const h = await launchStudio(t, {
    active: [topic],
    views: { [`${topic.id}:Video`]: videoView(topic) },
    previews: {
      [`${topic.id}:${VIDEO_REVISION}`]: makePreviewView({
        lastReady: makeJob(jobA, topic.id, VIDEO_REVISION),
      }),
    },
    reviews: {
      [`${topic.id}:${VIDEO_REVISION}:${jobA}`]: async () => {
        aReads += 1;
        if (aReads >= 2) await gateA.promise;
        return ok(makeReview(topic.id, VIDEO_REVISION, jobA));
      },
      [`${topic.id}:${VIDEO_REVISION}:${jobB}`]: async () => {
        await gateB.promise;
        return ok(makeReview(topic.id, VIDEO_REVISION, jobB));
      },
    },
  });
  await h.waitForCollection([topic.id]);
  await openOutputsFor(h, topic.id, "Video");
  await openPreview(h);
  await waitReviewReady(h.page, jobA);
  await waitLaunch(h);
  assert.equal(await launchRoot(h).getAttribute("data-job-id"), jobA);

  // Trigger a second review read for A that stays in flight.
  await h.outputs().locator('[data-role="video-preview-refresh"]').click();
  await waitUntil(() => aReads >= 2);

  // A newer ready cut replaces the displayed one; its review is in flight.
  h.previewsMap.set(
    `${topic.id}:${VIDEO_REVISION}`,
    ok(makePreviewView({ lastReady: makeJob(jobB, topic.id, VIDEO_REVISION) })),
  );
  await h.page.waitForFunction(
    () => !document.querySelector('[data-role="video-preview-refresh"]')?.disabled,
  );
  await h.outputs().locator('[data-role="video-preview-refresh"]').click();
  await waitUntil(() =>
    h.reviewLog.some(
      (entry) =>
        entry.method === "GET" && entry.job === jobB && entry.rev === VIDEO_REVISION,
    ),
  );
  await h.page.waitForFunction(
    (expected) => {
      const el = document.querySelector('[data-role="video-preview-review"]');
      return el !== null && el.dataset.jobId === expected && el.dataset.state === "loading";
    },
    jobB,
  );
  assert.equal(await launchRoot(h).count(), 0, "the old cut control clears at once");

  // B's review resolves: the new command targets B alone.
  gateB.release();
  await waitReviewReady(h.page, jobB);
  await waitLaunch(h);
  assert.equal(await launchRoot(h).getAttribute("data-job-id"), jobB);
  assert.equal(
    await commandText(launchRoot(h)),
    `bun run review --cut ${topic.id} ${VIDEO_REVISION} ${jobB}`,
  );

  // A's late review arrives: it never restores the old cut's control.
  gateA.release();
  await h.page.waitForTimeout(200);
  assert.equal(await launchRoot(h).count(), 1);
  assert.equal(await launchRoot(h).getAttribute("data-job-id"), jobB);
  assert.equal(
    await commandText(launchRoot(h)),
    `bun run review --cut ${topic.id} ${VIDEO_REVISION} ${jobB}`,
  );
});

test("AC-8: changing the saved revision clears stale cut controls and late review answers", async (t) => {
  const topic = { id: "66666666-6666-4666-8666-000000001220", title: "Revision change launch", format: "Video", style: "Color" };
  const oldJob = jobId(1221);
  const newJob = jobId(1222);
  const gateOld = gate();
  let oldReads = 0;
  const oldRevision = revisionId(401);
  const newRevision = revisionId(402);
  const h = await launchStudio(t, {
    active: [topic],
    views: { [`${topic.id}:Video`]: videoView(topic) },
    previews: {
      [`${topic.id}:${oldRevision}`]: makePreviewView({
        lastReady: makeJob(oldJob, topic.id, oldRevision),
      }),
      [`${topic.id}:${newRevision}`]: makePreviewView({
        lastReady: makeJob(newJob, topic.id, newRevision),
      }),
    },
    reviews: {
      [`${topic.id}:${oldRevision}:${oldJob}`]: async () => {
        oldReads += 1;
        if (oldReads >= 2) await gateOld.promise;
        return ok(makeReview(topic.id, oldRevision, oldJob));
      },
      [`${topic.id}:${newRevision}:${newJob}`]: makeReview(
        topic.id,
        newRevision,
        newJob,
      ),
    },
  });
  await h.waitForCollection([topic.id]);
  await openOutputsFor(h, topic.id, "Video");
  await openPreview(h);
  await waitReviewReady(h.page, oldJob);
  await waitLaunch(h);
  assert.equal(
    await commandText(launchRoot(h)),
    `bun run review --cut ${topic.id} ${oldRevision} ${oldJob}`,
  );

  // Start a review read for the old revision that stays in flight.
  await h.outputs().locator('[data-role="video-preview-refresh"]').click();
  await waitUntil(() => oldReads >= 2);

  // A new saved head revision replaces the VideoPreview while the old review
  // answer is still pending.
  h.fixture.setView(topic.id, "Video", videoView(topic, { revision: 402, version: 3 }));
  const reloaded = h.page.waitForResponse((response) => {
    const url = new URL(response.url());
    return (
      url.pathname === `/api/topics/${topic.id}/outputs/Video/revisions` &&
      response.request().method() === "GET"
    );
  });
  await h.page.getByRole("button", { name: "Reload outputs", exact: true }).click();
  await reloaded;
  await waitOutputsIdle(h.page);
  await h.outputs().locator('[data-role="video-preview-open"]').waitFor();
  assert.equal(await launchRoot(h).count(), 0, "the new revision starts with no stale launch");

  gateOld.release();
  await h.page.waitForTimeout(200);
  assert.equal(await launchRoot(h).count(), 0, "the late old-revision answer is dropped");

  await openPreview(h);
  await waitReviewReady(h.page, newJob);
  await waitLaunch(h);
  assert.equal(await launchRoot(h).getAttribute("data-revision-id"), newRevision);
  assert.equal(
    await commandText(launchRoot(h)),
    `bun run review --cut ${topic.id} ${newRevision} ${newJob}`,
  );
});

test("AC-8: changing topic clears stale launch controls even when an older response arrives late", async (t) => {
  const first = post(1230, "First launch topic");
  const second = post(1231, "Second launch topic");
  let holdFirst = false;
  const holdStarted = gate();
  const releaseFirst = gate();
  const h = await launchStudio(t, {
    active: [first, second],
    views: {
      [`${first.id}:Post`]: postView(first, { version: 2, revision: 2 }),
      [`${second.id}:Post`]: postView(second, { version: 3, revision: 3 }),
    },
    intercept: async ({ request, url, fixture, fulfill: reply }) => {
      if (
        holdFirst &&
        request.method() === "GET" &&
        url.pathname === `/api/topics/${first.id}/outputs/Post/revisions`
      ) {
        holdStarted.release();
        await releaseFirst.promise;
        await reply(ok(fixture.view(first.id, "Post")));
        return true;
      }
      return false;
    },
  });
  await h.waitForCollection([first.id, second.id]);
  await openOutputsFor(h, first.id, "Post");
  await waitLaunch(h);
  assert.equal(
    await commandText(launchRoot(h)),
    `bun run review --post ${first.id} ${revisionId(2)}`,
  );

  // Delay a Reload's revisions answer for the first topic, then leave the
  // topic for the second while the old request is still pending.
  holdFirst = true;
  await h.page.getByRole("button", { name: "Reload outputs", exact: true }).click();
  await holdStarted.promise;
  await h.closeDetail();
  await openOutputsFor(h, second.id, "Post");
  await waitLaunch(h);
  assert.equal(await launchRoot(h).count(), 1, "only the second topic shows a launch");
  assert.equal(await launchRoot(h).getAttribute("data-topic-id"), second.id);
  assert.equal(
    await commandText(launchRoot(h)),
    `bun run review --post ${second.id} ${revisionId(3)}`,
  );

  // The late answer for the first topic never replaces the current launch.
  releaseFirst.release();
  await h.page.waitForTimeout(200);
  assert.equal(await launchRoot(h).count(), 1);
  assert.equal(await launchRoot(h).getAttribute("data-topic-id"), second.id);
  assert.equal(
    await commandText(launchRoot(h)),
    `bun run review --post ${second.id} ${revisionId(3)}`,
  );
});

// --- AC-9 -----------------------------------------------------------------

test("AC-9: malformed IDs never reach the clipboard or a visible command", async (t) => {
  // A valid eligible head exposes a command, so the absence below proves the
  // malformed identities were refused rather than never rendered at all.
  const control = post(1239, "Valid launch control");
  const controlHarness = await launchStudio(t, {
    active: [control],
    views: {
      [`${control.id}:Post`]: postView(control, { version: 2, revision: 2 }),
    },
  });
  await controlHarness.waitForCollection([control.id]);
  await openOutputsFor(controlHarness, control.id, "Post");
  await waitLaunch(controlHarness);
  assert.equal(
    await commandText(launchRoot(controlHarness)),
    `bun run review --post ${control.id} ${revisionId(2)}`,
  );

  // Loose hex identity accepted by the studio view but not by the launcher
  // UUID rules (version nibble 0).
  const looseRevision = "88888888-8888-0888-0888-000000000002";
  const topic1 = post(1240, "Malformed revision ID");
  const view1 = revisionView(topic1.id, "Post", {
    history: [
      {
        revision: {
          id: looseRevision,
          topicId: topic1.id,
          snapshotId: snapshotId(1),
          kind: "Post",
          version: 2,
          text: "Head text",
        },
        briefVersion: 1,
        needsReview: false,
        editorial: inReview(),
      },
    ],
    choices: [choice(1)],
  });
  // Malformed topic ID (version nibble 0) with an otherwise valid head.
  const topic2 = {
    id: "66666666-6666-0666-8666-000000001241",
    title: "Malformed topic ID",
    format: "Post",
  };
  const view2 = postView(topic2, { version: 2, revision: 2 });

  for (const [topic, view] of [
    [topic1, view1],
    [topic2, view2],
  ]) {
    const h = await launchStudio(t, {
      active: [topic],
      views: { [`${topic.id}:Post`]: view },
    });
    await h.waitForCollection([topic.id]);
    await stubClipboard(h.page);
    await openOutputsFor(h, topic.id, "Post");
    await h.outputs().locator('[data-role="saved-review"]').waitFor();
    assert.equal(await launchRoot(h).count(), 0, `${topic.title} renders no launch`);
    assert.ok(
      !(await h.outputs().innerText()).includes("bun run review"),
      `${topic.title} shows no command`,
    );
    assert.deepEqual(await copiedTexts(h.page), [], "nothing reaches the clipboard");
  }

  // A malformed review identity never becomes a cut command either.
  const videoTopic = {
    id: "66666666-6666-4666-8666-000000001242",
    title: "Malformed cut review",
    format: "Video",
    style: "Color",
  };
  const malformedJob = "44444444-4444-0444-0444-000000001243";
  const h = await launchStudio(t, {
    active: [videoTopic],
    views: { [`${videoTopic.id}:Video`]: videoView(videoTopic) },
    previews: {
      [`${videoTopic.id}:${VIDEO_REVISION}`]: makePreviewView({
        lastReady: makeJob(malformedJob, videoTopic.id, VIDEO_REVISION),
      }),
    },
    reviews: {
      [`${videoTopic.id}:${VIDEO_REVISION}:${malformedJob}`]: makeReview(
        videoTopic.id,
        VIDEO_REVISION,
        malformedJob,
      ),
    },
  });
  await h.waitForCollection([videoTopic.id]);
  await stubClipboard(h.page);
  await openOutputsFor(h, videoTopic.id, "Video");
  await h.outputs().locator('[data-role="video-preview-open"]').waitFor();
  await openPreview(h);
  await h.outputs().locator('[data-role="video-preview-unknown"]').waitFor();
  assert.equal(await launchRoot(h).count(), 0, "the invalid preview exposes no cut launch");
  assert.ok(!(await h.outputs().innerText()).includes("bun run review"));
  assert.deepEqual(await copiedTexts(h.page), [], "nothing reaches the clipboard");
});

// --- AC-10 ----------------------------------------------------------------

test("AC-10: copy sends no request, decision or launch and excludes secrets, origin and content", async (t) => {
  const topic = post(1250, "Confidential topic title 9f3a");
  const secretBody = "PRIVATE POST CONTENT 7c1d that must never be copied";
  const h = await launchStudio(t, {
    active: [topic],
    views: {
      [`${topic.id}:Post`]: postView(topic, {
        version: 2,
        revision: 2,
        text: secretBody,
      }),
    },
  });
  await h.waitForCollection([topic.id]);
  await openOutputsFor(h, topic.id, "Post");
  await waitLaunch(h);
  await stubClipboard(h.page);

  const requests = [];
  const popups = [];
  h.page.on("request", (request) => requests.push(request.url()));
  h.page.on("popup", (popup) => popups.push(popup));
  const urlBefore = h.page.url();
  const launch = launchRoot(h);
  await launch.locator('[data-role="review-launch-copy"]').click();
  await waitCopied(h.page);
  await h.page.waitForTimeout(100);

  const [copied] = await copiedTexts(h.page);
  assert.equal(copied, `bun run review --post ${topic.id} ${revisionId(2)}`);
  assert.ok(!copied.includes(secretBody), "content is excluded");
  assert.ok(!copied.includes("9f3a"), "topic content is excluded");
  assert.ok(!copied.includes("http://") && !copied.includes("https://"), "origin is excluded");
  assert.ok(!copied.includes("VEYRA_REVIEW_ORIGIN"), "env configuration name is excluded");
  assert.ok(!copied.includes("8090"), "the review port is excluded");
  assert.ok(!/\b(secret|token|password|pairing|code)\b/i.test(copied), "no secret is copied");
  assert.deepEqual(copied.trim().split(/\s+/), [
    "bun",
    "run",
    "review",
    "--post",
    topic.id,
    revisionId(2),
  ]);
  assert.deepEqual(requests, [], "copying triggers no network request");
  assert.equal(popups.length, 0, "copying opens no launch window");
  assert.equal(h.page.url(), urlBefore);
  assert.equal(
    h.requests.some((entry) => entry.method === "POST"),
    false,
    "copying sends no decision or save",
  );
});

// --- AC-11 ----------------------------------------------------------------

test("AC-11: clipboard denial keeps a selectable command and accessible setup feedback", async (t) => {
  const topic = post(1260, "Clipboard denied");
  const h = await launchStudio(t, {
    active: [topic],
    views: { [`${topic.id}:Post`]: postView(topic, { version: 2, revision: 2 }) },
  });
  await h.waitForCollection([topic.id]);
  await openOutputsFor(h, topic.id, "Post");
  await waitLaunch(h);
  await stubClipboard(h.page, { fail: true });
  const launch = launchRoot(h);
  await launch.locator('[data-role="review-launch-copy"]').click();
  const feedback = launch.locator('[data-role="review-launch-feedback"]');
  await feedback.waitFor();
  assert.equal(await feedback.getAttribute("data-state"), "error");
  const role = await feedback.getAttribute("role");
  assert.ok(role === "alert" || role === "status", `feedback is announced: ${role}`);
  const text = await feedback.innerText();
  assert.match(text, /apps\/web/i, "names the working directory");
  assert.match(text, /VEYRA_REVIEW_ORIGIN/, "names the private origin configuration");
  assert.match(text, /private HTTPS origin/i);

  const command = launch.locator('[data-role="review-launch-command"]');
  assert.equal(
    (await command.innerText()).trim(),
    `bun run review --post ${topic.id} ${revisionId(2)}`,
    "the command stays visible",
  );
  const selected = await command.evaluate((element) => {
    const range = document.createRange();
    range.selectNodeContents(element);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    return selection.toString();
  });
  assert.equal(
    selected.trim(),
    `bun run review --post ${topic.id} ${revisionId(2)}`,
    "the command remains selectable",
  );
  assert.deepEqual(await copiedTexts(h.page), [], "a denied copy writes nothing");
});

// --- AC-12 ----------------------------------------------------------------

test("AC-12: studio instructions name only review port 8090, pairing, stopping and refreshing", async (t) => {
  const topic = post(1270, "Instructions");
  const h = await launchStudio(t, {
    active: [topic],
    views: { [`${topic.id}:Post`]: postView(topic, { version: 2, revision: 2 }) },
  });
  await h.waitForCollection([topic.id]);
  await openOutputsFor(h, topic.id, "Post");
  const instructions = h.outputs().locator('[data-role="review-instructions"]');
  await h.page.getByText("Set up phone review",{exact:true}).click();
  await instructions.waitFor();
  const text = await instructions.innerText();
  assert.match(text, /tunnel/i);
  assert.match(text, /8090/, "the review listener port is named");
  const ports = text.match(/\b\d{4}\b/g) ?? [];
  assert.deepEqual(ports, ["8090"], "no studio, API or other port is offered for the tunnel");
  assert.ok(!/3000|8080/.test(text));
  assert.match(text, /terminal/i, "terminal pairing is explained");
  assert.match(text, /pair/i);
  assert.match(text, /stop|ctrl\+c/i, "stopping the listener is explained");
  assert.match(text, /revoke/i);
  assert.match(text, /refresh/i, "the creator is told to refresh after a phone decision");
  assert.match(text, /phone/i);
});

// --- AC-13 ----------------------------------------------------------------

test("AC-13: approved Post downloads and cut playback and exports still work without a review process", async (t) => {
  // Existing approved Post download remains available beside a sibling
  // eligible Post whose launch control the studio now offers.
  const postTopic = post(1280, "Approved Post downloads");
  const eligiblePost = post(1282, "Eligible Post beside downloads");
  const pH = await launchStudio(t, {
    active: [postTopic, eligiblePost],
    views: {
      [`${postTopic.id}:Post`]: postView(postTopic, {
        version: 2,
        revision: 2,
        editorial: approved(),
        text: "# Saved Post body",
      }),
      [`${eligiblePost.id}:Post`]: postView(eligiblePost, {
        version: 2,
        revision: 2,
      }),
    },
  });
  await pH.waitForCollection([postTopic.id, eligiblePost.id]);
  await openOutputsFor(pH, postTopic.id, "Post");
  await pH.outputs().locator('[data-role="post-download-actions"]').waitFor();
  assert.equal(await launchRoot(pH).count(), 0, "an approved Post has no launch");
  const downloads = [];
  pH.page.on("download", (download) => downloads.push(download));
  const verify = pH.page.waitForResponse((response) => {
    const url = new URL(response.url());
    return (
      url.pathname === `/api/topics/${postTopic.id}/outputs/Post/revisions` &&
      response.request().method() === "GET"
    );
  });
  await pH.outputs().getByRole("button", { name: "Markdown", exact: true }).click();
  await verify;
  await waitUntil(() => downloads.length === 1);
  assert.equal(downloads[0].suggestedFilename(), `topic-${postTopic.id}-post-r2.md`);

  // The new review launch surface renders beside existing downloads without
  // starting any review process.
  await pH.closeDetail();
  await openOutputsFor(pH, eligiblePost.id, "Post");
  await waitLaunch(pH);
  assert.equal(
    await commandText(launchRoot(pH)),
    `bun run review --post ${eligiblePost.id} ${revisionId(2)}`,
  );
  assert.equal(await pH.outputs().locator('[data-role="review-instructions"]').count(), 1);

  // Existing cut playback and approved export work with no launch control.
  const videoTopic = {
    id: "66666666-6666-4666-8666-000000001281",
    title: "Approved cut export",
    format: "Video",
    style: "Color",
  };
  const job = jobId(1281);
  const vH = await launchStudio(t, {
    active: [videoTopic],
    views: { [`${videoTopic.id}:Video`]: videoView(videoTopic) },
    previews: {
      [`${videoTopic.id}:${VIDEO_REVISION}`]: makePreviewView({
        lastReady: makeJob(job, videoTopic.id, VIDEO_REVISION),
      }),
    },
    reviews: {
      [`${videoTopic.id}:${VIDEO_REVISION}:${job}`]: makeReview(
        videoTopic.id,
        VIDEO_REVISION,
        job,
        { decision: { status: "Approved" }, canDecide: false, canExport: true },
      ),
    },
    mediaStub: true,
  });
  await vH.waitForCollection([videoTopic.id]);
  await openOutputsFor(vH, videoTopic.id, "Video");
  await openPreview(vH);
  await waitReviewReady(vH.page, job);
  assert.equal(await launchRoot(vH).count(), 0, "an approved cut has no launch");
  const player = vH.outputs().locator('[data-role="video-preview-player"]');
  assert.equal(await player.isVisible(), true, "cut playback stays available");
  assert.equal(
    await player.getAttribute("src"),
    `/api/topics/${videoTopic.id}/outputs/Video/revisions/${VIDEO_REVISION}/previews/${job}/video`,
  );
  const downloadButton = vH.outputs().locator(
    '[data-role="video-preview-download-video"]',
  );
  await vH.page.waitForFunction(() => {
    const button = document.querySelector(
      '[data-role="video-preview-download-video"]',
    );
    return button !== null && !button.disabled;
  });
  const cutDownloads = [];
  vH.page.on("download", (download) => cutDownloads.push(download));
  await downloadButton.click();
  await waitUntil(() => cutDownloads.length === 1);
  assert.equal(cutDownloads[0].suggestedFilename(), `veyra-${job}.mp4`);
  assert.equal(vH.exportLog.length, 1);
  assert.equal(vH.exportLog[0].job, job);
});
