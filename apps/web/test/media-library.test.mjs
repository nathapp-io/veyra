// Browser scenarios for US-005: the revision-keyed MediaLibrary on the saved
// Video head. Media requests are consumed by the intercept callback before the
// generic revisions handler; nothing here edits outputs-browser.mjs. The
// built-proxy smoke (AC-13) builds an isolated Next app whose rewrite points
// at a free loopback port and forwards to a real in-process API.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createServer } from "node:net";
import { fileURLToPath } from "node:url";
import {
  studio,
  video,
  post,
  choice,
  ok,
  httpError,
  revisionId,
  revisionEntry,
  revisionView,
  approved,
} from "./outputs-browser.mjs";
import { STORYBOARD_PREFIX } from "../app/storyboard.ts";
import nextConfig from "../next.config.mjs";

const payload =
  '{"style":"Color","scenes":[{"seconds":4,"line":"How much smaller?","caption":"Smaller?","note":""},{"seconds":6,"line":"Start with 1,000 KB.","caption":"1,000 KB","note":""},{"seconds":6,"line":"Convert to 600 KB.","caption":"600 KB","note":""},{"seconds":7,"line":"That saves 400 KB.","caption":"40% saved","note":"Pause"},{"seconds":7,"line":"Check the image quality.","caption":"Check quality","note":""}]}';
const board = `${STORYBOARD_PREFIX}${payload}`;
const SLOTS = ["Hook", "Setup", "Change", "Result", "Takeaway", "Audio"];
const PNG = Buffer.from("89504e470d0a1a0a", "hex");
const PNG_BASE64 = "iVBORw0KGgo=";
const REV = revisionId(401);

const mediaPath = (topicId, rev = REV) =>
  `/api/topics/${topicId}/outputs/Video/revisions/${rev}/media`;
const importPath = (topicId) => `/api/topics/${topicId}/media`;

const asset = (n, over = {}) => ({
  id: `A${n}`,
  name: `demo${n}.png`,
  mime: "image/png",
  size: 8,
  rights: "Original work",
  ...over,
});
const mediaView = (assets = [], rev = REV) => ({
  revisionId: rev,
  assets,
  slots: Object.fromEntries(SLOTS.map((slot) => [slot, null])),
});

function videoView(topic, text = board) {
  return revisionView(topic.id, "Video", {
    history: [
      revisionEntry({
        topicId: topic.id,
        kind: "Video",
        version: 1,
        briefVersion: 1,
        text,
        revision: 401,
        editorial: approved(),
      }),
    ],
    choices: [choice(1)],
  });
}

/** Consume media requests before the generic revisions handler. */
function mediaIntercept(state) {
  return async ({ route, request, url }) => {
    if (!url.pathname.endsWith("/media")) return false;
    const method = request.method();
    state.log.push({ method, path: url.pathname, body: request.postData() });
    const handler = method === "GET" ? state.get : state.post;
    await route.fulfill(await handler({ url, request }));
    return true;
  };
}
const newState = (overrides = {}) => ({
  log: [],
  get: () => ok(mediaView([asset(1)])),
  post: () => ok(asset(2), 201),
  ...overrides,
});

async function openVideo(t, topic, state, view = videoView(topic)) {
  const h = await studio(t, {
    active: [topic],
    views: { [`${topic.id}:Video`]: view },
    intercept: mediaIntercept(state),
  });
  h.page.setDefaultTimeout(10000);
  await h.waitForCollection([topic.id]);
  await h.openOutputs(topic.id);
  await h.page.waitForSelector('[data-role="saved-review"]');
  return h;
}

const lib = (h) => h.page.locator('[data-role="media-library"]');
const openBtn = (h) => h.page.locator('[data-role="media-open"]');
const importBtn = (h) => h.page.locator('[data-role="media-import"]');
const approve = (h) => h.page.locator('[data-role="media-approve"]');
const rights = (h) => h.page.locator('[data-role="media-rights"]');
const fileInput = (h) => h.page.locator('[data-role="media-file"]');
const refresh = (h) => h.page.locator('[data-role="media-refresh"]');
const pending = (h) => h.page.locator('[data-role="media-pending"]');
const mediaLog = (state, method) =>
  state.log.filter((entry) => entry.method === method);

async function openLibrary(h) {
  await openBtn(h).click();
  await importBtn(h).waitFor();
}
async function fillForm(h, { file = true, text = "Original work", ok = true } = {}) {
  if (file) {
    await fileInput(h).setInputFiles({
      name: "demo.png",
      mimeType: "image/png",
      buffer: PNG,
    });
  }
  if (text !== "") await rights(h).fill(text);
  if (ok) await approve(h).check();
}
const settled = (h) =>
  h.page.waitForFunction(
    () => !document.querySelector('[data-role="media-pending"]'),
  );

