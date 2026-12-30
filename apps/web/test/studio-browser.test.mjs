// Browser scenarios for the Topics and Archive studio. The scenarios run
// against the built Next app served on a free loopback port and intercept the
// /api/topics collection queries so fixtures, ordering and failures are
// deterministic.
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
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

// --- fixtures -------------------------------------------------------------

const id = (n) =>
  `11111111-1111-4111-8111-${String(n).padStart(12, "0")}`;

const post = (n, title) => ({ id: id(n), title, format: "Post" });
const video = (n, title, style = "Color") => ({
  id: id(n),
  title,
  format: "Video",
  style,
});
const both = (n, title, style = "Simple") => ({
  id: id(n),
  title,
  format: "Both",
  style,
});

const six = [
  post(1, "Sunset over the pier"),
  video(2, "How WebP saves bytes", "Color"),
  both(3, "Editing a five-beat storyboard", "Simple"),
  post(4, "A checklist for captions"),
  video(5, "Lighting a desk setup", "Documentary"),
  both(6, "Publishing a weekly brief", "Color"),
];

const ok = (data) => ({
  status: 200,
  contentType: "application/json",
  body: JSON.stringify({ ret: 0, data }),
});
const unavailable = () => ({
  status: 503,
  contentType: "application/json",
  body: JSON.stringify({ ret: -503, data: null }),
});

// --- page helpers ---------------------------------------------------------

async function openStudio({
  width = 1440,
  height = 900,
  active = [],
  archived = [],
  intercept,
} = {}) {
  const context = await browser.newContext({ viewport: { width, height } });
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  const requests = [];
  page.on("request", (request) => {
    try {
      if (new URL(request.url()).pathname === "/api/topics") {
        requests.push({
          method: request.method(),
          url: request.url(),
          body: request.postData(),
        });
      }
    } catch {
      // A request without a parseable URL is not a collection query.
    }
  });
  await page.route("**/api/topic-progress", route=>route.fulfill({json:{ret:0,data:[]}}));
  await page.route(
    (url) => url.pathname === "/api/topics",
    async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      if ((await intercept?.({ route, request, url })) === true) return;
      if (request.method() === "POST") {
        const input = JSON.parse(request.postData() ?? "{}");
        await route.fulfill(ok({ id: id(900), ...input }));
        return;
      }
      const isArchived = url.searchParams.get("archived") === "true";
      await route.fulfill(ok(isArchived ? archived : active));
    },
  );
  await page.goto(`${baseUrl}/`);
  return { context, page, requests };
}

const cards = (page) => page.locator("[data-topic-id]");
const statusRegion = (page) =>
  page.locator('[data-role="collection-status"]');

const visibleIds = (page) =>
  cards(page).evaluateAll((els) => els.map((el) => el.dataset.topicId));

const visibleTitles = (page) =>
  cards(page).evaluateAll((els) =>
    els.map((el) =>
      (el.querySelector('[data-part="title"]')?.textContent ?? "").trim(),
    ),
  );

