// Browser scenarios for US-006: download approved video and captions.
// An approved, still eligible cut exposes two labeled download controls under
// playback. Each export is fetched through its own Next rewrite, validated
// before a Blob is saved, and refused when the response or the cut is stale.
// The built Next app is compiled into a private copy that points at an
// isolated loopback API port, so both export rewrites are exercised for real.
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

const TOPIC = { id: id(11), title: "Cut export studio", format: "Video", style: "Color" };
const REV = revisionId(401);
const REVISION_VERSION = 2;

const A = assetId(1);
const B = assetId(2);
const C = assetId(3);
const D = assetId(4);
const E = assetId(5);
const W = assetId(9);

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
const FRAMES = 458;
const FPS = 30;
const MEDIA_DURATION = FRAMES / FPS;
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
const WEBVTT_BYTES = Buffer.from(WEBVTT, "utf8");
const VIDEO_BYTES = Buffer.concat([
  Buffer.from("veyra-synthetic-mp4-", "utf8"),
  Buffer.from(Array.from({ length: FRAMES }, (_, frame) => frame % 256)),
]);
// Playback fixtures are deliberately different from the export responses.
const PLAYBACK_VIDEO_BYTES = Buffer.from("playback-synthetic-only", "utf8");
const PLAYBACK_WEBVTT = "WEBVTT\n\n00:00:00.000 --> 00:00:03.000\nPlayback\n";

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

