// Browser scenarios for the Nax-AI confirmed send. The scenarios run against
// the built Next app served on a free loopback port, intercept both AI routes
// and hold the test route open with delayed synthetic fixtures so pending,
// duplicate, late-settlement and recovery states stay deterministic.
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import nextConfig from "../next.config.mjs";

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
      const address = probe.address();
      const port = typeof address === "object" && address !== null ? address.port : 0;
      probe.close(() => resolve(port));
    });
  });
}

async function launchBrowser() {
  try {
    return await chromium.launch();
  } catch (error) {
    if (!String(error?.message ?? "").includes("Executable doesn't exist")) throw error;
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

const pairs = [
  { provider: "alpha", modelId: "one" },
  { provider: "alpha", modelId: "two" },
  { provider: "beta", modelId: "two" },
];
const envelope = (data, ret = 0) => ({ ret, data });
const connected = { body: envelope({ connected: true }) };
const serverFailure = { status: 503, body: envelope(null, -503) };
const providerDiagnostic = "ALPHA_UPSTREAM_401 invalid api key for tenant 42";

/** A deferred interception: the scenario decides when the route settles. */
function delayed() {
  let settle;
  const promise = new Promise((resolve) => {
    settle = resolve;
  });
  return { promise, resolve: settle };
}

async function fulfill(route, fixture) {
  if (fixture.abort !== undefined) {
    await route.abort(fixture.abort);
    return;
  }
  await route.fulfill({
    status: fixture.status ?? 200,
    contentType: fixture.contentType ?? "application/json",
    body:
      typeof fixture.body === "string"
        ? fixture.body
        : JSON.stringify(fixture.body),
  });
}

/**
 * Load the studio with both AI routes intercepted. Every `/api/ai/options`
 * read is counted and answered with the same synthetic allowlist, while
 * `tests` answers each sequential intercepted POST /api/ai/test and may be a
 * Promise to delay the response.
 */
async function studio({ width = 1200, tests = [] } = {}) {
  const context = await browser.newContext({ viewport: { width, height: 900 } });
  const page = await context.newPage();
  // A local studio answers in milliseconds, so a stuck action is a real
  // failure rather than something to wait thirty seconds for.
  page.setDefaultTimeout(10000);
  const posts = [];
  const reads = { count: 0 };
  await page.route("**/api/ai/options", async (route) => {
    reads.count += 1;
    await fulfill(route, {
      body: envelope({ pairs, prompt: "Reply with OK" }),
    });
  });
  await page.route("**/api/ai/test", async (route) => {
    const request = route.request();
    const index = posts.length;
    posts.push({
      body: request.postData(),
      contentType: request.headers()["content-type"] ?? "",
    });
    await fulfill(route, await (tests[Math.min(index, tests.length - 1)] ?? connected));
  });
  await page.goto(`${baseUrl}/`);
  return { context, page, posts, reads };
}

// --- helpers --------------------------------------------------------------

const dialog = (page) => page.locator("dialog.ai-dialog");
const providerSelect = (page) => page.getByLabel("Provider");
const modelSelect = (page) => page.getByLabel("Model");
const previewButton = (page) => page.getByRole("button", { name: "Preview request" });
const sendButton = (page) => page.getByRole("button", { name: "Send test" });
const closeButton = (page) => page.getByRole("button", { name: "Close Nax-AI" });
const previewSummary = (page) => page.getByTestId("ai-preview");
const connectedText = (page) => page.getByText("Connected", { exact: true });
const failedText = (page) => page.getByText("Connection test failed", { exact: true });

/** The rail is a drawer below 900 px, so open it before reaching Nax-AI. */
async function openNaxAi(page) {
  if (!(await page.getByRole("button", { name: "Nax-AI" }).isVisible())) {
    await page.getByRole("button", { name: "Open navigation" }).click();
  }
  await page.getByRole("button", { name: "Nax-AI" }).click();
  await dialog(page).waitFor();
}

async function selectPair(page, provider, modelId) {
  await providerSelect(page).selectOption(provider);
  await modelSelect(page).selectOption(modelId);
}

async function previewPair(page, provider, modelId) {
  await selectPair(page, provider, modelId);
  await previewButton(page).click();
  await previewSummary(page).waitFor();
}

/** Wait until at least `count` POSTs were intercepted. */
async function waitForPosts(posts, count) {
  const deadline = Date.now() + 5000;
  while (posts.length < count) {
    if (Date.now() > deadline) {
      throw Error(`expected ${count} intercepted POST(s), saw ${posts.length}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

/**
 * The dialog and its content stay inside the viewport with no scrolled
 * horizontal content, in the named state.
 */
async function assertFits(page, state) {
  const geometry = await dialog(page).evaluate((node) => {
    const rect = node.getBoundingClientRect();
    return {
      left: rect.left,
      right: rect.right,
      clientWidth: node.clientWidth,
      scrollWidth: node.scrollWidth,
      viewportWidth: window.innerWidth,
      pageScrollWidth: document.documentElement.scrollWidth,
    };
  });
  assert.ok(geometry.left >= 0, `${state}: dialog starts at ${geometry.left}px`);
  assert.ok(
    geometry.right <= geometry.viewportWidth,
    `${state}: dialog ends at ${geometry.right}px of ${geometry.viewportWidth}px`,
  );
  assert.ok(
    geometry.scrollWidth <= geometry.clientWidth,
    `${state}: dialog content is ${geometry.scrollWidth}px in ${geometry.clientWidth}px`,
  );
  assert.ok(
    geometry.pageScrollWidth <= geometry.viewportWidth,
    `${state}: studio is ${geometry.pageScrollWidth}px in ${geometry.viewportWidth}px`,
  );
}

/** Every control the creator can see inside the dialog, with its height. */
async function visibleControls(page) {
  return dialog(page)
    .locator("button, select, input, textarea")
    .evaluateAll((nodes) =>
      nodes
        .map((node) => ({
          label:
            node.getAttribute("aria-label") ?? node.textContent?.trim() ?? node.tagName,
          height: node.getBoundingClientRect().height,
        }))
        .filter((control) => control.height > 0),
    );
}

// --- scenarios ------------------------------------------------------------

test("AC-1: Next maps the exact test route to the loopback API", async () => {
  const rules = await nextConfig.rewrites();
  const mapped = rules.find((rule) => rule.source === "/api/ai/test");
  assert.deepEqual(mapped, {
    source: "/api/ai/test",
    destination: "http://127.0.0.1:8080/ai/test",
  });
  assert.ok(
    rules.some(
      (rule) =>
        rule.source === "/api/ai/options" &&
        rule.destination === "http://127.0.0.1:8080/ai/options",
    ),
  );
  assert.ok(
    rules.some(
      (rule) =>
        rule.source === "/api/topics" &&
        rule.destination === "http://127.0.0.1:8080/topics",
    ),
  );
  for (const path of [
    "",
    "/research",
    "/sources",
    "/claims",
    "/claims/:claimId",
    "/brief",
    "/outputs/:kind/revisions",
    "/outputs/:kind/decisions",
  ]) {
    assert.ok(
      rules.some(
        (rule) =>
          rule.source === `/api/topics/:id${path}` &&
          rule.destination === `http://127.0.0.1:8080/topics/:id${path}`,
      ),
      `the ${path || "/"} topic rewrite is preserved`,
    );
  }
});

test("AC-2: the completed dialog fits at 390 px without horizontal overflow", async () => {
  const gate = delayed();
  const { context, page, posts } = await studio({
    width: 390,
    tests: [gate.promise, connected],
  });
  await openNaxAi(page);
  await previewPair(page, "alpha", "one");
  await assertFits(page, "preview");
  await sendButton(page).click();
  await waitForPosts(posts, 1);
  await dialog(page).getByRole("status").waitFor();
  await assertFits(page, "pending");
  gate.resolve(serverFailure);
  await failedText(page).waitFor();
  await assertFits(page, "failed");
  await selectPair(page, "beta", "two");
  await previewButton(page).click();
  await previewSummary(page).waitFor();
  await sendButton(page).click();
  await connectedText(page).waitFor();
  await assertFits(page, "connected");
  await context.close();
});

test("AC-3: every dialog control at 390 px is at least 44 px tall", async () => {
  const { context, page } = await studio({ width: 390 });
  await openNaxAi(page);
  await providerSelect(page).waitFor();
  const selectionControls = await visibleControls(page);
  await selectPair(page, "alpha", "one");
  await previewButton(page).click();
  await previewSummary(page).waitFor();
  const previewControls = await visibleControls(page);
  await sendButton(page).click();
  await connectedText(page).waitFor();
  const resultControls = await visibleControls(page);
  const controls = [...selectionControls, ...previewControls, ...resultControls];
  assert.ok(controls.some((control) => control.label === "Send test"));
  assert.ok(controls.some((control) => control.label === "Close Nax-AI"));
  for (const control of controls) {
    assert.ok(
      control.height >= 44,
      `${control.label} measured ${control.height}px`,
    );
  }
  await context.close();
});

test("AC-4: Send test posts the confirmed alpha/one preview as JSON", async () => {
  const { context, page, posts } = await studio();
  await openNaxAi(page);
  await previewPair(page, "alpha", "one");
  await sendButton(page).click();
  await connectedText(page).waitFor();
  assert.equal(posts.length, 1);
  assert.match(posts[0].contentType, /^application\/json/);
  assert.equal(
    posts[0].body,
    '{"provider":"alpha","modelId":"one","prompt":"Reply with OK"}',
  );
  await context.close();
});

test("AC-5: a cancelled preview never posts and the next pair replaces it", async () => {
  const { context, page, posts } = await studio();
  await openNaxAi(page);
  await previewPair(page, "alpha", "one");
  await page.getByRole("button", { name: "Cancel" }).click();
  await providerSelect(page).waitFor();
  assert.deepEqual(posts, []);
  await previewPair(page, "beta", "two");
  await sendButton(page).click();
  await connectedText(page).waitFor();
  assert.equal(posts.length, 1);
  assert.equal(
    posts[0].body,
    '{"provider":"beta","modelId":"two","prompt":"Reply with OK"}',
  );
  await context.close();
});

test("AC-6: Send test triggered twice in the same tick posts once", async () => {
  const gate = delayed();
  const { context, page, posts } = await studio({ tests: [gate.promise] });
  await openNaxAi(page);
  await previewPair(page, "alpha", "one");
  // Both activations run in one task, before React can disable the button.
  await sendButton(page).evaluate((node) => {
    node.click();
    node.click();
  });
  await waitForPosts(posts, 1);
  assert.equal(posts.length, 1);
  gate.resolve(connected);
  await connectedText(page).waitFor();
  await page.waitForTimeout(200);
  assert.equal(posts.length, 1);
  await context.close();
});

test("AC-7: during a pending send Close is the only enabled dialog action", async () => {
  const gate = delayed();
  const { context, page, posts } = await studio({ tests: [gate.promise] });
  await openNaxAi(page);
  await previewPair(page, "alpha", "one");
  await sendButton(page).click();
  await waitForPosts(posts, 1);
  await dialog(page).getByRole("status").waitFor();
  const enabled = await dialog(page)
    .locator("button:enabled, select:enabled, input:enabled, textarea:enabled")
    .evaluateAll((nodes) =>
      nodes.map((node) => node.getAttribute("aria-label") ?? node.textContent.trim()),
    );
  assert.deepEqual(enabled, ["Close Nax-AI"]);
  gate.resolve(connected);
  await connectedText(page).waitFor();
  await context.close();
});

test("AC-8: a connected result replaces the preview with Connected", async () => {
  const { context, page, posts } = await studio();
  await openNaxAi(page);
  await previewPair(page, "alpha", "one");
  await sendButton(page).click();
  await connectedText(page).waitFor();
  assert.equal(posts.length, 1);
  assert.equal(await previewSummary(page).count(), 0);
  const text = await dialog(page).innerText();
  assert.match(text, /Connected/);
  assert.doesNotMatch(text, /Reply with OK/);
  await context.close();
});

for (const [label, fixture] of [
  ["http failure", serverFailure],
  ["network rejection", { abort: "failed" }],
  ["nonzero ret", { body: envelope({ connected: true }, 1) }],
  ["unreadable json", { body: "{not json" }],
  ["missing connected", { body: envelope({}) }],
  ["non-true connected", { body: envelope({ connected: "true" }) }],
  ["numeric connected", { body: envelope({ connected: 1 }) }],
]) {
  test(`AC-9: ${label} replaces the preview with the generic failure`, async () => {
    const { context, page, posts } = await studio({ tests: [fixture] });
    await openNaxAi(page);
    await previewPair(page, "alpha", "one");
    await sendButton(page).click();
    await failedText(page).waitFor();
    assert.equal(posts.length, 1);
    assert.equal(await previewSummary(page).count(), 0);
    const text = await dialog(page).innerText();
    assert.doesNotMatch(text, /Connected\b/);
    await context.close();
  });
}

test("AC-10: a provider diagnostic never reaches the creator", async () => {
  const { context, page } = await studio({
    tests: [
      {
        status: 502,
        body: envelope(
          { connected: false, error: providerDiagnostic, diagnostic: providerDiagnostic },
          -1,
        ),
      },
    ],
  });
  await openNaxAi(page);
  await previewPair(page, "alpha", "one");
  await sendButton(page).click();
  await failedText(page).waitFor();
  const text = await dialog(page).innerText();
  assert.match(text, /Connection test failed/);
  const whole = await page.locator("body").innerText();
  for (const leak of ["ALPHA_UPSTREAM_401", "invalid api key", "tenant 42"]) {
    assert.ok(!text.includes(leak), `${leak} reached the dialog`);
    assert.ok(!whole.includes(leak), `${leak} reached the page`);
  }
  await context.close();
});

test("AC-11: a failed send is never retried without a fresh preview", async () => {
  const { context, page, posts } = await studio({ tests: [serverFailure] });
  await openNaxAi(page);
  await previewPair(page, "alpha", "one");
  await sendButton(page).click();
  await failedText(page).waitFor();
  assert.equal(posts.length, 1);
  await page.waitForTimeout(300);
  assert.equal(posts.length, 1);
  assert.equal(await sendButton(page).count(), 0);
  await providerSelect(page).selectOption("beta");
  await modelSelect(page).selectOption("two");
  await page.waitForTimeout(100);
  assert.equal(posts.length, 1);
  await context.close();
});

test("AC-12: a fresh preview after failure can reach Connected", async () => {
  const { context, page, posts } = await studio({
    tests: [serverFailure, connected],
  });
  await openNaxAi(page);
  await previewPair(page, "alpha", "one");
  await sendButton(page).click();
  await failedText(page).waitFor();
  await selectPair(page, "beta", "two");
  await previewButton(page).click();
  await previewSummary(page).waitFor();
  await sendButton(page).click();
  await connectedText(page).waitFor();
  assert.equal(posts.length, 2);
  assert.equal(
    posts[1].body,
    '{"provider":"beta","modelId":"two","prompt":"Reply with OK"}',
  );
  await context.close();
});

for (const [label, settlement] of [
  ["success", connected],
  ["failure", serverFailure],
]) {
  test(`AC-13: late ${label} from a dismissed dialog is ignored`, async () => {
    const gate = delayed();
    const { context, page, posts, reads } = await studio({ tests: [gate.promise] });
    await openNaxAi(page);
    await previewPair(page, "alpha", "one");
    await sendButton(page).click();
    await waitForPosts(posts, 1);
    await closeButton(page).click();
    assert.equal(await dialog(page).count(), 0);
    await openNaxAi(page);
    await providerSelect(page).waitFor();
    gate.resolve(settlement);
    await page.waitForTimeout(250);
    const text = await dialog(page).innerText();
    assert.doesNotMatch(text, /Connected\b/);
    assert.doesNotMatch(text, /Connection test failed/);
    assert.equal(await previewSummary(page).count(), 0);
    assert.equal(await providerSelect(page).inputValue(), "");
    assert.equal(await modelSelect(page).inputValue(), "");
    assert.equal(posts.length, 1);
    assert.equal(reads.count, 2);
    await context.close();
  });
}

test("AC-14: Send test keeps the existing Search topics value", async () => {
  const { context, page } = await studio({
    tests: [connected, serverFailure],
  });
  await page.getByLabel("Search topics").fill("persist me");
  await openNaxAi(page);
  await previewPair(page, "alpha", "one");
  await sendButton(page).click();
  await connectedText(page).waitFor();
  assert.equal(await page.getByLabel("Search topics").inputValue(), "persist me");
  await closeButton(page).click();
  assert.equal(await page.getByLabel("Search topics").inputValue(), "persist me");
  await openNaxAi(page);
  await previewPair(page, "beta", "two");
  await sendButton(page).click();
  await failedText(page).waitFor();
  assert.equal(await page.getByLabel("Search topics").inputValue(), "persist me");
  await context.close();
});
