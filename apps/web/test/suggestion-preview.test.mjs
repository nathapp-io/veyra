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
      probe.close(() => resolve(typeof address === "object" && address !== null ? address.port : 0));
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

const pair = { provider: "alpha", modelId: "one" };
const options = (pairs = [pair]) => ({ ret: 0, data: { prompt: "Reply with OK", pairs } });
async function studio({ fixture = options(), width = 1200 } = {}) {
  const context = await browser.newContext({ viewport: { width, height: 900 } });
  const page = await context.newPage();
  page.setDefaultTimeout(10000);
  const gets = [];
  const posts = [];
  let count = 0;
  let fixtureIndex = 0;
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === "/api/ai/options") gets.push(request.method());
    if (request.method() === "POST") posts.push(new URL(request.url()).pathname);
  });
  await page.route("**/api/ai/options", async (route) => {
    count++;
    const current = Array.isArray(fixture) ? fixture[Math.min(fixtureIndex++, fixture.length - 1)] : fixture;
    if (current instanceof Promise) return current.then((result) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(result) }));
    if (current.networkError) return route.abort();
    await route.fulfill({ status: current.status ?? 200, contentType: "application/json", body: JSON.stringify(current.body ?? current) });
  });
  await page.route("**/api/ai/suggest", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ret: 0, data: { items: [] } }) }));
  await page.route("**/api/topics**", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ret: 0, data: [] }) }));
  await page.goto(`${baseUrl}/`);
  return { context, page, gets, posts, count: () => count };
}
const explore = (page) => page.getByRole("button", { name: "Explore ideas" });
async function openExplore(page) { await page.getByRole("button", { name: "New topic" }).click(); await explore(page).click(); }
async function ready(page) { await page.getByLabel("Suggestion provider").waitFor(); }

 test("AC-1: suggest rewrite targets the loopback API", async () => {
  const rules = await nextConfig.rewrites();
  assert.ok(rules.some((rule) => rule.source === "/api/ai/suggest" && rule.destination === "http://127.0.0.1:8080/ai/suggest"));
});
test("AC-2: opening Explore ideas makes exactly one options GET", async () => {
  const { context, page, gets } = await studio(); await openExplore(page);
  await ready(page);
  assert.deepEqual(gets, ["GET"]); await context.close();
});
test("AC-3: choices consist only of configured pairs", async () => {
  const { context, page } = await studio({ fixture: options([pair, { provider: "alpha", modelId: "two" }, { provider: "beta", modelId: "solo" }]) }); await openExplore(page); await ready(page);
  assert.deepEqual(await page.getByLabel("Suggestion provider").locator("option").evaluateAll((items) => items.map((item) => item.value)), ["", "alpha", "beta"]);
  await page.getByLabel("Suggestion provider").selectOption("alpha");
  assert.deepEqual(await page.getByLabel("Suggestion model").locator("option").evaluateAll((items) => items.map((item) => item.value)), ["", "one", "two"]);
  assert.equal(await page.getByLabel("Suggestion model").inputValue(), ""); await context.close();
});
test("AC-4: a single configured pair is not preselected", async () => {
  const { context, page } = await studio({ fixture: options([pair]) }); await openExplore(page); await ready(page);
  assert.equal(await page.getByLabel("Suggestion provider").inputValue(), "");
  assert.equal(await page.getByLabel("Suggestion model").inputValue(), ""); await context.close();
});
for (const [name, fixture] of [
  ["empty pairs", options([])], ["malformed options", { nope: true }], ["nonzero ret", { ret: 3, data: { prompt: "Reply with OK", pairs: [pair] } }],
  ["HTTP failure", { status: 503, body: options() }], ["network failure", { networkError: true }],
]) test(`AC-5: ${name} disables assistance without blocking manual title`, async () => {
  const { context, page } = await studio({ fixture }); await openExplore(page);
  await page.getByText("Suggestions unavailable.").waitFor();
  await page.getByLabel("Title").fill("Manual title");
  assert.equal(await page.getByLabel("Title").inputValue(), "Manual title");
  assert.equal(await page.getByRole("button", { name: "Create topic" }).isEnabled(), true); await context.close();
});
test("AC-6: manual topic creation remains available after options fail", async () => {
  const { context, page } = await studio({ fixture: { ret: -1, data: null } });
  await page.getByRole("button", { name: "New topic" }).click(); await explore(page).click();
  await page.getByText("Suggestions unavailable.").waitFor();
  await page.getByLabel("Title").fill("Manual title");
  assert.equal(await page.getByRole("button", { name: "Create topic" }).isEnabled(), true);
  await context.close();
});
test("AC-7: explicit pair and raw query limits govern Preview", async () => {
  const { context, page } = await studio(); await openExplore(page); await ready(page);
  const preview = page.getByRole("button", { name: "Preview request" });
  assert.equal(await preview.isDisabled(), true);
  await page.getByLabel("Suggestion query").fill(" ");
  await page.getByLabel("Suggestion provider").selectOption("alpha"); await page.getByLabel("Suggestion model").selectOption("one");
  assert.equal(await preview.isDisabled(), true);
  await page.getByLabel("Suggestion query").fill("x".repeat(1001)); assert.equal(await preview.isDisabled(), true);
  await page.getByLabel("Suggestion query").fill("x"); assert.equal(await preview.isEnabled(), true); await context.close();
});
test("AC-8, AC-9, AC-10, AC-11 and AC-12: preview freezes exact request and cancellation preserves inputs", async () => {
  const query = "  camera ideas  ";
  const { context, page } = await studio(); await openExplore(page); await ready(page);
  await page.getByLabel("Suggestion provider").selectOption("alpha"); await page.getByLabel("Suggestion model").selectOption("one");
  await page.getByLabel("Suggestion query").fill(query); await page.getByRole("button", { name: "Preview request" }).click();
  const frozen = page.getByTestId("suggestion-preview");
  assert.match(await frozen.innerText(), /alpha/); assert.match(await frozen.innerText(), /one/);
  assert.equal(await frozen.getByText(`Suggest topic ideas as a JSON array of strings. Input: ${query}`).count(), 1);
  await page.getByText(/may incur provider charges/i).waitFor();
  assert.equal(await page.getByLabel("Suggestion query").count(), 0);
  assert.equal(await page.getByLabel("Suggestion provider").count(), 0);
  await page.getByRole("button", { name: "Cancel preview" }).click();
  assert.equal(await page.getByLabel("Suggestion query").inputValue(), query);
  assert.equal(await page.getByLabel("Suggestion provider").inputValue(), "alpha");
  await context.close();
});
test("AC-9: one and 1000 code-point queries are previewed unchanged", async () => {
  const { context, page } = await studio(); await openExplore(page); await ready(page);
  await page.getByLabel("Suggestion provider").selectOption("alpha"); await page.getByLabel("Suggestion model").selectOption("one");
  for (const query of ["🙂", "q".repeat(1000)]) {
    await page.getByLabel("Suggestion query").fill(query); await page.getByRole("button", { name: "Preview request" }).click();
    assert.equal(await page.getByTestId("suggestion-prompt").innerText(), `Suggest topic ideas as a JSON array of strings. Input: ${query}`);
    await page.getByRole("button", { name: "Cancel preview" }).click();
  }
  await context.close();
});
test("AC-13: open, preview and cancel never POST even with a manual title", async () => {
  const { context, page, posts } = await studio(); await page.getByRole("button", { name: "New topic" }).click();
  await page.getByLabel("Title").fill("Manual title"); await explore(page).click(); await ready(page);
  await page.getByLabel("Suggestion provider").selectOption("alpha"); await page.getByLabel("Suggestion model").selectOption("one");
  await page.getByLabel("Suggestion query").fill("camera"); await page.getByRole("button", { name: "Preview request" }).click();
  await page.getByRole("button", { name: "Cancel preview" }).click(); assert.deepEqual(posts, []); await context.close();
});
test("AC-14: options from a dismissed session cannot initialize a reopened topic", async () => {
  let settle; const late = new Promise((resolve) => { settle = resolve; });
  const { context, page } = await studio({ fixture: [late, options([{ provider: "fresh", modelId: "new" }])] });
  await page.getByRole("button", { name: "New topic" }).click(); await explore(page).click();
  await page.getByRole("button", { name: "Cancel" }).click(); await page.getByRole("button", { name: "New topic" }).click(); await explore(page).click();
  await ready(page);
  settle(options([{ provider: "late", modelId: "old" }]));
  await page.waitForTimeout(50);
  assert.deepEqual(await page.getByLabel("Suggestion provider").locator("option").evaluateAll((items) => items.map((item) => item.value)), ["", "fresh"]); await context.close();
});
test("US-003 AC-7: opening Explore ideas with an empty pair list says no model is connected", async () => {
  const { context, page } = await studio({ fixture: options([]) });
  await openExplore(page);
  await page.getByText("No AI model is connected.").waitFor();
  assert.match(await page.locator(".suggestion-panel").innerText(), /No AI model is connected\. Open Nax-AI in the sidebar for setup steps\./);
  await context.close();
});
test("US-003 AC-9: a failed options request does not claim no model is connected", async () => {
  const { context, page } = await studio({ fixture: { status: 503, body: options() } });
  await openExplore(page);
  await page.getByText("Suggestions unavailable.").waitFor();
  assert.equal(await page.getByText("No AI model is connected.").count(), 0);
  await context.close();
});
test("AC-15: every interactive Explore ideas control is at least 44px at 390px", async () => {
  const { context, page } = await studio({ width: 390 }); await page.getByRole("button", { name: "New topic" }).click(); await explore(page).click(); await ready(page);
  await page.getByLabel("Suggestion provider").selectOption("alpha"); await page.getByLabel("Suggestion model").selectOption("one");
  await page.getByLabel("Suggestion query").fill("camera");
  const interactive = page.locator(".suggestion-panel button, .suggestion-panel select, .suggestion-panel textarea");
  for (const item of await interactive.evaluateAll((nodes) => nodes.map((node) => ({ tag: node.tagName, label: node.getAttribute("aria-label") || node.innerText, height: node.getBoundingClientRect().height })))) assert.ok(item.height >= 44, `control ${item.label} (${item.tag}) height ${item.height}`);
  await page.getByRole("button", { name: "Preview request" }).click();
  for (const box of await page.locator(".suggestion-panel button").evaluateAll((nodes) => nodes.map((node) => node.getBoundingClientRect().height))) assert.ok(box >= 44, `preview control height ${box}`);
  await context.close();
});