// --- AC-1 -----------------------------------------------------------------

test("AC-1: Open media shows on the saved Video head that yields a board, with no default requests", async (t) => {
  const saved = video(1, "Saved board");
  const state = newState();
  const h = await openVideo(t, saved, state);
  assert.equal(await openBtn(h).count(), 1);
  assert.equal(await lib(h).getAttribute("data-revision-id"), REV);
  assert.equal(await lib(h).getAttribute("data-topic-id"), saved.id);
  await h.page.waitForTimeout(200);
  assert.equal(state.log.length, 0);
});

test("AC-1: Open media is absent for plain Video, unsaved boards, older rows and Post", async (t) => {
  const plain = video(2, "Plain video");
  const h = await openVideo(t, plain, newState(), videoView(plain, "Just text"));
  assert.equal(await openBtn(h).count(), 0);
  await h.page.locator('[data-role="outputs-start-storyboard"]').click();
  await h.page.waitForSelector('[data-role="storyboard-editor"]');
  assert.equal(await openBtn(h).count(), 0);

  const older = video(3, "Older board");
  const view = videoView(older, "Plain head");
  view.history.push(
    revisionEntry({
      topicId: older.id,
      kind: "Video",
      version: 0,
      briefVersion: 1,
      text: board,
      revision: 402,
      snapshot: 1,
    }),
  );
  const h2 = await openVideo(t, older, newState(), view);
  assert.equal(await openBtn(h2).count(), 0);

  const p = post(4, "A post");
  const hp = await studio(t, {
    active: [p],
    views: {
      [`${p.id}:Post`]: revisionView(p.id, "Post", {
        history: [
          revisionEntry({
            topicId: p.id,
            kind: "Post",
            version: 1,
            briefVersion: 1,
            text: board,
            revision: 401,
          }),
        ],
        choices: [choice(1)],
      }),
    },
  });
  hp.page.setDefaultTimeout(10000);
  await hp.waitForCollection([p.id]);
  await hp.openOutputs(p.id);
  await hp.page.waitForSelector('[data-role="saved-review"]');
  assert.equal(await openBtn(hp).count(), 0);
});

// --- AC-2 / AC-4 ----------------------------------------------------------

test("AC-2, AC-4: opening issues the exact GET and shows assets as literal text", async (t) => {
  const topic = video(5, "Open library");
  const tricky = asset(1, {
    name: "<b>x</b>.png",
    rights: "<i>mine</i> & yours",
    size: 1234,
  });
  const state = newState({
    get: () =>
      ok(mediaView([tricky, asset(2, { mime: "video/mp4", name: "c.mp4" })])),
  });
  const h = await openVideo(t, topic, state);
  await openBtn(h).click();
  await h.page.waitForSelector('[data-role="media-asset"]');
  assert.deepEqual(
    state.log.map((e) => `${e.method} ${e.path}`),
    [`GET ${mediaPath(topic.id)}`],
  );
  const first = h.page.locator('[data-role="media-asset"]').first();
  const text = await first.textContent();
  assert.ok(text.includes("<b>x</b>.png"));
  assert.ok(text.includes("image/png"));
  assert.ok(text.includes("1234"));
  assert.ok(text.includes("<i>mine</i> & yours"));
  assert.equal(await first.locator("b, i").count(), 0);
  assert.equal(await h.page.locator('[data-role="media-asset"]').count(), 2);
});

test("AC-4: unreadable, mismatched or duplicate libraries are unknown with Refresh", async (t) => {
  const topic = video(6, "Bad library");
  const bad = [
    () => ({ status: 200, contentType: "application/json", body: "nope" }),
    () => ok(mediaView([asset(1)], revisionId(999))),
    () => ok(mediaView([asset(1), asset(1)])),
    () => ok({ revisionId: REV, assets: [], slots: {} }),
    () => ok({ ...mediaView(), extra: 1 }),
    () => ok(mediaView([asset(1, { mime: "text/html" })])),
    () => httpError(500),
  ];
  for (const get of bad) {
    const state = newState({ get });
    const h = await openVideo(t, topic, state);
    await openBtn(h).click();
    await refresh(h).waitFor();
    assert.equal(await h.page.locator('[data-role="media-asset"]').count(), 0);
    assert.equal(await h.page.locator('[data-role="media-unknown"]').count(), 1);
    assert.equal(await importBtn(h).count(), 0);
  }
});

