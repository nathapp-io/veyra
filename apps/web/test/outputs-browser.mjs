// Shared built-studio fixture and request-capture harness for the Outputs
// scenarios. The built Next app runs on a free loopback port; the /api/topics
// requests are intercepted so revision histories, choices, failures and
// delays are deterministic. Importing this module starts the server/browser.
import { after, before } from "node:test";
import { spawn } from "node:child_process";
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
  const port = await freePort();
  server = spawn(
    process.execPath,
    [nextBin, "start", "--hostname", "127.0.0.1", "--port", String(port)],
    { cwd: webRoot, stdio: ["ignore", "pipe", "pipe"] },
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
});

/** The origin of the built studio for the current test run. */
export function studioBase() {
  return baseUrl;
}

// --- fixtures -------------------------------------------------------------

export const id = (n) =>
  `66666666-6666-4666-8666-${String(n).padStart(12, "0")}`;

export const snapshotId = (n) =>
  `77777777-7777-4777-8777-${String(n).padStart(12, "0")}`;

export const revisionId = (n) =>
  `88888888-8888-4888-8888-${String(n).padStart(12, "0")}`;

export const post = (n, title) => ({ id: id(n), title, format: "Post" });
export const video = (n, title, style = "Color") => ({
  id: id(n),
  title,
  format: "Video",
  style,
});
export const both = (n, title, style = "Color") => ({
  id: id(n),
  title,
  format: "Both",
  style,
});

export const ok = (data, status = 200) => ({
  status,
  contentType: "application/json",
  body: JSON.stringify({ ret: 0, data }),
});

export const httpError = (status) => ({
  status,
  contentType: "application/json",
  body: JSON.stringify({ ret: -status, data: null }),
});

/** One eligible brief choice of a RevisionView. */
export function choice(n, briefVersion = n) {
  return { snapshotId: snapshotId(n), briefVersion };
}

/** The saved editorial outcomes a RevisionView entry can carry. */
export const inReview = () => ({ status: "In review" });
export const approved = () => ({ status: "Approved" });
export const changesRequested = (note) => ({
  status: "Changes requested",
  note,
});

/** One history row; revision text is supplied exactly as the tests need it. */
export function revisionEntry({
  topicId,
  kind,
  version,
  briefVersion,
  text,
  needsReview = false,
  snapshot = version,
  revision = version,
  editorial,
}) {
  const entry = {
    revision: {
      id: revisionId(revision),
      topicId,
      snapshotId: snapshotId(snapshot),
      kind,
      version,
      text,
    },
    briefVersion,
    needsReview,
  };
  // Absent editorial is omitted, the way the API leaves an undecided head out.
  if (editorial !== undefined) entry.editorial = editorial;
  return entry;
}

/** One RevisionView fixture with empty history and choices by default. */
export function revisionView(topicId, kind, { history = [], choices = [] } = {}) {
  return { topicId, kind, history, choices };
}

const kindsOf = (topic) =>
  topic.format === "Both" ? ["Post", "Video"] : [topic.format];

let savedSequence = 0;

const savedRevisionId = () =>
  `99999999-9999-4999-8999-${String((savedSequence += 1)).padStart(12, "0")}`;

/**
 * The HTTP boundary's save rules: exactly three fields, a well-formed 1..4000
 * raw code-point text that is not blank, and no NUL. Untrimmed text is
 * rejected the same way the API rejects it.
 */
