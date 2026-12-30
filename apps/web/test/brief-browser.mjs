// Shared built-studio fixture and request-capture harness for the Brief
// scenarios. The built Next app runs on a free loopback port; the /api/topics
// requests are intercepted so brief views, research data, failures and delays
// are deterministic. Importing this module starts the server and browser.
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
  `44444444-4444-4444-8444-${String(n).padStart(12, "0")}`;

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

export const token = "a".repeat(64);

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

/** One copied citation entry of a brief preview or snapshot. */
export function evidence(
  claimId,
  text,
  value,
  kind = "url",
) {
  return { claimId, text, sourceId: `source-${claimId}`, kind, value };
}

/** One frozen snapshot fixture; the ID is a stable UUID per version. */
export function snapshot(
  topicId,
  version,
  direction,
  items = [],
  snapshotId = `55555555-5555-4555-8555-${String(version).padStart(12, "0")}`,
) {
  return { id: snapshotId, topicId, version, direction, evidence: items };
}

export function historyEntry(entry, needsReview = false) {
  return { snapshot: entry, needsReview };
}

/** An empty BriefView unless a scenario supplies fields or history. */
export function briefView(overrides = {}) {
  return {
    previewToken: token,
    verified: [],
    openCount: 0,
    disputedCount: 0,
    history: [],
    ...overrides,
  };
}

/**
 * An in-memory studio fixture. Collections preserve the given order, briefs
 * answer GET /brief for registered topics, and an unregistered brief is a 404
 * like an unknown topic in the API.
 */
export function createFixture({
  active = [],
  archived = [],
  briefs = {},
  research = {},
} = {}) {
  const entries = [
    ...active.map((topic) => ({ topic: { ...topic }, archived: false })),
    ...archived.map((topic) => ({ topic: { ...topic }, archived: true })),
  ];
  const views = new Map(Object.entries(briefs));
  const researchByTopic = new Map(Object.entries(research));

  return {
    list(which) {
      return entries
        .filter((entry) => entry.archived === (which === "archived"))
        .map(({ topic }) => ({ ...topic }));
    },
    topic(topicId) {
      return entries.find(({ topic }) => topic.id === topicId)?.topic ?? null;
    },
    brief(topicId) {
      return views.get(topicId) ?? null;
    },
    setBrief(topicId, view) {
      views.set(topicId, view);
    },
    research(topicId) {
      return researchByTopic.get(topicId) ?? { sources: [], claims: [] };
    },
  };
}

// --- page harness ----------------------------------------------------------

const isTopicsPath = (url) =>
  url.pathname === "/api/topics" || url.pathname.startsWith("/api/topics/");

/**
 * Open the built studio on a fresh browser context. The returned page helper
 * opens topics and the Brief panel; `requests` captures every /api/topics
 * request with its method, path and raw body, and `network` captures every URL
 * the page requested. `intercept` can answer a route before the fixture.
 */
export async function studio(
  t,
  {
    width = 1440,
    height = 900,
    active = [],
    archived = [],
    briefs = {},
    research = {},
    intercept,
  } = {},
) {
  const fixture = createFixture({ active, archived, briefs, research });
  const context = await browser.newContext({ viewport: { width, height } });
  t.after(() => context.close());
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  const requests = [];
  const network = [];
  page.on("request", (request) => {
    try {
      const url = new URL(request.url());
      network.push(url.href);
      if (url.origin === baseUrl && url.pathname.startsWith("/api/topics")) {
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
  await page.route("**/api/topic-progress", route=>route.fulfill({json:{ret:0,data:[]}}));
  await page.route(isTopicsPath, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if ((await intercept?.({ route, request, url, fixture })) === true) return;
    const [, , , rawId, resource] = url.pathname.split("/");
    if (!rawId) {
      const which =
        url.searchParams.get("archived") === "true" ? "archived" : "active";
      await route.fulfill(ok(fixture.list(which)));
      return;
    }
    const topicId = decodeURIComponent(rawId);
    if (resource === "brief" && request.method() === "GET") {
      const view = fixture.brief(topicId);
      await route.fulfill(view === null ? httpError(404) : ok(view));
      return;
    }
    if (resource === "research" && request.method() === "GET") {
      await route.fulfill(ok(fixture.research(topicId)));
      return;
    }
    await route.fulfill(httpError(404));
  });
  await page.goto(`${baseUrl}/`);

  const button = (name) => page.getByRole("button", { name, exact: true });
  const detail = () => page.locator('[data-role="topic-detail"]');
  const brief = () =>
    page.getByRole("region", { name: "Topic brief", exact: true });

  async function openTopic(topicId) {
    await page
      .locator(`[data-topic-id="${topicId}"]`)
      .getByRole("button", { name: /^Open / })
      .click();
    await detail().waitFor();
  }

  async function openBrief(topicId) {
    await openTopic(topicId);
    await button("Brief").click();
    await brief().waitFor();
  }

  async function showCollection(name) {
    await button(name).click();
    await page.waitForFunction((expected) => {
      const selected = document.querySelector("nav button.selected");
      return (selected?.textContent ?? "").trim() === expected;
    }, name);
  }

  return {
    page,
    context,
    fixture,
    requests,
    network,
    button,
    detail,
    brief,
    openTopic,
    openBrief,
    showCollection,
  };
}
