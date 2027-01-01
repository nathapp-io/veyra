// Browser and proxy scenarios for US-005: opening a loaded topic by UUID,
// retitling active topics and confirming archive/restore membership changes.
// The browser scenarios run against the built Next app on a free loopback port
// and intercept the /api/topics collection and individual requests. The proxy
// scenarios use a real loopback upstream spy on the configured API target.
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { createServer as createHttpServer } from "node:http";
import { createServer } from "node:net";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const webRoot = fileURLToPath(new URL("../", import.meta.url));
const nextBin = fileURLToPath(
  new URL("../../../node_modules/next/dist/bin/next", import.meta.url),
);

let baseUrl = "";
let server;
let browser;
let project;
let apiPort;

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

async function launchBrowser() {
  try {
    return await chromium.launch();
  } catch (error) {
    if (!String(error?.message ?? "").includes("Executable doesn't exist")) {
      throw error;
    }
    // A checkout that has not downloaded the pinned Chromium revision yet can
    // still run these scenarios against an installed Chrome channel.
    return await chromium.launch({ channel: "chrome" });
  }
}

before(async () => {
  // The LAN studio can be running on 8080. Bake an isolated target into
  // this fixture so no proxy test can write to the creator's actual API.
  apiPort = await freePort();
  project = mkdtempSync(join(webRoot, ".next-topic-"));
  for (const entry of ["app", "proxy.ts", "next.config.mjs", "package.json", "tsconfig.json"]) {
    cpSync(join(webRoot, entry), join(project, entry), { recursive: true });
  }
  const env = { ...process.env, VEYRA_TEST_API_PORT: String(apiPort) };
  delete env.VEYRA_TEST_DIST_DIR;
  delete env.VEYRA_DATABASE_URL;
  const build = spawnSync(process.execPath, [nextBin, "build", "--webpack"], {
    cwd: project, env, encoding: "utf8",
  });
  assert.equal(build.status, 0, build.stdout + build.stderr);
  const port = await freePort();
  server = spawn(
    process.execPath,
    [nextBin, "start", "--hostname", "127.0.0.1", "--port", String(port)],
    { cwd: project, env, stdio: ["ignore", "pipe", "pipe"] },
  );
  let output = "";
  server.stdout.setEncoding("utf8").on("data", (chunk) => (output += chunk));
  server.stderr.setEncoding("utf8").on("data", (chunk) => (output += chunk));
  baseUrl = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 30000;
  for (;;) {
    if (server.exitCode !== null) {
      throw new Error(`The built studio failed to start.\n${output}`);
    }
    try {
      const res = await fetch(baseUrl);
      if (res.ok) break;
    } catch {
      // The server is not listening yet.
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
  server?.kill();
  if (project) rmSync(project, {recursive:true, force:true});
});

// --- fixtures -------------------------------------------------------------

const id = (n) =>
  `22222222-2222-4222-8222-${String(n).padStart(12, "0")}`;

const post = (n, title) => ({ id: id(n), title, format: "Post" });
const video = (n, title, style = "Color") => ({
  id: id(n),
  title,
  format: "Video",
  style,
});
const both = (n, title, style = "Color") => ({
  id: id(n),
  title,
  format: "Both",
  style,
});

// The story's topic A uses its specified UUID.
const A = both(1, "Shared title", "Color");
A.id = "5a377351-ae29-4951-8656-570e22935f24";
const B = post(2, "Shared title");

const ok = (data) => ({
  status: 200,
  contentType: "application/json",
  body: JSON.stringify({ ret: 0, data }),
});
const httpError = (status) => ({
  status,
  contentType: "application/json",
  body: JSON.stringify({ ret: -status, data: null }),
});

/**
 * An in-memory topic server mirroring the API: collection reads return only
 * the requested membership in newest-inserted order, and single-field patches
 * update the matching UUID in place while preserving insertion position.
 */
function createFixture({ active = [], archived = [] } = {}) {
  let seq = 1000;
  const entries = [
    ...active.map((topic) => ({
      topic: { ...topic },
      archived: false,
      seq: seq--,
    })),
    ...archived.map((topic) => ({
      topic: { ...topic },
      archived: true,
      seq: seq--,
    })),
  ];

  return {
    list(which) {
      return entries
        .filter((entry) => entry.archived === (which === "archived"))
        .sort((left, right) => right.seq - left.seq)
        .map(({ topic }) => ({ ...topic }));
    },
    patch(topicId, change) {
      const entry = entries.find(({ topic }) => topic.id === topicId);
      if (!entry) return null;
      if ("title" in change) {
        entry.topic = { ...entry.topic, title: change.title };
      } else {
        entry.archived = change.archived;
      }
      return { ...entry.topic };
    },
  };
}

// --- page helpers ---------------------------------------------------------

const isTopicsPath = (url) =>
  url.pathname === "/api/topics" ||
  url.pathname.startsWith("/api/topics/");

async function openStudio({
  width = 1440,
  height = 900,
  active = [],
  archived = [],
  intercept,
} = {}) {
  const fixture = createFixture({ active, archived });
  const context = await browser.newContext({ viewport: { width, height } });
  const page = await context.newPage();
  page.setDefaultTimeout(4000);
  const requests = [];
  page.on("request", (request) => {
    try {
      const url = new URL(request.url());
      if (!isTopicsPath(url)) return;
      requests.push({
        method: request.method(),
        path: url.pathname + url.search,
        body: request.postData(),
      });
    } catch {
      // A request without a parseable URL is not a topic request.
    }
  });
  await page.route(isTopicsPath, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if ((await intercept?.({ route, request, url, fixture })) === true) return;
    if (request.method() === "GET") {
      const which =
        url.searchParams.get("archived") === "true" ? "archived" : "active";
      await route.fulfill(ok(fixture.list(which)));
      return;
    }
    if (request.method() === "PATCH") {
      const topicId = decodeURIComponent(url.pathname.split("/").pop());
      const change = JSON.parse(request.postData() ?? "{}");
      const saved = fixture.patch(
        topicId,
        "title" in change
          ? { title: String(change.title).trim() }
          : { archived: change.archived === true },
      );
      if (saved === null) {
        await route.fulfill(httpError(404));
        return;
      }
      await route.fulfill(ok(saved));
      return;
    }
    await route.continue();
  });
  await page.goto(`${baseUrl}/`);
  return { context, page, requests };
}

const cards = (page) => page.locator("[data-topic-id]");
const detail = (page) => page.locator('[data-role="topic-detail"]');

const visibleIds = (page) =>
  cards(page).evaluateAll((els) => els.map((el) => el.dataset.topicId));

const visibleTitles = (page) =>
  cards(page).evaluateAll((els) =>
    els.map((el) =>
      (el.querySelector('[data-part="title"]')?.textContent ?? "").trim(),
    ),
  );

function waitForCollection(page, expectedIds) {
  return page.waitForFunction(
    (ids) => {
      const region = document.querySelector(
        '[data-role="collection-status"]',
      );
      if (region?.dataset.state !== "ready") return false;
      const shown = Array.from(document.querySelectorAll("[data-topic-id]")).map(
        (el) => el.dataset.topicId,
      );
      return (
        shown.length === ids.length &&
        shown.every((value, index) => value === ids[index])
      );
    },
    expectedIds,
  );
}

const patchRequests = (requests) =>
  requests.filter((entry) => entry.method === "PATCH");

const parsedBody = (entry) => JSON.parse(entry.body ?? "null");

async function openTopicCard(page, topicId) {
  const card = page.locator(`[data-topic-id="${topicId}"]`);
  await card.getByRole("button", { name: /^Open / }).click();
  await detail(page).waitFor();
}

async function confirmRename(page, title) {
  await detail(page)
    .getByRole("button", { name: "Rename", exact: true })
    .click();
  await detail(page).getByLabel("Topic title").fill(title);
  await detail(page).locator('[data-role="write-confirm"]').click();
}

async function confirmArchive(page) {
  await detail(page)
    .getByRole("button", { name: "Archive topic", exact: true })
    .click();
  await detail(page).locator('[data-role="write-confirm"]').click();
}

async function confirmRestore(page) {
  await detail(page)
    .getByRole("button", { name: "Restore topic", exact: true })
    .click();
  await detail(page).locator('[data-role="write-confirm"]').click();
}

// --- AC-1: open a same-title row by UUID in Grid and List -----------------

test("the topic page keeps its heading and every action inside a 390 px viewport", async () => {
  const topic = video(13, "How much space did this image conversion save?", "Color");
  const { context, page } = await openStudio({
    width: 390,
    height: 844,
    active: [topic],
  });
  try {
    await waitForCollection(page, [topic.id]);
    await openTopicCard(page, topic.id);
    const outside = await detail(page).evaluate((dialog) => {
      const limit = document.documentElement.clientWidth;
      return [...dialog.querySelectorAll("h1, h2, h3, button")]
        .map((el) => ({
          text: (el.textContent ?? "").trim(),
          box: el.getBoundingClientRect(),
        }))
        .filter(({ box }) => box.left < 0 || box.right > limit)
        .map(({ text, box }) => `${text} ${Math.round(box.left)}..${Math.round(box.right)}`);
    });
    assert.deepEqual(outside, []);
  } finally {
    await context.close();
  }
});

test("AC-1: opening the second same-title topic in Grid and List shows its Video · Simple summary", async () => {
  const first = post(11, "Sunset");
  const second = video(12, "Sunset", "Simple");
  const { context, page } = await openStudio({ active: [first, second] });
  try {
    await waitForCollection(page, [first.id, second.id]);
    for (const view of ["grid", "list"]) {
      if (view === "list") {
        await page.getByRole("button", { name: "List view" }).click();
      }
      await openTopicCard(page, second.id);
      assert.equal(
        (
          await detail(page)
            .locator('[data-part="detail-title"]')
            .textContent()
        ).trim(),
        "Sunset",
        `${view} title`,
      );
      assert.equal(
        (await detail(page).locator('[data-part="detail-meta"]').textContent()).trim(),
        "Video · Simple",
        `${view} meta`,
      );
      await detail(page)
        .getByRole("button", { name: "Back to Topics", exact: true })
        .click();
      await detail(page).waitFor({ state: "hidden" });
    }
  } finally {
    await context.close();
  }
});

// --- AC-2: confirm Rename sends one single-field PATCH --------------------

test('AC-2: confirming Rename for A sends one PATCH /api/topics/<A> with {"title":"Sunset"}', async () => {
  const { context, page, requests } = await openStudio({ active: [A] });
  try {
    await waitForCollection(page, [A.id]);
    await openTopicCard(page, A.id);
    const patched = page.waitForRequest(
      (request) =>
        request.method() === "PATCH" &&
        new URL(request.url()).pathname === `/api/topics/${A.id}`,
    );
    await confirmRename(page, "Sunset");
    await patched;
    await detail(page)
      .getByRole("button", { name: "Rename", exact: true })
      .waitFor();
    const patches = patchRequests(requests);
    assert.equal(patches.length, 1);
    assert.equal(patches[0].path, `/api/topics/${A.id}`);
    assert.deepEqual(parsedBody(patches[0]), { title: "Sunset" });
    assert.equal(Object.keys(parsedBody(patches[0])).length, 1);
  } finally {
    await context.close();
  }
});

// --- AC-3: only the matching UUID takes the server-returned title ---------

test("AC-3: a successful edit replaces only A's visible title with the server-returned title", async () => {
  const returnedTitle = "Sunset at the pier";
  const { context, page, requests } = await openStudio({
    active: [A, B],
    intercept: async ({ route, request }) => {
      if (request.method() !== "PATCH") return false;
      await route.fulfill(ok({ ...A, title: returnedTitle }));
      return true;
    },
  });
  try {
    await waitForCollection(page, [A.id, B.id]);
    await openTopicCard(page, A.id);
    await confirmRename(page, "Sunset");
    await detail(page)
      .getByRole("button", { name: "Rename", exact: true })
      .waitFor();
    assert.deepEqual(
      await visibleTitles(page),
      [returnedTitle, B.title],
      "only A takes the server-returned title",
    );
    assert.equal(
      (await detail(page).locator('[data-part="detail-title"]').textContent()).trim(),
      returnedTitle,
    );
    assert.equal(patchRequests(requests).length, 1);
  } finally {
    await context.close();
  }
});

test("the rail's Topics and Archive wait for a pending save", async () => {
  let release;
  const held = new Promise((resolve) => (release = resolve));
  const { context, page } = await openStudio({
    active: [A, B],
    intercept: async ({ request }) => {
      if (request.method() === "PATCH") await held;
      return false;
    },
  });
  try {
    await waitForCollection(page, [A.id, B.id]);
    await openTopicCard(page, A.id);
    const rail = page.getByRole("navigation", { name: "Main" });
    const states = () =>
      Promise.all(
        ["Topics", "Archive"].map((name) =>
          rail.getByRole("button", { name, exact: true }).isDisabled(),
        ),
      );
    assert.deepEqual(await states(), [false, false]);
    await confirmRename(page, "Sunset");
    await detail(page).getByText("Saving…").waitFor();
    assert.deepEqual(await states(), [true, true]);
    release();
    await detail(page)
      .getByRole("button", { name: "Rename", exact: true })
      .waitFor();
    assert.deepEqual(await states(), [false, false]);
  } finally {
    release();
    await context.close();
  }
});

// --- AC-4: cancelling Rename sends nothing --------------------------------

test("AC-4: cancelling Rename leaves the browser PATCH count at zero", async () => {
  const { context, page, requests } = await openStudio({ active: [A] });
  try {
    await waitForCollection(page, [A.id]);
    await openTopicCard(page, A.id);
    await detail(page)
      .getByRole("button", { name: "Rename", exact: true })
      .click();
    await detail(page).getByLabel("Topic title").fill("Sunset");
    await detail(page)
      .getByRole("button", { name: "Cancel", exact: true })
      .click();
    await detail(page)
      .getByRole("button", { name: "Rename", exact: true })
      .waitFor();
    assert.equal(patchRequests(requests).length, 0);
    assert.equal(
      (await detail(page).locator('[data-part="detail-title"]').textContent()).trim(),
      A.title,
    );
  } finally {
    await context.close();
  }
});

// --- AC-5: confirming Archive topic sends one membership PATCH ------------

test('AC-5: confirming Archive topic on A sends one PATCH /api/topics/<A> with {"archived":true}', async () => {
  const { context, page, requests } = await openStudio({ active: [A] });
  try {
    await waitForCollection(page, [A.id]);
    await openTopicCard(page, A.id);
    const patched = page.waitForRequest(
      (request) =>
        request.method() === "PATCH" &&
        new URL(request.url()).pathname === `/api/topics/${A.id}`,
    );
    await confirmArchive(page);
    await patched;
    await detail(page).waitFor({ state: "hidden" });
    const patches = patchRequests(requests);
    assert.equal(patches.length, 1);
    assert.equal(patches[0].path, `/api/topics/${A.id}`);
    assert.deepEqual(parsedBody(patches[0]), { archived: true });
  } finally {
    await context.close();
  }
});

// --- AC-6: archiving A removes only A from identical titles ---------------

test("AC-6: after archiving A from [A,B] with identical titles, active IDs equal [B]", async () => {
  const { context, page } = await openStudio({ active: [A, B] });
  try {
    await waitForCollection(page, [A.id, B.id]);
    await openTopicCard(page, A.id);
    await confirmArchive(page);
    await waitForCollection(page, [B.id]);
    assert.deepEqual(await visibleIds(page), [B.id]);
    assert.deepEqual(await visibleTitles(page), [B.title]);
  } finally {
    await context.close();
  }
});

// --- AC-7: confirming Restore topic sends one membership PATCH -----------

test('AC-7: confirming Restore topic on archived A sends one PATCH /api/topics/<A> with {"archived":false}', async () => {
  const { context, page, requests } = await openStudio({ archived: [A] });
  try {
    await waitForCollection(page, []);
    await page.getByRole("button", { name: "Archive", exact: true }).click();
    await waitForCollection(page, [A.id]);
    await openTopicCard(page, A.id);
    const patched = page.waitForRequest(
      (request) =>
        request.method() === "PATCH" &&
        new URL(request.url()).pathname === `/api/topics/${A.id}`,
    );
    await confirmRestore(page);
    await patched;
    await detail(page).waitFor({ state: "hidden" });
    const patches = patchRequests(requests);
    assert.equal(patches.length, 1);
    assert.equal(patches[0].path, `/api/topics/${A.id}`);
    assert.deepEqual(parsedBody(patches[0]), { archived: false });
  } finally {
    await context.close();
  }
});

// --- AC-8: restore then reload Topics keeps insertion order ----------------

test("AC-8: after restoring retitled A and reloading Topics, active equals [B,A with Sunset]", async () => {
  const laterB = post(21, "Later topic");
  // B was inserted later, so newest-first server order is [B, A].
  const { context, page } = await openStudio({ active: [laterB, A] });
  try {
    await waitForCollection(page, [laterB.id, A.id]);
    await openTopicCard(page, A.id);
    await confirmRename(page, "Sunset");
    await detail(page)
      .getByRole("button", { name: "Archive topic", exact: true })
      .waitFor();
    await confirmArchive(page);
    await waitForCollection(page, [laterB.id]);

    await page.getByRole("button", { name: "Archive", exact: true }).click();
    await waitForCollection(page, [A.id]);
    await openTopicCard(page, A.id);
    assert.equal(
      (await detail(page).locator('[data-part="detail-title"]').textContent()).trim(),
      "Sunset",
    );
    await confirmRestore(page);
    await detail(page).waitFor({ state: "hidden" });

    await page.getByRole("button", { name: "Topics", exact: true }).click();
    await waitForCollection(page, [laterB.id, A.id]);
    assert.deepEqual(await visibleIds(page), [laterB.id, A.id]);
    assert.deepEqual(await visibleTitles(page), [laterB.title, "Sunset"]);
  } finally {
    await context.close();
  }
});

// --- AC-9: repeat confirmation while a write is pending -------------------

test("AC-9: re-triggering the Rename confirmation while pending sends one PATCH", async () => {
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const { context, page, requests } = await openStudio({
    active: [A],
    intercept: async ({ route, request }) => {
      if (request.method() !== "PATCH") return false;
      await gate;
      const change = JSON.parse(request.postData() ?? "{}");
      await route.fulfill(ok({ ...A, title: change.title }));
      return true;
    },
  });
  try {
    await waitForCollection(page, [A.id]);
    await openTopicCard(page, A.id);
    await detail(page)
      .getByRole("button", { name: "Rename", exact: true })
      .click();
    await detail(page).getByLabel("Topic title").fill("Sunset");
    await detail(page).locator('[data-role="write-confirm"]').waitFor();
    await page.evaluate(() => {
      const button = document.querySelector('[data-role="write-confirm"]');
      button?.click();
      button?.click();
    });
    await page.waitForSelector('[data-role="write-confirm"][disabled]');
    await page.evaluate(() => {
      document.querySelector('[data-role="write-confirm"]')?.click();
    });
    release();
    await detail(page)
      .getByRole("button", { name: "Rename", exact: true })
      .waitFor();
    assert.equal(patchRequests(requests).length, 1);
  } finally {
    release();
    await context.close();
  }
});

test("AC-9: re-triggering the Archive confirmation while pending sends one PATCH", async () => {
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const { context, page, requests } = await openStudio({
    active: [A],
    intercept: async ({ route, request }) => {
      if (request.method() !== "PATCH") return false;
      await gate;
      await route.fulfill(ok(A));
      return true;
    },
  });
  try {
    await waitForCollection(page, [A.id]);
    await openTopicCard(page, A.id);
    await detail(page)
      .getByRole("button", { name: "Archive topic", exact: true })
      .click();
    await detail(page).locator('[data-role="write-confirm"]').waitFor();
    await page.evaluate(() => {
      const button = document.querySelector('[data-role="write-confirm"]');
      button?.click();
      button?.click();
    });
    await page.waitForSelector('[data-role="write-confirm"][disabled]');
    await page.evaluate(() => {
      document.querySelector('[data-role="write-confirm"]')?.click();
    });
    release();
    await detail(page).waitFor({ state: "hidden" });
    assert.equal(patchRequests(requests).length, 1);
  } finally {
    release();
    await context.close();
  }
});

// --- AC-10: failed writes preserve the confirmed collection ---------------

const failures = [
  {
    name: "network",
    respond: (route) => route.abort("failed"),
  },
  {
    name: "HTTP 400",
    respond: (route) => route.fulfill(httpError(400)),
  },
  {
    name: "HTTP 404",
    respond: (route) => route.fulfill(httpError(404)),
  },
  {
    name: "HTTP 503",
    respond: (route) => route.fulfill(httpError(503)),
  },
];

test("AC-10: failed Rename, Archive and Restore PATCH preserve the confirmed collection", async () => {
  for (const action of ["rename", "archive", "restore"]) {
    for (const failure of failures) {
      const { context, page } = await openStudio({
        active: action === "restore" ? [] : [A, B],
        archived: action === "restore" ? [A] : [],
        intercept: async ({ route, request }) => {
          if (request.method() !== "PATCH") return false;
          await failure.respond(route);
          return true;
        },
      });
      try {
        if (action === "restore") {
          await waitForCollection(page, []);
          await page
            .getByRole("button", { name: "Archive", exact: true })
            .click();
          await waitForCollection(page, [A.id]);
          await openTopicCard(page, A.id);
          await confirmRestore(page);
        } else {
          await waitForCollection(page, [A.id, B.id]);
          await openTopicCard(page, A.id);
          if (action === "rename") await confirmRename(page, "Sunset");
          else await confirmArchive(page);
        }
        await detail(page).getByRole("alert").waitFor();
        const label = `${action} / ${failure.name}`;
        if (action === "restore") {
          assert.deepEqual(await visibleIds(page), [A.id], label);
          assert.deepEqual(await visibleTitles(page), [A.title], label);
        } else {
          assert.deepEqual(await visibleIds(page), [A.id, B.id], label);
          assert.deepEqual(
            await visibleTitles(page),
            [A.title, B.title],
            label,
          );
        }
        assert.equal(
          (await detail(page).locator('[data-part="detail-title"]').textContent()).trim(),
          A.title,
          label,
        );
      } finally {
        await context.close();
      }
    }
  }
});

// --- AC-11: the recovery alert offers Reload ------------------------------

test("AC-11: each failed PATCH presents a recovery alert offering Reload", async () => {
  for (const action of ["rename", "archive", "restore"]) {
    const { context, page } = await openStudio({
      active: action === "restore" ? [] : [A],
      archived: action === "restore" ? [A] : [],
      intercept: async ({ route, request }) => {
        if (request.method() !== "PATCH") return false;
        await route.fulfill(httpError(503));
        return true;
      },
    });
    try {
      if (action === "restore") {
        await waitForCollection(page, []);
        await page.getByRole("button", { name: "Archive", exact: true }).click();
        await waitForCollection(page, [A.id]);
        await openTopicCard(page, A.id);
        await confirmRestore(page);
      } else {
        await waitForCollection(page, [A.id]);
        await openTopicCard(page, A.id);
        if (action === "rename") await confirmRename(page, "Sunset");
        else await confirmArchive(page);
      }
      const alert = detail(page).getByRole("alert");
      await alert.waitFor();
      assert.match(
        (await alert.textContent()).replace(/\s+/g, " "),
        /could not/i,
        action,
      );
      assert.equal(
        await alert
          .getByRole("button", { name: "Reload", exact: true })
          .isVisible(),
        true,
        action,
      );
    } finally {
      await context.close();
    }
  }
});

// --- AC-12: Reload requests the current collection again ------------------

test("AC-12: clicking Reload in the recovery alert requests the current collection again", async () => {
  for (const which of ["active", "archived"]) {
    const { context, page, requests } = await openStudio({
      active: which === "active" ? [A] : [],
      archived: which === "archived" ? [A] : [],
      intercept: async ({ route, request }) => {
        if (request.method() !== "PATCH") return false;
        await route.fulfill(httpError(503));
        return true;
      },
    });
    try {
      if (which === "archived") {
        await waitForCollection(page, []);
        await page.getByRole("button", { name: "Archive", exact: true }).click();
        await waitForCollection(page, [A.id]);
        await openTopicCard(page, A.id);
        await confirmRestore(page);
      } else {
        await waitForCollection(page, [A.id]);
        await openTopicCard(page, A.id);
        await confirmRename(page, "Sunset");
      }
      const alert = detail(page).getByRole("alert");
      await alert.waitFor();
      const expectedPath =
        which === "archived" ? "/api/topics?archived=true" : "/api/topics";
      const before = requests.filter(
        (entry) => entry.method === "GET" && entry.path === expectedPath,
      ).length;
      const nextGet = page.waitForRequest(
        (request) =>
          request.method() === "GET" &&
          new URL(request.url()).pathname +
            new URL(request.url()).search ===
            expectedPath,
      );
      await alert
        .getByRole("button", { name: "Reload", exact: true })
        .click();
      await nextGet;
      const afterCount = requests.filter(
        (entry) => entry.method === "GET" && entry.path === expectedPath,
      ).length;
      assert.equal(afterCount, before + 1, which);
    } finally {
      await context.close();
    }
  }
});

test("AC-12: a delayed recovery Reload blocks retry and dismissal until it applies", async () => {
  let releaseGet;
  const getGate = new Promise((resolve) => {
    releaseGet = resolve;
  });
  let markReloadStarted;
  const reloadStarted = new Promise((resolve) => {
    markReloadStarted = resolve;
  });
  let activeGets = 0;
  const confirmedTitle = "Confirmed after reload";
  const { context, page, requests } = await openStudio({
    active: [A],
    intercept: async ({ route, request, url }) => {
      if (
        request.method() === "GET" &&
        url.pathname === "/api/topics" &&
        url.searchParams.get("archived") !== "true"
      ) {
        activeGets += 1;
        if (activeGets === 1) return false;
        markReloadStarted();
        await getGate;
        await route.fulfill(ok([{ ...A, title: confirmedTitle }]));
        return true;
      }
      if (request.method() === "PATCH") {
        await route.fulfill(httpError(503));
        return true;
      }
      return false;
    },
  });
  try {
    await waitForCollection(page, [A.id]);
    await openTopicCard(page, A.id);
    await confirmRename(page, "Sunset");
    const alert = detail(page).getByRole("alert");
    await alert.waitFor();
    assert.equal(patchRequests(requests).length, 1);

    await alert.getByRole("button", { name: "Reload", exact: true }).click();
    await reloadStarted;

    assert.equal(
      await detail(page)
        .locator('[data-role="write-confirm"]')
        .isDisabled(),
      true,
      "retry is unavailable while the recovery read is pending",
    );
    assert.equal(
      await detail(page)
        .getByRole("button", { name: "Back to Topics", exact: true })
        .isDisabled(),
      true,
      "the detail stays open while the recovery read is pending",
    );
    await page.evaluate(() => {
      document.querySelector('[data-role="write-confirm"]')?.click();
    });
    await page.keyboard.press("Escape");
    await page.waitForTimeout(50);
    assert.equal(await detail(page).isVisible(), true);
    assert.equal(patchRequests(requests).length, 1);
    assert.equal(activeGets, 2);

    releaseGet();
    await page.waitForFunction(
      (title) =>
        document
          .querySelector(
            '[data-role="topic-detail"] [data-part="detail-title"]',
          )
          ?.textContent?.trim() === title,
      confirmedTitle,
    );
    assert.equal(await alert.count(), 0, "the recovery clears the write alert");
    assert.equal(
      await detail(page).getByLabel("Topic title").inputValue(),
      confirmedTitle,
    );
    assert.equal(patchRequests(requests).length, 1);

    await page.keyboard.press("Escape");
    await detail(page).waitFor({ state: "hidden" });
  } finally {
    releaseGet();
    await context.close();
  }
});

test("AC-12: a committed archive with a lost response is found after Reload", async () => {
  const archivedOther = video(31, "Already archived", "Color");
  const { context, page } = await openStudio({
    active: [A, B],
    archived: [archivedOther],
    intercept: async ({ route, request, url, fixture }) => {
      if (request.method() !== "PATCH") return false;
      const topicId = decodeURIComponent(url.pathname.split("/").pop());
      const change = JSON.parse(request.postData() ?? "{}");
      fixture.patch(
        topicId,
        "title" in change
          ? { title: String(change.title).trim() }
          : { archived: change.archived === true },
      );
      await route.abort("failed");
      return true;
    },
  });
  try {
    await waitForCollection(page, [A.id, B.id]);
    await page.getByRole("button", { name: "Archive", exact: true }).click();
    await waitForCollection(page, [archivedOther.id]);
    await page.getByRole("button", { name: "Topics", exact: true }).click();
    await waitForCollection(page, [A.id, B.id]);

    await openTopicCard(page, A.id);
    await confirmArchive(page);
    const alert = detail(page).getByRole("alert");
    await alert.waitFor();
    await alert.getByRole("button", { name: "Reload", exact: true }).click();
    await waitForCollection(page, [B.id]);
    await detail(page).waitFor({ state: "hidden" });

    await page.getByRole("button", { name: "Archive", exact: true }).click();
    await waitForCollection(page, [A.id, archivedOther.id]);
    assert.deepEqual(await visibleIds(page), [A.id, archivedOther.id]);
  } finally {
    await context.close();
  }
});

test("AC-12: a committed restore with a lost response is found after Reload", async () => {
  const activeOther = video(32, "Still active", "Color");
  const archivedOther = video(33, "Still archived", "Color");
  const { context, page } = await openStudio({
    active: [activeOther],
    archived: [A, archivedOther],
    intercept: async ({ route, request, url, fixture }) => {
      if (request.method() !== "PATCH") return false;
      const topicId = decodeURIComponent(url.pathname.split("/").pop());
      const change = JSON.parse(request.postData() ?? "{}");
      fixture.patch(
        topicId,
        "title" in change
          ? { title: String(change.title).trim() }
          : { archived: change.archived === true },
      );
      await route.abort("failed");
      return true;
    },
  });
  try {
    await waitForCollection(page, [activeOther.id]);
    await page.getByRole("button", { name: "Archive", exact: true }).click();
    await waitForCollection(page, [A.id, archivedOther.id]);
    await page.getByRole("button", { name: "Topics", exact: true }).click();
    await waitForCollection(page, [activeOther.id]);
    await page.getByRole("button", { name: "Archive", exact: true }).click();
    await waitForCollection(page, [A.id, archivedOther.id]);

    await openTopicCard(page, A.id);
    await confirmRestore(page);
    const alert = detail(page).getByRole("alert");
    await alert.waitFor();
    await alert.getByRole("button", { name: "Reload", exact: true }).click();
    await waitForCollection(page, [archivedOther.id]);
    await detail(page).waitFor({ state: "hidden" });

    await page.getByRole("button", { name: "Topics", exact: true }).click();
    await waitForCollection(page, [activeOther.id, A.id]);
    assert.deepEqual(await visibleIds(page), [activeOther.id, A.id]);
  } finally {
    await context.close();
  }
});

// --- AC-13/AC-14: the real Next proxy boundary ----------------------------

function startUpstreamSpy({ active = [], archived = [] } = {}) {
  return new Promise((resolve, reject) => {
    const requests = [];
    const upstream = createHttpServer((req, res) => {
      let body = "";
      req.setEncoding("utf8");
      req.on("data", (chunk) => (body += chunk));
      req.on("end", () => {
        requests.push({ method: req.method, url: req.url, body });
        res.setHeader("Content-Type", "application/json");
        const routePath = (req.url ?? "").split("?")[0];
        if (routePath.endsWith("/brief")) {
          res.statusCode = req.method === "POST" ? 201 : 200;
          res.end(
            JSON.stringify({
              ret: 0,
              data: {
                previewToken: "a".repeat(64),
                verified: [],
                openCount: 0,
                disputedCount: 0,
                history: [],
              },
            }),
          );
          return;
        }
        if (
          routePath.includes("/outputs/") &&
          routePath.endsWith("/revisions")
        ) {
          res.statusCode = req.method === "POST" ? 201 : 200;
          const kind = routePath.includes("/outputs/Video/") ? "Video" : "Post";
          res.end(
            JSON.stringify({
              ret: 0,
              data: { topicId: "", kind, history: [], choices: [] },
            }),
          );
          return;
        }
        // A Post decision is accepted; a Video decision conflicts upstream, so
        // the proxy scenarios can observe both a 201 and a 409 status.
        if (
          routePath.includes("/outputs/") &&
          routePath.endsWith("/decisions")
        ) {
          if (routePath.includes("/outputs/Video/")) {
            res.statusCode = 409;
            res.end(JSON.stringify({ ret: -409, data: null }));
            return;
          }
          res.statusCode = 201;
          res.end(
            JSON.stringify({
              ret: 0,
              data: { topicId: "", kind: "Post", history: [], choices: [] },
            }),
          );
          return;
        }
        if (req.method === "GET") {
          const url = new URL(req.url ?? "/", "http://127.0.0.1");
          const list =
            url.searchParams.get("archived") === "true" ? archived : active;
          res.end(JSON.stringify({ ret: 0, data: list }));
          return;
        }
        if (req.method === "PATCH") {
          const path = (req.url ?? "").split("?")[0];
          const topicId = decodeURIComponent(path.split("/").pop() ?? "");
          const topic = [...active, ...archived].find(
            (entry) => entry.id === topicId,
          );
          res.end(JSON.stringify({ ret: 0, data: topic ?? null }));
          return;
        }
        res.statusCode = 404;
        res.end(JSON.stringify({ ret: -404, data: null }));
      });
    });
    upstream.once("error", reject);
    upstream.listen(apiPort, "127.0.0.1", () => {
      resolve({
        requests,
        close: () =>
          new Promise((done) => {
            upstream.closeAllConnections?.();
            upstream.close(() => done());
          }),
      });
    });
  });
}

test('AC-13: Next forwards PATCH /api/topics/<A> to /topics/<A> with {"archived":true} unchanged', async () => {
  const spy = await startUpstreamSpy({ active: [A] });
  try {
    const res = await fetch(`${baseUrl}/api/topics/${A.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: '{"archived":true}',
    });
    assert.equal(res.status, 200);
    await res.text();
    const patches = spy.requests.filter((entry) => entry.method === "PATCH");
    assert.equal(patches.length, 1);
    assert.equal(patches[0].url, `/topics/${A.id}`);
    assert.equal(patches[0].body, '{"archived":true}');
  } finally {
    await spy.close();
  }
});

test("AC-1: Next forwards GET and POST /api/topics/<A>/brief to /topics/<A>/brief with the POST body unchanged", async () => {
  const spy = await startUpstreamSpy({ active: [A] });
  try {
    const getRes = await fetch(`${baseUrl}/api/topics/${A.id}/brief`);
    assert.equal(getRes.status, 200);
    await getRes.text();
    const body = JSON.stringify({
      direction: "Lead with the savings",
      previewToken: "a".repeat(64),
    });
    const postRes = await fetch(`${baseUrl}/api/topics/${A.id}/brief`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body,
    });
    assert.equal(postRes.status, 201);
    await postRes.text();
    const briefs = spy.requests.filter(
      (entry) => entry.url === `/topics/${A.id}/brief`,
    );
    assert.equal(briefs.length, 2);
    assert.deepEqual(briefs[0], {
      method: "GET",
      url: `/topics/${A.id}/brief`,
      body: "",
    });
    assert.deepEqual(briefs[1], {
      method: "POST",
      url: `/topics/${A.id}/brief`,
      body,
    });
  } finally {
    await spy.close();
  }
});

test("AC-5: Next forwards GET and POST /api/topics/<A>/outputs/<kind>/revisions with method and submitted JSON preserved", async () => {
  const spy = await startUpstreamSpy({ active: [A] });
  try {
    const getRes = await fetch(
      `${baseUrl}/api/topics/${A.id}/outputs/Video/revisions`,
    );
    assert.equal(getRes.status, 200);
    const getBody = await getRes.json();
    assert.equal(getBody.ret, 0);

    const submitted = JSON.stringify({
      snapshotId: "6b1f0f0e-3a1a-4f5e-9a51-2a3c4d5e6f70",
      expectedHeadId: null,
      text: "Saved post revision\nsecond line",
    });
    const postRes = await fetch(
      `${baseUrl}/api/topics/${A.id}/outputs/Post/revisions`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: submitted,
      },
    );
    assert.equal(postRes.status, 201);
    const postBody = await postRes.json();
    assert.equal(postBody.ret, 0);

    const forwarded = spy.requests.filter((entry) =>
      entry.url.startsWith(`/topics/${A.id}/outputs/`),
    );
    assert.deepEqual(forwarded, [
      {
        method: "GET",
        url: `/topics/${A.id}/outputs/Video/revisions`,
        body: "",
      },
      {
        method: "POST",
        url: `/topics/${A.id}/outputs/Post/revisions`,
        body: submitted,
      },
    ]);
  } finally {
    await spy.close();
  }
});

test("title limit counts presentation sequences like the API", async () => {
  const { context, page, requests } = await openStudio({ active: [A] });
  try {
    await waitForCollection(page, [A.id]);
    await openTopicCard(page, A.id);
    await detail(page)
      .getByRole("button", { name: "Rename", exact: true })
      .click();
    const input = detail(page).getByLabel("Topic title");
    const save = detail(page).locator('[data-role="write-confirm"]');
    for (const sequence of ["\u2764\uFE0F", "\u2764\uFE0E"]) {
      await input.fill(sequence.repeat(160));
      assert.equal(await save.isEnabled(), true, `160 × ${sequence}`);
      await input.fill(`${sequence}${"a".repeat(159)}`);
      assert.equal(await save.isEnabled(), true, `sequence + 159 ASCII`);
      await input.fill(`${sequence}${"a".repeat(160)}`);
      assert.equal(await save.isDisabled(), true, `sequence + 160 ASCII`);
      await input.fill(sequence.repeat(161));
      assert.equal(await save.isDisabled(), true, `161 × ${sequence}`);
    }
    const title = "\u2764\uFE0F".repeat(160);
    await input.fill(title);
    const patched = page.waitForRequest(
      (request) =>
        request.method() === "PATCH" &&
        new URL(request.url()).pathname === `/api/topics/${A.id}`,
    );
    await save.click();
    assert.deepEqual(JSON.parse((await patched).postData() ?? "null"), {
      title,
    });
    assert.equal(patchRequests(requests).length, 1);
  } finally {
    await context.close();
  }
});

test("AC-14: opening Archive through the built Next app delivers GET /topics?archived=true to the API", async () => {
  const spy = await startUpstreamSpy({ active: [A], archived: [A] });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
  });
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(4000);
    await page.goto(`${baseUrl}/`);
    await page.waitForSelector(`[data-topic-id="${A.id}"]`);
    await page.getByRole("button", { name: "Archive", exact: true }).click();
    const deadline = Date.now() + 5000;
    while (
      !spy.requests.some(
        (entry) => entry.method === "GET" && entry.url === "/topics?archived=true",
      )
    ) {
      if (Date.now() > deadline) {
        throw new Error(
          `upstream spy did not receive the archive GET: ${JSON.stringify(spy.requests)}`,
        );
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    assert.equal(
      spy.requests.filter(
        (entry) =>
          entry.method === "GET" && entry.url === "/topics?archived=true",
      ).length,
      1,
    );
    assert.equal(
      spy.requests.some(
        (entry) => entry.method === "GET" && entry.url === "/topics",
      ),
      true,
    );
  } finally {
    await context.close();
    await spy.close();
  }
});

test("Next forwards all four research routes with unchanged bodies", async () => {
  const spy = await startUpstreamSpy({ active: [A] });
  try {
    const cases = [
      ["GET", "research"],
      ["POST", "sources", { kind: "citation", value: "Notes" }],
      ["POST", "claims", { sourceId: A.id, text: "Size" }],
      ["PATCH", "claims/" + A.id, { status: "verified" }],
    ];
    for (const [method, suffix, data] of cases) {
      const path = "/topics/" + A.id + "/" + suffix;
      const body = JSON.stringify(data);
      const res = await fetch(baseUrl + "/api" + path, {
        method, headers: { "Content-Type": "application/json" }, body,
      });
      await res.text();
      assert.deepEqual(spy.requests.at(-1), { method, url: path, body: body ?? "" });
    }
  } finally {
    await spy.close();
  }
});

// --- AC-8/AC-9: the decisions proxy boundary -------------------------------

const DECISION_REVISION = "88888888-8888-4888-8888-000000000021";

const decisionsRequests = (requests) =>
  requests.filter((entry) => entry.url.endsWith("/decisions"));

test('AC-8: Next forwards POST /api/topics/<T>/outputs/Post/decisions with {"revisionId":R,"status":"Approved"} unchanged', async () => {
  const spy = await startUpstreamSpy({ active: [A] });
  try {
    const body = JSON.stringify({
      revisionId: DECISION_REVISION,
      status: "Approved",
    });
    const res = await fetch(
      `${baseUrl}/api/topics/${A.id}/outputs/Post/decisions`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body,
      },
    );
    assert.equal(res.status, 201);
    const payload = await res.json();
    assert.equal(payload.ret, 0);

    const forwarded = decisionsRequests(spy.requests);
    assert.equal(forwarded.length, 1, "the decision reaches upstream once");
    assert.deepEqual(forwarded[0], {
      method: "POST",
      url: `/topics/${A.id}/outputs/Post/decisions`,
      body,
    });
  } finally {
    await spy.close();
  }
});

test("AC-9: a Video decisions POST through Next propagates the upstream 409 to the browser", async () => {
  const spy = await startUpstreamSpy({ active: [A] });
  try {
    const body = JSON.stringify({
      revisionId: DECISION_REVISION,
      status: "Approved",
    });
    const res = await fetch(
      `${baseUrl}/api/topics/${A.id}/outputs/Video/decisions`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body,
      },
    );
    assert.equal(res.status, 409, "the upstream conflict reaches the browser");
    const payload = await res.json();
    assert.equal(payload.ret, -409);

    const forwarded = decisionsRequests(spy.requests);
    assert.equal(forwarded.length, 1);
    assert.deepEqual(forwarded[0], {
      method: "POST",
      url: `/topics/${A.id}/outputs/Video/decisions`,
      body,
    });
  } finally {
    await spy.close();
  }
});