// --- AC-3 -----------------------------------------------------------------

test("AC-3: the rewrite table maps both media paths without /api", async () => {
  const rules = await nextConfig.rewrites();
  const find = (source) => rules.find((rule) => rule.source === source);
  assert.equal(
    find("/api/topics/:id/media")?.destination,
    "http://127.0.0.1:8080/topics/:id/media",
  );
  assert.equal(
    find("/api/topics/:id/outputs/Video/revisions/:revisionId/media")
      ?.destination,
    "http://127.0.0.1:8080/topics/:id/outputs/Video/revisions/:revisionId/media",
  );
});

// --- AC-5 / AC-6 / AC-7 ---------------------------------------------------

test("AC-5: with file and rights but no approval Import stays disabled", async (t) => {
  const topic = video(7, "Approval");
  const h = await openVideo(t, topic, newState());
  await openLibrary(h);
  await fillForm(h, { ok: false });
  assert.equal(await importBtn(h).isDisabled(), true);
  await approve(h).check();
  assert.equal(await importBtn(h).isDisabled(), false);
});

test("AC-6: with approval Import is blocked for a missing file or blank rights", async (t) => {
  const topic = video(8, "Blocked");
  const state = newState();
  const h = await openVideo(t, topic, state);
  await openLibrary(h);
  await fillForm(h, { file: false });
  assert.equal(await importBtn(h).isDisabled(), true);
  await fileInput(h).setInputFiles({
    name: "d.png",
    mimeType: "image/png",
    buffer: PNG,
  });
  await rights(h).fill("   ");
  assert.equal(await importBtn(h).isDisabled(), true);
  assert.equal(mediaLog(state, "POST").length, 0);
});

test("AC-7: a file over 10 MiB shows a size error and is never uploaded", async (t) => {
  const topic = video(9, "Too big");
  const state = newState();
  const h = await openVideo(t, topic, state);
  await openLibrary(h);
  await fillForm(h, { file: false });
  await fileInput(h).setInputFiles({
    name: "big.png",
    mimeType: "image/png",
    buffer: Buffer.alloc(10 * 1024 * 1024 + 1),
  });
  await h.page.waitForSelector('[data-role="media-error"]');
  assert.match(
    await h.page.locator('[data-role="media-error"]').textContent(),
    /10 MiB/,
  );
  assert.equal(await importBtn(h).isDisabled(), true);
  assert.equal(mediaLog(state, "POST").length, 0);
});

// --- AC-8 .. AC-11 --------------------------------------------------------

test("AC-8: Import posts exactly the example body", async (t) => {
  const topic = video(10, "Import");
  const state = newState();
  const h = await openVideo(t, topic, state);
  await openLibrary(h);
  await fillForm(h);
  await importBtn(h).click();
  await h.page.waitForFunction(
    () => document.querySelectorAll('[data-role="media-asset"]').length > 0,
  );
  await settled(h);
  const posts = mediaLog(state, "POST");
  assert.equal(posts.length, 1);
  assert.equal(posts[0].path, importPath(topic.id));
  assert.deepEqual(JSON.parse(posts[0].body), {
    name: "demo.png",
    mime: "image/png",
    base64: PNG_BASE64,
    approved: true,
    rights: "Original work",
  });
  assert.equal(
    posts[0].body,
    JSON.stringify({
      name: "demo.png",
      mime: "image/png",
      base64: PNG_BASE64,
      approved: true,
      rights: "Original work",
    }),
  );
});

test("AC-9: a second click during pending Import sends nothing", async (t) => {
  const topic = video(11, "Double");
  let release;
  const gate = new Promise((resolve) => (release = resolve));
  const state = newState({
    post: async () => {
      await gate;
      return ok(asset(2), 201);
    },
  });
  const h = await openVideo(t, topic, state);
  await openLibrary(h);
  await fillForm(h);
  await h.page.evaluate(() => {
    const button = document.querySelector('[data-role="media-import"]');
    button.click();
    button.click();
  });
  await pending(h).waitFor();
  assert.equal(await importBtn(h).isDisabled(), true);
  await importBtn(h).click({ force: true, timeout: 500 }).catch(() => {});
  release();
  await settled(h);
  assert.equal(mediaLog(state, "POST").length, 1);
});

