// Browser scenarios for US-005: review the playing cut in the studio.
// The saved Video revision's preview panel reads the last ready cut's review
// projection, pauses and captures a position for feedback, confirms approval
// against the displayed cut and discards late answers after navigation or a
// cut replacement. The built Next app is compiled into a private copy that
// points at an isolated loopback API port, so the new /review rewrite can be
// exercised for real as well as answered deterministically by fixtures.
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createServer as createHttpServer } from "node:http";
import { createServer as createNetServer } from "node:net";
import { fileURLToPath } from "node:url";
import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "playwright";
import { STORYBOARD_PREFIX } from "../app/storyboard.ts";

const webRoot = fileURLToPath(new URL("../", import.meta.url));
const nextBin = fileURLToPath(
  new URL("../../../node_modules/next/dist/bin/next", import.meta.url),
);

// --- synthetic fixtures ----------------------------------------------------

const id = (n) => `66666666-6666-4666-8666-${String(n).padStart(12, "0")}`;
const snapshotId = (n) =>
  `77777777-7777-4777-8777-${String(n).padStart(12, "0")}`;
const revisionId = (n) =>
  `88888888-8888-4888-8888-${String(n).padStart(12, "0")}`;
const assetId = (n) => `55555555-5555-4555-8555-${String(n).padStart(12, "0")}`;
const jobId = (n) => `44444444-4444-4444-8444-${String(n).padStart(12, "0")}`;
const takeId = (n) => `33333333-3333-4333-8333-${String(n).padStart(12, "0")}`;

const TOPIC = { id: id(11), title: "Cut review studio", format: "Video", style: "Color" };
const REV = revisionId(401);
const REVISION_VERSION = 2;

const A = assetId(1);
const B = assetId(2);
const C = assetId(3);
const D = assetId(4);
const E = assetId(5);
const W = assetId(9);
const W2 = assetId(10);

const BEATS = ["Hook", "Setup", "Change", "Result", "Takeaway"];
const VISUALS = [A, A, A, A, A];
const VISUAL_MIMES = ["image/png", "image/png", "image/png", "image/png", "image/png"];
const SELECTED = [takeId(1), takeId(2), takeId(3), takeId(4), takeId(5)];

const SCENES = [
  { seconds: 4, line: "Why?", caption: "Why", note: "" },
  { seconds: 6, line: "Start.", caption: "Start", note: "" },
  { seconds: 6, line: "Change.", caption: "Change", note: "" },
  { seconds: 7, line: "Result.", caption: "Result", note: "" },
  { seconds: 7, line: "Takeaway.", caption: "Take", note: "" },
];
const boardText = (style = "Color") =>
  `${STORYBOARD_PREFIX}${JSON.stringify({ style, scenes: SCENES })}`;

// 458 frames at 30 fps is 15.267 seconds; five cues run from 0 to that end.
const MEDIA_DURATION = 15.267;
const WEBVTT = [
  "WEBVTT",
  "",
  "00:00:00.000 --> 00:00:03.000",
  "Hook beat",
  "",
  "00:00:03.000 --> 00:00:06.000",
  "Setup beat",
  "",
  "00:00:06.000 --> 00:00:09.000",
  "Change beat",
  "",
  "00:00:09.000 --> 00:00:12.000",
  "Result beat",
  "",
  "00:00:12.000 --> 00:00:15.267",
  "Takeaway beat",
  "",
].join("\n");

const view = (over = {}) => ({
  visuals: VISUALS,
  visualMimes: VISUAL_MIMES,
  audioId: W,
  selected: SELECTED,
  latest: null,
  lastReady: null,
  ...over,
});

const job = (over = {}) => ({
  id: jobId(1),
  topicId: TOPIC.id,
  revisionId: REV,
  visuals: VISUALS,
  soundtrack: { kind: "silent" },
  state: "queued",
  error: null,
  ...over,
});

const reviewFixture = (job, over = {}) => ({
  topicId: TOPIC.id,
  revisionId: REV,
  jobId: job,
  decision: null,
  canDecide: true,
  canExport: false,
  blockedBy: null,
  ...over,
});

const asset = (assetResource, mime = "image/png") => ({
  id: assetResource,
  name: `${assetResource.slice(-4)}.bin`,
  mime,
  size: 8,
  rights: "Original work",
});
const ASSETS = [asset(A), asset(B, "image/jpeg"), asset(W, "audio/wav")];
const CONFIRMED = {
  Hook: A,
  Setup: A,
  Change: A,
  Result: A,
  Takeaway: A,
  Audio: W,
};
const mediaView = (slots = CONFIRMED, rev = REV) => ({
  revisionId: rev,
  assets: ASSETS,
  slots: {
    Hook: null,
    Setup: null,
    Change: null,
    Result: null,
    Takeaway: null,
    Audio: null,
    ...slots,
  },
});

const ok = (data, status = 200) => ({
  status,
  contentType: "application/json",
  body: JSON.stringify({ ret: 0, data }),
});
const httpError = (status) => ({
  status,
  contentType: "application/json",
  body: JSON.stringify({ ret: -status, data: null }),
});

const previewPath = (topicId = TOPIC.id, rev = REV) =>
  `/api/topics/${topicId}/outputs/Video/revisions/${rev}/previews`;
const reviewPath = (job, topicId = TOPIC.id, rev = REV) =>
  `${previewPath(topicId, rev)}/${job}/review`;
const isPreviewPath = (pathname) =>
  /^\/api\/topics\/[^/]+\/outputs\/Video\/revisions\/[^/]+\/previews(?:\/[^/]+\/(?:video|captions))?$/.test(
    pathname,
  );
const isReviewPath = (pathname) =>
  /^\/api\/topics\/[^/]+\/outputs\/Video\/revisions\/[^/]+\/previews\/[^/]+\/review$/.test(
    pathname,
  );

const BLOCKERS = ["archived", "superseded", "evidence", "script", "inputs", "artifacts"];

// --- isolated loopback API for the real rewrite test -----------------------

let apiLog = [];
let apiReply = () => httpError(404);
let api;
let apiPort = 0;

function startApi() {
  api = createHttpServer((request, response) => {
    const chunks = [];
    request.on("data", (chunk) => chunks.push(chunk));
    request.on("end", async () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      const headers = {};
      for (const [key, value] of Object.entries(request.headers)) {
        headers[key.toLowerCase()] = value;
      }
      apiLog.push({ method: request.method, path: request.url, headers, raw });
      let reply;
      try {
        reply = await apiReply({
          method: request.method,
          path: request.url,
          headers,
          raw,
        });
      } catch {
        reply = {
          status: 500,
          contentType: "application/json",
          body: JSON.stringify({ ret: -500, data: null }),
        };
      }
      const out = { ...(reply.headers ?? {}) };
      if (!Object.keys(out).some((key) => key.toLowerCase() === "content-type")) {
        out["content-type"] = reply.contentType ?? "application/json";
      }
      response.writeHead(reply.status ?? 200, out);
      response.end(reply.body ?? "");
    });
  });
  return new Promise((resolve) => api.listen(apiPort, "127.0.0.1", resolve));
}

// --- built studio with an isolated rewrite target --------------------------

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

async function launchBrowser() {
  try {
    return await chromium.launch();
  } catch (error) {
    if (!String(error?.message ?? "").includes("Executable doesn't exist")) {
      throw error;
    }
    return await chromium.launch({ channel: "chrome" });
  }
}

let base = "";
let studioProcess;
let project;
let browser;