function validSavePayload(payload) {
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

function isWellFormedUnicode(value) {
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
}

/**
 * An in-memory studio fixture. Collections preserve the given order and each
 * topic/kind pair serves a registered RevisionView; an unsupported kind is a
 * 409 and an unknown topic is a 404, matching the API. `save` appends the next
 * revision the way the memory store does, so a later Reload reveals what
 * persisted.
 */
export function createFixture({ active = [], archived = [], views = {} } = {}) {
  const entries = [
    ...active.map((topic) => ({ topic: { ...topic }, archived: false })),
    ...archived.map((topic) => ({ topic: { ...topic }, archived: true })),
  ];
  const revisions = new Map(Object.entries(views));

  return {
    list(which) {
      return entries
        .filter((entry) => entry.archived === (which === "archived"))
        .map(({ topic }) => ({ ...topic }));
    },
    topic(topicId) {
      return entries.find(({ topic }) => topic.id === topicId)?.topic ?? null;
    },
    view(topicId, kind) {
      return revisions.get(`${topicId}:${kind}`) ?? null;
    },
    setView(topicId, kind, view) {
      revisions.set(`${topicId}:${kind}`, view);
    },
    /**
     * Append one revision for the requested topic and kind. The head must
     * still be the expected one and the brief must still be eligible,
     * otherwise the save conflicts (409) exactly like the real store.
     */
    save(topicId, kind, payload) {
      const view = revisions.get(`${topicId}:${kind}`);
      if (view === undefined) return { status: 404 };
      const head = view.history[0];
      if (payload.expectedHeadId !== (head?.revision.id ?? null))
        return { status: 409 };
      const chosen = view.choices.find(
        (option) => option.snapshotId === payload.snapshotId,
      );
      if (chosen === undefined) return { status: 409 };
      const entry = {
        revision: {
          id: savedRevisionId(),
          topicId,
          snapshotId: payload.snapshotId,
          kind,
          version: (head?.revision.version ?? 0) + 1,
          text: payload.text.trim(),
        },
        briefVersion: chosen.briefVersion,
        needsReview: false,
      };
      const next = { ...view, history: [entry, ...view.history] };
      revisions.set(`${topicId}:${kind}`, next);
      return { status: 201, view: next, entry };
    },
  };
}

// --- page harness ----------------------------------------------------------

const isTopicsPath = (url) =>
  url.pathname === "/api/topics" || url.pathname.startsWith("/api/topics/");

/**
 * Waits until the Outputs panel shows the outcome of its last request. A test
 * sees a response before the page has handled it, so state read right after
 * `waitForResponse` may still be the state from before the request.
 */
export async function settled(page) {
  await page.waitForFunction(() => {
    const text = document.querySelector('[data-role="outputs"]')?.textContent ?? "";
    return !/(Loading|Refreshing) revisions…|Saving revision…|Verifying the saved Post/.test(text);
  });
}

/** A first Video script opens as scenes. Switch to the plain text editor. */
export async function writePlainText(page) {
  await page
    .getByRole("button", { name: "Write as plain text instead", exact: true })
    .click();
  await page.locator('[data-role="outputs-draft"]').waitFor();
}

/**
 * Open the built studio on a fresh browser context. `requests` captures every
 * /api/topics request with its method, path and raw body. `intercept` can
 * answer a route before the fixture.
 */
export async function studio(
  t,
  {
    width = 1440,
    height = 900,
    active = [],
    archived = [],
    views = {},
    intercept,
  } = {},
) {
  const fixture = createFixture({ active, archived, views });
  const context = await browser.newContext({ viewport: { width, height } });
  t.after(() => context.close());
  const page = await context.newPage();
  page.setDefaultTimeout(10000);
  const requests = [];
  // On the way to Outputs the topic overview reads its own stages. Those reads
  // belong to topic-pipeline.test.mjs, so here they fail quietly and are neither
  // counted nor passed to a scenario that scripts the editors' reads.
  let passingOverview = false;
  const stageRead = (request, url) =>
    passingOverview &&
    request.method() === "GET" &&
    /^\/api\/topics\/[^/]+\/(research|outputs)(\/|$)/.test(url.pathname);
  page.on("request", (request) => {
    try {
      const url = new URL(request.url());
      if (stageRead(request, url)) return;
      if (url.origin === baseUrl && isTopicsPath(url)) {
        requests.push({
          method: request.method(),
          path: url.pathname + url.search,
          body: request.postData(),
        });
      }
    } catch {
      // A request without a parseable URL is not a topic request.
    }
  });
  await page.route("**/api/topic-progress",async route=>{
    const request=route.request(), url=new URL(request.url());
    if(await intercept?.({route,request,url,fixture})===true)return;
    await route.fulfill(ok([]));
  });
  await page.route("**/api/brands**", async (route) => {
    const request = route.request(), url = new URL(request.url());
    if ((await intercept?.({ route, request, url, fixture })) === true) return;
    await route.fulfill(ok([]));
  });
  await page.route((url) => isTopicsPath(url) || url.pathname.startsWith("/api/ai/"), async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (stageRead(request, url)) { await route.fulfill(httpError(404)); return; }
    if ((await intercept?.({ route, request, url, fixture })) === true) return;
    if (url.pathname.startsWith("/api/ai/")) { await route.fulfill(httpError(404)); return; }
    if (url.pathname === "/api/topics" && request.method() === "GET") {
      const which =
        url.searchParams.get("archived") === "true" ? "archived" : "active";
      await route.fulfill(ok(fixture.list(which)));
      return;
    }
    const segments = url.pathname.split("/");
    const topicId = decodeURIComponent(segments[3] ?? "");
    if (segments[4] === "outputs" && segments[6] === "revisions") {
      const kind = decodeURIComponent(segments[5] ?? "");
      const topic = fixture.topic(topicId);
      if (topic === null) {
        await route.fulfill(httpError(404));
        return;
      }
      if (!kindsOf(topic).includes(kind)) {
        await route.fulfill(httpError(409));
        return;
      }
      if (request.method() === "POST") {
        let payload = null;
        try {
          payload = JSON.parse(request.postData() ?? "null");
        } catch {
          payload = null;
        }
        if (!validSavePayload(payload)) {
          await route.fulfill(httpError(400));
          return;
        }
        const saved = fixture.save(topicId, kind, payload);
        if (saved.status === 201) {
          await route.fulfill(ok(saved.view, 201));
        } else {
          await route.fulfill(httpError(saved.status));
        }
        return;
      }
      const view = fixture.view(topicId, kind);
      await route.fulfill(view === null ? httpError(404) : ok(view));
      return;
    }
    await route.fulfill(httpError(404));
  });
  // The last route wins, so this one is not caught by the two above.
  // Off everywhere unless a case answers itself.
  await page.route(/\/api\/(?:automation(?:\/terms)?|(?:topics|brands)\/[^/]+\/automation(?:\/continue)?)$/, async (route) => {
    const request = route.request(), url = new URL(request.url());
    if (await intercept?.({ route, request, url, fixture }) === true) return;
    await route.fulfill(ok(url.pathname.startsWith("/api/topics/") ? { available: false, picked: false, waits: null } : []));
  });
  await page.route(/\/api\/notices(?:\/test)?$/, async (route) => {
    const request = route.request(), url = new URL(request.url());
    if (await intercept?.({ route, request, url, fixture }) === true) return;
    await route.fulfill(ok({ state: "unset", problem: null, example: "Example" }));
  });
  await page.goto(`${baseUrl}/`);

  const button = (name) => page.getByRole("button", { name, exact: true });
  const detail = () => page.locator('[data-role="topic-detail"]');
  const outputs = () => page.locator('[data-role="outputs"]');

  async function waitForCollection(expectedIds) {
    await page.waitForFunction((ids) => {
      const region = document.querySelector(
        '[data-role="collection-status"]',
      );
      if (region?.dataset.state !== "ready") return false;
      const shown = Array.from(
        document.querySelectorAll("[data-topic-id]"),
      ).map((el) => el.dataset.topicId);
      return (
        shown.length === ids.length &&
        shown.every((value, index) => value === ids[index])
      );
    }, expectedIds);
  }

  async function openTopic(topicId) {
    await page
      .locator(`[data-topic-id="${topicId}"]`)
      .getByRole("button", { name: /^Open / })
      .click();
    await detail().waitFor();
  }

  async function openOutputs(topicId) {
    // An archived topic reads no stages, so there is nothing to wait for.
    passingOverview = fixture.list("active").some((row) => row.id === topicId);
    await openTopic(topicId);
    if (passingOverview)
      await page.getByText("Some stages could not be read.").waitFor();
    passingOverview = false;
    await detail()
      .getByRole("button", { name: "Outputs", exact: true })
      .click();
    await outputs().waitFor();
  }

  async function closeDetail() {
    await detail().getByRole("button", { name: /^Back to (Topics|Archive)$/ }).click();
    await detail().waitFor({ state: "hidden" });
  }

  async function showCollection(name) {
    await button(name).click();
    await page.waitForFunction(
      (expected) =>
        (document.querySelector("nav button.selected")?.textContent ?? "")
          .trim()
          .replace(/\s+/g, " ") === expected,
      name,
    );
  }

  return {
    page,
    context,
    fixture,
    requests,
    button,
    detail,
    outputs,
    waitForCollection,
    openTopic,
    openOutputs,
    closeDetail,
    showCollection,
  };
}