test("AC-10, AC-11: a confirmed 201 refreshes the saved library and clears approval", async (t) => {
  const topic = video(12, "Confirmed");
  let imported = false;
  const state = newState({
    get: () => ok(mediaView(imported ? [asset(1), asset(2)] : [asset(1)])),
    post: () => {
      imported = true;
      return ok(asset(2), 201);
    },
  });
  const h = await openVideo(t, topic, state);
  await openLibrary(h);
  await fillForm(h);
  await importBtn(h).click();
  await h.page.waitForFunction(
    () => document.querySelectorAll('[data-role="media-asset"]').length === 2,
  );
  assert.deepEqual(
    state.log.map((e) => `${e.method} ${e.path}`),
    [
      `GET ${mediaPath(topic.id)}`,
      `POST ${importPath(topic.id)}`,
      `GET ${mediaPath(topic.id)}`,
    ],
  );
  assert.equal(await approve(h).isChecked(), false);
  await fillForm(h, { ok: false });
  assert.equal(await importBtn(h).isDisabled(), true);
});

// --- AC-12 ----------------------------------------------------------------

test("AC-12: failed or ambiguous POST offers Refresh and never retries", async (t) => {
  const posts = [
    () => httpError(500),
    () => ({ status: 201, contentType: "application/json", body: "garbled" }),
    () => ok({ id: 1 }, 201),
    () => ok(asset(2), 200),
  ];
  for (const postHandler of posts) {
    const topic = video(13, "Ambiguous");
    const state = newState({ post: postHandler });
    const h = await openVideo(t, topic, state);
    await openLibrary(h);
    await fillForm(h);
    await importBtn(h).click();
    await h.page.locator('[data-role="media-unknown"]').waitFor();
    assert.equal(mediaLog(state, "POST").length, 1);
    assert.equal(mediaLog(state, "GET").length, 1);
    await refresh(h).click();
    await settled(h);
    assert.equal(mediaLog(state, "POST").length, 1);
    assert.equal(mediaLog(state, "GET").length, 2);
  }
});

test("AC-11: after an ambiguous import Refresh leaves no file, rights or approval", async (t) => {
  const topic = video(14, "Lost response");
  let committed = false;
  const state = newState({
    get: () => ok(mediaView(committed ? [asset(1), asset(2)] : [asset(1)])),
    post: () => {
      committed = true;
      return httpError(500);
    },
  });
  const h = await openVideo(t, topic, state);
  await openLibrary(h);
  await fillForm(h);
  await importBtn(h).click();
  await h.page.locator('[data-role="media-unknown"]').waitFor();
  await refresh(h).click();
  await h.page.waitForFunction(
    () => document.querySelectorAll('[data-role="media-asset"]').length === 2,
  );
  await importBtn(h).waitFor();
  assert.equal(await importBtn(h).isDisabled(), true);
  assert.equal(await approve(h).isChecked(), false);
  assert.equal(await rights(h).inputValue(), "");
  await fillForm(h, { file: false });
  assert.equal(await rights(h).inputValue(), "Original work");
  assert.equal(await approve(h).isChecked(), true);
  assert.equal(await importBtn(h).isDisabled(), true);
  assert.equal(mediaLog(state, "POST").length, 1);
});

test("AC-11: replacing an approved file requires fresh approval", async (t) => {
  const topic = video(15, "Replace");
  const h = await openVideo(t, topic, newState());
  await openLibrary(h);
  await fillForm(h);
  assert.equal(await importBtn(h).isDisabled(), false);
  await fileInput(h).setInputFiles({ name: "b.png", mimeType: "image/png", buffer: PNG });
  assert.equal(await approve(h).isChecked(), false);
  assert.equal(await importBtn(h).isDisabled(), true);
});

test("AC-10: malformed envelopes and unexpected success statuses are unknown", async (t) => {
  const gets = [
    () => ok(mediaView([asset(1)]), 202),
    () => ({ status: 200, contentType: "application/json", body: JSON.stringify({ ret: 0, data: mediaView([asset(1)]), extra: 1 }) }),
  ];
  for (const get of gets) {
    const topic = video(16, "Envelope");
    const h = await openVideo(t, topic, newState({ get }));
    await openBtn(h).click();
    await h.page.locator('[data-role="media-unknown"]').waitFor();
  }
  const topic = video(17, "Post envelope");
  const state = newState({
    post: () => ({ status: 201, contentType: "application/json", body: JSON.stringify({ ret: 0, data: asset(2), extra: 1 }) }),
  });
  const h = await openVideo(t, topic, state);
  await openLibrary(h);
  await fillForm(h);
  await importBtn(h).click();
  await h.page.locator('[data-role="media-unknown"]').waitFor();
});