before(async () => {
  apiPort = await freePort();
  const webPort = await freePort();
  // Next writes next-env.d.ts and may update tsconfig in its project root, so
  // build a private copy. The rewrite destination is baked in at build time.
  project = mkdtempSync(join(webRoot, ".next-cut-review-"));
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
  await startApi();
  studioProcess = spawn(
    process.execPath,
    [nextBin, "start", "--hostname", "127.0.0.1", "--port", String(webPort)],
    { cwd: project, env, stdio: ["ignore", "pipe", "pipe"] },
  );
  let output = "";
  studioProcess.stdout.setEncoding("utf8").on("data", (chunk) => (output += chunk));
  studioProcess.stderr.setEncoding("utf8").on("data", (chunk) => (output += chunk));
  base = `http://127.0.0.1:${webPort}`;
  const deadline = Date.now() + 60000;
  for (;;) {
    if (studioProcess.exitCode !== null) {
      throw new Error(`The built studio failed to start.\n${output}`);
    }
    try {
      const response = await fetch(base);
      if (response.ok) break;
    } catch {
      // The studio is not listening yet.
    }
    if (Date.now() > deadline) {
      throw new Error(`The built studio did not answer in time.\n${output}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  browser = await launchBrowser();
});

after(async () => {
  await browser?.close();
  studioProcess?.kill();
  await new Promise((resolve) => (api ? api.close(resolve) : resolve()));
  if (project !== undefined) rmSync(project, { recursive: true, force: true });
});

// --- controlled media metadata --------------------------------------------

/**
 * Replace the browser's media state so one synthetic 458-frame, 30 fps cut
 * loads metadata of 15.267 seconds deterministically. A new video source
 * empties and reloads the same metadata, and a test can withhold the load to
 * observe unloaded media.
 */
async function installMediaStub(context, { autoLoad }) {
  await context.addInitScript(
    ({ duration, startLoaded }) => {
      const state = {
        autoLoad: startLoaded,
        loaded: false,
        duration,
        currentTime: 0,
        paused: true,
      };
      window.__veyraMedia = state;
      const proto = window.HTMLMediaElement.prototype;
      const define = (name, descriptor) => {
        try {
          Object.defineProperty(proto, name, { configurable: true, ...descriptor });
        } catch {
          // A locked-down prototype keeps its native accessor.
        }
      };
      define("readyState", {
        get() {
          return state.loaded ? 4 : 0;
        },
      });
      define("duration", {
        get() {
          return state.loaded ? state.duration : NaN;
        },
      });
      define("paused", {
        get() {
          return state.paused;
        },
      });
      define("currentTime", {
        get() {
          return state.currentTime;
        },
        set(value) {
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
        if (!src) return;
        if (video.__veyraSrc === src) return;
        video.__veyraSrc = src;
        state.loaded = false;
        state.currentTime = 0;
        state.paused = true;
        events(video, ["emptied"]);
        if (!state.autoLoad) return;
        setTimeout(() => {
          if (!state.autoLoad || video.__veyraSrc !== src) return;
          state.loaded = true;
          state.duration = duration;
          events(video, ["durationchange", "loadedmetadata", "loadeddata", "canplay"]);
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
      const connect = () => {
        if (!document.documentElement) return;
        observer.observe(document.documentElement, {
          subtree: true,
          childList: true,
          attributes: true,
          attributeFilter: ["src"],
        });
        scan(document.documentElement);
      };
      if (document.documentElement) connect();
      document.addEventListener("DOMContentLoaded", connect, { once: true });
      window.__veyraStubMediaLoad = () => {
        const video =
          document.querySelector('[data-role="video-preview-player"]') ??
          document.querySelector("video");
        if (video === null) return false;
        state.autoLoad = true;
        state.loaded = true;
        state.duration = duration;
        events(video, ["durationchange", "loadedmetadata", "canplay"]);
        return true;
      };
    },
    { duration: MEDIA_DURATION, startLoaded: autoLoad },
  );
}

// --- studio page harness ---------------------------------------------------

function boardView(topic, head) {
  const entry = {
    revision: {
      id: head.rev,
      topicId: topic.id,
      snapshotId: snapshotId(head.snapshot ?? 1),
      kind: "Video",
      version: head.version ?? REVISION_VERSION,
      text: head.text ?? boardText(head.style ?? "Color"),
    },
    briefVersion: 1,
    needsReview: false,
  };
  if (head.editorial !== undefined) entry.editorial = head.editorial;
  return {
    topicId: topic.id,
    kind: "Video",
    history: [entry],
    choices: [{ snapshotId: snapshotId(1), briefVersion: 1 }],
  };
}

async function openStudio(t, options = {}) {
  const {
    topic = TOPIC,
    revisionVersion = REVISION_VERSION,
    boardStyle = "Color",
    editorial,
    previewView = view(),
    previewReply: initialPreviewReply,
    reviewReply: initialReviewReply,
    reviewThroughProxy = false,
    autoLoadMedia = true,
    onDecision,
  } = options;
  const heads = new Map([
    [
      topic.id,
      {
        rev: REV,
        version: revisionVersion,
        style: boardStyle,
        ...(editorial === undefined ? {} : { editorial }),
      },
    ],
  ]);
  let previewReply = initialPreviewReply ?? (() => ok(previewView));
  let reviewReply = initialReviewReply;
  const previewLog = [];
  const reviewLog = [];
  const decisionLog = [];
  let confirmed = CONFIRMED;
  const narrationTakes = BEATS.map((beat, index) => ({
    id: SELECTED[index],
    revisionId: REV,
    beat,
    voice: "River",
    seed: index + 1,
    state: "ready",
  }));
  let narrationSelected = Object.fromEntries(
    BEATS.map((beat, index) => [beat, SELECTED[index]]),
  );

  let passingOverview = false;
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  t.after(() => context.close());
  await installMediaStub(context, { autoLoad: autoLoadMedia });
  const page = await context.newPage();
  page.setDefaultTimeout(15000);

  const fulfill = async (route, reply) => {
    await route.fulfill({
      status: reply.status ?? 200,
      contentType: reply.contentType ?? "application/json",
      headers: reply.headers,
      body: reply.body ?? "",
    });
  };

  await page.route(
    (url) => url.origin === base && url.pathname.startsWith("/api/"),
    async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      const method = request.method();
      // The topic overview's own stage reads belong to topic-pipeline.test.mjs.
      if (
        passingOverview &&
        method === "GET" &&
        /^\/api\/topics\/[^/]+\/(research|outputs)(\/|$)/.test(url.pathname)
      ) {
        await route.fulfill({ status: 404 });
        return;
      }
      const segments = url.pathname.split("/");
      const raw = request.postData() ?? "";

      if (isReviewPath(url.pathname)) {
        reviewLog.push({ method, path: url.pathname, raw });
        if (reviewThroughProxy) {
          await route.continue();
          return;
        }
        let reply;
        try {
          const jobFromPath = segments[9];
          reply = reviewReply
            ? await reviewReply({ method, path: url.pathname, raw, job: jobFromPath })
            : method === "GET"
              ? ok(
                  reviewFixture(jobFromPath, {
                    topicId: topic.id,
                    revisionId: segments[7],
                  }),
                )
              : httpError(404);
        } catch {
          reply = httpError(500);
        }
        if (reply.abort) {
          await route.abort();
          return;
        }
        try {
          await fulfill(route, reply);
        } catch {
          // A timed-out write may already have closed its request.
        }
        return;
      }

      if (isPreviewPath(url.pathname)) {
        previewLog.push({
          method,
          path: url.pathname,
          raw,
          range: request.headers()["range"],
        });
        if (/\/previews\/[^/]+\/video$/.test(url.pathname)) {
          await fulfill(route, {
            status: 206,
            contentType: "video/mp4",
            headers: {
              "Content-Range": `bytes 0-7/${MEDIA_DURATION * 1000}`,
              "Accept-Ranges": "bytes",
              "Cache-Control": "no-store",
            },
            body: Buffer.from("synthetic"),
          });
          return;
        }
        if (/\/previews\/[^/]+\/captions$/.test(url.pathname)) {
          await fulfill(route, {
            status: 200,
            contentType: "text/vtt; charset=utf-8",
            headers: { "Cache-Control": "no-store" },
            body: WEBVTT,
          });
          return;
        }
        let reply;
        try {
          reply = await previewReply({ method, path: url.pathname, raw });
        } catch {
          reply = httpError(500);
        }
        if (reply.abort) {
          await route.abort();
          return;
        }
        try {
          await fulfill(route, reply);
        } catch {
          // A superseded read may already have closed its request.
        }
        return;
      }

      if (url.pathname === "/api/topics" && method === "GET") {
        await fulfill(route, ok([topic]));
        return;
      }

      if (
        segments.length === 7 &&
        segments[2] === "topics" &&
        segments[4] === "outputs" &&
        segments[5] === "Video" &&
        segments[6] === "revisions"
      ) {
        const topicId = segments[3];
        if (topicId !== topic.id) {
          await fulfill(route, httpError(404));
          return;
        }
        if (method === "GET") {
          await fulfill(route, ok(boardView(topic, heads.get(topic.id))));
          return;
        }
      }

      if (
        segments.length === 7 &&
        segments[2] === "topics" &&
        segments[4] === "outputs" &&
        segments[5] === "Video" &&
        segments[6] === "decisions" &&
        method === "POST"
      ) {
        const topicId = segments[3];
        if (topicId !== topic.id) {
          await fulfill(route, httpError(404));
          return;
        }
        let payload = null;
        try {
          payload = JSON.parse(raw);
        } catch {
          payload = null;
        }
        const head = heads.get(topic.id);
        if (
          payload === null ||
          typeof payload !== "object" ||
          payload.revisionId !== head.rev ||
          !["In review", "Approved", "Changes requested"].includes(payload.status)
        ) {
          await fulfill(route, httpError(400));
          return;
        }
        if (payload.status === "Changes requested") {
          if (typeof payload.note !== "string" || payload.note.trim() === "") {
            await fulfill(route, httpError(400));
            return;
          }
          head.editorial = { status: "Changes requested", note: payload.note };
        } else {
          head.editorial = { status: payload.status };
        }
        decisionLog.push({ method, path: url.pathname, raw, payload });
        onDecision?.(payload);
        await fulfill(route, ok(boardView(topic, head), 201));
        return;
      }

      if (
        segments.length === 9 &&
        segments[2] === "topics" &&
        segments[4] === "outputs" &&
        segments[5] === "Video" &&
        segments[6] === "revisions" &&
        segments[8] === "media"
      ) {
        const topicId = segments[3];
        const rev = segments[7];
        if (topicId !== topic.id) {
          await fulfill(route, httpError(404));
          return;
        }
        if (method === "GET") {
          await fulfill(route, ok(mediaView(confirmed, rev)));
          return;
        }
        if (method === "PUT") {
          let payload = null;
          try {
            payload = JSON.parse(raw);
          } catch {
            payload = null;
          }
          if (
            payload === null ||
            typeof payload !== "object" ||
            typeof payload.slot !== "string"
          ) {
            await fulfill(route, httpError(400));
            return;
          }
          confirmed = { ...confirmed, [payload.slot]: payload.assetId };
          await fulfill(route, ok(mediaView(confirmed, rev)));
          return;
        }
      }

      if (
        segments.length === 9 &&
        segments[2] === "topics" &&
        segments[4] === "outputs" &&
        segments[5] === "Video" &&
        segments[6] === "revisions" &&
        segments[8] === "narration" &&
        method === "GET"
      ) {
        await fulfill(route, ok({ takes: narrationTakes, selected: narrationSelected }));
        return;
      }

      if (
        segments.length === 10 &&
        segments[2] === "topics" &&
        segments[4] === "outputs" &&
        segments[5] === "Video" &&
        segments[6] === "revisions" &&
        segments[8] === "narration" &&
        segments[9] === "selection" &&
        method === "POST"
      ) {
        let payload = null;
        try {
          payload = JSON.parse(raw);
        } catch {
          payload = null;
        }
        if (
          payload !== null &&
          typeof payload === "object" &&
          BEATS.includes(payload.beat) &&
          typeof payload.takeId === "string"
        ) {
          narrationSelected = { ...narrationSelected, [payload.beat]: payload.takeId };
          await fulfill(route, ok({ takes: narrationTakes, selected: narrationSelected }));
          return;
        }
        await fulfill(route, httpError(400));
        return;
      }

      await fulfill(route, httpError(404));
    },
  );

  await page.goto(`${base}/`);
  await page.waitForFunction(
    (ids) => {
      const region = document.querySelector('[data-role="collection-status"]');
      if (region?.dataset.state !== "ready") return false;
      const shown = Array.from(document.querySelectorAll("[data-topic-id]")).map(
        (el) => el.dataset.topicId,
      );
      return shown.length === ids.length && shown.every((value, i) => value === ids[i]);
    },
    [topic.id],
  );

  const detail = page.locator('[data-role="topic-detail"]');
  const panel = page.locator('[data-role="video-preview"]');

  if (await detail.isVisible()) {
    await detail.getByRole("button", { name: "Back to Topics", exact: true }).click();
    await detail.waitFor({ state: "hidden" });
  }
  passingOverview = true;
  await page
    .locator(`[data-topic-id="${topic.id}"]`)
    .getByRole("button", { name: /^Open / })
    .click();
  await detail.waitFor();
  await page.getByText("Some stages could not be read.").waitFor();
  passingOverview = false;
  await detail.getByRole("button", { name: "Outputs", exact: true }).click();
  await page.locator('[data-role="saved-review"]').waitFor();
  await panel.waitFor();

  const previewGets = () =>
    previewLog.filter(
      (entry) =>
        entry.method === "GET" &&
        entry.path === previewPath(topic.id, heads.get(topic.id).rev),
    );
  const previewPosts = () =>
    previewLog.filter(
      (entry) =>
        entry.method === "POST" &&
        entry.path === previewPath(topic.id, heads.get(topic.id).rev),
    );
  const reviewGets = () => reviewLog.filter((entry) => entry.method === "GET");
  const reviewPosts = () => reviewLog.filter((entry) => entry.method === "POST");

  return {
    page,
    detail,
    panel,
    previewLog,
    reviewLog,
    decisionLog,
    previewGets,
    previewPosts,
    reviewGets,
    reviewPosts,
    setPreviewReply(next) {
      previewReply = next;
    },
    setReviewReply(next) {
      reviewReply = next;
    },
    setHead(rev) {
      const head = heads.get(topic.id);
      head.rev = rev;
      delete head.text;
      delete head.snapshot;
    },
    async openPreview() {
      await panel.locator('[data-role="video-preview-open"]').click();
      await panel.locator('[data-role="video-preview-soundtrack"]').waitFor();
    },
    soundtrack: () => panel.locator('[data-role="video-preview-soundtrack"]'),
    refresh: () => panel.locator('[data-role="video-preview-refresh"]'),
    player: () => panel.locator('[data-role="video-preview-player"]'),
    captions: () => panel.locator('[data-role="video-preview-captions"]'),
    review: () => panel.locator('[data-role="video-preview-review"]'),
    blocked: () => panel.locator('[data-role="video-preview-blocked"]'),
    reviewError: () => panel.locator('[data-role="video-preview-review-error"]'),
    approve: () => panel.locator('[data-role="video-preview-approve"]'),
    feedbackOpen: () => panel.locator('[data-role="video-preview-feedback-open"]'),
    approveConfirm: () => panel.locator('[data-role="video-preview-approve-confirm"]'),
    approveSubmit: () => panel.locator('[data-role="video-preview-approve-submit"]'),
    feedback: () => panel.locator('[data-role="video-preview-feedback"]'),
    feedbackNote: () => panel.locator('[data-role="video-preview-feedback-note"]'),
    feedbackSubmit: () => panel.locator('[data-role="video-preview-feedback-submit"]'),
    feedbackRecapture: () =>
      panel.locator('[data-role="video-preview-feedback-recapture"]'),
    savedFeedback: () => panel.locator('[data-role="video-preview-saved-feedback"]'),
    savedSeek: () => panel.locator('[data-role="video-preview-feedback-seek"]'),
    async setMedia(next) {
      await page.evaluate((values) => {
        const media = window.__veyraMedia;
        if (typeof values.currentTime === "number") media.currentTime = values.currentTime;
        if (typeof values.paused === "boolean") media.paused = values.paused;
      }, next);
    },
    mediaState: () =>
      page.evaluate(() => ({
        currentTime: window.__veyraMedia.currentTime,
        paused: window.__veyraMedia.paused,
        loaded: window.__veyraMedia.loaded,
      })),
    stubMediaLoad: () => page.evaluate(() => window.__veyraStubMediaLoad()),
    setTimeoutMs: (ms) =>
      page.evaluate((value) => {
        window.__veyraPreviewTimeoutMs = value;
      }, ms),
    waitSettled: () =>
      page.waitForFunction(
        () => document.querySelector('[data-role="video-preview-pending"]') === null,
      ),
    waitReviewReady: (expectedJob = null) =>
      page.waitForFunction(
        (job) => {
          const el = document.querySelector('[data-role="video-preview-review"]');
          return (
            el !== null &&
            el.dataset.state === "ready" &&
            (job === null || el.dataset.jobId === job)
          );
        },
        expectedJob,
      ),
    waitReviewFailed: () =>
      page.waitForFunction(() => {
        const el = document.querySelector('[data-role="video-preview-review"]');
        return el !== null && el.dataset.state === "failed";
      }),
    waitDecision: (status) =>
      page.waitForFunction((expected) => {
        const el = document.querySelector('[data-role="video-preview-review"]');
        return el !== null && el.dataset.decision === expected;
      }, status),
    waitApproveEnabled: () =>
      page.waitForFunction(() => {
        const button = document.querySelector('[data-role="video-preview-approve"]');
        return button !== null && !button.disabled;
      }),
    waitFeedbackSubmitEnabled: () =>
      page.waitForFunction(() => {
        const button = document.querySelector(
          '[data-role="video-preview-feedback-submit"]',
        );
        return button !== null && !button.disabled;
      }),
  };
}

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

async function refreshReview(h, expectedGets) {
  await h.refresh().click();
  await waitUntil(() => h.reviewGets().length >= expectedGets);
  await h.waitReviewReady();
  await h.waitSettled();
}

/** Confirm one changed Hook media asset, which reloads the sibling preview. */
async function changeHookInput(page, nextAsset = B) {
  const library = page.locator('[data-role="media-library"]');
  const openButton = library.locator('[data-role="media-open"]');
  if ((await openButton.count()) > 0) await openButton.click();
  const select = library.locator(
    '[data-role="media-slot"][data-slot="Hook"] select',
  );
  await select.waitFor();
  await select.selectOption(nextAsset);
  await library
    .locator('[data-role="media-slot"][data-slot="Hook"] [data-role="media-confirm"]')
    .click();
  await page.waitForFunction(
    () => document.querySelector('[data-role="media-pending"]') === null,
  );
}

// --- AC-1 -----------------------------------------------------------------

test("AC-1: opening playback with a pending latest job forwards GET /review through the rewrite for lastReady", async (t) => {
  const pending = job({ id: jobId(501), state: "queued" });
  const ready = job({ id: jobId(502), state: "ready", error: null });
  apiLog = [];
  apiReply = ({ method, path }) => {
    if (
      method === "GET" &&
      path === `/topics/${TOPIC.id}/outputs/Video/revisions/${REV}/previews/${ready.id}/review`
    ) {
      return {
        status: 200,
        contentType: "application/json",
        headers: { "Cache-Control": "no-store" },
        body: JSON.stringify({ ret: 0, data: reviewFixture(ready.id) }),
      };
    }
    return httpError(404);
  };
  const h = await openStudio(t, {
    previewView: view({ latest: pending, lastReady: ready }),
    reviewThroughProxy: true,
  });
  await h.openPreview();
  await h.waitReviewReady(ready.id);
  const forwarded = apiLog.find(
    (entry) =>
      entry.method === "GET" &&
      entry.path ===
        `/topics/${TOPIC.id}/outputs/Video/revisions/${REV}/previews/${ready.id}/review`,
  );
  assert.ok(forwarded, `the rewritten API saw the review read: ${JSON.stringify(apiLog)}`);
  assert.equal(
    apiLog.some((entry) => entry.path.includes(pending.id)),
    false,
    "no review is read for the pending latest job",
  );
  assert.equal(await h.review().getAttribute("data-job-id"), ready.id);
});

// --- AC-2 -----------------------------------------------------------------

test("AC-2: the review summary below the player matches the displayed revision, job and soundtrack", async (t) => {
  const ready = job({
    id: jobId(511),
    state: "ready",
    error: null,
    soundtrack: { kind: "wav", assetId: W },
  });
  const h = await openStudio(t, {
    revisionVersion: 4,
    editorial: { status: "In review" },
    previewView: view({ audioId: W, latest: ready, lastReady: ready }),
  });
  await h.openPreview();
  await h.waitReviewReady(ready.id);
  const summary = h.panel.locator('[data-part="review-summary"]');
  const text = await summary.innerText();
  assert.match(text, /Revision r4/);
  assert.ok(text.includes(`Cut ${ready.id}`), `summary names the displayed cut: ${text}`);
  assert.match(text, /Supplied WAV audio/);
  assert.ok(text.includes(W), "summary names the frozen audio source");
  assert.match(
    await h.panel.locator('[data-part="review-script-status"]').innerText(),
    /In review/,
  );
  assert.match(
    await h.panel.locator('[data-part="review-cut-status"]').innerText(),
    /Undecided/,
  );
  assert.equal(await h.review().getAttribute("data-job-id"), ready.id);
  assert.equal(await h.review().getAttribute("data-revision-number"), "4");
  const below = await h.page.evaluate(() => {
    const video = document.querySelector('[data-role="video-preview-player"]');
    const review = document.querySelector('[data-role="video-preview-review"]');
    if (video === null || review === null) return false;
    return Boolean(
      video.compareDocumentPosition(review) & Node.DOCUMENT_POSITION_FOLLOWING,
    );
  });
  assert.equal(below, true, "the review summary sits below playback");
});

// --- AC-3 -----------------------------------------------------------------

test("AC-3: completing script approval refreshes cut eligibility without requeueing", async (t) => {
  const ready = job({ id: jobId(521), state: "ready", error: null });
  let scriptApproved = false;
  const h = await openStudio(t, {
    editorial: { status: "In review" },
    previewView: view({ latest: ready, lastReady: ready }),
    reviewReply: ({ method }) => {
      if (method === "GET") {
        return ok(
          reviewFixture(
            jobId(521),
            scriptApproved
              ? { canDecide: true, blockedBy: null }
              : { canDecide: false, blockedBy: "script" },
          ),
        );
      }
      return httpError(404);
    },
    onDecision: (payload) => {
      if (payload.status === "Approved") scriptApproved = true;
    },
  });
  await h.openPreview();
  await h.waitReviewReady(jobId(521));
  await h.blocked().waitFor();
  assert.equal(await h.blocked().getAttribute("data-blocker"), "script");
  assert.equal(await h.approve().isDisabled(), true);
  assert.equal(await h.feedbackOpen().isDisabled(), true);
  assert.match(
    await h.panel.locator('[data-part="review-script-status"]').innerText(),
    /In review/,
  );

  const getsBefore = h.reviewGets().length;
  await h.page
    .locator('[data-role="decision-actions"]')
    .getByRole("button", { name: "Approve r2", exact: true })
    .click();
  await h.page.locator('[data-role="decision-dialog"]').waitFor();
  await h.page.locator('[data-role="decision-confirm"]').click();
  await h.page.locator('[data-role="decision-dialog"]').waitFor({ state: "hidden" });
  await waitUntil(() => h.decisionLog.length === 1);
  await waitUntil(() => h.reviewGets().length > getsBefore);
  await h.waitReviewReady(jobId(521));
  await h.waitSettled();

  assert.equal(await h.blocked().count(), 0);
  assert.equal(await h.review().getAttribute("data-blocked-by"), "");
  assert.match(
    await h.panel.locator('[data-part="review-script-status"]').innerText(),
    /Approved/,
  );
  await h.waitApproveEnabled();
  assert.equal(await h.feedbackOpen().isEnabled(), true);
  assert.equal(h.previewPosts().length, 0, "no preview is queued by script approval");
  assert.equal(h.decisionLog.length, 1);
});

// --- AC-4 -----------------------------------------------------------------

test("AC-4: each blockedBy reason renders a textual explanation", async (t) => {
  const ready = job({ id: jobId(531), state: "ready", error: null });
  const expected = {
    archived: /archived/i,
    superseded: /supersed/i,
    evidence: /flagged for recheck/i,
    script: /script is not approved/i,
    inputs: /inputs changed/i,
    artifacts: /missing usable video or caption/i,
  };
  let blocker = "archived";
  const h = await openStudio(t, {
    previewView: view({ latest: ready, lastReady: ready }),
    reviewReply: ({ method }) =>
      method === "GET"
        ? ok(
            reviewFixture(jobId(531), {
              decision: null,
              canDecide: false,
              canExport: false,
              blockedBy: blocker,
            }),
          )
        : httpError(404),
  });
  await h.openPreview();
  await h.waitReviewReady(jobId(531));
  for (const reason of BLOCKERS) {
    blocker = reason;
    const getsBefore = h.reviewGets().length;
    await h.refresh().click();
    await waitUntil(() => h.reviewGets().length > getsBefore);
    await h.waitReviewReady(jobId(531));
    await h.waitSettled();
    const alert = h.blocked();
    await alert.waitFor();
    assert.equal(await alert.getAttribute("data-blocker"), reason);
    const text = (await alert.innerText()).trim();
    assert.ok(text.length > 10, `${reason} renders an explanation`);
    assert.match(text, expected[reason]);
    assert.equal(await h.approve().isDisabled(), true);
    assert.equal(await h.feedbackOpen().isDisabled(), true);
  }
});

// --- AC-5 -----------------------------------------------------------------

test("AC-5: cut decisions stay disabled for each blocker, inconsistent flags or unloaded media", async (t) => {
  const ready = job({ id: jobId(541), state: "ready", error: null });
  let reviewReply = null;
  const h = await openStudio(t, {
    previewView: view({ latest: ready, lastReady: ready }),
    reviewReply: ({ method }) => (method === "GET" ? reviewReply() : httpError(404)),
  });
  // Each blocker disables both decisions.
  for (const blocker of BLOCKERS) {
    reviewReply = () =>
      ok(
        reviewFixture(jobId(541), {
          decision: null,
          canDecide: false,
          canExport: false,
          blockedBy: blocker,
        }),
      );
    const getsBefore = h.reviewGets().length;
    if (getsBefore === 0) {
      await h.openPreview();
    } else {
      await h.refresh().click();
    }
    await waitUntil(() => h.reviewGets().length > getsBefore);
    await h.waitReviewReady(jobId(541));
    await h.waitSettled();
    assert.equal(await h.approve().isDisabled(), true, `${blocker} disables approval`);
    assert.equal(await h.feedbackOpen().isDisabled(), true, `${blocker} disables feedback`);
  }
  // Inconsistent capability flags invalidate the projection and keep both shut.
  const inconsistent = [
    reviewFixture(jobId(541), { canDecide: false, canExport: false, blockedBy: null }),
    reviewFixture(jobId(541), { canDecide: true, canExport: true, blockedBy: null }),
    reviewFixture(jobId(541), { canDecide: true, canExport: false, blockedBy: "archived" }),
    reviewFixture(jobId(541), {
      decision: { status: "Approved" },
      canDecide: true,
      canExport: true,
      blockedBy: null,
    }),
    reviewFixture(jobId(541), {
      decision: { status: "Changes requested", note: "Again", positionMs: 1000 },
      canDecide: false,
      canExport: true,
      blockedBy: null,
    }),
    reviewFixture(jobId(541), {
      decision: { status: "Approved" },
      canDecide: false,
      canExport: false,
      blockedBy: null,
    }),
  ];
  for (const fixture of inconsistent) {
    reviewReply = () => ok(fixture);
    const getsBefore = h.reviewGets().length;
    await h.refresh().click();
    await waitUntil(() => h.reviewGets().length > getsBefore);
    await h.waitReviewFailed();
    await h.waitSettled();
    assert.equal(await h.approve().isDisabled(), true);
    assert.equal(await h.feedbackOpen().isDisabled(), true);
  }
  // A consistent existing decision also keeps deciding shut.
  reviewReply = () =>
    ok(
      reviewFixture(jobId(541), {
        decision: { status: "Approved" },
        canDecide: false,
        canExport: true,
        blockedBy: null,
      }),
    );
  const beforeApproved = h.reviewGets().length;
  await h.refresh().click();
  await waitUntil(() => h.reviewGets().length > beforeApproved);
  await h.waitReviewReady(jobId(541));
  assert.equal(await h.approve().isDisabled(), true);
  assert.equal(await h.feedbackOpen().isDisabled(), true);

  // Unloaded media keeps even an eligible undecided cut disabled.
  const slow = await openStudio(t, {
    autoLoadMedia: false,
    previewView: view({ latest: ready, lastReady: ready }),
  });
  await slow.openPreview();
  await slow.waitReviewReady(jobId(541));
  assert.equal(await slow.approve().isDisabled(), true);
  assert.equal(await slow.feedbackOpen().isDisabled(), true);
  assert.equal(await slow.stubMediaLoad(), true);
  await slow.waitApproveEnabled();
  assert.equal(await slow.feedbackOpen().isEnabled(), true);
});

// --- AC-6 -----------------------------------------------------------------

test("AC-6: a failed review read leaves the captioned player available", async (t) => {
  const ready = job({ id: jobId(551), state: "ready", error: null });
  const h = await openStudio(t, {
    previewView: view({ latest: ready, lastReady: ready }),
    reviewReply: () => httpError(503),
  });
  await h.openPreview();
  await h.waitReviewFailed();
  await h.waitSettled();
  assert.equal(await h.player().isVisible(), true);
  assert.equal(
    await h.player().getAttribute("src"),
    `${previewPath()}/${ready.id}/video`,
  );
  assert.equal(await h.captions().count(), 1);
  assert.equal(
    await h.captions().getAttribute("src"),
    `${previewPath()}/${ready.id}/captions`,
  );
  const alert = h.reviewError();
  await alert.waitFor();
  assert.match(await alert.innerText(), /review/i);
  assert.equal(await h.approve().isDisabled(), true);
  assert.equal(await h.feedbackOpen().isDisabled(), true);
});

// --- AC-7 -----------------------------------------------------------------

test("AC-7: opening feedback at 12.340 seconds freezes the review snapshot at paused 00:12.340", async (t) => {
  const ready = job({ id: jobId(561), state: "ready", error: null });
  const h = await openStudio(t, {
    previewView: view({ latest: ready, lastReady: ready }),
  });
  await h.openPreview();
  await h.waitReviewReady(jobId(561));
  await h.setMedia({ currentTime: 12.34, paused: false });
  await h.feedbackOpen().click();
  const form = h.feedback();
  await form.waitFor();
  assert.equal(await form.getAttribute("data-job-id"), jobId(561));
  assert.equal(await form.getAttribute("data-position-ms"), "12340");
  assert.match(await form.innerText(), /00:12\.340/);
  const frozen = await h.mediaState();
  assert.equal(frozen.paused, true);
  assert.equal(frozen.currentTime, 12.34);
  assert.equal(await h.feedbackNote().inputValue(), "");
  // A later seek does not move the frozen snapshot until recaptured.
  await h.setMedia({ currentTime: 14.5 });
  assert.equal(await form.getAttribute("data-position-ms"), "12340");
  assert.match(await form.innerText(), /00:12\.340/);
  assert.equal(await h.feedbackSubmit().isDisabled(), true);
});

// --- AC-8 -----------------------------------------------------------------

test("AC-8: submitting after a later seek posts the original 12340 ms and trimmed note", async (t) => {
  const ready = job({ id: jobId(571), state: "ready", error: null });
  const decision = {
    status: "Changes requested",
    positionMs: 12340,
    note: "Hold the result longer",
  };
  let accepted = null;
  const h = await openStudio(t, {
    previewView: view({ latest: ready, lastReady: ready }),
    reviewReply: ({ method }) => {
      if (method === "GET") return ok(reviewFixture(jobId(571)));
      accepted = true;
      return ok(
        reviewFixture(jobId(571), {
          decision,
          canDecide: false,
          canExport: false,
          blockedBy: null,
        }),
        201,
      );
    },
  });
  await h.openPreview();
  await h.waitReviewReady(jobId(571));
  await h.setMedia({ currentTime: 12.34, paused: false });
  await h.feedbackOpen().click();
  await h.feedback().waitFor();
  // A later seek leaves the captured position untouched.
  await h.setMedia({ currentTime: 14.2 });
  await h.feedbackNote().fill("   Hold the result longer   ");
  assert.equal(await h.feedbackSubmit().isEnabled(), true);
  await h.feedbackSubmit().click();
  await waitUntil(() => accepted === true);
  const posts = h.reviewPosts();
  assert.equal(posts.length, 1);
  assert.equal(posts[0].path, reviewPath(jobId(571)));
  const body = JSON.parse(posts[0].raw);
  assert.deepEqual(body, decision);
  assert.deepEqual(Object.keys(body).sort(), ["note", "positionMs", "status"]);
  assert.equal(h.decisionLog.length, 0);
  assert.equal(h.previewPosts().length, 0);
  await h.waitDecision("Changes requested");
  const saved = h.savedFeedback();
  await saved.waitFor();
  assert.match(await saved.innerText(), /Hold the result longer/);
  assert.match(await saved.innerText(), /00:12\.340/);
});

// --- AC-9 -----------------------------------------------------------------

test("AC-9: recapture at 13 seconds changes the submitted position to 13000", async (t) => {
  const ready = job({ id: jobId(581), state: "ready", error: null });
  const decision = {
    status: "Changes requested",
    positionMs: 13000,
    note: "Tighten the end",
  };
  let accepted = null;
  const h = await openStudio(t, {
    previewView: view({ latest: ready, lastReady: ready }),
    reviewReply: ({ method }) => {
      if (method === "GET") return ok(reviewFixture(jobId(581)));
      accepted = true;
      return ok(
        reviewFixture(jobId(581), {
          decision,
          canDecide: false,
          canExport: false,
          blockedBy: null,
        }),
        201,
      );
    },
  });
  await h.openPreview();
  await h.waitReviewReady(jobId(581));
  await h.setMedia({ currentTime: 12.34, paused: false });
  await h.feedbackOpen().click();
  await h.feedback().waitFor();
  await h.setMedia({ currentTime: 13, paused: false });
  await h.feedbackRecapture().click();
  assert.equal(await h.feedback().getAttribute("data-position-ms"), "13000");
  assert.match(await h.feedback().innerText(), /00:13\.000/);
  assert.equal((await h.mediaState()).paused, true);
  assert.equal(h.reviewPosts().length, 0, "recapture never submits");
  await h.feedbackNote().fill("  Tighten the end  ");
  await h.feedbackSubmit().click();
  await waitUntil(() => accepted === true);
  const posts = h.reviewPosts();
  assert.equal(posts.length, 1);
  const body = JSON.parse(posts[0].raw);
  assert.deepEqual(body, decision);
  await h.waitDecision("Changes requested");
});

// --- AC-10 ----------------------------------------------------------------

test("AC-10: selecting saved feedback seeks the player to its recorded time", async (t) => {
  const ready = job({ id: jobId(591), state: "ready", error: null });
  const decision = {
    status: "Changes requested",
    positionMs: 12340,
    note: "<b>Hold</b> the result longer",
  };
  const h = await openStudio(t, {
    previewView: view({ latest: ready, lastReady: ready }),
    reviewReply: ({ method }) =>
      method === "GET"
        ? ok(
            reviewFixture(jobId(591), {
              decision,
              canDecide: false,
              canExport: false,
              blockedBy: null,
            }),
          )
        : httpError(404),
  });
  await h.openPreview();
  await h.waitReviewReady(jobId(591));
  const saved = h.savedFeedback();
  await saved.waitFor();
  const text = await saved.innerText();
  assert.ok(text.includes("<b>Hold</b> the result longer"), "feedback stays plain text");
  assert.equal(await saved.locator("b").count(), 0);
  assert.match(text, /00:12\.340/);
  await h.setMedia({ currentTime: 0 });
  await h.savedSeek().click();
  const state = await h.mediaState();
  assert.ok(
    Math.abs(state.currentTime - 12.34) < 0.0001,
    `seeked to 12.340 seconds, got ${state.currentTime}`,
  );
  assert.equal(await h.approve().isDisabled(), true);
  assert.equal(await h.feedbackOpen().isDisabled(), true);
});

// --- AC-11 ----------------------------------------------------------------

test("AC-11: confirmation sends exactly one Approved POST for the displayed job despite repeated clicks", async (t) => {
  const pending = job({ id: jobId(602), state: "queued" });
  const ready = job({ id: jobId(601), state: "ready", error: null });
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  let postCount = 0;
  let acknowledged = false;
  const h = await openStudio(t, {
    previewView: view({ latest: pending, lastReady: ready }),
    reviewReply: async ({ method }) => {
      if (method === "GET") return ok(reviewFixture(jobId(601)));
      postCount += 1;
      await gate;
      acknowledged = true;
      return ok(
        reviewFixture(jobId(601), {
          decision: { status: "Approved" },
          canDecide: false,
          canExport: true,
          blockedBy: null,
        }),
        201,
      );
    },
  });
  await h.openPreview();
  await h.waitReviewReady(jobId(601));
  await h.approve().click();
  const confirm = h.approveConfirm();
  await confirm.waitFor();
  const confirmText = await confirm.innerText();
  assert.ok(confirmText.includes(jobId(601)), "confirmation names the displayed cut");
  assert.match(confirmText, /r2/);
  await h.page.evaluate(() => {
    const button = document.querySelector('[data-role="video-preview-approve-submit"]');
    button.click();
    button.click();
  });
  await waitUntil(() => postCount === 1);
  await h.approveSubmit().click({ force: true, timeout: 500 }).catch(() => {});
  await h.page.waitForTimeout(100);
  assert.equal(postCount, 1, "repeated clicks send one approval");
  assert.equal(h.reviewPosts().length, 1);
  release();
  await waitUntil(() => acknowledged === true);
  await h.waitDecision("Approved");
  const posts = h.reviewPosts();
  assert.equal(posts.length, 1);
  assert.equal(posts[0].path, reviewPath(jobId(601)));
  const body = JSON.parse(posts[0].raw);
  assert.deepEqual(body, { status: "Approved" });
  assert.deepEqual(Object.keys(body), ["status"]);
  assert.equal(h.decisionLog.length, 0);
  assert.equal(h.previewPosts().length, 0);
  assert.equal(await h.approve().isDisabled(), true);
  assert.equal(await h.feedbackOpen().isDisabled(), true);
});

// --- AC-12 ----------------------------------------------------------------

test("AC-12: a 409, timeout, malformed acknowledgement or mismatch locks decisions until a successful manual reload", async (t) => {
  const cases = [
    {
      name: "409",
      action: "feedback",
      reply: () => httpError(409),
    },
    {
      name: "timeout",
      action: "feedback",
      // Long enough for the decision to arrive, shorter than its answer.
      timeoutMs: 1500,
      reply: async () => {
        await new Promise((resolve) => setTimeout(resolve, 2000));
        return ok(
          reviewFixture(jobId(615), {
            decision: {
              status: "Changes requested",
              positionMs: 12340,
              note: "Hold",
            },
            canDecide: false,
            canExport: false,
          }),
          201,
        );
      },
    },
    {
      name: "malformed acknowledgement",
      action: "feedback",
      reply: () => ({ status: 201, contentType: "application/json", body: "not json" }),
    },
    {
      name: "mismatched identity",
      action: "feedback",
      reply: () =>
        ok(
          reviewFixture(jobId(999), {
            decision: {
              status: "Changes requested",
              positionMs: 12340,
              note: "Hold",
            },
            canDecide: false,
            canExport: false,
          }),
          201,
        ),
    },
    {
      name: "mismatched flags",
      action: "approve",
      reply: () =>
        ok(
          reviewFixture(jobId(615), {
            decision: { status: "Approved" },
            canDecide: false,
            canExport: false,
            blockedBy: null,
          }),
          201,
        ),
    },
    {
      name: "mismatched decision",
      action: "approve",
      reply: () =>
        ok(
          reviewFixture(jobId(615), {
            decision: {
              status: "Changes requested",
              positionMs: 1000,
              note: "Different",
            },
            canDecide: false,
            canExport: false,
            blockedBy: null,
          }),
          201,
        ),
    },
  ];
  for (let index = 0; index < cases.length; index += 1) {
    const entry = cases[index];
    const ready = job({ id: jobId(611 + index), state: "ready", error: null });
    let writeReply = entry.reply;
    const h = await openStudio(t, {
      previewView: view({ latest: ready, lastReady: ready }),
      reviewReply: ({ method }) => {
        if (method === "GET") return ok(reviewFixture(jobId(611 + index)));
        return writeReply();
      },
    });
    await h.openPreview();
    await h.waitReviewReady(jobId(611 + index));
    if (entry.action === "feedback") {
      await h.setMedia({ currentTime: 12.34, paused: false });
      if (entry.timeoutMs !== undefined) await h.setTimeoutMs(entry.timeoutMs);
      await h.feedbackOpen().click();
      await h.feedbackNote().fill("  Keep this feedback  ");
      await h.feedbackSubmit().click();
    } else {
      await h.approve().click();
      await h.approveConfirm().waitFor();
      await h.approveSubmit().click();
    }
    // Any failure that cannot be trusted locks decisions.
    const alert = h.reviewError();
    await alert.waitFor();
    assert.equal(await h.approve().isDisabled(), true, `${entry.name} locks approval`);
    assert.equal(
      await h.feedbackOpen().isDisabled(),
      true,
      `${entry.name} locks feedback`,
    );
    assert.equal(h.reviewPosts().length, 1, `${entry.name} sends once`);
    assert.match(await alert.innerText(), /refresh preview/i, entry.name);
    if (entry.action === "feedback") {
      assert.equal(await h.feedbackNote().inputValue(), "  Keep this feedback  ");
    }
    // A manual reload of a valid projection clears the lock.
    if (entry.name === "timeout") {
      await h.page.waitForTimeout(800);
    }
    const getsBefore = h.reviewGets().length;
    await h.refresh().click();
    await waitUntil(() => h.reviewGets().length > getsBefore);
    await h.waitReviewReady(jobId(611 + index));
    await h.waitSettled();
    await h.waitApproveEnabled();
    assert.equal(await h.reviewError().count(), 0);
  }
});

// --- AC-13 ----------------------------------------------------------------

test("AC-13: a delayed review read after the saved revision changes never reaches the new panel", async (t) => {
  const ready = job({ id: jobId(631), state: "ready", error: null });
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  let gets = 0;
  const h = await openStudio(t, {
    previewView: view({ latest: ready, lastReady: ready }),
    reviewReply: async ({ method }) => {
      if (method !== "GET") return httpError(404);
      gets += 1;
      if (gets === 1) return ok(reviewFixture(jobId(631)));
      await gate;
      return ok(
        reviewFixture(jobId(631), {
          decision: { status: "Approved" },
          canDecide: false,
          canExport: true,
          blockedBy: null,
        }),
      );
    },
  });
  await h.openPreview();
  await h.waitReviewReady(jobId(631));
  await h.refresh().click();
  await waitUntil(() => h.reviewGets().length === 2);
  h.setHead(revisionId(402));
  await h.page.getByRole("button", { name: "Reload drafts", exact: true }).click();
  await h.page.waitForFunction(
    (rev) =>
      document.querySelector('[data-role="video-preview"]')?.dataset.revisionId === rev,
    revisionId(402),
  );
  await h.panel.locator('[data-role="video-preview-open"]').waitFor();
  release();
  await h.page.waitForTimeout(300);
  assert.equal(await h.panel.locator('[data-role="video-preview-open"]').isVisible(), true);
  assert.equal(await h.review().count(), 0);
  assert.equal(await h.player().count(), 0);
  assert.equal(await h.approve().count(), 0);
});

test("AC-13: a delayed review read for a replaced job never changes the current controls", async (t) => {
  const readyA = job({ id: jobId(641), state: "ready", error: null });
  const readyB = job({ id: jobId(642), state: "ready", error: null });
  let current = readyA;
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  let aReads = 0;
  const h = await openStudio(t, {
    previewView: view({ latest: readyA, lastReady: readyA }),
    previewReply: ({ method }) =>
      method === "GET" ? ok(view({ latest: current, lastReady: current })) : httpError(404),
    reviewReply: async ({ method, path }) => {
      if (method !== "GET") return httpError(404);
      if (path === reviewPath(jobId(641))) {
        aReads += 1;
        if (aReads === 2) {
          await gate;
          return ok(
            reviewFixture(jobId(641), {
              decision: { status: "Approved" },
              canDecide: false,
              canExport: true,
              blockedBy: null,
            }),
          );
        }
        return ok(reviewFixture(jobId(641)));
      }
      return ok(reviewFixture(jobId(642)));
    },
  });
  await h.openPreview();
  await h.waitReviewReady(jobId(641));
  await h.approve().click();
  await h.approveConfirm().waitFor();
  // A replacement cut supersedes A while A's refreshed review is still in flight.
  await h.refresh().click();
  await waitUntil(() => aReads === 2);
  current = readyB;
  await h.refresh().click();
  await h.waitReviewReady(jobId(642));
  await h.waitSettled();
  release();
  await h.page.waitForTimeout(300);
  assert.equal(await h.review().getAttribute("data-job-id"), jobId(642));
  assert.equal(await h.review().getAttribute("data-decision"), "");
  assert.equal(await h.review().getAttribute("data-blocked-by"), "");
  assert.equal(await h.approveConfirm().count(), 0, "the old confirmation is gone");
  assert.equal(await h.approve().isDisabled(), false);
});

// --- AC-14 ----------------------------------------------------------------

test("AC-14: a conflict preserves the unsaved editor text", async (t) => {
  const ready = job({ id: jobId(651), state: "ready", error: null });
  const h = await openStudio(t, {
    previewView: view({ latest: ready, lastReady: ready }),
    reviewReply: ({ method }) =>
      method === "GET" ? ok(reviewFixture(jobId(651))) : httpError(409),
  });
  const revisionPosts = [];
  h.page.on("request", (request) => {
    try {
      const url = new URL(request.url());
      if (
        request.method() === "POST" &&
        url.pathname.endsWith(`/outputs/Video/revisions`)
      ) {
        revisionPosts.push(url.pathname);
      }
    } catch {
      // Ignore unparseable request URLs.
    }
  });
  await h.openPreview();
  await h.waitReviewReady(jobId(651));
  await h.page.locator('[data-role="storyboard-scene-tab"][data-scene="Setup"]').click();
  await h.page.locator('[data-role="scene-line"]').fill("Unsaved line kept through conflict");
  await h.setMedia({ currentTime: 12.34, paused: false });
  await h.feedbackOpen().click();
  await h.feedbackNote().fill("Hold the result longer");
  await h.feedbackSubmit().click();
  const alert = h.reviewError();
  await alert.waitFor();
  assert.match(await alert.innerText(), /refused/i);
  assert.equal(
    await h.page.locator('[data-role="scene-line"]').inputValue(),
    "Unsaved line kept through conflict",
  );
  assert.equal(revisionPosts.length, 0, "no revision was saved by the conflict");
  assert.equal(h.previewPosts().length, 0);
});

// --- AC-15 ----------------------------------------------------------------

test("AC-15: failed feedback stays available only on the original job", async (t) => {
  const readyA = job({ id: jobId(661), state: "ready", error: null });
  const readyB = job({ id: jobId(662), state: "ready", error: null });
  let current = readyA;
  const h = await openStudio(t, {
    previewView: view({ latest: readyA, lastReady: readyA }),
    previewReply: ({ method }) =>
      method === "GET" ? ok(view({ latest: current, lastReady: current })) : httpError(404),
    reviewReply: ({ method, path }) => {
      if (method === "GET") {
        const job = path === reviewPath(jobId(661)) ? jobId(661) : jobId(662);
        return ok(reviewFixture(job));
      }
      return httpError(409);
    },
  });
  await h.openPreview();
  await h.waitReviewReady(jobId(661));
  await h.setMedia({ currentTime: 12.34, paused: false });
  await h.feedbackOpen().click();
  await h.feedbackNote().fill("  Keep this feedback  ");
  await h.feedbackSubmit().click();
  await h.reviewError().waitFor();
  // The failed feedback survives for the cut it was written against.
  assert.equal(await h.feedback().getAttribute("data-job-id"), jobId(661));
  assert.equal(await h.feedback().getAttribute("data-position-ms"), "12340");
  assert.equal(await h.feedbackNote().inputValue(), "  Keep this feedback  ");
  // Another ready cut becomes the displayed one.
  current = readyB;
  const getsBefore = h.reviewGets().length;
  await h.refresh().click();
  await waitUntil(() => h.reviewGets().length > getsBefore);
  await h.waitReviewReady(jobId(662));
  await h.waitSettled();
  assert.equal(await h.feedback().count(), 0, "the old feedback is not shown for the new cut");
  assert.equal(
    await h.panel.getByText("Keep this feedback").count(),
    0,
    "the failed note does not follow the new cut",
  );
  await h.waitApproveEnabled();
  assert.equal(await h.review().getAttribute("data-decision"), "");
  assert.equal(await h.reviewError().count(), 0);
});

// --- AC-15 (draft preservation) -------------------------------------------

test("AC-15: repeating Request changes never replaces the draft and cancelling approval recovers it", async (t) => {
  const ready = job({ id: jobId(671), state: "ready", error: null });
  const h = await openStudio(t, {
    previewView: view({ latest: ready, lastReady: ready }),
    reviewReply: ({ method }) =>
      method === "GET" ? ok(reviewFixture(jobId(671))) : httpError(404),
  });
  await h.openPreview();
  await h.waitReviewReady(jobId(671));
  await h.setMedia({ currentTime: 12.34, paused: false });
  await h.feedbackOpen().click();
  await h.feedback().waitFor();
  await h.feedbackNote().fill("  Keep this draft  ");
  assert.equal(await h.feedback().getAttribute("data-position-ms"), "12340");
  // The opener is disabled while its draft is open; even a forced attempt
  // cannot recapture the position or discard the note.
  assert.equal(await h.feedbackOpen().isDisabled(), true);
  await h.feedbackOpen().click({ force: true, timeout: 500 }).catch(() => {});
  await h.setMedia({ currentTime: 13, paused: false });
  await h.page.waitForTimeout(100);
  assert.equal(await h.feedback().getAttribute("data-position-ms"), "12340");
  assert.equal(await h.feedbackNote().inputValue(), "  Keep this draft  ");
  // Opening approval hides the draft; cancelling approval restores it exactly.
  await h.approve().click();
  await h.approveConfirm().waitFor();
  assert.equal(await h.feedback().count(), 0);
  await h.panel.locator('[data-role="video-preview-approve-cancel"]').click();
  await h.approveConfirm().waitFor({ state: "detached" });
  await h.feedback().waitFor();
  assert.equal(await h.feedback().getAttribute("data-position-ms"), "12340");
  assert.equal(await h.feedbackNote().inputValue(), "  Keep this draft  ");
  assert.equal(h.reviewPosts().length, 0, "no decision POST was sent");
});

// --- AC-5 (stale input reload) --------------------------------------------

test("AC-5: a failed input reload invalidates the review and disables decisions until confirmed", async (t) => {
  const ready = job({ id: jobId(672), state: "ready", error: null });
  let failGets = false;
  const snapshot = () => view({ latest: ready, lastReady: ready });
  const h = await openStudio(t, {
    previewView: snapshot(),
    previewReply: ({ method }) =>
      method !== "GET" ? httpError(404) : failGets ? httpError(503) : ok(snapshot()),
    reviewReply: ({ method }) =>
      method === "GET" ? ok(reviewFixture(jobId(672))) : httpError(404),
  });
  await h.openPreview();
  await h.waitReviewReady(jobId(672));
  assert.equal(await h.approve().isEnabled(), true);
  await h.setMedia({ currentTime: 12.34, paused: false });
  await h.feedbackOpen().click();
  await h.feedback().waitFor();
  await h.feedbackNote().fill("  Keep this draft  ");
  failGets = true;
  const previewGetsBefore = h.previewGets().length;
  await changeHookInput(h.page);
  await waitUntil(() => h.previewGets().length > previewGetsBefore);
  await h.waitSettled();
  await h.waitReviewFailed();
  // The unconfirmed snapshot cannot authorize decisions or a feedback write.
  assert.match(
    await h.panel.locator('[data-role="video-preview-problem"]').innerText(),
    /unconfirmed/i,
  );
  assert.equal(await h.approve().isDisabled(), true);
  assert.equal(await h.feedbackOpen().isDisabled(), true);
  assert.equal(await h.feedbackSubmit().isDisabled(), true);
  assert.equal(await h.panel.locator('[data-role="video-preview-download-video"]').isDisabled(), true);
  assert.equal(await h.player().isVisible(), true, "playback stays available");
  assert.equal(await h.feedback().count(), 1, "the feedback draft stays available");
  assert.equal(await h.feedbackNote().inputValue(), "  Keep this draft  ");
  assert.equal(h.reviewPosts().length, 0);
  // A confirmed refresh reloads both snapshot and matching review.
  failGets = false;
  const reviewGetsBefore = h.reviewGets().length;
  await h.refresh().click();
  await waitUntil(() => h.reviewGets().length > reviewGetsBefore);
  await h.waitReviewReady(jobId(672));
  await h.waitSettled();
  await h.waitApproveEnabled();
  assert.equal(await h.feedback().count(), 1, "the draft survives the confirmation");
  assert.equal(await h.feedbackNote().inputValue(), "  Keep this draft  ");
  assert.equal(await h.feedbackSubmit().isEnabled(), true);
});

// --- AC-11/12 (review write/read coordination) ----------------------------

test("AC-12: an input review read waits for a pending decision acknowledgement and keeps Approved", async (t) => {
  const ready = job({ id: jobId(681), state: "ready", error: null });
  const approved = reviewFixture(jobId(681), {
    decision: { status: "Approved" },
    canDecide: false,
    canExport: true,
    blockedBy: null,
  });
  const postStarted = Promise.withResolvers();
  const releasePost = Promise.withResolvers();
  let writeStarted = false;
  let committed = false;
  const unblocked = reviewFixture(jobId(681));
  const h = await openStudio(t, {
    previewView: view({ latest: ready, lastReady: ready }),
    previewReply: ({ method }) =>
      method === "GET" ? ok(view({ latest: ready, lastReady: ready })) : httpError(404),
    reviewReply: async ({ method }) => {
      if (method === "GET") {
        if (!committed && writeStarted) {
          // A read racing the pending write would observe the undecided cut;
          // it must not be issued while the write is pending and must never
          // settle after the acknowledgement to overwrite it.
          await new Promise(() => {});
        }
        return ok(committed ? approved : unblocked);
      }
      writeStarted = true;
      postStarted.resolve();
      await releasePost.promise;
      committed = true;
      return ok(approved, 201);
    },
  });
  await h.openPreview();
  await h.waitReviewReady(jobId(681));
  const initialGets = h.reviewGets().length;
  await h.approve().click();
  await h.approveConfirm().waitFor();
  await h.approveSubmit().click();
  await postStarted.promise;
  // The sibling input change reloads the snapshot while the write is pending.
  const previewGetsBefore = h.previewGets().length;
  await changeHookInput(h.page);
  await waitUntil(() => h.previewGets().length > previewGetsBefore);
  await h.waitSettled();
  await h.page.waitForTimeout(150);
  assert.equal(
    h.reviewGets().length,
    initialGets,
    "the input review read waits until the pending write settles",
  );
  releasePost.resolve();
  await waitUntil(() => committed === true);
  await h.waitDecision("Approved");
  await h.waitSettled();
  assert.equal(h.reviewGets().length, initialGets + 1);
  assert.equal(await h.approve().isDisabled(), true);
  assert.equal(await h.feedbackOpen().isDisabled(), true);
});

test("AC-12: a pending decision acknowledgement cannot re-enable a blocked cut after an input change", async (t) => {
  const ready = job({ id: jobId(682), state: "ready", error: null });
  const unblocked = reviewFixture(jobId(682));
  const staleApproved = reviewFixture(jobId(682), {
    decision: { status: "Approved" },
    canDecide: false,
    canExport: true,
    blockedBy: null,
  });
  const blocked = reviewFixture(jobId(682), {
    decision: { status: "Approved" },
    canDecide: false,
    canExport: false,
    blockedBy: "inputs",
  });
  const postStarted = Promise.withResolvers();
  const releasePost = Promise.withResolvers();
  let blockedNow = false;
  let releaseBlockedGet = null;
  const h = await openStudio(t, {
    previewView: view({ latest: ready, lastReady: ready }),
    previewReply: ({ method }) =>
      method === "GET" ? ok(view({ latest: ready, lastReady: ready })) : httpError(404),
    reviewReply: async ({ method }) => {
      if (method === "GET") {
        if (blockedNow) {
          await new Promise((resolve) => {
            releaseBlockedGet = resolve;
          });
          return ok(blocked);
        }
        return ok(unblocked);
      }
      postStarted.resolve();
      await releasePost.promise;
      return ok(staleApproved, 201);
    },
  });
  await h.openPreview();
  await h.waitReviewReady(jobId(682));
  await h.approve().click();
  await h.approveConfirm().waitFor();
  await h.approveSubmit().click();
  await postStarted.promise;
  blockedNow = true;
  const previewGetsBefore = h.previewGets().length;
  await changeHookInput(h.page);
  await waitUntil(() => h.previewGets().length > previewGetsBefore);
  await h.waitSettled();
  const reviewGetsBefore = h.reviewGets().length;
  await h.page.waitForTimeout(150);
  assert.equal(h.reviewGets().length, reviewGetsBefore, "no read while write pending");
  // The delayed acknowledgement must not restore the stale unblocked Approved.
  releasePost.resolve();
  await waitUntil(() => releaseBlockedGet !== null);
  assert.equal(await h.panel.locator('[data-role="video-preview-download-video"]').isDisabled(), true);
  assert.equal(await h.panel.locator('[data-role="video-preview-download-captions"]').isDisabled(), true);
  releaseBlockedGet();
  await h.waitReviewReady(jobId(682));
  await h.waitSettled();
  assert.equal(await h.review().getAttribute("data-decision"), "Approved");
  assert.equal(await h.review().getAttribute("data-blocked-by"), "inputs");
  assert.equal(await h.panel.locator('[data-role="video-preview-download-video"]').isDisabled(), true);
  assert.equal(await h.panel.locator('[data-role="video-preview-download-captions"]').isDisabled(), true);
  assert.equal(await h.approve().isDisabled(), true);
});

// --- AC-12 (failure locks survive input invalidation) ---------------------

test("AC-12: an unrelated input change keeps a recorded decision failure lock until a manual refresh", async (t) => {
  const readyJob = jobId(691);
  const ready = job({ id: readyJob, state: "ready", error: null });
  const snapshot = () => view({ latest: ready, lastReady: ready });
  const h = await openStudio(t, {
    previewView: snapshot(),
    previewReply: ({ method }) =>
      method === "GET" ? ok(snapshot()) : httpError(404),
    reviewReply: ({ method }) =>
      method === "GET" ? ok(reviewFixture(readyJob)) : httpError(409),
  });
  await h.openPreview();
  await h.waitReviewReady(readyJob);
  await h.approve().click();
  await h.approveConfirm().waitFor();
  await h.approveSubmit().click();
  await h.reviewError().waitFor();
  assert.match(await h.reviewError().innerText(), /refused/i);
  assert.equal(await h.approve().isDisabled(), true, "the conflict locks approval");
  assert.equal(await h.feedbackOpen().isDisabled(), true, "the conflict locks feedback");
  assert.equal(h.reviewPosts().length, 1);

  // A confirmed sibling input change reloads the snapshot and a fresh,
  // unblocked projection for the same cut, which must not clear the lock.
  const previewGetsBefore = h.previewGets().length;
  const reviewGetsBefore = h.reviewGets().length;
  await changeHookInput(h.page);
  await waitUntil(() => h.previewGets().length > previewGetsBefore);
  await waitUntil(() => h.reviewGets().length > reviewGetsBefore);
  await h.waitReviewReady(readyJob);
  await h.waitSettled();
  assert.match(
    await h.reviewError().innerText(),
    /refused/i,
    "the failure message survives the input reload",
  );
  assert.equal(await h.approve().isDisabled(), true, "approval stays locked");
  assert.equal(await h.feedbackOpen().isDisabled(), true, "feedback stays locked");
  // Even a forced activation sends no second decision while locked.
  await h.approve().click({ force: true, timeout: 500 }).catch(() => {});
  await h.page.waitForTimeout(150);
  assert.equal(h.reviewPosts().length, 1, "the retained lock refuses another write");

  // Only a successful manual refresh clears the lock and its message.
  const reviewGetsBeforeRefresh = h.reviewGets().length;
  await h.refresh().click();
  await waitUntil(() => h.reviewGets().length > reviewGetsBeforeRefresh);
  await h.waitReviewReady(readyJob);
  await h.waitSettled();
  await h.waitApproveEnabled();
  assert.equal(await h.reviewError().count(), 0);
  assert.equal(await h.feedbackOpen().isDisabled(), false);
});

test("AC-12: a conflict or uncertain decision settling after an input change still locks the displayed cut", async (t) => {
  const cases = [
    { name: "409", reply: () => httpError(409), pattern: /refused/i },
    {
      name: "malformed acknowledgement",
      reply: () => ({
        status: 201,
        contentType: "application/json",
        body: "not json",
      }),
      pattern: /could not be confirmed/i,
    },
  ];
  for (let index = 0; index < cases.length; index += 1) {
    const entry = cases[index];
    const readyJob = jobId(692 + index);
    const ready = job({ id: readyJob, state: "ready", error: null });
    const snapshot = () => view({ latest: ready, lastReady: ready });
    const postStarted = Promise.withResolvers();
    const releasePost = Promise.withResolvers();
    const h = await openStudio(t, {
      previewView: snapshot(),
      previewReply: ({ method }) =>
        method === "GET" ? ok(snapshot()) : httpError(404),
      reviewReply: async ({ method }) => {
        if (method === "GET") return ok(reviewFixture(readyJob));
        postStarted.resolve();
        await releasePost.promise;
        return entry.reply();
      },
    });
    await h.openPreview();
    await h.waitReviewReady(readyJob);
    await h.approve().click();
    await h.approveConfirm().waitFor();
    await h.approveSubmit().click();
    await postStarted.promise;

    // The unrelated input change invalidates the review generation while the
    // decision write is still pending; its eventual failure still applies.
    const previewGetsBefore = h.previewGets().length;
    await changeHookInput(h.page);
    await waitUntil(() => h.previewGets().length > previewGetsBefore);
    await h.waitSettled();
    const reviewGetsBefore = h.reviewGets().length;
    await h.page.waitForTimeout(150);
    assert.equal(
      h.reviewGets().length,
      reviewGetsBefore,
      `${entry.name}: the input read waits for the pending write`,
    );

    releasePost.resolve();
    await waitUntil(() => h.reviewGets().length > reviewGetsBefore);
    await h.waitReviewReady(readyJob);
    await h.waitSettled();
    assert.match(
      await h.reviewError().innerText(),
      entry.pattern,
      `${entry.name}: the failure message is retained over the fresh projection`,
    );
    assert.equal(
      await h.approve().isDisabled(),
      true,
      `${entry.name}: approval stays locked`,
    );
    assert.equal(
      await h.feedbackOpen().isDisabled(),
      true,
      `${entry.name}: feedback stays locked`,
    );
    assert.equal(h.reviewPosts().length, 1, `${entry.name}: one write only`);

    // A successful manual refresh clears the lock.
    const reviewGetsBeforeRefresh = h.reviewGets().length;
    await h.refresh().click();
    await waitUntil(() => h.reviewGets().length > reviewGetsBeforeRefresh);
    await h.waitReviewReady(readyJob);
    await h.waitSettled();
    await h.waitApproveEnabled();
    assert.equal(await h.reviewError().count(), 0, entry.name);
  }
});
