// Browser scenarios for US-007: play private Video previews in the studio.
// The private preview panel is mounted beside the saved storyboard, loads
// only when opened, reads one unified snapshot, queues explicit snapshots and
// plays the matching ready video and captions. The built Next app is compiled
// into a private copy pointing at an isolated loopback API port; AC-15 uses
// that loopback API directly to verify the creator-only rewrite matrix.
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
import nextConfig from "../next.config.mjs";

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

const TOPIC = { id: id(11), title: "Preview studio", format: "Video", style: "Color" };
const OTHER = { id: id(12), title: "Second studio", format: "Video", style: "Color" };
const REV = revisionId(401);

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

/** One public preview view; overrides replace fields exactly. */
const view = (over = {}) => ({
  visuals: VISUALS,
  visualMimes: VISUAL_MIMES,
  audioId: W,
  selected: SELECTED,
  latest: null,
  lastReady: null,
  ...over,
});

/** One public preview job for the saved revision. */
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

/** The browser-visible preview collection path P for one saved revision. */
const previewPath = (topicId = TOPIC.id, rev = REV) =>
  `/api/topics/${topicId}/outputs/Video/revisions/${rev}/previews`;
const isPreviewPath = (pathname) =>
  /^\/api\/topics\/[^/]+\/outputs\/Video\/revisions\/[^/]+\/previews(?:\/[^/]+\/(?:video|captions))?$/.test(
    pathname,
  );
const isReviewPath = (pathname) =>
  /^\/api\/topics\/[^/]+\/outputs\/Video\/revisions\/[^/]+\/previews\/[^/]+\/review$/.test(
    pathname,
  );

const UUID_V4 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

const isWellFormedUnicode = (value) => {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(i + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return false;
      i += 1;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return false;
    }
  }
  return true;
};

/** The HTTP boundary's save rules: exactly three keys and valid text. */
function validBoardSave(payload) {
  if (payload === null || typeof payload !== "object" || Array.isArray(payload))
    return false;
  const keys = Object.keys(payload);
  if (
    keys.length !== 3 ||
    !["snapshotId", "expectedHeadId", "text"].every((name) =>
      Object.hasOwn(payload, name),
    )
  )
    return false;
  if (typeof payload.snapshotId !== "string") return false;
  if (typeof payload.text !== "string") return false;
  if (
    payload.expectedHeadId !== null &&
    typeof payload.expectedHeadId !== "string"
  )
    return false;
  const text = payload.text;
  if (text.includes("\0") || !isWellFormedUnicode(text)) return false;
  const points = Array.from(text).length;
  return points >= 1 && points <= 4000 && text.trim().length > 0;
}

/** A saved Video RevisionView whose head is the requested board state. */
function boardView(topic, head) {
  return {
    topicId: topic.id,
    kind: "Video",
    history: [
      {
        revision: {
          id: head.rev,
          topicId: topic.id,
          snapshotId: head.snapshot ?? snapshotId(1),
          kind: "Video",
          version: head.version ?? 1,
          text: head.text ?? boardText(head.style),
        },
        briefVersion: 1,
        needsReview: false,
      },
    ],
    choices: [{ snapshotId: snapshotId(1), briefVersion: 1 }],
  };
}

// --- isolated loopback API for the proxy test ------------------------------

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
  project = mkdtempSync(join(webRoot, ".next-preview-"));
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

// --- studio page harness ---------------------------------------------------

/**
 * Open the built studio for one saved Video revision. Every `/api/` request
 * is answered by synthetic fixtures; preview requests are recorded and handed
 * to `previewReply`, while the saved revisions, media view and assignments are
 * fixture-backed so assignment changes can be confirmed through the studio.
 */