test("AC-12: an unreadable selected file sends nothing and asks for reselection", async (t) => {
  const topic = video(18, "Unreadable");
  const state = newState();
  const h = await openVideo(t, topic, state);
  await openLibrary(h);
  await fillForm(h);
  await h.page.evaluate(() => {
    File.prototype.arrayBuffer = () => Promise.reject(new Error("gone"));
  });
  await importBtn(h).click();
  await h.page.locator('[data-role="media-error"]').waitFor();
  assert.equal(mediaLog(state, "POST").length, 0);
  assert.equal(await importBtn(h).isDisabled(), true);
});

// --- AC-14 ----------------------------------------------------------------

test("AC-14: a delayed library response for T cannot populate the next topic", async (t) => {
  const t1 = video(14, "First");
  const t2 = video(15, "Second");
  let release;
  const gate = new Promise((resolve) => (release = resolve));
  const state = newState({
    get: async ({ url }) => {
      if (url.pathname.includes(t1.id)) {
        await gate;
        return ok(mediaView([asset(1, { name: "first-topic.png" })]));
      }
      return ok(mediaView([asset(2, { name: "second-topic.png" })]));
    },
  });
  const h = await studio(t, {
    active: [t1, t2],
    views: {
      [`${t1.id}:Video`]: videoView(t1),
      [`${t2.id}:Video`]: videoView(t2),
    },
    intercept: mediaIntercept(state),
  });
  h.page.setDefaultTimeout(10000);
  await h.waitForCollection([t1.id, t2.id]);
  await h.openOutputs(t1.id);
  await h.page.waitForSelector('[data-role="saved-review"]');
  await openBtn(h).click();
  await pending(h).waitFor();
  await h.closeDetail();
  await h.openOutputs(t2.id);
  await h.page.waitForSelector('[data-role="saved-review"]');
  release();
  await h.page.waitForTimeout(300);
  assert.equal(await h.page.locator('[data-role="media-asset"]').count(), 0);
  assert.equal(await h.page.getByText("first-topic.png").count(), 0);
  assert.equal(await openBtn(h).count(), 1);
});

// --- AC-13: built proxy smoke ---------------------------------------------

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

test("AC-13: a built Next proxy forwards an approved 10 MiB PNG to a real API", { timeout: 290000 }, async (t) => {
  const webRoot = fileURLToPath(new URL("../", import.meta.url));
  const apiDist = fileURLToPath(
    new URL("../../api/dist/app-wiring.js", import.meta.url),
  );
  const nextBin = fileURLToPath(
    new URL("../../../node_modules/next/dist/bin/next", import.meta.url),
  );
  const apiPort = await freePort();
  const webPort = await freePort();
  const distDir = `.next-media-smoke-${process.pid}`;
  const env = {
    ...process.env,
    VEYRA_TEST_API_PORT: String(apiPort),
    VEYRA_TEST_DIST_DIR: distDir,
  };
  delete env.VEYRA_DATABASE_URL;
  delete process.env.VEYRA_DATABASE_URL;
  t.after(() => spawnSync("rm", ["-r", "-f", `${webRoot}${distDir}`]));
  const build = spawnSync(process.execPath, [nextBin, "build", "--webpack"], {
    cwd: webRoot,
    env,
    encoding: "utf8",
  });
  assert.equal(build.status, 0, build.stdout + build.stderr);
  const { createApp } = await import(apiDist);
  const app = await createApp();
  await app.start(apiPort, "127.0.0.1");
  t.after(() => app.close());
  const web = spawn(
    process.execPath,
    [nextBin, "start", "--hostname", "127.0.0.1", "--port", String(webPort)],
    { cwd: webRoot, env, stdio: "ignore" },
  );
  t.after(() => web.kill());
  const base = `http://127.0.0.1:${webPort}`;
  for (let i = 0; i < 300; i += 1) {
    try {
      if ((await fetch(base)).ok) break;
    } catch {
      // not listening yet
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  const created = await fetch(`${base}/api/topics`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      title: "Smoke media",
      format: "Video",
      style: "Color",
    }),
  });
  assert.equal(created.status, 201);
  const topicId = (await created.json()).data.id;
  const bytes = Buffer.alloc(10 * 1024 * 1024);
  PNG.copy(bytes);
  const response = await fetch(`${base}/api/topics/${topicId}/media`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name: "big.png",
      mime: "image/png",
      base64: bytes.toString("base64"),
      approved: true,
      rights: "Original work",
    }),
  });
  assert.equal(response.status, 201);
  const body = await response.json();
  assert.equal(body.ret, 0);
  assert.equal(body.data.size, 10 * 1024 * 1024);
});
