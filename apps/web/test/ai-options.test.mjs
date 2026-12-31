import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import nextConfig from "../next.config.mjs";

const webRoot = fileURLToPath(new URL("../", import.meta.url));
const nextBin = fileURLToPath(new URL("../../../node_modules/next/dist/bin/next", import.meta.url));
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
  try { return await chromium.launch(); }
  catch (error) {
    if (!String(error?.message ?? "").includes("Executable doesn't exist")) throw error;
    return chromium.launch({ channel: "chrome" });
  }
}
before(async () => {
  const port = await freePort();
  server = spawn(process.execPath, [nextBin, "start", "--hostname", "127.0.0.1", "--port", String(port)], { cwd: webRoot, stdio: "ignore" });
  baseUrl = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    try { if ((await fetch(baseUrl)).ok) break; } catch {}
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  browser = await launchBrowser();
});
after(async () => { await browser?.close(); server?.kill(); });

const pairs = [{ provider: "alpha", modelId: "one" }, { provider: "alpha", modelId: "two" }, { provider: "beta", modelId: "two" }];
const envelope = (data, ret = 0) => ({ ret, data });

/** A deferred interception: the scenario decides when the options route settles. */
function delayed() {
  let settle;
  const promise = new Promise((resolve) => { settle = resolve; });
  return { promise, resolve: settle };
}