const approvedReview = (jobResource, over = {}) => ({
  topicId: TOPIC.id,
  revisionId: REV,
  jobId: jobResource,
  decision: { status: "Approved" },
  canDecide: false,
  canExport: true,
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
const binaryReply = (bytes, contentType, disposition) => ({
  status: 200,
  contentType,
  headers: {
    "Content-Disposition": disposition,
    "Cache-Control": "no-store",
    "Content-Length": String(bytes.length),
  },
  body: bytes,
});
const defaultExportReply = ({ job: jobResource, kind }) =>
  kind === "video"
    ? binaryReply(
        VIDEO_BYTES,
        "video/mp4",
        `attachment; filename="veyra-${jobResource}.mp4"`,
      )
    : binaryReply(
        WEBVTT_BYTES,
        "text/vtt; charset=utf-8",
        `attachment; filename="veyra-${jobResource}.vtt"`,
      );

const previewPath = (topicId = TOPIC.id, rev = REV) =>
  `/api/topics/${topicId}/outputs/Video/revisions/${rev}/previews`;
const reviewPath = (jobResource, topicId = TOPIC.id, rev = REV) =>
  `${previewPath(topicId, rev)}/${jobResource}/review`;
const exportPath = (kind, jobResource, topicId = TOPIC.id, rev = REV) =>
  `${previewPath(topicId, rev)}/${jobResource}/export/${kind}`;
const isPreviewPath = (pathname) =>
  /^\/api\/topics\/[^/]+\/outputs\/Video\/revisions\/[^/]+\/previews(?:\/[^/]+\/(?:video|captions))?$/.test(
    pathname,
  );
const isReviewPath = (pathname) =>
  /^\/api\/topics\/[^/]+\/outputs\/Video\/revisions\/[^/]+\/previews\/[^/]+\/review$/.test(
    pathname,
  );
const isExportPath = (pathname) =>
  /^\/api\/topics\/[^/]+\/outputs\/Video\/revisions\/[^/]+\/previews\/[^/]+\/export\/(?:video|captions)$/.test(
    pathname,
  );

const BLOCKERS = ["archived", "superseded", "evidence", "script", "inputs", "artifacts"];

// --- isolated loopback API for the real rewrite tests ---------------------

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
        reply = httpError(500);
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
  project = mkdtempSync(join(webRoot, ".next-cut-export-"));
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
    previewView = view(),
    previewReply: initialPreviewReply,
    reviewReply: initialReviewReply,
    exportReply: initialExportReply,
    exportThroughProxy = false,
    autoLoadMedia = true,
  } = options;
  const heads = new Map([
    [
      topic.id,
      {
        rev: REV,
        version: revisionVersion,
        style: boardStyle,
      },
    ],
  ]);
  let previewReply = initialPreviewReply ?? (() => ok(previewView));
  let reviewReply = initialReviewReply;
  let exportReply = initialExportReply;
  const previewLog = [];
  const reviewLog = [];
  const exportLog = [];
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
      const segments = url.pathname.split("/");
      const raw = request.postData() ?? "";

      if (isExportPath(url.pathname)) {
        const jobResource = segments[9];
        const kind = segments[11];
        exportLog.push({
          method,
          path: url.pathname,
          job: jobResource,
          kind,
          range: request.headers()["range"],
        });
        if (exportThroughProxy) {
          await route.continue();
          return;
        }
        let reply;
        try {
          reply = exportReply
            ? await exportReply({
                method,
                path: url.pathname,
                job: jobResource,
                kind,
                raw,
                headers: request.headers(),
              })
            : defaultExportReply({ job: jobResource, kind });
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
          // A superseded request may already have closed its connection.
        }
        return;
      }

      if (isReviewPath(url.pathname)) {
        reviewLog.push({ method, path: url.pathname, raw });
        let reply;
        try {
          const jobFromPath = segments[9];
          reply = reviewReply
            ? await reviewReply({ method, path: url.pathname, raw, job: jobFromPath })
            : method === "GET"
              ? ok(
                  approvedReview(jobFromPath, {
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
          // A superseded read may already have closed its connection.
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
              "Content-Range": `bytes 0-${PLAYBACK_VIDEO_BYTES.length - 1}/${PLAYBACK_VIDEO_BYTES.length}`,
              "Accept-Ranges": "bytes",
              "Cache-Control": "no-store",
            },
            body: PLAYBACK_VIDEO_BYTES,
          });
          return;
        }
        if (/\/previews\/[^/]+\/captions$/.test(url.pathname)) {
          await fulfill(route, {
            status: 200,
            contentType: "text/vtt; charset=utf-8",
            headers: { "Cache-Control": "no-store" },
            body: PLAYBACK_WEBVTT,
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
          // A superseded read may already have closed its connection.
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

  if (await detail.evaluate((el) => el.hasAttribute("open"))) {
    await detail.getByRole("button", { name: "Close", exact: true }).click();
    await page.waitForFunction(
      () => !document.querySelector('[data-role="topic-detail"]')?.hasAttribute("open"),
    );
  }
  await page
    .locator(`[data-topic-id="${topic.id}"]`)
    .getByRole("button", { name: /^Open / })
    .click();
  await detail.waitFor();
  await detail.getByRole("button", { name: "Outputs", exact: true }).click();
  await page.locator('[data-role="saved-review"]').waitFor();
  await panel.waitFor();

  const previewGets = () =>
    previewLog.filter(
      (entry) =>
        entry.method === "GET" &&
        entry.path === previewPath(topic.id, heads.get(topic.id).rev),
    );
  const reviewGets = () => reviewLog.filter((entry) => entry.method === "GET");
  const exportGets = () => exportLog.filter((entry) => entry.method === "GET");

  return {
    page,
    detail,
    panel,
    previewLog,
    reviewLog,
    exportLog,
    previewGets,
    reviewGets,
    exportGets,
    setPreviewReply(next) {
      previewReply = next;
    },
    setReviewReply(next) {
      reviewReply = next;
    },
    setExportReply(next) {
      exportReply = next;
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
    refresh: () => panel.locator('[data-role="video-preview-refresh"]'),
    player: () => panel.locator('[data-role="video-preview-player"]'),
    captions: () => panel.locator('[data-role="video-preview-captions"]'),
    review: () => panel.locator('[data-role="video-preview-review"]'),
    downloadVideo: () =>
      panel.locator('[data-role="video-preview-download-video"]'),
    downloadCaptions: () =>
      panel.locator('[data-role="video-preview-download-captions"]'),
    exportError: () => panel.locator('[data-role="video-preview-export-error"]'),
    mediaState: () =>
      page.evaluate(() => ({
        currentTime: window.__veyraMedia.currentTime,
        paused: window.__veyraMedia.paused,
        loaded: window.__veyraMedia.loaded,
      })),
    waitMedia: () =>
      page.waitForFunction(() => window.__veyraMedia?.loaded === true),
    waitSettled: () =>
      page.waitForFunction(
        () => document.querySelector('[data-role="video-preview-pending"]') === null,
      ),
    waitReviewReady: (expectedJob = null) =>
      page.waitForFunction(
        (jobResource) => {
          const el = document.querySelector('[data-role="video-preview-review"]');
          return (
            el !== null &&
            el.dataset.state === "ready" &&
            (jobResource === null || el.dataset.jobId === jobResource)
          );
        },
        expectedJob,
      ),
    waitReviewFailed: () =>
      page.waitForFunction(() => {
        const el = document.querySelector('[data-role="video-preview-review"]');
        return el !== null && el.dataset.state === "failed";
      }),
    waitExportEnabled: () =>
      page.waitForFunction(
        () => {
          const video = document.querySelector(
            '[data-role="video-preview-download-video"]',
          );
          const captions = document.querySelector(
            '[data-role="video-preview-download-captions"]',
          );
          return (
            video !== null &&
            captions !== null &&
            !video.disabled &&
            !captions.disabled
          );
        },
        null,
        { timeout: 6000 },
      ),
    waitExportDisabled: () =>
      page.waitForFunction(() => {
        const video = document.querySelector(
          '[data-role="video-preview-download-video"]',
        );
        const captions = document.querySelector(
          '[data-role="video-preview-download-captions"]',
        );
        return (
          video !== null &&
          captions !== null &&
          video.disabled &&
          captions.disabled
        );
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

async function openApproved(t, { jobValue = jobId(701), studio = {} } = {}) {
  const ready = job({ id: jobValue, state: "ready", error: null });
  const h = await openStudio(t, {
    previewView: view({ latest: ready, lastReady: ready }),
    ...studio,
  });
  await h.openPreview();
  await h.waitReviewReady(jobValue);
  await h.waitExportEnabled();
  return { h, ready };
}

function collectDownloads(page) {
  const downloads = [];
  page.on("download", (download) => downloads.push(download));
  return downloads;
}

async function clickAndDownload(page, button) {
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    button.click(),
  ]);
  return download;
}

async function downloadBytes(download) {
  const stream = await download.createReadStream();
  const chunks = [];
  for await (const chunk of stream) chunks.push(chunk);
  return Buffer.concat(chunks);
}

// --- AC-1 -----------------------------------------------------------------

test("AC-1: an approved eligible review exposes separate MP4 and caption download controls", async (t) => {
  const { h, ready } = await openApproved(t, { jobValue: jobId(701) });
  assert.equal(await h.review().getAttribute("data-job-id"), ready.id);
  assert.equal(await h.review().getAttribute("data-decision"), "Approved");
  assert.equal(await h.review().getAttribute("data-can-export"), "true");
  assert.equal(await h.review().getAttribute("data-blocked-by"), "");
  assert.equal(await h.player().isVisible(), true);
  const video = h.downloadVideo();
  const captions = h.downloadCaptions();
  assert.equal(await video.count(), 1);
  assert.equal(await captions.count(), 1);
  assert.equal(await video.isVisible(), true);
  assert.equal(await captions.isVisible(), true);
  assert.equal(await video.isEnabled(), true);
  assert.equal(await captions.isEnabled(), true);
  const videoLabel = (await video.innerText()).trim();
  const captionLabel = (await captions.innerText()).trim();
  assert.ok(videoLabel.length > 0, "the MP4 button has a label");
  assert.ok(captionLabel.length > 0, "the caption button has a label");
  assert.notEqual(videoLabel, captionLabel, "the two downloads are separate controls");
  assert.match(videoLabel, /mp4/i);
  assert.match(captionLabel, /caption/i);
  const exportsBelowPlayer = await h.page.evaluate(() => {
    const player = document.querySelector('[data-role="video-preview-player"]');
    const controls = document.querySelector('[data-role="video-preview-download-video"]');
    if (player === null || controls === null) return false;
    return Boolean(
      player.compareDocumentPosition(controls) & Node.DOCUMENT_POSITION_FOLLOWING,
    );
  });
  assert.equal(exportsBelowPlayer, true, "download controls sit below playback");
});

test("AC-1: an undecided or changes-requested cut disables both downloads", async (t) => {
  const ready = job({ id: jobId(702), state: "ready", error: null });
  let review = {
    topicId: TOPIC.id,
    revisionId: REV,
    jobId: ready.id,
    decision: null,
    canDecide: true,
    canExport: false,
    blockedBy: null,
  };
  const h = await openStudio(t, {
    previewView: view({ latest: ready, lastReady: ready }),
    reviewReply: ({ method, job: jobResource }) =>
      method === "GET"
        ? ok({ ...review, jobId: jobResource })
        : httpError(404),
  });
  await h.openPreview();
  await h.waitReviewReady(ready.id);
  await h.waitMedia();
  await h.waitExportDisabled();
  assert.equal(await h.downloadVideo().isDisabled(), true);
  assert.equal(await h.downloadCaptions().isDisabled(), true);

  review = {
    ...review,
    decision: { status: "Changes requested", positionMs: 12340, note: "Hold" },
    canDecide: false,
    canExport: false,
  };
  const getsBefore = h.reviewGets().length;
  await h.refresh().click();
  await waitUntil(() => h.reviewGets().length > getsBefore);
  await h.waitReviewReady(ready.id);
  await h.waitExportDisabled();
  assert.equal(await h.downloadVideo().isDisabled(), true);
  assert.equal(await h.downloadCaptions().isDisabled(), true);
});

// --- AC-2 -----------------------------------------------------------------

test("AC-2: a blocked approval disables both downloads", async (t) => {
  const ready = job({ id: jobId(711), state: "ready", error: null });
  let blocker = BLOCKERS[0];
  const h = await openStudio(t, {
    previewView: view({ latest: ready, lastReady: ready }),
    reviewReply: ({ method, job: jobResource }) =>
      method === "GET"
        ? ok(
            approvedReview(jobResource, {
              decision: { status: "Approved" },
              canDecide: false,
              canExport: false,
              blockedBy: blocker,
            }),
          )
        : httpError(404),
  });
  await h.openPreview();
  await h.waitReviewReady(ready.id);
  await h.waitMedia();
  assert.equal(await h.downloadVideo().count(), 1);
  assert.equal(await h.downloadCaptions().count(), 1);
  for (let index = 0; index < BLOCKERS.length; index += 1) {
    blocker = BLOCKERS[index];
    if (index > 0) {
      const getsBefore = h.reviewGets().length;
      await h.refresh().click();
      await waitUntil(() => h.reviewGets().length > getsBefore);
      await h.waitReviewReady(ready.id);
    }
    await h.waitSettled();
    assert.equal(
      await h.review().getAttribute("data-blocked-by"),
      blocker,
      `review names the ${blocker} blocker`,
    );
    await h.waitExportDisabled();
    assert.equal(await h.downloadVideo().isDisabled(), true, `${blocker} disables MP4`);
    assert.equal(
      await h.downloadCaptions().isDisabled(),
      true,
      `${blocker} disables captions`,
    );
  }
  const before = h.exportLog.length;
  await h.downloadVideo().click({ force: true, timeout: 500 }).catch(() => {});
  await h.downloadCaptions().click({ force: true, timeout: 500 }).catch(() => {});
  assert.equal(h.exportLog.length, before, "a blocked cut requests nothing");
});

// --- AC-3 -----------------------------------------------------------------

test("AC-3: a mismatched review identity never enables download", async (t) => {
  const ready = job({ id: jobId(721), state: "ready", error: null });
  const mismatches = [
    ["topic", { topicId: id(98) }],
    ["revision", { revisionId: revisionId(999) }],
    ["job", { jobId: jobId(999) }],
  ];
  let index = 0;
  const h = await openStudio(t, {
    previewView: view({ latest: ready, lastReady: ready }),
    reviewReply: ({ method, job: jobResource }) =>
      method === "GET"
        ? ok(approvedReview(jobResource, mismatches[index][1]))
        : httpError(404),
  });
  for (index = 0; index < mismatches.length; index += 1) {
    if (index === 0) {
      await h.openPreview();
    } else {
      const getsBefore = h.reviewGets().length;
      await h.refresh().click();
      await waitUntil(() => h.reviewGets().length > getsBefore);
    }
    await h.waitReviewFailed();
    await h.waitSettled();
    assert.equal(
      await h.review().getAttribute("data-state"),
      "failed",
      `${mismatches[index][0]} mismatch is refused`,
    );
    await h.waitExportDisabled();
    assert.equal(await h.downloadVideo().isDisabled(), true);
    assert.equal(await h.downloadCaptions().isDisabled(), true);
  }
  assert.equal(h.exportLog.length, 0, "no export is requested for a mismatched review");
});

test("AC-3: inconsistent review flags never enable download", async (t) => {
  const ready = job({ id: jobId(722), state: "ready", error: null });
  let fixture = approvedReview(ready.id, { canDecide: true, canExport: true });
  const h = await openStudio(t, {
    previewView: view({ latest: ready, lastReady: ready }),
    reviewReply: ({ method, job: jobResource }) =>
      method === "GET" ? ok({ ...fixture, jobId: jobResource }) : httpError(404),
  });
  await h.openPreview();
  await h.waitReviewFailed();
  await h.waitSettled();
  await h.waitExportDisabled();
  assert.equal(await h.downloadVideo().isDisabled(), true);
  assert.equal(await h.downloadCaptions().isDisabled(), true);
  // A blocked cut cannot also advertise a capability flag.
  fixture = approvedReview(ready.id, {
    canDecide: true,
    canExport: true,
    blockedBy: "archived",
  });
  const getsBefore = h.reviewGets().length;
  await h.refresh().click();
  await waitUntil(() => h.reviewGets().length > getsBefore);
  await h.waitReviewFailed();
  await h.waitSettled();
  await h.waitExportDisabled();
  assert.equal(h.exportLog.length, 0);
});

// --- AC-4 -----------------------------------------------------------------

test("AC-4: clicking MP4 forwards one GET through the video export rewrite for the displayed job", async (t) => {
  const jobValue = jobId(731);
  const ready = job({ id: jobValue, state: "ready", error: null });
  apiLog = [];
  apiReply = ({ method, path }) => {
    if (
      method === "GET" &&
      path ===
        `/topics/${TOPIC.id}/outputs/Video/revisions/${REV}/previews/${jobValue}/export/video`
    ) {
      return {
        status: 200,
        headers: {
          "Content-Type": "video/mp4",
          "Content-Disposition": `attachment; filename="veyra-${jobValue}.mp4"`,
          "Cache-Control": "no-store",
        },
        body: VIDEO_BYTES,
      };
    }
    return httpError(404);
  };
  const h = await openStudio(t, {
    previewView: view({ latest: ready, lastReady: ready }),
    exportThroughProxy: true,
  });
  await h.openPreview();
  await h.waitReviewReady(jobValue);
  await h.waitExportEnabled();
  const download = await clickAndDownload(h.page, h.downloadVideo());
  assert.equal(download.suggestedFilename(), `veyra-${jobValue}.mp4`);
  await waitUntil(() =>
    apiLog.some(
      (entry) =>
        entry.path ===
        `/topics/${TOPIC.id}/outputs/Video/revisions/${REV}/previews/${jobValue}/export/video`,
    ),
  );
  const forwarded = apiLog.filter(
    (entry) =>
      entry.path ===
      `/topics/${TOPIC.id}/outputs/Video/revisions/${REV}/previews/${jobValue}/export/video`,
  );
  assert.equal(forwarded.length, 1, "the rewritten API saw one video export GET");
  assert.equal(forwarded[0].method, "GET");
  assert.equal(forwarded[0].headers.range, undefined, "exports never send Range");
  assert.equal(
    apiLog.filter((entry) => entry.path.includes("/export/")).length,
    1,
    "no other export route was requested",
  );
  const browserGets = h.exportGets();
  assert.equal(browserGets.length, 1);
  assert.equal(browserGets[0].path, exportPath("video", jobValue));
});

// --- AC-5 -----------------------------------------------------------------

test("AC-5: clicking captions forwards one GET through the caption export rewrite for the same job", async (t) => {
  const jobValue = jobId(741);
  const ready = job({ id: jobValue, state: "ready", error: null });
  apiLog = [];
  apiReply = ({ method, path }) => {
    if (
      method === "GET" &&
      path ===
        `/topics/${TOPIC.id}/outputs/Video/revisions/${REV}/previews/${jobValue}/export/captions`
    ) {
      return {
        status: 200,
        headers: {
          "Content-Type": "text/vtt; charset=utf-8",
          "Content-Disposition": `attachment; filename="veyra-${jobValue}.vtt"`,
          "Cache-Control": "no-store",
        },
        body: WEBVTT_BYTES,
      };
    }
    return httpError(404);
  };
  const h = await openStudio(t, {
    previewView: view({ latest: ready, lastReady: ready }),
    exportThroughProxy: true,
  });
  await h.openPreview();
  await h.waitReviewReady(jobValue);
  await h.waitExportEnabled();
  const download = await clickAndDownload(h.page, h.downloadCaptions());
  assert.equal(download.suggestedFilename(), `veyra-${jobValue}.vtt`);
  await waitUntil(() =>
    apiLog.some(
      (entry) =>
        entry.path ===
        `/topics/${TOPIC.id}/outputs/Video/revisions/${REV}/previews/${jobValue}/export/captions`,
    ),
  );
  const forwarded = apiLog.filter(
    (entry) =>
      entry.path ===
      `/topics/${TOPIC.id}/outputs/Video/revisions/${REV}/previews/${jobValue}/export/captions`,
  );
  assert.equal(forwarded.length, 1, "the rewritten API saw one caption export GET");
  assert.equal(forwarded[0].method, "GET");
  assert.equal(forwarded[0].headers.range, undefined, "exports never send Range");
  assert.equal(
    apiLog.filter((entry) => entry.path.includes("/export/")).length,
    1,
    "no other export route was requested",
  );
  const browserGets = h.exportGets();
  assert.equal(browserGets.length, 1);
  assert.equal(browserGets[0].path, exportPath("captions", jobValue));
});

// --- AC-6 -----------------------------------------------------------------

test("AC-6: the saved MP4 matches the synthetic video bytes", async (t) => {
  const { h, ready } = await openApproved(t, { jobValue: jobId(751) });
  const download = await clickAndDownload(h.page, h.downloadVideo());
  const saved = await downloadBytes(download);
  assert.deepEqual(saved, VIDEO_BYTES);
  assert.equal(saved.equals(PLAYBACK_VIDEO_BYTES), false, "the full export is not the playback range");
  assert.equal(h.exportGets().length, 1);
  assert.equal(h.exportGets()[0].path, exportPath("video", ready.id));
  assert.equal(h.exportGets()[0].range, undefined);
});

// --- AC-7 -----------------------------------------------------------------

test("AC-7: the saved WebVTT matches the synthetic caption bytes", async (t) => {
  const { h, ready } = await openApproved(t, { jobValue: jobId(761) });
  const download = await clickAndDownload(h.page, h.downloadCaptions());
  const saved = await downloadBytes(download);
  assert.deepEqual(saved, WEBVTT_BYTES);
  assert.equal(saved.toString("utf8"), WEBVTT);
  assert.equal(h.exportGets().length, 1);
  assert.equal(h.exportGets()[0].path, exportPath("captions", ready.id));
});

// --- AC-8 -----------------------------------------------------------------

test("AC-8: both suggested filenames use the same job UUID with the specified extensions", async (t) => {
  const jobValue = jobId(771);
  const { h } = await openApproved(t, { jobValue });
  const video = await clickAndDownload(h.page, h.downloadVideo());
  await h.waitExportEnabled();
  const captions = await clickAndDownload(h.page, h.downloadCaptions());
  assert.equal(video.suggestedFilename(), `veyra-${jobValue}.mp4`);
  assert.equal(captions.suggestedFilename(), `veyra-${jobValue}.vtt`);
  assert.match(video.suggestedFilename(), new RegExp(`veyra-${jobValue}\\.mp4$`));
  assert.match(captions.suggestedFilename(), new RegExp(`veyra-${jobValue}\\.vtt$`));
  assert.equal(h.exportLog.length, 2);
  assert.deepEqual(
    h.exportLog.map((entry) => entry.job),
    [jobValue, jobValue],
  );
});

// --- AC-9 -----------------------------------------------------------------

test("AC-9: each successful download releases its object URL after use", async (t) => {
  const { h } = await openApproved(t, { jobValue: jobId(781) });
  await h.page.evaluate(() => {
    const created = [];
    const revoked = [];
    const createObjectURL = URL.createObjectURL.bind(URL);
    const revokeObjectURL = URL.revokeObjectURL.bind(URL);
    URL.createObjectURL = (blob) => {
      const url = createObjectURL(blob);
      created.push(url);
      return url;
    };
    URL.revokeObjectURL = (url) => {
      revoked.push(url);
      return revokeObjectURL(url);
    };
    window.__veyraDownloadUrls = { created, revoked };
  });
  const first = await clickAndDownload(h.page, h.downloadVideo());
  assert.equal((await downloadBytes(first)).byteLength > 0, true);
  await waitUntil(async () => {
    const state = await h.page.evaluate(() => window.__veyraDownloadUrls);
    return state.created.length === 1 && state.revoked.length === 1;
  });
  let state = await h.page.evaluate(() => window.__veyraDownloadUrls);
  assert.equal(state.created.length, 1);
  assert.deepEqual(state.revoked, state.created, "the video object URL is released");
  await h.waitExportEnabled();
  const second = await clickAndDownload(h.page, h.downloadCaptions());
  assert.equal((await downloadBytes(second)).byteLength > 0, true);
  await waitUntil(async () => {
    const current = await h.page.evaluate(() => window.__veyraDownloadUrls);
    return current.created.length === 2 && current.revoked.length === 2;
  });
  state = await h.page.evaluate(() => window.__veyraDownloadUrls);
  assert.equal(state.created.length, 2);
  assert.deepEqual(state.revoked, state.created, "the caption object URL is released");
});

// --- AC-10 ----------------------------------------------------------------

test("AC-10: an error body, redirect, wrong MIME, wrong filename or empty success produces no download", async (t) => {
  const cases = [
    {
      name: "an error body",
      reply: ({ job: jobResource }) => ({
        status: 409,
        contentType: "application/json",
        headers: {
          "Content-Disposition": `attachment; filename="veyra-${jobResource}.mp4"`,
          "Cache-Control": "no-store",
        },
        body: JSON.stringify({ ret: -409, data: null }),
      }),
    },
    {
      name: "a redirect",
      reply: ({ job: jobResource }) => ({
        status: 302,
        contentType: "video/mp4",
        headers: {
          Location: "/api/topics/redirected",
          "Content-Disposition": `attachment; filename="veyra-${jobResource}.mp4"`,
        },
        body: "redirected",
      }),
    },
    {
      name: "a wrong MIME",
      reply: ({ job: jobResource }) =>
        binaryReply(
          VIDEO_BYTES,
          "application/json",
          `attachment; filename="veyra-${jobResource}.mp4"`,
        ),
    },
    {
      name: "a wrong filename",
      reply: () =>
        binaryReply(
          VIDEO_BYTES,
          "video/mp4",
          `attachment; filename="veyra-${jobId(999)}.mp4"`,
        ),
    },
    {
      name: "an empty success",
      reply: ({ job: jobResource }) =>
        binaryReply(
          Buffer.alloc(0),
          "video/mp4",
          `attachment; filename="veyra-${jobResource}.mp4"`,
        ),
    },
  ];
  for (let index = 0; index < cases.length; index += 1) {
    const entry = cases[index];
    await t.test(entry.name, async (st) => {
      const { h } = await openApproved(st, {
        jobValue: jobId(790 + index),
        studio: {
          exportReply: (request) => entry.reply(request),
        },
      });
      const downloads = collectDownloads(h.page);
      await h.downloadVideo().click();
      const alert = h.exportError();
      await alert.waitFor();
      assert.ok((await alert.innerText()).trim().length > 0, "the failure is shown");
      await h.page.waitForTimeout(250);
      assert.equal(downloads.length, 0, `${entry.name} saves no file`);
      assert.equal(h.exportGets().length, 1);
    });
  }
});

// --- AC-11 ----------------------------------------------------------------

test("AC-11: a caption conflict after a successful video download disables further exports until refreshed", async (t) => {
  const jobValue = jobId(801);
  const ready = job({ id: jobValue, state: "ready", error: null });
  let captionsConflict = true;
  const h = await openStudio(t, {
    previewView: view({ latest: ready, lastReady: ready }),
    reviewReply: ({ method, job: jobResource }) =>
      method === "GET" ? ok(approvedReview(jobResource)) : httpError(404),
    exportReply: ({ job: jobResource, kind }) => {
      if (kind === "video") return defaultExportReply({ job: jobResource, kind });
      return captionsConflict ? httpError(409) : defaultExportReply({ job: jobResource, kind });
    },
  });
  await h.openPreview();
  await h.waitReviewReady(jobValue);
  await h.waitExportEnabled();
  const downloads = collectDownloads(h.page);
  const video = await clickAndDownload(h.page, h.downloadVideo());
  assert.deepEqual(await downloadBytes(video), VIDEO_BYTES);

  await h.downloadCaptions().click();
  const alert = h.exportError();
  await alert.waitFor();
  assert.match(await alert.innerText(), /refresh preview/i);
  await h.waitExportDisabled();
  assert.equal(await h.downloadVideo().isDisabled(), true);
  assert.equal(await h.downloadCaptions().isDisabled(), true);
  // No further export is sent while the conflict stands.
  const before = h.exportLog.length;
  await h.downloadVideo().click({ force: true, timeout: 500 }).catch(() => {});
  assert.equal(h.exportLog.length, before, "the lock refuses another export");
  await h.page.waitForTimeout(250);
  assert.equal(downloads.length, 1, "only the successful video produced a file");

  // An explicit manual refresh reads the approved review again and re-enables.
  captionsConflict = false;
  const getsBefore = h.reviewGets().length;
  await h.refresh().click();
  await waitUntil(() => h.reviewGets().length > getsBefore);
  await h.waitReviewReady(jobValue);
  await h.waitExportEnabled();
  assert.equal(await h.exportError().count(), 0);
  const captions = await clickAndDownload(h.page, h.downloadCaptions());
  assert.deepEqual(await downloadBytes(captions), WEBVTT_BYTES);
});

test("AC-11: an unrelated input change keeps an export failure lock until a manual refresh", async (t) => {
  const jobValue = jobId(802);
  const ready = job({ id: jobValue, state: "ready", error: null });
  const snapshot = () => view({ latest: ready, lastReady: ready });
  let captionsConflict = true;
  const h = await openStudio(t, {
    previewView: snapshot(),
    previewReply: ({ method }) =>
      method === "GET" ? ok(snapshot()) : httpError(404),
    reviewReply: ({ method, job: jobResource }) =>
      method === "GET" ? ok(approvedReview(jobResource)) : httpError(404),
    exportReply: ({ job: jobResource, kind }) => {
      if (kind === "captions" && captionsConflict) return httpError(409);
      return defaultExportReply({ job: jobResource, kind });
    },
  });
  await h.openPreview();
  await h.waitReviewReady(jobValue);
  await h.waitExportEnabled();
  await h.downloadCaptions().click();
  const alert = h.exportError();
  await alert.waitFor();
  assert.match(await alert.innerText(), /refresh preview/i);
  await h.waitExportDisabled();

  // A confirmed sibling input change reloads the snapshot and a fresh
  // approved projection for the same cut without clearing the export lock.
  const previewGetsBefore = h.previewGets().length;
  const reviewGetsBefore = h.reviewGets().length;
  await changeHookInput(h.page);
  await waitUntil(() => h.previewGets().length > previewGetsBefore);
  await waitUntil(() => h.reviewGets().length > reviewGetsBefore);
  await h.waitReviewReady(jobValue);
  await h.waitSettled();
  assert.equal(await h.downloadVideo().isDisabled(), true, "video stays locked");
  assert.equal(await h.downloadCaptions().isDisabled(), true, "captions stay locked");
  assert.match(
    await h.exportError().innerText(),
    /refresh preview/i,
    "the failure message survives the input reload",
  );
  // Even a forced activation sends no export while locked.
  const exportGetsBefore = h.exportGets().length;
  await h.downloadVideo().click({ force: true, timeout: 500 }).catch(() => {});
  await h.page.waitForTimeout(150);
  assert.equal(
    h.exportGets().length,
    exportGetsBefore,
    "the retained lock refuses another export",
  );

  // Only a successful manual refresh clears the lock and its message.
  captionsConflict = false;
  const reviewGetsBeforeRefresh = h.reviewGets().length;
  await h.refresh().click();
  await waitUntil(() => h.reviewGets().length > reviewGetsBeforeRefresh);
  await h.waitReviewReady(jobValue);
  await h.waitSettled();
  await h.waitExportEnabled();
  assert.equal(await h.exportError().count(), 0);
  const captions = await clickAndDownload(h.page, h.downloadCaptions());
  assert.deepEqual(await downloadBytes(captions), WEBVTT_BYTES);
});

// --- AC-12 (pending exports across input changes) --------------------------

test("AC-12: an input change cancels a pending download without locking a fresh eligible cut", async (t) => {
  const jobValue = jobId(803);
  const ready = job({ id: jobValue, state: "ready", error: null });
  const snapshot = () => view({ latest: ready, lastReady: ready });
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const h = await openStudio(t, {
    previewView: snapshot(),
    previewReply: ({ method }) =>
      method === "GET" ? ok(snapshot()) : httpError(404),
    reviewReply: ({ method, job: jobResource }) =>
      method === "GET" ? ok(approvedReview(jobResource)) : httpError(404),
    exportReply: async ({ job: jobResource, kind }) => {
      if (jobResource === jobValue && kind === "video") {
        await gate;
      }
      return defaultExportReply({ job: jobResource, kind });
    },
  });
  const downloads = collectDownloads(h.page);
  await h.openPreview();
  await h.waitReviewReady(jobValue);
  await h.waitExportEnabled();
  await h.downloadVideo().click();
  await waitUntil(() =>
    h.exportLog.some((entry) => entry.job === jobValue && entry.kind === "video"),
  );
  // The input change cancels the export that was approved for the old inputs.
  const previewGetsBefore = h.previewGets().length;
  const reviewGetsBefore = h.reviewGets().length;
  await changeHookInput(h.page);
  await waitUntil(() => h.previewGets().length > previewGetsBefore);
  await waitUntil(() => h.reviewGets().length > reviewGetsBefore);
  await h.waitReviewReady(jobValue);
  await h.waitSettled();
  release();
  await h.page.waitForTimeout(300);
  assert.equal(downloads.length, 0, "the cancelled download saved no file");
  assert.equal(
    await h.exportError().count(),
    0,
    "cancellation is not a failure lock",
  );
  await h.waitExportEnabled();
});

// --- AC-12 ----------------------------------------------------------------

test("AC-12: a delayed download response after a job switch produces no file", async (t) => {
  const readyA = job({ id: jobId(811), state: "ready", error: null });
  const readyB = job({ id: jobId(812), state: "ready", error: null });
  let current = readyA;
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const h = await openStudio(t, {
    previewView: view({ latest: readyA, lastReady: readyA }),
    previewReply: ({ method }) =>
      method === "GET" ? ok(view({ latest: current, lastReady: current })) : httpError(404),
    reviewReply: ({ method, job: jobResource }) =>
      method === "GET" ? ok(approvedReview(jobResource)) : httpError(404),
    exportReply: async ({ job: jobResource, kind }) => {
      if (jobResource === readyA.id && kind === "video") {
        await gate;
        return defaultExportReply({ job: jobResource, kind });
      }
      return defaultExportReply({ job: jobResource, kind });
    },
  });
  const downloads = collectDownloads(h.page);
  await h.openPreview();
  await h.waitReviewReady(readyA.id);
  await h.waitExportEnabled();
  await h.downloadVideo().click();
  await waitUntil(() => h.exportLog.some((entry) => entry.job === readyA.id));
  // A newer ready cut replaces A while A's download is still unanswered.
  current = readyB;
  await h.refresh().click();
  await h.waitReviewReady(readyB.id);
  await h.waitSettled();
  await h.waitExportEnabled();
  release();
  await h.page.waitForTimeout(300);
  assert.equal(downloads.length, 0, "the stale A response saved no file");
  assert.equal(await h.exportError().count(), 0, "the new cut shows no stale error");
  assert.equal(await h.review().getAttribute("data-job-id"), readyB.id);
});

test("AC-12: a stale second download is refused after a successful first download and a job switch", async (t) => {
  const readyA = job({ id: jobId(821), state: "ready", error: null });
  const readyB = job({ id: jobId(822), state: "ready", error: null });
  let current = readyA;
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const h = await openStudio(t, {
    previewView: view({ latest: readyA, lastReady: readyA }),
    previewReply: ({ method }) =>
      method === "GET" ? ok(view({ latest: current, lastReady: current })) : httpError(404),
    reviewReply: ({ method, job: jobResource }) =>
      method === "GET" ? ok(approvedReview(jobResource)) : httpError(404),
    exportReply: async ({ job: jobResource, kind }) => {
      if (jobResource === readyA.id && kind === "captions") {
        await gate;
      }
      return defaultExportReply({ job: jobResource, kind });
    },
  });
  const downloads = collectDownloads(h.page);
  await h.openPreview();
  await h.waitReviewReady(readyA.id);
  await h.waitExportEnabled();
  const first = await clickAndDownload(h.page, h.downloadVideo());
  assert.deepEqual(await downloadBytes(first), VIDEO_BYTES);
  await h.waitExportEnabled();
  // Start the second export and switch the displayed cut before it answers.
  await h.downloadCaptions().click();
  await waitUntil(() =>
    h.exportLog.some((entry) => entry.job === readyA.id && entry.kind === "captions"),
  );
  current = readyB;
  await h.refresh().click();
  await h.waitReviewReady(readyB.id);
  await h.waitSettled();
  await h.waitExportEnabled();
  release();
  await h.page.waitForTimeout(300);
  assert.equal(downloads.length, 1, "only the first download saved a file");
  assert.equal(await h.exportError().count(), 0);
});

// --- AC-13 ----------------------------------------------------------------

test("AC-13: repeated clicks while a download is pending produce one request", async (t) => {
  const jobValue = jobId(831);
  const ready = job({ id: jobValue, state: "ready", error: null });
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  let requests = 0;
  const h = await openStudio(t, {
    previewView: view({ latest: ready, lastReady: ready }),
    reviewReply: ({ method, job: jobResource }) =>
      method === "GET" ? ok(approvedReview(jobResource)) : httpError(404),
    exportReply: async ({ job: jobResource, kind }) => {
      requests += 1;
      await gate;
      return defaultExportReply({ job: jobResource, kind });
    },
  });
  const downloads = collectDownloads(h.page);
  await h.openPreview();
  await h.waitReviewReady(jobValue);
  await h.waitExportEnabled();
  await h.page.evaluate(() => {
    const button = document.querySelector(
      '[data-role="video-preview-download-video"]',
    );
    button.click();
    button.click();
  });
  await waitUntil(() => h.exportLog.length === 1);
  await h.downloadVideo().click({ force: true, timeout: 500 }).catch(() => {});
  await h.page.waitForTimeout(100);
  assert.equal(requests, 1, "repeated clicks send one export request");
  assert.equal(h.exportLog.length, 1);
  release();
  await waitUntil(() => downloads.length === 1);
  await h.page.waitForTimeout(100);
  assert.equal(downloads.length, 1);
  assert.equal(h.exportLog.length, 1);
  assert.equal(h.exportGets().length, 1);
  assert.equal(h.exportGets()[0].path, exportPath("video", jobValue));
});

// --- AC-2 (stale input) ----------------------------------------------------

test("AC-2: a failed input reload invalidates the approved review and disables both downloads until refreshed", async (t) => {
  const ready = job({ id: jobId(851), state: "ready", error: null });
  let failGets = false;
  const snapshot = () => view({ latest: ready, lastReady: ready });
  const h = await openStudio(t, {
    previewView: snapshot(),
    previewReply: ({ method }) =>
      method !== "GET" ? httpError(404) : failGets ? httpError(503) : ok(snapshot()),
    reviewReply: ({ method, job: jobResource }) =>
      method === "GET" ? ok(approvedReview(jobResource)) : httpError(404),
  });
  await h.openPreview();
  await h.waitReviewReady(jobId(851));
  await h.waitExportEnabled();
  failGets = true;
  const previewGetsBefore = h.previewGets().length;
  await changeHookInput(h.page);
  await waitUntil(() => h.previewGets().length > previewGetsBefore);
  await h.waitSettled();
  await h.waitReviewFailed();
  await h.waitExportDisabled();
  assert.equal(await h.player().isVisible(), true, "playback stays available");
  // The stale approval cannot start an export even if forced.
  await h.downloadVideo().click({ force: true, timeout: 500 }).catch(() => {});
  assert.equal(h.exportGets().length, 0, "no download uses the unconfirmed review");
  // A confirmed refresh reloads the snapshot and a matching review again.
  failGets = false;
  const reviewGetsBefore = h.reviewGets().length;
  await h.refresh().click();
  await waitUntil(() => h.reviewGets().length > reviewGetsBefore);
  await h.waitReviewReady(jobId(851));
  await h.waitSettled();
  await h.waitExportEnabled();
});

// --- AC-14 ----------------------------------------------------------------

test("AC-14: downloading leaves unsaved copy intact", async (t) => {
  const { h } = await openApproved(t, { jobValue: jobId(841) });
  const revisionPosts = [];
  h.page.on("request", (request) => {
    try {
      const url = new URL(request.url());
      if (
        request.method() === "POST" &&
        url.pathname.includes("/outputs/Video/revisions")
      ) {
        revisionPosts.push(url.pathname);
      }
    } catch {
      // Ignore unparseable request URLs.
    }
  });
  await h.page
    .locator('[data-role="storyboard-scene-tab"][data-scene="Setup"]')
    .click();
  await h.page
    .locator('[data-role="scene-line"]')
    .fill("Unsaved line kept through download");
  const download = await clickAndDownload(h.page, h.downloadVideo());
  assert.deepEqual(await downloadBytes(download), VIDEO_BYTES);
  assert.equal(
    await h.page.locator('[data-role="scene-line"]').inputValue(),
    "Unsaved line kept through download",
  );
  assert.equal(revisionPosts.length, 0, "downloading saves no revision");
});