async function openStudio(t, options = {}) {
  const {
    topic = TOPIC,
    extra = [],
    boardStyle = "Color",
    previewView = view(),
    previewReply: initialReply,
    reviewReply: initialReviewReply,
  } = options;
  const listed = [topic, ...extra];
  const topics = new Map(listed.map((entry) => [entry.id, entry]));
  const heads = new Map(
    listed.map((entry, index) => [
      entry.id,
      {
        rev: index === 0 ? REV : revisionId(400 + index * 10 + 1),
        style: boardStyle,
      },
    ]),
  );
  const previewLog = [];
  const reviewLog = [];
  let previewReply = initialReply ?? (() => ok(previewView));
  // Review replies are isolated from the preview snapshot fixture so each
  // scenario controls only the projection it exercises.
  let reviewReply =
    initialReviewReply ??
    (({ path }) => {
      const parts = path.split("/");
      return ok({
        topicId: parts[3],
        revisionId: parts[7],
        jobId: parts[9],
        decision: null,
        canDecide: true,
        canExport: false,
        blockedBy: null,
      });
    });
  let confirmed = CONFIRMED;
  let savedCounter = 0;
  const narrationTakes = [
    ...BEATS.map((beat, index) => ({
      id: SELECTED[index],
      revisionId: REV,
      beat,
      voice: "River",
      seed: index + 1,
      state: "ready",
    })),
    {
      id: takeId(6),
      revisionId: REV,
      beat: "Hook",
      voice: "Cedar",
      seed: 99,
      state: "ready",
    },
  ];
  let narrationSelected = Object.fromEntries(
    BEATS.map((beat, index) => [beat, SELECTED[index]]),
  );

  let passingOverview = false;
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  t.after(() => context.close());
  const page = await context.newPage();
  page.setDefaultTimeout(15000);

  const fulfill = (route, reply) =>
    route.fulfill({
      status: reply.status ?? 200,
      contentType: reply.contentType ?? "application/json",
      headers: reply.headers,
      body: reply.body ?? "",
    });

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
        reviewLog.push({
          method,
          path: url.pathname,
          raw,
          range: request.headers()["range"],
        });
        let reply;
        try {
          reply = await reviewReply({ method, path: url.pathname, raw });
        } catch {
          reply = httpError(500);
        }
        if (reply.abort) {
          await route.abort();
          return;
        }
        await fulfill(route, reply);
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
          await route.fulfill({
            status: 206,
            contentType: "video/mp4",
            headers: {
              "Content-Range": "bytes 0-7/16",
              "Accept-Ranges": "bytes",
              "Cache-Control": "no-store",
            },
            body: Buffer.alloc(8),
          });
          return;
        }
        if (/\/previews\/[^/]+\/captions$/.test(url.pathname)) {
          await route.fulfill({
            status: 200,
            contentType: "text/vtt; charset=utf-8",
            headers: { "Cache-Control": "no-store" },
            body: "WEBVTT\n\n" + (options.burned ? "veyra-burned-1\n" : "") + "00:00:00.000 --> 00:00:04.000\nWhy\n",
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
        await fulfill(route, reply);
        return;
      }

      if (url.pathname === "/api/topics" && method === "GET") {
        await fulfill(route, ok(listed));
        return;
      }

      if (segments.length === 7 && segments[2] === "topics" && segments[4] === "outputs") {
        const topicId = segments[3];
        const known = topics.get(topicId);
        if (known === undefined || segments[5] !== "Video" || segments[6] !== "revisions") {
          await fulfill(route, httpError(404));
          return;
        }
        const head = heads.get(topicId);
        if (method === "GET") {
          await fulfill(route, ok(boardView(known, head)));
          return;
        }
        if (method === "POST") {
          let payload = null;
          try {
            payload = JSON.parse(raw);
          } catch {
            payload = null;
          }
          if (!validBoardSave(payload)) {
            await fulfill(route, httpError(400));
            return;
          }
          savedCounter += 1;
          head.rev = revisionId(900 + savedCounter);
          head.version = (head.version ?? 1) + 1;
          head.text = payload.text;
          head.snapshot = payload.snapshotId;
          await fulfill(route, ok(boardView(known, head), 201));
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
        if (!topics.has(topicId)) {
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
        await fulfill(
          route,
          ok({ takes: narrationTakes, selected: narrationSelected }),
        );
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
          typeof payload.beat === "string" &&
          typeof payload.takeId === "string" &&
          BEATS.includes(payload.beat)
        ) {
          narrationSelected = {
            ...narrationSelected,
            [payload.beat]: payload.takeId,
          };
          await fulfill(
            route,
            ok({ takes: narrationTakes, selected: narrationSelected }),
          );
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
      return (
        shown.length === ids.length &&
        shown.every((value, index) => value === ids[index])
      );
    },
    listed.map((entry) => entry.id),
  );

  const detail = page.locator('[data-role="topic-detail"]');
  const panel = page.locator('[data-role="video-preview"]');

  async function openOutputs(topicId) {
    if (await detail.isVisible()) {
      await detail.getByRole("button", { name: "Back to Topics", exact: true }).click();
      await detail.waitFor({ state: "hidden" });
    }
    passingOverview = true;
    await page
      .locator(`[data-topic-id="${topicId}"]`)
      .getByRole("button", { name: /^Open / })
      .click();
    await detail.waitFor();
    await page.getByText("Some stages could not be read.").waitFor();
    passingOverview = false;
    await detail.getByRole("button", { name: "Outputs", exact: true }).click();
    await page.locator('[data-role="saved-review"]').waitFor();
    await panel.waitFor();
  }

  await openOutputs(topic.id);

  const previewPosts = () =>
    previewLog.filter(
      (entry) => entry.method === "POST" && entry.path === previewPath(topic.id, heads.get(topic.id).rev),
    );
  const previewGets = () =>
    previewLog.filter(
      (entry) =>
        entry.method === "GET" &&
        entry.path === previewPath(topic.id, heads.get(topic.id).rev),
    );

  return {
    page,
    detail,
    panel,
    previewLog,
    reviewLog,
    previewGets,
    previewPosts,
    openOutputs,
    setPreviewReply(next) {
      previewReply = next;
    },
    setReviewReply(next) {
      reviewReply = next;
    },
    /** Replace the saved head revision, like a later revision being saved. */
    setHead(rev) {
      const head = heads.get(topic.id);
      head.rev = rev;
      delete head.text;
      delete head.snapshot;
    },
    /** Open the preview panel and wait for its first snapshot to render. */
    async openPreview() {
      await panel.locator('[data-role="video-preview-open"]').click();
      await panel.locator('[data-role="video-preview-soundtrack"]').waitFor();
    },
    soundtrack: () => panel.locator('[data-role="video-preview-soundtrack"]'),
    queue: () => panel.locator('[data-role="video-preview-queue"]'),
    refresh: () => panel.locator('[data-role="video-preview-refresh"]'),
    status: () => panel.locator('[data-role="video-preview-status"]'),
    player: () => panel.locator('[data-role="video-preview-player"]'),
    problem: () => panel.locator('[data-role="video-preview-problem"]'),
    replay: () => panel.locator('[data-role="video-preview-replay"]'),
    retry: () => panel.locator('[data-role="video-preview-retry"]'),
    capture: () => panel.locator('[data-role="video-preview-captions"]'),
    outdated: () => panel.locator('[data-role="video-preview-outdated"]'),
    missingBeats: () =>
      panel
        .locator('[data-role="video-preview-missing-beat"]')
        .evaluateAll((els) => els.map((el) => el.dataset.beat)),
    waitSettled: () =>
      page.waitForFunction(
        () => document.querySelector('[data-role="video-preview-pending"]') === null,
      ),
    waitStatus: (state) =>
      page.waitForFunction(
        (expected) =>
          document.querySelector('[data-role="video-preview-status"]')?.dataset
            .state === expected,
        state,
      ),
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

/** Collects revision-save POSTs from the browser, not the intercepted log. */
function trackPosts(h) {
  const posts = [];
  h.page.on("request", (request) => {
    try {
      const url = new URL(request.url());
      if (
        url.origin === base &&
        request.method() === "POST" &&
        url.pathname.includes("/outputs/Video/revisions/") &&
        url.pathname.endsWith("/revisions")
      ) {
        posts.push(url.pathname);
      }
    } catch {
      // ignore unparseable URLs
    }
  });
  return posts;
}

// --- AC-1 -----------------------------------------------------------------

test("AC-1: opening the saved preview panel fetches GET P for that revision", async (t) => {
  const h = await openStudio(t);
  assert.equal(h.previewLog.length, 0, "a closed preview panel requests nothing");
  assert.equal(await h.panel.locator('[data-role="video-preview-open"]').count(), 1);
  await h.openPreview();
  assert.equal(h.previewLog.length, 1);
  assert.equal(h.previewLog[0].method, "GET");
  assert.equal(h.previewLog[0].path, previewPath());
  assert.equal(h.previewLog[0].raw, "");
  assert.equal(await h.soundtrack().inputValue(), "");
});

// --- AC-2 -----------------------------------------------------------------

test("AC-2: Queue remains disabled until a soundtrack mode is explicitly chosen", async (t) => {
  const h = await openStudio(t);
  await h.openPreview();
  assert.equal(await h.soundtrack().inputValue(), "");
  assert.equal(await h.queue().isDisabled(), true);
  await h.queue().click({ force: true, timeout: 500 }).catch(() => {});
  assert.equal(h.previewPosts().length, 0);
  // Silent is explicit, never preselected.
  await h.soundtrack().selectOption("silent");
  assert.equal(await h.queue().isEnabled(), true);
  // Going back to no choice withholds Queue again.
  await h.soundtrack().selectOption("");
  assert.equal(await h.queue().isDisabled(), true);
  assert.equal(h.previewPosts().length, 0);
});

// --- AC-3 -----------------------------------------------------------------

test("AC-3: incomplete narration identifies the missing beats", async (t) => {
  const selected = [null, takeId(2), null, takeId(4), takeId(5)];
  const h = await openStudio(t, {
    previewView: view({ selected, audioId: null }),
  });
  await h.openPreview();
  await h.soundtrack().selectOption("narration");
  const missing = h.panel.locator('[data-role="video-preview-narration-missing"]');
  await missing.waitFor();
  assert.deepEqual(await h.missingBeats(), ["Hook", "Change"]);
  const text = await missing.innerText();
  assert.match(text, /Hook/);
  assert.match(text, /Change/);
  assert.doesNotMatch(text, /Setup/);
  assert.equal(await h.queue().isDisabled(), true);
  await h.queue().click({ force: true, timeout: 500 }).catch(() => {});
  assert.equal(h.previewPosts().length, 0);
  // A refreshed snapshot with five selected ready takes can queue.
  h.setPreviewReply(() => ok(view({ selected: SELECTED, audioId: null })));
  await h.refresh().click();
  await h.waitSettled();
  await h.panel
    .locator('[data-role="video-preview-narration-missing"]')
    .waitFor({ state: "detached" });
  assert.equal(await h.queue().isEnabled(), true);
});

// --- AC-4 -----------------------------------------------------------------

test("AC-4: missing Documentary footage offers Simple without changing the saved board", async (t) => {
  const h = await openStudio(t, {
    boardStyle: "Documentary",
    previewView: view({
      visuals: [A, B, C, null, E],
      visualMimes: ["video/mp4", "image/png", "video/mp4", null, "video/mp4"],
    }),
  });
  const posts = trackPosts(h);
  await h.openPreview();
  await h.soundtrack().selectOption("silent");
  const offer = h.panel.locator('[data-role="video-preview-footage"]');
  await offer.waitFor();
  const text = await offer.innerText();
  assert.match(text, /Setup/);
  assert.match(text, /Result/);
  assert.equal(await h.queue().isDisabled(), true);
  const storyboard = h.page.locator('[data-role="saved-storyboard"]');
  assert.equal(await storyboard.getAttribute("data-treatment"), "Documentary");
  assert.equal(await h.page.locator('[data-role="storyboard-treatment"]').inputValue(), "Documentary");
  const simple = offer.locator('[data-role="video-preview-simple"]');
  assert.match(await simple.innerText(), /Simple/);
  await simple.click();
  // The editor draft now offers Simple, while the saved board stays Documentary.
  assert.equal(await h.page.locator('[data-role="storyboard-treatment"]').inputValue(), "Simple");
  assert.equal(await storyboard.getAttribute("data-treatment"), "Documentary");
  assert.equal(posts.length, 0, "no revision was saved by the offer");
  assert.equal(await h.queue().isDisabled(), true, "a still missing Documentary board stays unqueueable");
});

test("AC-4: complete Documentary footage needs no Simple offer and can queue", async (t) => {
  const clips = ["video/mp4", "video/mp4", "video/mp4", "video/mp4", "video/mp4"];
  const h = await openStudio(t, {
    boardStyle: "Documentary",
    previewView: view({ visuals: VISUALS, visualMimes: clips }),
  });
  await h.openPreview();
  await h.soundtrack().selectOption("silent");
  assert.equal(await h.panel.locator('[data-role="video-preview-footage"]').count(), 0);
  assert.equal(await h.panel.locator('[data-role="video-preview-simple"]').count(), 0);
  assert.equal(await h.queue().isEnabled(), true);
});

// --- AC-5 -----------------------------------------------------------------

test("AC-5: Queue preview submits the confirmed Simple tuple, new request ID and WAV soundtrack", async (t) => {
  const simple = { id: id(21), title: "Simple studio", format: "Video", style: "Simple" };
  const visuals = [A, null, C, null, E];
  const mimes = ["image/png", null, "video/mp4", null, "image/jpeg"];
  const queued = job({
    id: jobId(31),
    topicId: simple.id,
    visuals,
    soundtrack: { kind: "wav", assetId: W },
    state: "queued",
  });
  const h = await openStudio(t, {
    topic: simple,
    boardStyle: "Simple",
    previewView: view({ visuals, visualMimes: mimes, audioId: W }),
    previewReply: ({ method }) => {
      if (method === "POST") return ok(queued);
      return ok(view({ visuals, visualMimes: mimes, audioId: W }));
    },
  });
  await h.openPreview();
  await h.soundtrack().selectOption("wav");
  await h.queue().click();
  await h.status().waitFor();
  const posts = h.previewPosts();
  assert.equal(posts.length, 1);
  assert.equal(posts[0].path, previewPath(simple.id));
  const body = JSON.parse(posts[0].raw);
  assert.deepEqual(Object.keys(body).sort(), ["requestId", "soundtrack", "visuals"]);
  assert.match(body.requestId, UUID_V4);
  assert.deepEqual(body.visuals, visuals);
  assert.deepEqual(body.soundtrack, { kind: "wav", assetId: W });
  assert.equal(await h.status().getAttribute("data-state"), "queued");
});

test("AC-5: Queue preview submits the five selected narration takes", async (t) => {
  const queued = job({
    id: jobId(32),
    soundtrack: { kind: "narration", takeIds: SELECTED },
    state: "queued",
  });
  const h = await openStudio(t, {
    previewReply: ({ method }) =>
      method === "POST"
        ? ok(queued)
        : ok(view({ audioId: null, selected: SELECTED })),
  });
  await h.openPreview();
  await h.soundtrack().selectOption("narration");
  await h.queue().click();
  await h.status().waitFor();
  const posts = h.previewPosts();
  assert.equal(posts.length, 1);
  const body = JSON.parse(posts[0].raw);
  assert.match(body.requestId, UUID_V4);
  assert.deepEqual(body.visuals, VISUALS);
  assert.deepEqual(body.soundtrack, { kind: "narration", takeIds: SELECTED });
});

test("AC-5: Queue preview submits explicit silent mode", async (t) => {
  const queued = job({ id: jobId(33), state: "queued" });
  const h = await openStudio(t, {
    previewReply: ({ method }) => (method === "POST" ? ok(queued) : ok(view())),
  });
  await h.openPreview();
  await h.soundtrack().selectOption("silent");
  await h.queue().click();
  await h.status().waitFor();
  const body = JSON.parse(h.previewPosts()[0].raw);
  assert.deepEqual(body.soundtrack, { kind: "silent" });
});

// --- AC-6 -----------------------------------------------------------------

test("AC-6: a repeated click during submission sends no second request", async (t) => {
  let release;
  const gate = new Promise((resolve) => (release = resolve));
  const h = await openStudio(t, {
    previewReply: async ({ method }) => {
      if (method === "GET") return ok(view());
      await gate;
      return ok(job({ id: jobId(34), state: "queued" }));
    },
  });
  await h.openPreview();
  await h.soundtrack().selectOption("silent");
  await h.page.evaluate(() => {
    const button = document.querySelector('[data-role="video-preview-queue"]');
    button.click();
    button.click();
  });
  await h.panel.locator('[data-role="video-preview-pending"]').waitFor();
  await h.queue().click({ force: true, timeout: 500 }).catch(() => {});
  // A click resolves before its request reaches the stub, so wait for it.
  await waitUntil(() => h.previewPosts().length > 0);
  assert.equal(h.previewPosts().length, 1);
  release();
  await h.status().waitFor();
  assert.equal(await h.status().getAttribute("data-state"), "queued");
  assert.equal(h.previewPosts().length, 1);
});

// --- AC-7 -----------------------------------------------------------------

test("AC-7: after an ambiguous write Refresh reads status without automatically resubmitting", async (t) => {
  let sawPost = false;
  const h = await openStudio(t, {
    previewReply: ({ method }) => {
      if (method === "POST") {
        sawPost = true;
        return { abort: true };
      }
      return ok(
        view({
          latest: sawPost ? job({ id: jobId(35), state: "queued" }) : null,
        }),
      );
    },
  });
  await h.openPreview();
  await h.soundtrack().selectOption("silent");
  await h.queue().click();
  await h.problem().waitFor();
  await h.waitSettled();
  await h.status().waitFor();
  assert.equal(await h.status().getAttribute("data-state"), "queued");
  assert.equal(h.previewPosts().length, 1);
  await h.replay().waitFor();
  // An explicit Refresh reads the status; it never resends the write.
  const beforeGets = h.previewGets().length;
  await h.refresh().click();
  await h.waitSettled();
  await h.status().waitFor();
  assert.equal(h.previewGets().length, beforeGets + 1);
  assert.equal(h.previewPosts().length, 1);
  assert.equal(await h.replay().count(), 1, "Refresh cannot prove delivery");
});

// --- AC-8 -----------------------------------------------------------------

test("AC-8: an explicit retry of an uncertain request reuses the same ID and body", async (t) => {
  let attempts = 0;
  const h = await openStudio(t, {
    previewReply: ({ method, raw }) => {
      if (method === "POST") {
        attempts += 1;
        const body = JSON.parse(raw);
        if (attempts === 1) return { abort: true };
        return ok(
          job({
            id: jobId(36),
            visuals: body.visuals,
            soundtrack: body.soundtrack,
            state: "queued",
          }),
        );
      }
      return ok(view());
    },
  });
  await h.openPreview();
  await h.soundtrack().selectOption("silent");
  await h.queue().click();
  await h.replay().waitFor();
  assert.equal(h.previewPosts().length, 1);
  // Subsequent selections never alter the stored body or ID.
  await h.soundtrack().selectOption("narration");
  await h.replay().click();
  await h.status().waitFor();
  assert.equal(await h.status().getAttribute("data-job-id"), jobId(36));
  assert.equal(h.previewPosts().length, 2);
  const first = JSON.parse(h.previewPosts()[0].raw);
  const second = JSON.parse(h.previewPosts()[1].raw);
  assert.equal(second.requestId, first.requestId);
  assert.deepEqual(second, first);
  assert.deepEqual(second.soundtrack, { kind: "silent" });
  assert.equal(await h.replay().count(), 0);
});

// --- AC-9 -----------------------------------------------------------------

test("AC-9: retry after a confirmed failure creates a new request ID", async (t) => {
  let posts = 0;
  const h = await openStudio(t, {
    previewReply: ({ method, raw }) => {
      if (method !== "POST") return ok(view());
      posts += 1;
      const body = JSON.parse(raw);
      if (posts === 1) {
        return ok(
          job({
            id: jobId(37),
            visuals: body.visuals,
            soundtrack: body.soundtrack,
            state: "failed",
            error: "media",
          }),
        );
      }
      return ok(
        job({
          id: jobId(38),
          visuals: body.visuals,
          soundtrack: body.soundtrack,
          state: "queued",
        }),
      );
    },
  });
  await h.openPreview();
  await h.soundtrack().selectOption("silent");
  await h.queue().click();
  await h.status().waitFor();
  await h.waitStatus("failed");
  assert.match(await h.status().innerText(), /Failed/);
  assert.equal(
    await h.panel.locator('[data-role="video-preview-error"]').innerText(),
    "media",
  );
  await h.retry().waitFor();
  await h.retry().click();
  await h.waitStatus("queued");
  const bodies = h.previewPosts().map((entry) => JSON.parse(entry.raw));
  assert.equal(bodies.length, 2);
  assert.notEqual(bodies[1].requestId, bodies[0].requestId);
  assert.match(bodies[1].requestId, UUID_V4);
  assert.deepEqual(bodies[1].visuals, bodies[0].visuals);
  assert.deepEqual(bodies[1].soundtrack, bodies[0].soundtrack);
});

// --- AC-10 ----------------------------------------------------------------

test("AC-10: Refresh displays queued, running, interrupted, failed and ready outcomes", async (t) => {
  const states = [
    { state: "queued", label: "Queued", error: null, id: jobId(41) },
    { state: "running", label: "Running", error: null, id: jobId(42) },
    { state: "interrupted", label: "Interrupted", error: null, id: jobId(43) },
    { state: "failed", label: "Failed", error: "duration", id: jobId(44) },
    { state: "ready", label: "Ready", error: null, id: jobId(45) },
  ];
  let current = null;
  const h = await openStudio(t, {
    previewReply: ({ method }) => {
      if (method === "GET") {
        return ok(
          view({
            latest: current,
            lastReady: current?.state === "ready" ? current : null,
          }),
        );
      }
      return httpError(404);
    },
  });
  await h.openPreview();
  for (const entry of states) {
    current = job({ id: entry.id, state: entry.state, error: entry.error });
    await h.refresh().click();
    await h.waitSettled();
    await h.waitStatus(entry.state);
    assert.equal(await h.status().getAttribute("data-job-id"), entry.id);
    assert.match(await h.status().innerText(), new RegExp(entry.label));
    if (entry.error !== null) {
      assert.equal(
        await h.panel.locator('[data-role="video-preview-error"]').innerText(),
        entry.error,
      );
    }
    if (entry.state === "ready") {
      await h.player().waitFor();
    } else {
      assert.equal(await h.player().count(), 0, `${entry.state} shows no player`);
    }
  }
});

// --- AC-11 ----------------------------------------------------------------

test("AC-11: a failed latest job leaves the previous ready video playable", async (t) => {
  const ready = job({ id: jobId(51), state: "ready", error: null });
  const failed = job({ id: jobId(52), state: "failed", error: "limit" });
  const h = await openStudio(t, {
    previewView: view({ latest: failed, lastReady: ready }),
  });
  await h.openPreview();
  await h.status().waitFor();
  assert.equal(await h.status().getAttribute("data-state"), "failed");
  assert.equal(
    await h.panel.locator('[data-role="video-preview-error"]').innerText(),
    "limit",
  );
  await h.player().waitFor();
  assert.equal(await h.player().getAttribute("src"), `${previewPath()}/${jobId(51)}/video`);
  assert.equal(await h.capture().getAttribute("src"), `${previewPath()}/${jobId(51)}/captions`);
  assert.equal(
    await h.panel.locator('[data-role="video-preview-result"]').getAttribute("data-job-id"),
    jobId(51),
  );
});

// --- AC-12 ----------------------------------------------------------------

test("AC-12: assignment changes mark an earlier result outdated without discarding unsaved work", async (t) => {
  let hook = A;
  const ready = job({
    id: jobId(61),
    visuals: VISUALS,
    soundtrack: { kind: "silent" },
    state: "ready",
    error: null,
  });
  const h = await openStudio(t, {
    previewView: view({ visuals: VISUALS, latest: ready, lastReady: ready }),
    previewReply: ({ method }) => {
      if (method !== "GET") return httpError(404);
      return ok(
        view({
          visuals: [hook, hook, hook, hook, hook],
          visualMimes: VISUAL_MIMES,
          latest: ready,
          lastReady: ready,
        }),
      );
    },
  });
  const posts = trackPosts(h);
  await h.openPreview();
  await h.player().waitFor();
  assert.equal(await h.outdated().count(), 0);
  // Unsaved editor work
  await h.page.locator('[data-role="storyboard-scene-tab"][data-scene="Setup"]').click();
  await h.page.locator('[data-role="scene-line"]').fill("Unsaved line kept through refresh");
  // Assignment change confirmed through the media library
  const library = h.page.locator('[data-role="media-library"]');
  await library.locator('[data-role="media-open"]').click();
  const hookSelect = library.locator('[data-role="media-slot"][data-slot="Hook"] select');
  await hookSelect.waitFor();
  await hookSelect.selectOption(B);
  await library
    .locator('[data-role="media-slot"][data-slot="Hook"] [data-role="media-confirm"]')
    .click();
  await h.page.waitForFunction(
    () => document.querySelector('[data-role="media-pending"]') === null,
  );
  hook = B;
  await h.refresh().click();
  await h.waitSettled();
  await h.outdated().waitFor();
  assert.match(await h.outdated().innerText(), /Outdated/);
  assert.equal(
    await h.panel.locator('[data-role="video-preview-result"]').getAttribute("data-outdated"),
    "true",
  );
  assert.equal(
    await h.page.locator('[data-role="scene-line"]').inputValue(),
    "Unsaved line kept through refresh",
  );
  assert.equal(posts.length, 0, "no revision save was issued");
});

test("AC-12: supplied audio ignores narration changes while a narration result depends on them", async (t) => {
  const wavJob = job({
    id: jobId(62),
    visuals: VISUALS,
    soundtrack: { kind: "wav", assetId: W },
    state: "ready",
    error: null,
  });
  let snapshot = view({ audioId: W, selected: SELECTED, latest: wavJob, lastReady: wavJob });
  const h = await openStudio(t, {
    previewReply: ({ method }) => (method === "GET" ? ok(snapshot) : httpError(404)),
  });
  await h.openPreview();
  await h.player().waitFor();
  assert.equal(await h.outdated().count(), 0);
  // Narration choices change: supplied WAV effective inputs are unchanged.
  snapshot = view({
    audioId: W,
    selected: [takeId(6), takeId(2), takeId(3), takeId(4), takeId(5)],
    latest: wavJob,
    lastReady: wavJob,
  });
  await h.refresh().click();
  await h.waitSettled();
  assert.equal(await h.outdated().count(), 0);
  // The assigned WAV changes: now the supplied WAV result is outdated.
  snapshot = view({
    audioId: W2,
    selected: [takeId(6), takeId(2), takeId(3), takeId(4), takeId(5)],
    latest: wavJob,
    lastReady: wavJob,
  });
  await h.refresh().click();
  await h.waitSettled();
  await h.outdated().waitFor();
});

test("AC-12: a narration result turns outdated when its selected takes change", async (t) => {
  const narrationJob = job({
    id: jobId(63),
    visuals: VISUALS,
    soundtrack: { kind: "narration", takeIds: SELECTED },
    state: "ready",
    error: null,
  });
  let snapshot = view({ selected: SELECTED, latest: narrationJob, lastReady: narrationJob });
  const h = await openStudio(t, {
    previewReply: ({ method }) => (method === "GET" ? ok(snapshot) : httpError(404)),
  });
  await h.openPreview();
  await h.player().waitFor();
  assert.equal(await h.outdated().count(), 0);
  // Changing only the WAV assignment leaves narration effective inputs equal.
  snapshot = view({
    audioId: W2,
    selected: SELECTED,
    latest: narrationJob,
    lastReady: narrationJob,
  });
  await h.refresh().click();
  await h.waitSettled();
  assert.equal(await h.outdated().count(), 0);
  // Changing a selected take marks the narration result outdated.
  snapshot = view({
    audioId: W2,
    selected: [takeId(1), takeId(2), takeId(3), takeId(4), takeId(6)],
    latest: narrationJob,
    lastReady: narrationJob,
  });
  await h.refresh().click();
  await h.waitSettled();
  await h.outdated().waitFor();
});

// --- AC-12 (sibling input changes) -----------------------------------------

test("AC-12: a confirmed assignment reloads preview and Queue uses fresh inputs", async (t) => {
  let hook = A;
  const visuals = () => [hook, hook, hook, hook, hook];
  const h = await openStudio(t, {
    previewView: view({ visuals: visuals(), latest: null, lastReady: null }),
    previewReply: ({ method, raw }) => {
      if (method === "GET") {
        return ok(view({ visuals: visuals(), latest: null, lastReady: null }));
      }
      const body = JSON.parse(raw);
      return ok(
        job({
          id: jobId(64),
          visuals: body.visuals,
          soundtrack: body.soundtrack,
        }),
      );
    },
  });
  await h.openPreview();
  await h.soundtrack().selectOption("silent");
  const getsBefore = h.previewGets().length;
  const library = h.page.locator('[data-role="media-library"]');
  await library.locator('[data-role="media-open"]').click();
  const hookSelect = library.locator(
    '[data-role="media-slot"][data-slot="Hook"] select',
  );
  await hookSelect.waitFor();
  hook = B;
  await hookSelect.selectOption(B);
  await library
    .locator('[data-role="media-slot"][data-slot="Hook"] [data-role="media-confirm"]')
    .click();
  await h.page.waitForFunction(
    () => document.querySelector('[data-role="media-pending"]') === null,
  );
  // The sibling preview reloads its own unified snapshot without Refresh.
  await waitUntil(() => h.previewGets().length > getsBefore);
  await h.waitSettled();
  await h.queue().click();
  await waitUntil(() => h.previewPosts().length === 1);
  const body = JSON.parse(h.previewPosts()[0].raw);
  assert.deepEqual(body.visuals, [B, B, B, B, B]);
});

test("AC-12: a failed automatic reload marks the retained snapshot unconfirmed and disables Queue", async (t) => {
  let hook = A;
  let failGets = false;
  const readyA = job({
    id: jobId(68),
    visuals: [A, A, A, A, A],
    soundtrack: { kind: "silent" },
    state: "ready",
    error: null,
  });
  const readyB = job({
    id: jobId(69),
    visuals: [B, B, B, B, B],
    soundtrack: { kind: "silent" },
    state: "ready",
    error: null,
  });
  const snapshot = () => {
    const visuals = [hook, hook, hook, hook, hook];
    const ready = hook === A ? readyA : readyB;
    return view({ visuals, latest: ready, lastReady: ready });
  };
  const h = await openStudio(t, {
    previewView: snapshot(),
    previewReply: ({ method, raw }) => {
      if (method === "GET") {
        return failGets ? httpError(503) : ok(snapshot());
      }
      if (method === "POST") {
        const body = JSON.parse(raw);
        return ok(
          job({
            id: jobId(70),
            visuals: body.visuals,
            soundtrack: body.soundtrack,
            state: "queued",
          }),
        );
      }
      return httpError(404);
    },
  });
  await h.openPreview();
  await h.player().waitFor();
  await h.soundtrack().selectOption("silent");
  assert.equal(await h.queue().isEnabled(), true);
  failGets = true;
  const getsBefore = h.previewGets().length;
  const library = h.page.locator('[data-role="media-library"]');
  await library.locator('[data-role="media-open"]').click();
  const hookSelect = library.locator(
    '[data-role="media-slot"][data-slot="Hook"] select',
  );
  await hookSelect.waitFor();
  hook = B;
  await hookSelect.selectOption(B);
  await library
    .locator('[data-role="media-slot"][data-slot="Hook"] [data-role="media-confirm"]')
    .click();
  await h.page.waitForFunction(
    () => document.querySelector('[data-role="media-pending"]') === null,
  );
  await waitUntil(() => h.previewGets().length > getsBefore);
  await h.waitSettled();
  // The earlier snapshot is retained but its validity is unconfirmed.
  await h.problem().waitFor();
  assert.match(await h.problem().innerText(), /unconfirmed/i);
  assert.equal(await h.queue().isDisabled(), true);
  assert.equal(await h.status().getAttribute("data-outdated"), "true");
  assert.equal(await h.status().getAttribute("data-unconfirmed"), "true");
  const result = h.panel.locator('[data-role="video-preview-result"]');
  assert.equal(await result.getAttribute("data-outdated"), "true");
  assert.equal(await result.getAttribute("data-unconfirmed"), "true");
  assert.match(await h.outdated().innerText(), /Unconfirmed/);
  await h.player().waitFor();
  await h.queue().click({ force: true, timeout: 500 }).catch(() => {});
  assert.equal(h.previewPosts().length, 0, "no queue uses the unconfirmed snapshot");
  // A still failing refresh cannot re-enable Queue.
  await h.refresh().click();
  await h.waitSettled();
  assert.equal(await h.queue().isDisabled(), true);
  // A successful refresh confirms the current inputs and re-enables Queue.
  failGets = false;
  await h.refresh().click();
  await h.waitSettled();
  await h.status().waitFor();
  assert.equal(await h.status().getAttribute("data-outdated"), "false");
  assert.equal(await h.status().getAttribute("data-unconfirmed"), "false");
  assert.equal(await h.queue().isEnabled(), true);
  await h.queue().click();
  await waitUntil(() => h.previewPosts().length === 1);
  const body = JSON.parse(h.previewPosts()[0].raw);
  assert.deepEqual(body.visuals, [B, B, B, B, B]);
  assert.deepEqual(body.soundtrack, { kind: "silent" });
});

test("AC-12: a confirmed narration selection reloads the preview snapshot", async (t) => {
  const narrationJob = job({
    id: jobId(65),
    visuals: VISUALS,
    soundtrack: { kind: "narration", takeIds: SELECTED },
    state: "ready",
    error: null,
  });
  let snapshot = view({
    selected: SELECTED,
    latest: narrationJob,
    lastReady: narrationJob,
  });
  const h = await openStudio(t, {
    previewReply: ({ method }) =>
      method === "GET" ? ok(snapshot) : httpError(404),
  });
  await h.openPreview();
  await h.player().waitFor();
  assert.equal(await h.outdated().count(), 0);
  const getsBefore = h.previewGets().length;
  await h.page.locator('[data-role="narration-open"]').click();
  const choose = h.page.locator(
    `[data-role="narration-take"][data-take-id="${takeId(6)}"] [data-role="narration-choose"]`,
  );
  await choose.waitFor();
  snapshot = view({
    selected: [takeId(6), takeId(2), takeId(3), takeId(4), takeId(5)],
    latest: narrationJob,
    lastReady: narrationJob,
  });
  await choose.click();
  await waitUntil(() => h.previewGets().length > getsBefore);
  await h.waitSettled();
  await h.outdated().waitFor();
});

test("AC-12: a pre-change snapshot response cannot replace reloaded inputs", async (t) => {
  let hook = A;
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  let gets = 0;
  const visuals = () => [hook, hook, hook, hook, hook];
  const h = await openStudio(t, {
    previewView: view({ visuals: visuals(), latest: null, lastReady: null }),
    previewReply: async ({ method, raw }) => {
      if (method === "POST") {
        const body = JSON.parse(raw);
        return ok(
          job({
            id: jobId(66),
            visuals: body.visuals,
            soundtrack: body.soundtrack,
          }),
        );
      }
      gets += 1;
      if (gets === 2) {
        await gate;
        return ok(
          view({
            visuals: [A, A, A, A, A],
            latest: null,
            lastReady: null,
          }),
        );
      }
      return ok(view({ visuals: visuals(), latest: null, lastReady: null }));
    },
  });
  await h.openPreview();
  // A Refresh that stays unanswered belongs to the previous inputs.
  await h.refresh().click();
  await h.page.locator('[data-role="video-preview-pending"]').waitFor();
  // Keep an unsaved editor draft across the confirmed assignment.
  await h.page
    .locator('[data-role="storyboard-scene-tab"][data-scene="Setup"]')
    .click();
  await h.page
    .locator('[data-role="scene-line"]')
    .fill("Draft kept through an input change");
  const library = h.page.locator('[data-role="media-library"]');
  await library.locator('[data-role="media-open"]').click();
  const hookSelect = library.locator(
    '[data-role="media-slot"][data-slot="Hook"] select',
  );
  await hookSelect.waitFor();
  hook = B;
  await hookSelect.selectOption(B);
  await library
    .locator('[data-role="media-slot"][data-slot="Hook"] [data-role="media-confirm"]')
    .click();
  await h.page.waitForFunction(
    () => document.querySelector('[data-role="media-pending"]') === null,
  );
  await waitUntil(() => h.previewGets().length >= 3);
  await h.waitSettled();
  release();
  await h.page.waitForTimeout(300);
  assert.equal(
    await h.page.locator('[data-role="scene-line"]').inputValue(),
    "Draft kept through an input change",
  );
  await h.soundtrack().selectOption("silent");
  await h.queue().click();
  await waitUntil(() => h.previewPosts().length === 1);
  const body = JSON.parse(h.previewPosts()[0].raw);
  assert.deepEqual(body.visuals, [B, B, B, B, B]);
});

test("AC-12: an uncertain request body survives a confirmed input change", async (t) => {
  let abortPost = true;
  const h = await openStudio(t, {
    previewReply: ({ method, raw }) => {
      if (method === "POST") {
        if (abortPost) {
          abortPost = false;
          return { abort: true };
        }
        const body = JSON.parse(raw);
        return ok(
          job({
            id: jobId(67),
            visuals: body.visuals,
            soundtrack: body.soundtrack,
          }),
        );
      }
      return ok(view());
    },
  });
  await h.openPreview();
  await h.soundtrack().selectOption("silent");
  await h.queue().click();
  await h.replay().waitFor();
  await h.waitSettled();
  const first = JSON.parse(h.previewPosts()[0].raw);
  const getsBefore = h.previewGets().length;
  const library = h.page.locator('[data-role="media-library"]');
  await library.locator('[data-role="media-open"]').click();
  const hookSelect = library.locator(
    '[data-role="media-slot"][data-slot="Hook"] select',
  );
  await hookSelect.waitFor();
  await hookSelect.selectOption(B);
  await library
    .locator('[data-role="media-slot"][data-slot="Hook"] [data-role="media-confirm"]')
    .click();
  await h.page.waitForFunction(
    () => document.querySelector('[data-role="media-pending"]') === null,
  );
  await waitUntil(() => h.previewGets().length > getsBefore);
  await h.waitSettled();
  await h.replay().click();
  await waitUntil(() => h.previewPosts().length === 2);
  const second = JSON.parse(h.previewPosts()[1].raw);
  assert.equal(second.requestId, first.requestId);
  assert.deepEqual(second, first);
});

// --- AC-13 ----------------------------------------------------------------

test("AC-13: a late GET response for a previous revision cannot replace the current panel", async (t) => {
  let release;
  const gate = new Promise((resolve) => (release = resolve));
  const h = await openStudio(t, {
    previewReply: async ({ method }) => {
      if (method !== "GET") return httpError(404);
      await gate;
      return ok(view({ latest: job({ id: jobId(71), state: "queued" }) }));
    },
  });
  await h.panel.locator('[data-role="video-preview-open"]').click();
  await h.panel.locator('[data-role="video-preview-pending"]').waitFor();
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
  assert.equal(await h.status().count(), 0);
  assert.equal(await h.player().count(), 0);
  assert.equal(await h.panel.locator('[data-role="video-preview-unknown"]').count(), 0);
  assert.equal(await h.panel.locator('[data-role="video-preview-pending"]').count(), 0);
});

test("AC-13: a late POST response for a previous revision cannot replace the current panel", async (t) => {
  let release;
  const gate = new Promise((resolve) => (release = resolve));
  const h = await openStudio(t, {
    previewReply: async ({ method, raw }) => {
      if (method !== "POST") return ok(view());
      await gate;
      const body = JSON.parse(raw);
      return ok(
        job({
          id: jobId(72),
          topicId: TOPIC.id,
          revisionId: REV,
          visuals: body.visuals,
          soundtrack: body.soundtrack,
          state: "queued",
        }),
      );
    },
  });
  await h.openPreview();
  await h.soundtrack().selectOption("silent");
  await h.queue().click();
  await h.panel.locator('[data-role="video-preview-pending"]').waitFor();
  h.setHead(revisionId(402));
  await h.page.getByRole("button", { name: "Reload drafts", exact: true }).click();
  await h.page.waitForFunction(
    (rev) =>
      document.querySelector('[data-role="video-preview"]')?.dataset.revisionId === rev,
    revisionId(402),
  );
  release();
  await h.page.waitForTimeout(300);
  assert.equal(await h.panel.locator('[data-role="video-preview-open"]').isVisible(), true);
  assert.equal(await h.status().count(), 0);
});

// --- AC-14 ----------------------------------------------------------------

test("the studio hides duplicate WebVTT cues on a captioned MP4", async (t) => {
  const ready = job({ id: jobId(81), state: "ready", error: null });
  const h = await openStudio(t, {
    previewView: view({ latest: ready, lastReady: ready }),
    burned: true,
  });
  await h.openPreview();
  const track = h.capture();
  await track.waitFor({ state: "attached" });
  await waitUntil(() => track.evaluate((el) => el.track.mode === "hidden"));
});

test("AC-14: the built player loads matching video and default caption URLs for the ready job", async (t) => {
  const ready = job({ id: jobId(81), state: "ready", error: null });
  const h = await openStudio(t, {
    previewView: view({ latest: ready, lastReady: ready }),
  });
  await h.openPreview();
  const video = h.player();
  await video.waitFor();
  const info = await video.evaluate((el) => ({
    tag: el.tagName,
    controls: el.controls,
    label: el.getAttribute("aria-label"),
    src: el.getAttribute("src"),
    tabIndex: el.tabIndex,
  }));
  assert.equal(info.tag, "VIDEO");
  assert.equal(info.controls, true);
  assert.ok((info.label ?? "").trim().length > 0, "the player has an accessible name");
  assert.equal(info.src, `${previewPath()}/${jobId(81)}/video`);
  const track = h.capture();
  await track.waitFor({ state: "attached" });
  const trackInfo = await track.evaluate((el) => ({
    tag: el.tagName,
    kind: el.getAttribute("kind"),
    src: el.getAttribute("src"),
    isDefault: el.default,
    label: el.getAttribute("label"),
  }));
  assert.equal(trackInfo.tag, "TRACK");
  assert.equal(trackInfo.kind, "captions");
  assert.equal(trackInfo.isDefault, true);
  assert.equal(trackInfo.src, `${previewPath()}/${jobId(81)}/captions`);
  // The browser fetched the matching video URL for the ready job.
  const deadline = Date.now() + 5000;
  while (
    Date.now() < deadline &&
    !h.previewLog.some((entry) => entry.path === `${previewPath()}/${jobId(81)}/video`)
  ) {
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.ok(
    h.previewLog.some((entry) => entry.path === `${previewPath()}/${jobId(81)}/video`),
    "the browser requested the ready job's video URL",
  );
});

test("the ready player fits a 390 px viewport whatever the video's own width", async (t) => {
  const ready = job({ id: jobId(82), state: "ready", error: null });
  const h = await openStudio(t, {
    previewView: view({ latest: ready, lastReady: ready }),
  });
  await h.page.setViewportSize({ width: 390, height: 844 });
  await h.openPreview();
  const video = h.player();
  await video.waitFor();
  // A 720 x 1280 poster gives the element the intrinsic size of a real cut
  // without needing a decodable video fixture.
  const box = await video.evaluate(async (el) => {
    const poster =
      "data:image/svg+xml," +
      encodeURIComponent(
        '<svg xmlns="http://www.w3.org/2000/svg" width="720" height="1280"><rect width="720" height="1280" fill="#223"/></svg>',
      );
    await new Promise((resolve, reject) => {
      const probe = new Image();
      probe.onload = resolve;
      probe.onerror = reject;
      probe.src = poster;
    });
    el.poster = poster;
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const rect = el.getBoundingClientRect();
    return {
      left: Math.round(rect.left),
      right: Math.round(rect.right),
      width: Math.round(rect.width),
      height: Math.round(rect.height),
      limit: document.documentElement.clientWidth,
      viewportHeight: window.innerHeight,
    };
  });
  assert.ok(box.width > 0, "the player is laid out");
  assert.ok(box.left >= 0, `player left edge ${box.left} is inside the viewport`);
  assert.ok(box.right <= box.limit, `player right edge ${box.right} is inside ${box.limit}`);
  assert.ok(box.height <= box.viewportHeight, `player height ${box.height} fits ${box.viewportHeight}`);
});

// --- AC-15 ----------------------------------------------------------------

test("AC-15: the rewrite allowlist forwards only the six creator preview routes", async () => {
  const rules = await nextConfig.rewrites();
  const previewRules = rules.filter((rule) => rule.source.includes("/previews"));
  assert.deepEqual(
    previewRules.map((rule) => rule.source).sort(),
    [
      "/api/topics/:id/outputs/Video/revisions/:revisionId/previews",
      "/api/topics/:id/outputs/Video/revisions/:revisionId/previews/:jobId/review",
      "/api/topics/:id/outputs/Video/revisions/:revisionId/previews/:jobId/captions",
      "/api/topics/:id/outputs/Video/revisions/:revisionId/previews/:jobId/video",
      "/api/topics/:id/outputs/Video/revisions/:revisionId/previews/:jobId/export/video",
      "/api/topics/:id/outputs/Video/revisions/:revisionId/previews/:jobId/export/captions",
    ].sort(),
  );
  for (const rule of previewRules) {
    assert.equal(
      rule.destination,
      rule.source.replace("/api/", "http://127.0.0.1:8080/"),
    );
  }
  const workerRules = rules.filter(
    (rule) =>
      rule.source.includes("preview-jobs") || rule.destination.includes("preview-jobs"),
  );
  assert.deepEqual(workerRules, []);
});

test("AC-15: the built proxy denies worker routes and forwards creator preview routes with Range", async () => {
  apiLog = [];
  const rangeBody = Buffer.from([0, 1, 2, 3]);
  apiReply = ({ method, path }) => {
    if (method === "GET" && path === `/topics/${TOPIC.id}/outputs/Video/revisions/${REV}/previews`) {
      return { status: 200, body: JSON.stringify({ ret: 0, data: view() }) };
    }
    if (method === "POST" && path === `/topics/${TOPIC.id}/outputs/Video/revisions/${REV}/previews`) {
      return { status: 200, body: JSON.stringify({ ret: 0, data: job() }) };
    }
    if (path === `/topics/${TOPIC.id}/outputs/Video/revisions/${REV}/previews/${jobId(91)}/video`) {
      return {
        status: 206,
        headers: {
          "Content-Type": "video/mp4",
          "Content-Range": "bytes 0-3/16",
          "Accept-Ranges": "bytes",
          "Cache-Control": "no-store",
        },
        body: rangeBody,
      };
    }
    if (path === `/topics/${TOPIC.id}/outputs/Video/revisions/${REV}/previews/${jobId(91)}/captions`) {
      return {
        status: 200,
        headers: {
          "Content-Type": "text/vtt; charset=utf-8",
          "Cache-Control": "no-store",
        },
        body: "WEBVTT\n",
      };
    }
    return httpError(404);
  };

  // Worker routes are not proxied: Next answers 404 and the API hears nothing.
  const claim = await fetch(`${base}/api/preview-jobs/claim`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  });
  assert.equal(claim.status, 404);
  const inputs = await fetch(`${base}/api/preview-jobs/${jobId(91)}/inputs/0`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ lease: assetId(99) }),
  });
  assert.equal(inputs.status, 404);
  const renew = await fetch(`${base}/api/preview-jobs/${jobId(91)}/renew`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ lease: assetId(99) }),
  });
  assert.equal(renew.status, 404);
  const finish = await fetch(`${base}/api/preview-jobs/${jobId(91)}/finish`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ lease: assetId(99), error: "media" }),
  });
  assert.equal(finish.status, 404);
  assert.equal(apiLog.length, 0, "worker routes never reach the loopback API");

  // Creator routes reach the API without the /api prefix.
  const read = await fetch(`${base}/api/topics/${TOPIC.id}/outputs/Video/revisions/${REV}/previews`);
  assert.equal(read.status, 200);
  assert.deepEqual(await read.json(), { ret: 0, data: view() });
  assert.equal(
    apiLog.at(-1).path,
    `/topics/${TOPIC.id}/outputs/Video/revisions/${REV}/previews`,
  );

  const queueBody = {
    requestId: jobId(92),
    visuals: VISUALS,
    soundtrack: { kind: "silent" },
  };
  const queued = await fetch(
    `${base}/api/topics/${TOPIC.id}/outputs/Video/revisions/${REV}/previews`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(queueBody),
    },
  );
  assert.equal(queued.status, 200);
  assert.deepEqual(await queued.json(), { ret: 0, data: job() });
  assert.equal(
    apiLog.at(-1).path,
    `/topics/${TOPIC.id}/outputs/Video/revisions/${REV}/previews`,
  );
  assert.equal(apiLog.at(-1).raw, JSON.stringify(queueBody));

  // Range forwarding reaches the API and the partial bytes come back intact.
  const ranged = await fetch(
    `${base}/api/topics/${TOPIC.id}/outputs/Video/revisions/${REV}/previews/${jobId(91)}/video`,
    { headers: { Range: "bytes=0-3" } },
  );
  assert.equal(ranged.status, 206);
  assert.equal(ranged.headers.get("content-range"), "bytes 0-3/16");
  assert.equal(ranged.headers.get("accept-ranges"), "bytes");
  assert.equal(ranged.headers.get("cache-control"), "no-store");
  assert.equal(ranged.headers.get("content-type"), "video/mp4");
  assert.deepEqual(Buffer.from(await ranged.arrayBuffer()), rangeBody);
  const forwardedVideo = apiLog.find(
    (entry) =>
      entry.path ===
      `/topics/${TOPIC.id}/outputs/Video/revisions/${REV}/previews/${jobId(91)}/video`,
  );
  assert.ok(forwardedVideo, "the loopback API received the video request");
  assert.equal(forwardedVideo.headers.range, "bytes=0-3");

  // Captions are forwarded raw with their WebVTT content type.
  const captions = await fetch(
    `${base}/api/topics/${TOPIC.id}/outputs/Video/revisions/${REV}/previews/${jobId(91)}/captions`,
  );
  assert.equal(captions.status, 200);
  assert.match(captions.headers.get("content-type") ?? "", /^text\/vtt/);
  assert.equal(captions.headers.get("cache-control"), "no-store");
  assert.equal(await captions.text(), "WEBVTT\n");
});
