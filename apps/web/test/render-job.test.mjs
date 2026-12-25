// Browser scenarios for US-006: Queue and Refresh preparation for a saved Video
// revision. Creator render-job traffic goes through the built next.config.mjs
// rewrite to a loopback API; worker routes must stay 404 through /api. Every
// other studio request is served by synthetic Playwright fixtures.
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

const SLOTS = ["Hook", "Setup", "Change", "Result", "Takeaway", "Audio"];
const REV = revisionId(401);
const TOPIC = { id: id(11), title: "Render studio", format: "Video", style: "Color" };
const OTHER = { id: id(12), title: "Second studio", format: "Video", style: "Color" };

const A = assetId(1);
const B = assetId(2);
const W = assetId(3);
// The example queueBody slots: five visuals confirmed to A and null Audio.
const CONFIRMED = {
  Hook: A,
  Setup: A,
  Change: A,
  Result: A,
  Takeaway: A,
  Audio: null,
};
const asset = (assetResource, mime = "image/png") => ({
  id: assetResource,
  name: `${assetResource.slice(-4)}.bin`,
  mime,
  size: 8,
  rights: "Original work",
});
const ASSETS = [asset(A), asset(B, "image/jpeg"), asset(W, "audio/wav")];

/** A complete MediaView for the requested saved revision. */
const mediaView = (slots = CONFIRMED, rev = REV, assets = ASSETS) => ({
  revisionId: rev,
  assets,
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

const payload =
  '{"style":"Color","scenes":[{"seconds":4,"line":"Why?","caption":"Why","note":""},{"seconds":6,"line":"Start.","caption":"Start","note":""},{"seconds":6,"line":"Change.","caption":"Change","note":""},{"seconds":7,"line":"Result.","caption":"Result","note":""},{"seconds":7,"line":"Takeaway.","caption":"Take","note":""}]}';
const board = `${STORYBOARD_PREFIX}${payload}`;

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

/** One saved Video RevisionView whose head is the given revision. */
function boardView(topic, rev, version = 1, saved = {}) {
  const { text = board, snapshot = snapshotId(1) } = saved;
  return {
    topicId: topic.id,
    kind: "Video",
    history: [
      {
        revision: {
          id: rev,
          topicId: topic.id,
          snapshotId: snapshot,
          kind: "Video",
          version,
          text,
        },
        briefVersion: 1,
        needsReview: false,
        editorial: { status: "Approved" },
      },
    ],
    choices: [{ snapshotId: snapshotId(1), briefVersion: 1 }],
  };
}

/** The public queued job shape for one confirmed slots object. */
const job = (topicId, slots = CONFIRMED, over = {}) => ({
  id: jobId(1),
  topicId,
  revisionId: REV,
  slots,
  state: "queued",
  progress: 0,
  receipt: null,
  ...over,
});

/** The loopback API path P receives from the Next rewrite (no /api prefix). */
const apiPath = (topicId, rev = REV) =>
  `/topics/${topicId}/outputs/Video/revisions/${rev}/render-job`;

// --- loopback API ---------------------------------------------------------

let apiLog = [];
let apiReply = () => httpError(404);
let api;
let apiPort = 0;

const jsonOk = (data) => ({
  status: 200,
  body: JSON.stringify({ ret: 0, data }),
});

function startApi() {
  api = createHttpServer((request, response) => {
    const chunks = [];
    request.on("data", (chunk) => chunks.push(chunk));
    request.on("end", async () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      apiLog.push({ method: request.method, path: request.url, body: raw });
      let reply;
      try {
        reply = await apiReply({ method: request.method, path: request.url, raw });
      } catch {
        reply = httpError(500);
      }
      if (reply.destroy === true) {
        request.socket.destroy();
        return;
      }
      response.writeHead(reply.status ?? 200, {
        "content-type": reply.contentType ?? "application/json",
      });
      response.end(reply.body ?? "");
    });
  });
  return new Promise((resolve) => api.listen(apiPort, "127.0.0.1", resolve));
}

// --- built studio ---------------------------------------------------------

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
  project = mkdtempSync(join(webRoot, ".next-render-job-"));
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

// --- studio page harness --------------------------------------------------

const isRenderJob = (url) => url.pathname.endsWith("/render-job");

/**
 * Open the built studio for one saved Video revision. Everything under /api is
 * answered by synthetic fixtures except the creator render-job path, which is
 * left to reach the Next rewrite and the loopback API.
 */
async function openStudio(t, options = {}) {
  const {
    topic = TOPIC,
    other = null,
    media = ({ revisionId: rev }) => mediaView(CONFIRMED, rev),
    put = ({ revisionId: rev }) => mediaView(CONFIRMED, rev),
    mediaRefuse = false,
    width = 1440,
    height = 900,
  } = options;
  const listed = other === null ? [topic] : [topic, other];
  const topics = new Map(listed.map((entry) => [entry.id, entry]));
  const heads = new Map(
    listed.map((entry, index) => [
      entry.id,
      { rev: revisionId(400 + index * 10 + 1), version: 1 },
    ]),
  );
  const context = await browser.newContext({ viewport: { width, height } });
  t.after(() => context.close());
  const page = await context.newPage();
  page.setDefaultTimeout(10000);
  const mediaLog = [];
  await page.route(
    (url) =>
      url.origin === base &&
      url.pathname.startsWith("/api/") &&
      !isRenderJob(url),
    async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      const method = request.method();
      const segments = url.pathname.split("/");
      if (url.pathname === "/api/topics" && method === "GET") {
        await route.fulfill(ok(listed));
        return;
      }
      const topicId = segments[3];
      const known = topics.get(topicId);
      if (known === undefined) {
        await route.fulfill(httpError(404));
        return;
      }
      if (
        segments[4] === "outputs" &&
        segments[5] === "Video" &&
        segments[6] === "revisions" &&
        segments.length === 7
      ) {
        const head = heads.get(topicId);
        if (method === "POST") {
          const submitted = JSON.parse(request.postData() ?? "{}");
          head.version += 1;
          head.rev = revisionId(400 + (head.version - 1) * 10 + 1);
          // The saved head echoes the submitted storyboard document.
          const saved = {
            text: submitted.text,
            snapshot: submitted.snapshotId ?? snapshotId(1),
          };
          await route.fulfill(
            ok(boardView(known, head.rev, head.version, saved), 201),
          );
          return;
        }
        await route.fulfill(ok(boardView(known, head.rev, head.version)));
        return;
      }
      if (segments.length === 9 && segments[8] === "media") {
        const rev = segments[7];
        mediaLog.push({ method, path: url.pathname, body: request.postData() });
        if (method === "GET") {
          await route.fulfill(
            mediaRefuse
              ? httpError(500)
              : ok(await media({ topicId, revisionId: rev })),
          );
          return;
        }
        if (method === "PUT") {
          await route.fulfill(ok(await put({ topicId, revisionId: rev })));
          return;
        }
      }
      await route.fulfill(httpError(404));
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
  const library = page.locator('[data-role="media-library"]');

  /** Close any open topic, then open the Outputs panel and its media. */
  async function open(topicId) {
    if (await detail.evaluate((element) => element.hasAttribute("open"))) {
      await detail.getByRole("button", { name: "Close", exact: true }).click();
      await page.waitForFunction(
        () =>
          !document
            .querySelector('[data-role="topic-detail"]')
            ?.hasAttribute("open"),
      );
    }
    await page
      .locator(`[data-topic-id="${topicId}"]`)
      .getByRole("button", { name: /^Open / })
      .click();
    await detail.waitFor();
    await detail.getByRole("button", { name: "Outputs", exact: true }).click();
    await page.locator('[data-role="saved-review"]').waitFor();
    await library.locator('[data-role="media-open"]').click();
    await library
      .locator('[data-role="media-slots"], [data-role="media-unknown"]')
      .first()
      .waitFor();
  }

  await open(topic.id);

  const slot = (name) =>
    page.locator(`[data-role="media-slot"][data-slot="${name}"]`);
  const methods = (method) => apiLog.filter((entry) => entry.method === method);

  return {
    page,
    context,
    mediaLog,
    open,
    methods,
    queue: () => page.locator('[data-role="render-queue"]'),
    refresh: () => page.locator('[data-role="render-refresh"]'),
    status: () => page.locator('[data-role="render-status"]'),
    select: (name) => slot(name).locator("select"),
    confirm: (name) => slot(name).locator('[data-role="media-confirm"]'),
    /** Resolve once the indexed media request has been handled. */
    mediaSettled: () =>
      page.waitForFunction(
        () => document.querySelector('[data-role="media-pending"]') === null,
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

// --- AC-1 -----------------------------------------------------------------

test("AC-1: the built Next proxy returns 404 for both worker routes", async () => {
  apiLog = [];
  const workerRequests = [
    { path: "/api/render-jobs/claim", body: "{}" },
    {
      path: `/api/render-jobs/${jobId(1)}/report`,
      body: JSON.stringify({ lease: assetId(9), progress: 50 }),
    },
  ];
  for (const { path, body } of workerRequests) {
    const response = await fetch(`${base}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body,
    });
    assert.equal(response.status, 404, path);
  }
  assert.equal(apiLog.length, 0, "no worker request reaches the loopback API");
});

test("AC-1: the rewrite allowlist adds only the creator render-job path", async () => {
  const rules = await nextConfig.rewrites();
  assert.equal(
    rules.find(
      (rule) =>
        rule.source ===
        "/api/topics/:id/outputs/Video/revisions/:revisionId/render-job",
    )?.destination,
    "http://127.0.0.1:8080/topics/:id/outputs/Video/revisions/:revisionId/render-job",
  );
  const renderSources = rules
    .map((rule) => rule.source)
    .filter((source) => source.includes("render-job"));
  assert.deepEqual(renderSources, [
    "/api/topics/:id/outputs/Video/revisions/:revisionId/render-job",
  ]);
});

// --- AC-2 -----------------------------------------------------------------

test("AC-2: Queue stays disabled or unavailable without confirmed complete saved media", async (t) => {
  apiLog = [];
  const partial = await openStudio(t, {
    media: ({ revisionId: rev }) =>
      mediaView({ ...CONFIRMED, Hook: null }, rev),
  });
  assert.equal(await partial.queue().isDisabled(), true);
  await partial.queue().click({ force: true, timeout: 500 }).catch(() => {});
  assert.equal(apiLog.length, 0);

  const unresolved = await openStudio(t, {
    media: ({ revisionId: rev }) =>
      mediaView({ ...CONFIRMED, Setup: assetId(99) }, rev),
  });
  assert.equal(await unresolved.queue().isDisabled(), true);
  assert.equal(apiLog.length, 0);

  const unknown = await openStudio(t, { mediaRefuse: true });
  assert.equal(await unknown.page.locator('[data-role="render-queue"]').count(), 0);
  assert.equal(apiLog.length, 0);
});

// --- AC-3 -----------------------------------------------------------------

test("AC-3: Queue posts the complete confirmed slots even with other proposed choices", async (t) => {
  apiLog = [];
  apiReply = () => jsonOk(job(TOPIC.id, CONFIRMED));
  const h = await openStudio(t);
  // Proposed choices that differ from the confirmed selection stay unsaved.
  await h.select("Hook").selectOption(B);
  await h.select("Setup").selectOption(B);
  await h.queue().click();
  await h.status().waitFor();
  assert.equal(apiLog.length, 1);
  assert.equal(apiLog[0].method, "POST");
  assert.equal(apiLog[0].path, apiPath(TOPIC.id));
  assert.equal(apiLog[0].body, JSON.stringify({ slots: CONFIRMED }));
  assert.deepEqual(JSON.parse(apiLog[0].body), {
    slots: {
      Hook: A,
      Setup: A,
      Change: A,
      Result: A,
      Takeaway: A,
      Audio: null,
    },
  });
});

// --- AC-4 -----------------------------------------------------------------

test("AC-4: a second Queue click while the request is pending posts nothing more", async (t) => {
  apiLog = [];
  let release;
  const gate = new Promise((resolve) => (release = resolve));
  apiReply = async () => {
    await gate;
    return jsonOk(job(TOPIC.id, CONFIRMED));
  };
  const h = await openStudio(t);
  await h.page.evaluate(() => {
    const button = document.querySelector('[data-role="render-queue"]');
    button.click();
    button.click();
  });
  await h.page.locator('[data-role="render-pending"]').waitFor();
  await h.queue().click({ force: true, timeout: 500 }).catch(() => {});
  // A click resolves before its request reaches the stub, so wait for it.
  await waitUntil(() => apiLog.length > 0);
  assert.equal(apiLog.length, 1);
  release();
  await h.status().waitFor();
  assert.equal(apiLog.length, 1);
});

// --- AC-5 -----------------------------------------------------------------

test("AC-5: Queue cannot dispatch while a media mutation is pending", async (t) => {
  apiLog = [];
  apiReply = () => jsonOk(job(TOPIC.id, CONFIRMED));
  let release;
  const gate = new Promise((resolve) => (release = resolve));
  const h = await openStudio(t, {
    put: async ({ revisionId: rev }) => {
      await gate;
      return mediaView({ ...CONFIRMED, Hook: B }, rev);
    },
  });
  await h.select("Hook").selectOption(B);
  await h.confirm("Hook").click();
  await h.page.locator('[data-role="media-pending"]').waitFor();
  assert.equal(await h.queue().isDisabled(), true);
  await h.queue().click({ force: true, timeout: 500 }).catch(() => {});
  assert.equal(apiLog.length, 0);
  release();
  await h.mediaSettled();
  assert.equal(apiLog.length, 0);
});

// --- AC-6 -----------------------------------------------------------------

test("AC-6: Refresh asks the loopback API for the selected revision's job", async (t) => {
  apiLog = [];
  apiReply = () => jsonOk(null);
  const h = await openStudio(t);
  await h.refresh().click();
  await h.page.locator('[data-role="render-empty"]').waitFor();
  assert.equal(apiLog.length, 1);
  assert.equal(apiLog[0].method, "GET");
  assert.equal(apiLog[0].path, apiPath(TOPIC.id));
  assert.equal(apiLog[0].body, "");
});

// --- AC-7 -----------------------------------------------------------------

test("AC-7: a valid job renders the saved revision with its state and percentage", async (t) => {
  apiLog = [];
  apiReply = () => jsonOk(null);
  const h = await openStudio(t);
  const cases = [
    { state: "queued", label: "Queued", progress: 0, receipt: null },
    { state: "running", label: "Running", progress: 0, receipt: null },
    { state: "running", label: "Running", progress: 50, receipt: null },
    { state: "interrupted", label: "Interrupted", progress: 50, receipt: null },
    {
      state: "prepared",
      label: "Prepared",
      progress: 100,
      receipt: { version: 1, jobId: jobId(1) },
    },
  ];
  for (const value of cases) {
    apiReply = () =>
      jsonOk(
        job(TOPIC.id, CONFIRMED, {
          state: value.state,
          progress: value.progress,
          receipt: value.receipt,
        }),
      );
    const responded = h.page.waitForResponse(
      (response) =>
        response.url().endsWith("/render-job") &&
        response.request().method() === "GET",
    );
    await h.refresh().click();
    await responded;
    await h.page.waitForFunction(
      ([state, progress]) => {
        const region = document.querySelector('[data-role="render-status"]');
        return (
          region?.dataset.state === state &&
          region?.dataset.progress === progress
        );
      },
      [value.state, String(value.progress)],
    );
    const text = await h.status().innerText();
    assert.ok(text.includes(REV), `${value.label}: ${text} shows the revision`);
    assert.ok(text.includes(value.label), `${text} shows ${value.label}`);
    assert.ok(text.includes(`${value.progress}%`), `${text} shows the percentage`);
  }
});

// --- AC-8 -----------------------------------------------------------------

test("AC-8: a prepared receipt displays Preparation complete", async (t) => {
  apiLog = [];
  apiReply = () =>
    jsonOk(
      job(TOPIC.id, CONFIRMED, {
        state: "prepared",
        progress: 100,
        receipt: { version: 1, jobId: jobId(1) },
      }),
    );
  const h = await openStudio(t);
  await h.refresh().click();
  const complete = h.page.locator('[data-role="render-complete"]');
  await complete.waitFor();
  assert.equal(await complete.innerText(), "Preparation complete");
  assert.equal(await h.status().getAttribute("data-state"), "prepared");
});

// --- AC-9 -----------------------------------------------------------------

test("AC-9: a successful null lookup displays No job for this selection", async (t) => {
  apiLog = [];
  apiReply = () => jsonOk(null);
  const h = await openStudio(t);
  await h.refresh().click();
  const empty = h.page.locator('[data-role="render-empty"]');
  await empty.waitFor();
  assert.equal(await empty.innerText(), "No job for this selection");
  assert.equal(await h.status().count(), 0);
  assert.equal(await h.page.locator('[data-role="render-unknown"]').count(), 0);
});

// --- AC-10 ----------------------------------------------------------------

test("AC-10: malformed or mismatched responses show unknown status with Refresh", async (t) => {
  apiLog = [];
  const valid = job(TOPIC.id, CONFIRMED);
  const bad = [
    ["wrong topic", () => jsonOk({ ...valid, topicId: id(99) })],
    ["wrong revision", () => jsonOk({ ...valid, revisionId: revisionId(999) })],
    ["wrong visual slot", () => jsonOk({ ...valid, slots: { ...CONFIRMED, Hook: B } })],
    ["wrong Audio slot", () => jsonOk({ ...valid, slots: { ...CONFIRMED, Audio: W } })],
    ["queued at 50", () => jsonOk({ ...valid, state: "queued", progress: 50 })],
    [
      "prepared without receipt",
      () => jsonOk({ ...valid, state: "prepared", progress: 100, receipt: null }),
    ],
    [
      "receipt for another job",
      () =>
        jsonOk({
          ...valid,
          state: "prepared",
          progress: 100,
          receipt: { version: 1, jobId: jobId(2) },
        }),
    ],
    ["unknown state", () => jsonOk({ ...valid, state: "paused" })],
    ["leaked worker lease", () => jsonOk({ ...valid, lease: assetId(9) })],
    ["extra job key", () => jsonOk({ ...valid, extra: true })],
    ["non canonical job id", () => jsonOk({ ...valid, id: "not-a-uuid" })],
    ["missing job keys", () => jsonOk({ slots: CONFIRMED })],
    [
      "non zero ret",
      () =>
        ({ status: 200, contentType: "application/json",
           body: JSON.stringify({ ret: 1, data: valid }) }),
    ],
    [
      "envelope with extra key",
      () =>
        ({ status: 200, contentType: "application/json",
           body: JSON.stringify({ ret: 0, data: valid, extra: 1 }) }),
    ],
    ["non JSON body", () => ({ status: 200, contentType: "application/json", body: "nope" })],
    ["server failure", () => httpError(500)],
  ];
  apiReply = () => jsonOk(valid);
  const h = await openStudio(t);
  for (const [label, reply] of bad) {
    apiReply = reply;
    const responded = h.page.waitForResponse((response) =>
      response.url().endsWith("/render-job"),
    );
    await h.refresh().click();
    await responded;
    const unknown = h.page.locator('[data-role="render-unknown"]');
    await unknown.waitFor();
    assert.equal(await unknown.count(), 1, label);
    assert.equal(await h.status().count(), 0, label);
    assert.equal(await h.refresh().isEnabled(), true, label);
    // An ambiguous Refresh leaves Queue unavailable until a successful one.
    assert.equal(await h.queue().isDisabled(), true, label);
    // Recover to a shown job so the next case starts from a known display.
    apiReply = () => jsonOk(valid);
    const recovered = h.page.waitForResponse((response) =>
      response.url().endsWith("/render-job"),
    );
    await h.refresh().click();
    await recovered;
    await h.status().waitFor();
    assert.equal(await h.queue().isEnabled(), true, label);
  }
});

// --- AC-11 ----------------------------------------------------------------

test("AC-11: an ambiguous admission leaves Queue unavailable until a successful Refresh", async (t) => {
  const behaviours = [
    ["network failure", () => ({ destroy: true })],
    [
      "mismatched success",
      () => jsonOk(job(TOPIC.id, CONFIRMED, { slots: { ...CONFIRMED, Hook: B } })),
    ],
  ];
  for (const [label, reply] of behaviours) {
    apiLog = [];
    apiReply = reply;
    const h = await openStudio(t);
    await h.queue().click();
    await h.page.locator('[data-role="render-unknown"]').waitFor();
    assert.equal(await h.queue().isDisabled(), true, label);
    assert.equal(apiLog.length, 1, label);
    await h.queue().click({ force: true, timeout: 500 }).catch(() => {});
    assert.equal(apiLog.length, 1, `${label}: Queue never replays automatically`);
    apiReply = () => jsonOk(null);
    await h.refresh().click();
    await h.page.locator('[data-role="render-empty"]').waitFor();
    assert.equal(apiLog.length, 2, label);
    assert.equal(await h.queue().isEnabled(), true, label);
  }
});

test("AC-11: an ambiguous lookup leaves Queue unavailable until a successful Refresh", async (t) => {
  apiLog = [];
  apiReply = () => ({ destroy: true });
  const h = await openStudio(t);
  // Queue is available before the lookup fails, so the block is the lookup's.
  assert.equal(await h.queue().isEnabled(), true);
  await h.refresh().click();
  await h.page.locator('[data-role="render-unknown"]').waitFor();
  assert.equal(await h.queue().isDisabled(), true);
  assert.equal(apiLog.length, 1);
  await h.queue().click({ force: true, timeout: 500 }).catch(() => {});
  assert.equal(apiLog.length, 1, "Queue never replays after an ambiguous lookup");
  apiReply = () => jsonOk(null);
  await h.refresh().click();
  await h.page.locator('[data-role="render-empty"]').waitFor();
  assert.equal(apiLog.length, 2);
  assert.equal(await h.queue().isEnabled(), true);
});

test("AC-11: an unresolved ambiguity survives a selection change until Refresh confirms", async (t) => {
  apiLog = [];
  apiReply = () => ({ destroy: true });
  const h = await openStudio(t, {
    put: ({ revisionId: rev }) => mediaView({ ...CONFIRMED, Hook: B }, rev),
  });
  await h.refresh().click();
  await h.page.locator('[data-role="render-unknown"]').waitFor();
  assert.equal(await h.queue().isDisabled(), true);
  // Confirming other saved slots clears the display but not the ambiguity.
  await h.select("Hook").selectOption(B);
  await h.confirm("Hook").click();
  await h.page.waitForFunction(
    () =>
      document.querySelector('[data-role="media-pending"]') === null &&
      document.querySelector('[data-role="render-status"]') === null,
  );
  assert.equal(await h.queue().isDisabled(), true);
  assert.equal(apiLog.filter((entry) => entry.method === "POST").length, 0);
  // A successful Refresh of the new selection is what makes Queue available.
  apiReply = () => jsonOk(null);
  await h.refresh().click();
  await h.page.locator('[data-role="render-empty"]').waitFor();
  assert.equal(await h.queue().isEnabled(), true);
});

// --- AC-12 ----------------------------------------------------------------

test("AC-12: a rejected admission displays guidance to check approval and reload media", async (t) => {
  apiLog = [];
  apiReply = () => httpError(409);
  const h = await openStudio(t);
  await h.queue().click();
  const guidance = h.page.locator('[data-role="render-guidance"]');
  await guidance.waitFor();
  const text = await guidance.innerText();
  assert.match(text, /approval/i);
  assert.match(text, /reload media/i);
  assert.equal(await h.status().count(), 0);
  assert.equal(await h.page.locator('[data-role="render-unknown"]').count(), 0);
  assert.equal(apiLog.length, 1);
  // A definite rejection is not ambiguous, so Queue stays available.
  assert.equal(await h.queue().isEnabled(), true);
});

// --- AC-13 ----------------------------------------------------------------

test("AC-13: a late response after the saved revision changes leaves the new display untouched", async (t) => {
  apiLog = [];
  let release;
  const gate = new Promise((resolve) => (release = resolve));
  apiReply = async () => {
    await gate;
    return jsonOk(job(TOPIC.id, CONFIRMED));
  };
  const h = await openStudio(t);
  await h.refresh().click();
  await h.page.locator('[data-role="render-pending"]').waitFor();
  // Save a new head revision while the lookup for the old one is in flight.
  await h.page.locator('[data-role="storyboard-scene-tab"][data-scene="Hook"]').click();
  await h.page.locator('[data-role="scene-line"]').fill("Changed line");
  const saved = h.page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      response.url().endsWith("/outputs/Video/revisions"),
  );
  await h.page.locator('[data-role="outputs-save"]').click();
  await saved;
  await h.page.waitForFunction(
    (old) =>
      document.querySelector('[data-role="media-library"]')?.dataset.revisionId !==
      old,
    REV,
  );
  release();
  await h.page.waitForTimeout(300);
  assert.equal(await h.status().count(), 0);
  assert.equal(await h.page.locator('[data-role="render-unknown"]').count(), 0);
  assert.equal(await h.page.locator('[data-role="render-empty"]').count(), 0);
});

test("AC-13: a late response after the saved slots change leaves the new display untouched", async (t) => {
  apiLog = [];
  let release;
  const gate = new Promise((resolve) => (release = resolve));
  apiReply = async () => {
    await gate;
    return jsonOk(job(TOPIC.id, CONFIRMED));
  };
  const h = await openStudio(t, {
    put: ({ revisionId: rev }) => mediaView({ ...CONFIRMED, Hook: B }, rev),
  });
  await h.queue().click();
  await h.page.locator('[data-role="render-pending"]').waitFor();
  // Confirm a different saved selection while the admission is still in flight.
  await h.select("Hook").selectOption(B);
  await h.confirm("Hook").click();
  await h.page.waitForFunction(
    (saved) =>
      document.querySelector('[data-role="media-pending"]') === null &&
      document.querySelector('[data-role="media-slot"][data-slot="Hook"] select')
        ?.value === saved,
    B,
  );
  release();
  await h.page.waitForTimeout(300);
  assert.equal(await h.status().count(), 0);
  assert.equal(await h.page.locator('[data-role="render-unknown"]').count(), 0);
  // The new selection has its own lookup.
  apiReply = () => jsonOk(null);
  await h.refresh().click();
  await h.page.locator('[data-role="render-empty"]').waitFor();
  assert.equal(apiLog.at(-1).method, "GET");
  assert.equal(apiLog.at(-1).path, apiPath(TOPIC.id));
});

test("AC-13: a late response after switching topics leaves the new display untouched", async (t) => {
  apiLog = [];
  let release;
  const gate = new Promise((resolve) => (release = resolve));
  apiReply = async () => {
    await gate;
    return jsonOk(job(TOPIC.id, CONFIRMED));
  };
  const h = await openStudio(t, { topic: TOPIC, other: OTHER });
  await h.refresh().click();
  await h.page.locator('[data-role="render-pending"]').waitFor();
  await h.open(OTHER.id);
  assert.equal(
    await h.page.locator('[data-role="media-library"]').getAttribute("data-revision-id"),
    revisionId(411),
  );
  release();
  await h.page.waitForTimeout(300);
  assert.equal(await h.status().count(), 0);
  assert.equal(await h.page.locator('[data-role="render-unknown"]').count(), 0);
});

// --- AC-14 ----------------------------------------------------------------

test("AC-14: changing confirmed slots clears the prior job display", async (t) => {
  apiLog = [];
  apiReply = () => jsonOk(job(TOPIC.id, CONFIRMED));
  const h = await openStudio(t, {
    put: ({ revisionId: rev }) => mediaView({ ...CONFIRMED, Hook: B }, rev),
  });
  await h.refresh().click();
  await h.status().waitFor();
  await h.select("Hook").selectOption(B);
  await h.confirm("Hook").click();
  await h.page.waitForFunction(
    () =>
      document.querySelector('[data-role="media-pending"]') === null &&
      document.querySelector('[data-role="render-status"]') === null,
  );
  assert.equal(await h.status().count(), 0);
  assert.equal(await h.page.locator('[data-role="render-empty"]').count(), 0);
  assert.equal(await h.page.locator('[data-role="render-unknown"]').count(), 0);
  assert.equal(h.methods("GET").length, 1);
  // The new selection can be queued again.
  apiReply = () => jsonOk(job(TOPIC.id, { ...CONFIRMED, Hook: B }));
  await h.queue().click();
  await h.status().waitFor();
  assert.deepEqual(JSON.parse(apiLog.at(-1).body), {
    slots: { ...CONFIRMED, Hook: B },
  });
});