/** Wait until `predicate` holds for the responses the options route delivered. */
async function waitForDelivered(fulfilled, predicate) {
  const deadline = Date.now() + 5000;
  while (!predicate(fulfilled)) {
    if (Date.now() > deadline) {
      throw Error(`the options route delivered ${JSON.stringify(fulfilled)}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

async function studio({ responses = [], width = 1200 } = {}) {
  const context = await browser.newContext({ viewport: { width, height: 900 } });
  const page = await context.newPage();
  page.setDefaultTimeout(10000);
  const gets = [];
  const posts = [];
  const fulfilled = [];
  let next = 0;
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === "/api/ai/options") gets.push(request.method());
    if (new URL(request.url()).pathname === "/api/ai/test" && request.method() === "POST") posts.push(request.postData());
  });
  await page.route("**/api/ai/options", async (route) => {
    // A fixture may be a deferred promise, so the scenario decides when this
    // interception is answered; the response still travels the normal path.
    const fixture = responses[Math.min(next++, responses.length - 1)] ?? envelope({ pairs, prompt: "Reply with OK" });
    const response = fixture instanceof Promise ? await fixture : fixture;
    await route.fulfill({ status: response.status ?? 200, contentType: "application/json", body: JSON.stringify(response.body ?? response) });
    fulfilled.push(response);
  });
  await page.route("**/api/ai/test", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(envelope({ connected: true })) }));
  await page.goto(`${baseUrl}/`);
  return { context, page, gets, posts, fulfilled };
}
async function open(page) { await page.getByRole("button", { name: "Nax-AI" }).click(); }
const providerSelect = (page) => page.getByLabel("Provider");
const modelSelect = (page) => page.getByLabel("Model");
const values = (locator) => locator.locator("option").evaluateAll((items) => items.map((item) => item.value));

test("AC-1: Next maps only the exact options route to the loopback API", async () => {
  const rules = await nextConfig.rewrites();
  assert.ok(rules.some((rule) => rule.source === "/api/ai/options" && rule.destination === "http://127.0.0.1:8080/ai/options"));
});
test("AC-2: opening Nax-AI makes one fresh options GET", async () => {
  const { context, page, gets } = await studio();
  await open(page);
  await page.getByLabel("Provider").waitFor();
  assert.deepEqual(gets, ["GET"]);
  await context.close();
});
test("AC-3: providers are distinct and preserve first-seen order", async () => {
  const { context, page } = await studio(); await open(page);
  await page.getByLabel("Provider").waitFor();
  assert.deepEqual(await values(providerSelect(page)), ["", "alpha", "beta"]);
  await context.close();
});
test("AC-4: selected provider exposes its models in pair order", async () => {
  const { context, page } = await studio(); await open(page);
  await providerSelect(page).selectOption("alpha");
  assert.deepEqual(await values(modelSelect(page)), ["", "one", "two"]);
  await context.close();
});
test("AC-5: changing provider clears a shared model selection", async () => {
  const { context, page } = await studio(); await open(page);
  await providerSelect(page).selectOption("alpha"); await modelSelect(page).selectOption("two");
  await providerSelect(page).selectOption("beta");
  assert.equal(await modelSelect(page).inputValue(), "");
  await context.close();
});
test("AC-6: preview requires explicit provider and model choices even for one pair", async () => {
  const { context, page } = await studio({ responses: [envelope({ pairs: [pairs[0]], prompt: "Reply with OK" })] }); await open(page);
  const preview = page.getByRole("button", { name: "Preview request" });
  assert.equal(await preview.isDisabled(), true);
  await providerSelect(page).selectOption("alpha"); assert.equal(await preview.isDisabled(), true);
  await modelSelect(page).selectOption("one"); assert.equal(await preview.isEnabled(), true);
  await context.close();
});
test("AC-7: preview shows the locked read-only request summary", async () => {
  const { context, page } = await studio(); await open(page);
  await providerSelect(page).selectOption("alpha"); await modelSelect(page).selectOption("one");
  await page.getByRole("button", { name: "Preview request" }).click();
  const summary = page.getByTestId("ai-preview");
  assert.match(await summary.innerText(), /alpha/); assert.match(await summary.innerText(), /one/); assert.match(await summary.innerText(), /Reply with OK/);
  await context.close();
});
test("AC-8: preview warns about provider charges", async () => {
  const { context, page } = await studio(); await open(page);
  await providerSelect(page).selectOption("alpha"); await modelSelect(page).selectOption("one"); await page.getByRole("button", { name: "Preview request" }).click();
  assert.match(await page.locator("dialog.ai-dialog").innerText(), /charge/i);
  await context.close();
});
test("AC-9: Cancel in preview returns to editable selection", async () => {
  const { context, page } = await studio(); await open(page);
  await providerSelect(page).selectOption("alpha"); await modelSelect(page).selectOption("one"); await page.getByRole("button", { name: "Preview request" }).click();
  await page.getByRole("button", { name: "Cancel" }).click();
  assert.equal(await providerSelect(page).isVisible(), true);
  await context.close();
});
test("AC-10: preview and cancellation never POST the test route", async () => {
  const { context, page, posts } = await studio(); await open(page);
  await providerSelect(page).selectOption("alpha"); await modelSelect(page).selectOption("one"); await page.getByRole("button", { name: "Preview request" }).click();
  await page.getByRole("button", { name: "Cancel" }).click();
  assert.deepEqual(posts, []);
  await context.close();
});
test("AC-11: empty choices replace the form", async () => {
  const { context, page } = await studio({ responses: [envelope({ pairs: [], prompt: "Reply with OK" })] }); await open(page);
  await page.getByRole("heading", { name: "Connect an AI model" }).waitFor();
  assert.equal(await providerSelect(page).count(), 0);
  await context.close();
});
const empty = envelope({ pairs: [], prompt: "Reply with OK" });
const dialogText = (page) => page.locator("dialog.ai-dialog").innerText();
/** Open Nax-AI against an empty pair list and wait for the setup view. */
async function setupView(page) {
  await page.getByRole("heading", { name: "Connect an AI model" }).waitFor();
}
test("US-003 AC-1: opening Nax-AI with an empty pair list shows the setup heading", async () => {
  const { context, page } = await studio({ responses: [empty] });
  await open(page);
  await page.getByRole("heading", { name: "Connect an AI model" }).waitFor();
  await context.close();
});
test("US-003 AC-2: the setup view names VEYRA_AI_PAIRS and keeps secrets out of the browser", async () => {
  const { context, page } = await studio({ responses: [empty] });
  await open(page); await setupView(page);
  const text = await dialogText(page);
  assert.match(text, /VEYRA_AI_PAIRS/);
  assert.match(text, /API host/);
  assert.match(text, /never enter secrets in the browser/i);
  await context.close();
});
test("US-003: the setup view lists what a model enables and that every step works by hand", async () => {
  const { context, page } = await studio({ responses: [empty] });
  await open(page); await setupView(page);
  const text = await dialogText(page);
  for (const item of ["Generate draft", "idea and citation suggestions", "writing assistance"]) {
    assert.ok(text.toLowerCase().includes(item.toLowerCase()), `missing ${item}`);
  }
  assert.match(text, /by hand/i);
  await context.close();
});
test("US-003 AC-3: the setup view contains no input element", async () => {
  const { context, page } = await studio({ responses: [empty] });
  await open(page); await setupView(page);
  assert.equal(await page.locator("dialog.ai-dialog input, dialog.ai-dialog select, dialog.ai-dialog textarea").count(), 0);
  await context.close();
});
test("US-003 AC-4: Recheck after a pair is configured shows the Provider field", async () => {
  const { context, page } = await studio({ responses: [empty, envelope({ pairs, prompt: "Reply with OK" })] });
  await open(page); await setupView(page);
  await page.getByRole("button", { name: "Recheck" }).click();
  await page.getByLabel("Provider").waitFor();
  assert.equal(await page.getByLabel("Provider").isVisible(), true);
  assert.equal(await page.getByRole("heading", { name: "Connect an AI model" }).count(), 0);
  await context.close();
});
test("US-003 AC-5: a failed Recheck shows Cannot load providers", async () => {
  const { context, page } = await studio({ responses: [empty, { status: 503, body: envelope(null, -503) }] });
  await open(page); await setupView(page);
  await page.getByRole("button", { name: "Recheck" }).click();
  await page.getByText("Cannot load providers").waitFor();
  assert.equal(await providerSelect(page).count(), 0);
  await context.close();
});
test("US-003 AC-6: after a failed Recheck another Recheck sends another options request", async () => {
  const { context, page, gets } = await studio({ responses: [empty, { status: 503, body: envelope(null, -503) }, envelope({ pairs, prompt: "Reply with OK" })] });
  await open(page); await setupView(page);
  await page.getByRole("button", { name: "Recheck" }).click();
  await page.getByText("Cannot load providers").waitFor();
  assert.deepEqual(gets, ["GET", "GET"]);
  await page.getByRole("button", { name: "Recheck" }).click();
  await page.getByLabel("Provider").waitFor();
  assert.deepEqual(gets, ["GET", "GET", "GET"]);
  await context.close();
});
for (const [label, response] of [
  ["failed GET", { status: 503, body: envelope(null, -503) }],
  ["nonzero ret", envelope({ pairs, prompt: "Reply with OK" }, 1)],
  ["malformed envelope", { nope: true }],
  ["invalid pair", envelope({ pairs: [{ provider: "bad value", modelId: "one" }], prompt: "Reply with OK" })],
  ["identifier with trailing newline", envelope({ pairs: [{ provider: "alpha\n", modelId: "one" }], prompt: "Reply with OK" })],
  ["wrong prompt", envelope({ pairs, prompt: "Changed" })],
]) test(`AC-12: ${label} replaces the form with an error`, async () => {
  const { context, page } = await studio({ responses: [response] }); await open(page);
  await page.getByText("Cannot load providers").waitFor();
  assert.equal(await providerSelect(page).count(), 0);
  await context.close();
});
test("AC-13: reopening after failure makes a fresh successful load", async () => {
  const { context, page, gets } = await studio({ responses: [envelope(null, -1), envelope({ pairs, prompt: "Reply with OK" })] });
  await open(page); await page.getByText("Cannot load providers").waitFor();
  await page.getByRole("button", { name: "Close Nax-AI" }).click(); await open(page);
  await page.getByLabel("Provider").waitFor();
  assert.deepEqual(gets, ["GET", "GET"]); assert.deepEqual(await values(providerSelect(page)), ["", "alpha", "beta"]);
  await context.close();
});
test("AC-14: dismissed late options cannot replace the reopened session", async () => {
  const late = delayed();
  const lateEnvelope = envelope({ pairs: [pairs[0]], prompt: "Reply with OK" });
  const { context, page, fulfilled } = await studio({ responses: [late.promise, envelope({ pairs: [pairs[2]], prompt: "Reply with OK" })] });
  await open(page); await page.getByRole("button", { name: "Close Nax-AI" }).click(); await open(page);
  await page.getByLabel("Provider").waitFor();
  assert.deepEqual(await values(providerSelect(page)), ["", "beta"]);
  late.resolve(lateEnvelope);
  // The dismissed session's response really is delivered, and only then must
  // the reopened choices stay as they were.
  await waitForDelivered(fulfilled, (entries) => entries.includes(lateEnvelope));
  await page.waitForTimeout(50);
  assert.deepEqual(await values(providerSelect(page)), ["", "beta"]);
  await context.close();
});
test("AC-15: the topic search query survives Nax-AI preview and dismissal", async () => {
  const { context, page, posts } = await studio();
  await page.getByLabel("Search topics").fill("persist me"); await open(page);
  await providerSelect(page).selectOption("alpha"); await modelSelect(page).selectOption("one"); await page.getByRole("button", { name: "Preview request" }).click();
  await page.getByRole("button", { name: "Cancel" }).click(); await page.getByRole("button", { name: "Close Nax-AI" }).click();
  assert.equal(await page.getByLabel("Search topics").inputValue(), "persist me");
  assert.deepEqual(posts, []);
  await context.close();
});