async function waitForCollection(page, expectedIds) {
  await page.waitForFunction(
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

async function waitForStatus(page, state) {
  await page.waitForSelector(
    `[data-role="collection-status"][data-state="${state}"]`,
  );
}

const cardSummary = (card) =>
  card.evaluate((el) => {
    const title = (el.querySelector('[data-part="title"]')?.textContent ?? "")
      .trim();
    const meta = (el.querySelector('[data-part="meta"]')?.textContent ?? "")
      .trim();
    return [title, meta].filter(Boolean).join(" · ");
  });

const archivedRequests = (requests) =>
  requests
    .filter(
      (entry) =>
        entry.method === "GET" &&
        new URL(entry.url).searchParams.get("archived") === "true",
    )
    .map((entry) => `${new URL(entry.url).pathname}${new URL(entry.url).search}`);

// --- AC-1: server order in the default grid -------------------------------

test("AC-1: opening / renders the active topic IDs in server order", async () => {
  const { context, page } = await openStudio({ active: six });
  await waitForCollection(
    page,
    six.map((topic) => topic.id),
  );
  assert.deepEqual(await visibleIds(page), six.map((topic) => topic.id));
  await context.close();
});

// --- AC-2: first grid row -------------------------------------------------

async function firstRowCards(page) {
  return cards(page).evaluateAll((els) => {
    const tops = els.map((el) => el.getBoundingClientRect().top);
    if (tops.length === 0) return 0;
    const first = Math.min(...tops);
    return tops.filter((top) => Math.abs(top - first) < 4).length;
  });
}

test("AC-2: the first grid row holds three cards at 1440 px", async () => {
  const { context, page } = await openStudio({ active: six });
  await waitForCollection(
    page,
    six.map((topic) => topic.id),
  );
  assert.equal(await firstRowCards(page), 3);
  await context.close();
});

test("AC-2: the first grid row holds one card at 390 px", async () => {
  const { context, page } = await openStudio({ width: 390, active: six });
  await waitForCollection(
    page,
    six.map((topic) => topic.id),
  );
  assert.equal(await firstRowCards(page), 1);
  await context.close();
});

// --- AC-3: a long title stays inside the viewport -------------------------

test("AC-3: a 160-character title keeps a 390 px page inside the viewport", async () => {
  const longTitle = `WebP${"x".repeat(156)}`;
  assert.equal(longTitle.length, 160);
  const { context, page } = await openStudio({
    width: 390,
    active: [post(1, longTitle), ...six],
  });
  await waitForCollection(page, [id(1), ...six.map((topic) => topic.id)]);
  const widths = await page.evaluate(() => ({
    viewport: window.innerWidth,
    document: document.documentElement.scrollWidth,
    body: document.body.scrollWidth,
  }));
  assert.ok(
    widths.document <= widths.viewport,
    `document scroll width ${widths.document} exceeds ${widths.viewport}`,
  );
  assert.ok(
    widths.body <= widths.viewport,
    `body scroll width ${widths.body} exceeds ${widths.viewport}`,
  );
  await context.close();
});

// --- AC-4: list view rows -------------------------------------------------

test("AC-4: list view yields six distinct rows at 1440 px", async () => {
  const { context, page } = await openStudio({ active: six });
  await waitForCollection(
    page,
    six.map((topic) => topic.id),
  );
  await page.getByRole("button", { name: "List view" }).click();
  const tops = await cards(page).evaluateAll((els) =>
    els.map((el) => Math.round(el.getBoundingClientRect().top)),
  );
  assert.equal(tops.length, 6);
  assert.equal(new Set(tops).size, 6);
  await context.close();
});

// --- approved responsive hierarchy and touch targets ----------------------

test("layout: the approved grid columns hold at 1700 and 768 px", async () => {
  for (const [width, expected] of [
    [1700, 4],
    [768, 2],
  ]) {
    const { context, page } = await openStudio({ width, active: six });
    await waitForCollection(
      page,
      six.map((topic) => topic.id),
    );
    assert.equal(await firstRowCards(page), expected, `width ${width}`);
    await context.close();
  }
});

test("layout: every control is at least 44 px tall on a phone", async () => {
  const { context, page } = await openStudio({ width: 390, active: six });
  await waitForCollection(
    page,
    six.map((topic) => topic.id),
  );
  const measure = () =>
    page.evaluate(() =>
      Array.from(
        document.querySelectorAll("button, select, input, dialog .choice"),
      )
        .filter((el) => {
          if (el.closest("dialog") !== null && !document.querySelector("dialog")?.open) {
            return false;
          }
          const box = el.getBoundingClientRect();
          return box.width > 0 && box.height > 0;
        })
        .filter((el) => el.getAttribute("type") !== "radio")
        .map((el) => ({
          control:
            (el.getAttribute("aria-label") ?? el.textContent ?? "")
              .replace(/\s+/g, " ")
              .trim() || el.tagName.toLowerCase(),
          height: Math.round(el.getBoundingClientRect().height),
        }))
        .filter((entry) => entry.height < 44),
    );
  assert.deepEqual(await measure(), []);
  await page.getByRole("button", { name: "New topic" }).click();
  await page.getByRole("radio", { name: "Video" }).check();
  assert.deepEqual(await measure(), []);
  await context.close();
});

// --- AC-5: format filters -------------------------------------------------

const formatFixture = [
  post(1, "Post P"),
  video(2, "Video V", "Color"),
  both(3, "Both A", "Simple"),
];

for (const [filter, expected] of [
  ["All topics", [0, 1, 2]],
  ["Post", [0, 2]],
  ["Video", [1, 2]],
  ["Both", [2]],
]) {
  test(`AC-5: the ${filter} filter shows the expected visible topic IDs`, async () => {
    const { context, page } = await openStudio({ active: formatFixture });
    await waitForCollection(
      page,
      formatFixture.map((topic) => topic.id),
    );
    await page.getByRole("button", { name: filter, exact: true }).click();
    assert.deepEqual(
      await visibleIds(page),
      expected.map((index) => formatFixture[index].id),
    );
    await context.close();
  });
}

// --- AC-6: literal, case-insensitive search -------------------------------

test("AC-6: searching '  SUN.  ' under Post keeps only literal matches", async () => {
  const fixture = [
    post(1, "Morning sun. first"),
    both(2, "SUN. in the afternoon", "Simple"),
    video(3, "SUN. but a video", "Color"),
    post(4, "Sunny day notes"),
    post(5, "Sun shines later"),
  ];
  const { context, page } = await openStudio({ active: fixture });
  await waitForCollection(
    page,
    fixture.map((topic) => topic.id),
  );
  await page.getByRole("button", { name: "Post", exact: true }).click();
  await page.getByLabel("Search topics").fill("  SUN.  ");
  assert.deepEqual(await visibleTitles(page), [
    "Morning sun. first",
    "SUN. in the afternoon",
  ]);
  await context.close();
});

// --- AC-7: ordering -------------------------------------------------------

const sortFixture = [
  post(1, "Zulu sun."),
  post(2, "Alpha sun."),
  post(3, "Delta sun."),
];

for (const [sort, expected] of [
  ["Newest first", ["Zulu sun.", "Alpha sun.", "Delta sun."]],
  ["Oldest first", ["Delta sun.", "Alpha sun.", "Zulu sun."]],
  ["Title A–Z", ["Alpha sun.", "Delta sun.", "Zulu sun."]],
]) {
  test(`AC-7: ${sort} orders the filtered matches`, async () => {
    const { context, page } = await openStudio({ active: sortFixture });
    await waitForCollection(
      page,
      sortFixture.map((topic) => topic.id),
    );
    await page.getByLabel("Search topics").fill("sun.");
    await page.getByLabel("Sort topics").selectOption({ label: sort });
    assert.deepEqual(await visibleTitles(page), expected);
    await context.close();
  });
}

// --- AC-8: collection navigation ------------------------------------------

const archivedFixture = [
  post(7, "Archived post one"),
  post(8, "Archived post two"),
];

test("AC-8: clicking Archive in the desktop rail requests the archived collection once", async () => {
  const { context, page, requests } = await openStudio({
    active: six,
    archived: archivedFixture,
  });
  await waitForCollection(
    page,
    six.map((topic) => topic.id),
  );
  assert.equal(
    await page.getByRole("button", { name: "Archive" }).isVisible(),
    true,
  );
  await page.getByRole("button", { name: "Archive" }).click();
  await waitForCollection(
    page,
    archivedFixture.map((topic) => topic.id),
  );
  assert.equal(
    await page
      .getByRole("heading", { level: 1, name: "Archive" })
      .isVisible(),
    true,
  );
  assert.deepEqual(archivedRequests(requests), ["/api/topics?archived=true"]);
  await context.close();
});

test("AC-8: clicking Archive in the opened phone drawer requests the archived collection once", async () => {
  const { context, page, requests } = await openStudio({
    width: 390,
    active: six,
    archived: archivedFixture,
  });
  await waitForCollection(
    page,
    six.map((topic) => topic.id),
  );
  assert.equal(
    await page.getByRole("button", { name: "Archive" }).isVisible(),
    false,
  );
  await page.getByRole("button", { name: "Open navigation" }).click();
  assert.equal(
    await page.getByRole("button", { name: "Archive" }).isVisible(),
    true,
  );
  await page.getByRole("button", { name: "Archive" }).click();
  await waitForCollection(
    page,
    archivedFixture.map((topic) => topic.id),
  );
  assert.deepEqual(archivedRequests(requests), ["/api/topics?archived=true"]);
  await context.close();
});

test("drawer: Escape dismisses the phone navigation", async () => {
  const { context, page } = await openStudio({ width: 390, active: six });
  await waitForCollection(
    page,
    six.map((topic) => topic.id),
  );
  await page.getByRole("button", { name: "Open navigation" }).click();
  assert.equal(
    await page.getByRole("button", { name: "Archive" }).isVisible(),
    true,
  );
  await page.keyboard.press("Escape");
  await page.waitForFunction(
    () => !document.querySelector("#studio-rail")?.classList.contains("open"),
  );
  assert.equal(
    await page.getByRole("button", { name: "Archive" }).isVisible(),
    false,
  );
  await context.close();
});

// --- AC-9: the visible count intersects the archive -----------------------

test("AC-9: the Archive count intersects archived rows, search and format", async () => {
  const archived = [
    post(1, "Sun. archive post"),
    both(2, "Sun. archive both", "Simple"),
    video(3, "Sun. archive video", "Color"),
    post(4, "Clouds in the archive"),
    post(5, "Later sun. archive post"),
  ];
  const { context, page } = await openStudio({
    active: [post(11, "Active topic")],
    archived,
  });
  await waitForCollection(page, [id(11)]);
  await page.getByRole("button", { name: "Archive" }).click();
  await waitForCollection(
    page,
    archived.map((topic) => topic.id),
  );
  const count = page.locator('[data-role="count"]');
  await page.getByLabel("Search topics").fill("sun.");
  assert.equal((await count.textContent()).trim(), "4");
  await page.getByRole("button", { name: "Post", exact: true }).click();
  assert.equal((await count.textContent()).trim(), "3");
  assert.deepEqual(await visibleIds(page), [id(1), id(2), id(5)]);
  await page.getByRole("button", { name: "Video", exact: true }).click();
  assert.equal((await count.textContent()).trim(), "2");
  assert.deepEqual(await visibleIds(page), [id(2), id(3)]);
  await context.close();
});

// --- AC-10: a late active response ----------------------------------------

test("AC-10: an older active response leaves only the archive rows visible", async () => {
  const activeRows = [post(1, "Active one"), post(2, "Active two")];
  const archivedRows = [post(3, "Archived one")];
  let releaseActive;
  const gate = new Promise((resolve) => {
    releaseActive = resolve;
  });
  const { context, page } = await openStudio({
    active: activeRows,
    archived: archivedRows,
    intercept: async ({ route, request, url }) => {
      if (
        request.method() === "GET" &&
        url.searchParams.get("archived") !== "true"
      ) {
        await gate;
        await route.fulfill(ok(activeRows));
        return true;
      }
      return false;
    },
  });
  await page.getByRole("button", { name: "Archive" }).click();
  await waitForCollection(
    page,
    archivedRows.map((topic) => topic.id),
  );
  const activeResponse = page.waitForResponse((response) => {
    const url = new URL(response.url());
    return (
      url.pathname === "/api/topics" &&
      url.searchParams.get("archived") === null
    );
  });
  releaseActive();
  await activeResponse;
  await page.waitForTimeout(100);
  assert.deepEqual(
    await visibleIds(page),
    archivedRows.map((topic) => topic.id),
  );
  await context.close();
});

// --- AC-11: a failed collection load --------------------------------------

test("AC-11: a failed active load shows the alert as the sole collection state", async () => {
  const { context, page } = await openStudio({
    intercept: async ({ route, request, url }) => {
      if (
        request.method() === "GET" &&
        url.searchParams.get("archived") !== "true"
      ) {
        await route.fulfill(unavailable());
        return true;
      }
      return false;
    },
  });
  await waitForStatus(page, "error");
  const shape = await statusRegion(page).evaluate((el) => ({
    children: Array.from(el.children).map((child) =>
      child.getAttribute("role"),
    ),
    text: (el.textContent ?? "").replace(/\s+/g, " ").trim(),
  }));
  assert.deepEqual(shape.children, ["alert"]);
  assert.match(shape.text, /could not load/i);
  assert.doesNotMatch(shape.text, /no topics|loading/i);
  assert.equal(await cards(page).count(), 0);
  assert.equal(await page.getByRole("button", { name: "Retry" }).isVisible(), true);
  await context.close();
});

// --- AC-12: retry after a failed archive load ------------------------------

test("AC-12: Retry after a failed archive load renders the archive rows", async () => {
  const archivedRows = [post(1, "Archived one"), post(2, "Archived two")];
  let archiveAttempts = 0;
  const { context, page } = await openStudio({
    active: [post(9, "Active one")],
    intercept: async ({ route, request, url }) => {
      if (request.method() !== "GET") return false;
      if (url.searchParams.get("archived") !== "true") return false;
      archiveAttempts += 1;
      await route.fulfill(
        archiveAttempts === 1 ? unavailable() : ok(archivedRows),
      );
      return true;
    },
  });
  await waitForCollection(page, [id(9)]);
  await page.getByRole("button", { name: "Archive" }).click();
  await waitForStatus(page, "error");
  assert.equal(archiveAttempts, 1);
  await page.getByRole("button", { name: "Retry" }).click();
  await waitForCollection(
    page,
    archivedRows.map((topic) => topic.id),
  );
  assert.equal(archiveAttempts, 2);
  await context.close();
});

// --- AC-13: a Post submission omits the treatment --------------------------

test("AC-13: a Post submitted after choosing a video treatment sends no style", async () => {
  const { context, page, requests } = await openStudio({ active: [] });
  await waitForStatus(page, "ready");
  await page.getByRole("button", { name: "New topic" }).click();
  await page.getByLabel("Title").fill("Shore");
  await page.getByRole("radio", { name: "Video" }).check();
  await page.getByLabel("Video style").selectOption("Documentary");
  await page.getByRole("radio", { name: "Post" }).check();
  assert.equal(await page.getByLabel("Video style").count(), 0);
  const posted = page.waitForRequest(
    (request) =>
      request.method() === "POST" &&
      new URL(request.url()).pathname === "/api/topics",
  );
  await page.getByRole("button", { name: "Create topic" }).click();
  await posted;
  const bodies = requests
    .filter((entry) => entry.method === "POST")
    .map((entry) => JSON.parse(entry.body));
  assert.deepEqual(bodies, [{ title: "Shore", format: "Post" }]);
  await context.close();
});

// --- AC-14: the confirmed summary on the first card -----------------------

for (const [format, expected] of [
  ["Video", "Shore · Video · Documentary"],
  ["Both", "Shore · Both · Documentary"],
]) {
  test(`AC-14: the first card shows the confirmed ${format} summary`, async () => {
    const { context, page } = await openStudio({
      active: [post(1, "Earlier idea")],
    });
    await waitForCollection(page, [id(1)]);
    await page.getByRole("button", { name: "New topic" }).click();
    await page.getByLabel("Title").fill("Shore");
    await page.getByRole("radio", { name: format }).check();
    await page.getByLabel("Video style").selectOption("Documentary");
    await page.getByRole("button", { name: "Create topic" }).click();
    await page.waitForSelector("dialog[open]", { state: "detached" });
    assert.equal(await cardSummary(cards(page).first()), expected);
    assert.deepEqual(await visibleIds(page), [id(900), id(1)]);
    await context.close();
  });
}

test("creation: the confirmed topic from the response replaces the form values", async () => {
  const confirmed = {
    id: id(77),
    title: "Shore at dawn",
    format: "Both",
    style: "Documentary",
  };
  const { context, page } = await openStudio({
    active: [post(1, "Earlier idea")],
    intercept: async ({ route, request }) => {
      if (request.method() !== "POST") return false;
      await route.fulfill(ok(confirmed));
      return true;
    },
  });
  await waitForCollection(page, [id(1)]);
  await page.getByRole("button", { name: "New topic" }).click();
  await page.getByLabel("Title").fill("Shore");
  await page.getByRole("radio", { name: "Video" }).check();
  await page.getByLabel("Video style").selectOption("Color");
  await page.getByRole("button", { name: "Create topic" }).click();
  await page.waitForSelector("dialog[open]", { state: "detached" });
  assert.equal(
    await cardSummary(cards(page).first()),
    "Shore at dawn · Both · Documentary",
  );
  assert.equal(await cards(page).first().getAttribute("data-topic-id"), id(77));
  await context.close();
});

// --- AC-15: a failed creation keeps the title ----------------------------

test("AC-15: a failed creation leaves the title available for another attempt", async () => {
  let attempts = 0;
  const { context, page, requests } = await openStudio({
    active: [],
    intercept: async ({ route, request }) => {
      if (request.method() !== "POST") return false;
      attempts += 1;
      await route.fulfill(
        attempts === 1
          ? unavailable()
          : ok({ id: id(31), title: "Shore", format: "Post" }),
      );
      return true;
    },
  });
  await waitForStatus(page, "ready");
  await page.getByRole("button", { name: "New topic" }).click();
  await page.getByLabel("Title").fill("Shore");
  await page.getByRole("button", { name: "Create topic" }).click();
  await page.locator("dialog").getByRole("alert").waitFor();
  assert.equal(await page.getByLabel("Title").inputValue(), "Shore");
  assert.equal(await page.locator("dialog[open]").count(), 1);
  await page.getByRole("button", { name: "Create topic" }).click();
  await waitForCollection(page, [id(31)]);
  assert.equal(attempts, 2);
  assert.deepEqual(
    requests
      .filter((entry) => entry.method === "POST")
      .map((entry) => JSON.parse(entry.body)),
    [
      { title: "Shore", format: "Post" },
      { title: "Shore", format: "Post" },
    ],
  );
  await context.close();
});

test("title limit counts presentation sequences like the API", async () => {
  const { context, page } = await openStudio({ active: [] });
  try {
    await waitForStatus(page, "ready");
    await page.getByRole("button", { name: "New topic" }).click();
    const input = page.getByLabel("Title");
    const create = page.getByRole("button", { name: "Create topic" });
    for (const sequence of ["\u2764\uFE0F", "\u2764\uFE0E"]) {
      await input.fill(sequence.repeat(160));
      assert.equal(await create.isEnabled(), true, `160 × ${sequence}`);
      await input.fill(`${sequence}${"a".repeat(159)}`);
      assert.equal(await create.isEnabled(), true, `sequence + 159 ASCII`);
      await input.fill(`${sequence}${"a".repeat(160)}`);
      assert.equal(await create.isDisabled(), true, `sequence + 160 ASCII`);
      await input.fill(sequence.repeat(161));
      assert.equal(await create.isDisabled(), true, `161 × ${sequence}`);
    }
  } finally {
    await context.close();
  }
});

test("AC-15: Escape during a pending creation keeps the dialog and draft for correction", async () => {
  let releasePost;
  const postGate = new Promise((resolve) => {
    releasePost = resolve;
  });
  let markStarted;
  const postStarted = new Promise((resolve) => {
    markStarted = resolve;
  });
  let posts = 0;
  const { context, page } = await openStudio({
    active: [],
    intercept: async ({ route, request }) => {
      if (request.method() !== "POST") return false;
      posts += 1;
      markStarted();
      await postGate;
      await route.fulfill(
        posts === 1
          ? unavailable()
          : ok({ id: id(31), title: "Shore", format: "Post" }),
      );
      return true;
    },
  });
  try {
    await waitForStatus(page, "ready");
    await page.getByRole("button", { name: "New topic" }).click();
    await page.getByLabel("Title").fill("Shore");
    await page.getByRole("button", { name: "Create topic" }).click();
    await postStarted;
    assert.equal(await page.getByLabel("Title").isDisabled(), true);

    await page.keyboard.press("Escape");
    await page.waitForTimeout(50);
    assert.equal(await page.locator("dialog[open]").count(), 1);
    assert.equal(await page.getByLabel("Title").inputValue(), "Shore");

    releasePost();
    await page.locator("dialog").getByRole("alert").waitFor();
    assert.equal(await page.locator("dialog[open]").count(), 1);
    assert.equal(await page.getByLabel("Title").inputValue(), "Shore");
    assert.equal(posts, 1);

    await page.getByRole("button", { name: "Create topic" }).click();
    await waitForCollection(page, [id(31)]);
    assert.equal(posts, 2);
  } finally {
    releasePost();
    await context.close();
  }
});
