import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const root = fileURLToPath(new URL("../", import.meta.url));
const nextBin = fileURLToPath(new URL("../../../node_modules/next/dist/bin/next", import.meta.url));
let server, browser, base;
const pairs = [{ provider: "alpha", modelId: "one" }];
const ok = (data) => ({ ret: 0, data });
const defer = () => { let resolve; const promise = new Promise((r) => { resolve = r; }); return { promise, resolve }; };
async function port() { const s = createServer(); await new Promise((r) => s.listen(0, "127.0.0.1", r)); const n = s.address().port; await new Promise((r) => s.close(r)); return n; }
before(async () => {
  const n = await port(); base = `http://127.0.0.1:${n}`;
  server = spawn(process.execPath, [nextBin, "start", "--hostname", "127.0.0.1", "--port", String(n)], { cwd: root, stdio: "ignore" });
  for (let i = 0; i < 300; i++) { try { if ((await fetch(base)).ok) break; } catch {} await new Promise((r) => setTimeout(r, 100)); }
  try { browser = await chromium.launch(); } catch (e) { if (!String(e.message).includes("Executable doesn't exist")) throw e; browser = await chromium.launch({ channel: "chrome" }); }
});
after(async () => { await browser?.close(); server?.kill(); });
async function setup({ results = [], topicReplies = [] } = {}) {
  const context = await browser.newContext(); const page = await context.newPage(); page.setDefaultTimeout(10000);
  const suggestions = [], mutations = [];
  await page.route("**/api/ai/options", (route) => route.fulfill({ json: ok({ pairs, prompt: "Reply with OK" }) }));
  await page.route("**/api/ai/suggest", async (route) => { const index = suggestions.length; suggestions.push(JSON.parse(route.request().postData())); const item = results[Math.min(index, results.length - 1)] ?? { body: ok({ items: ["First", "<img src=x onerror=alert(1)>", "First"] }) }; if (item.gate) await item.gate.promise; if (item.abort) return route.abort("failed"); await route.fulfill({ status: item.status ?? 200, contentType: item.contentType ?? "application/json", body: typeof item.body === "string" ? item.body : JSON.stringify(item.body) }); });
  await page.route("**/api/topics", async (route) => { if (route.request().method() === "POST") { mutations.push(JSON.parse(route.request().postData())); const reply = topicReplies.shift() ?? { id: "created", title: "Final", format: "Both", style: "Color" }; return route.fulfill({ json: ok(reply) }); } return route.fulfill({ json: ok([]) }); });
  await page.goto(base); await page.getByRole("button", { name: "New topic" }).click();
  return { context, page, suggestions, mutations };
}
async function preview(page) {
  await page.getByRole("button", { name: "Explore ideas" }).click();
  await page.getByLabel("Suggestion provider").selectOption("alpha"); await page.getByLabel("Suggestion model").selectOption("one");
  await page.getByLabel("Suggestion query").fill("Photography"); await page.getByRole("button", { name: "Preview request" }).click();
  await page.getByTestId("suggestion-preview").waitFor(); await page.getByRole("button", { name: "Send" }).click();
}
const close = async (context) => context.close();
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

test("AC-1, AC-2: confirmed exact request and same-tick/pending duplicate guard", async () => {
  const gate = defer(); const { context, page, suggestions } = await setup({ results: [{ gate, body: ok({ items: ["Idea"] }) }] });
  await page.getByRole("button", { name: "Explore ideas" }).click(); await page.getByLabel("Suggestion provider").selectOption("alpha"); await page.getByLabel("Suggestion model").selectOption("one"); await page.getByLabel("Suggestion query").fill("Photography"); await page.getByRole("button", { name: "Preview request" }).click();
  await page.getByRole("button", { name: "Send" }).evaluate((node) => { node.click(); node.click(); });
  // A click resolves before its request reaches the stub, so wait for it.
  await waitUntil(() => suggestions.length > 0);
  await page.waitForTimeout(100); assert.equal(suggestions.length, 1);
  assert.deepEqual(suggestions[0], { provider: "alpha", modelId: "one", kind: "topic", query: "Photography", prompt: "Suggest topic ideas as a JSON array of strings. Input: Photography" });
  gate.resolve(); await page.getByRole("heading", { name: "Unverified" }).waitFor(); await close(context);
});

test("AC-3, AC-4, AC-5, AC-6, AC-8: inert ordered items, editable review, valid apply without saves", async () => {
  const { context, page, mutations } = await setup(); await preview(page);
  const list = page.getByRole("list", { name: "Unverified suggestions" });
  await list.waitFor();
  assert.deepEqual(await list.locator("li span").allTextContents(), ["First", "<img src=x onerror=alert(1)>", "First"]);
  assert.equal(await page.locator("img[src='x']").count(), 0);
  await page.getByRole("button", { name: "Review First" }).first().click();
  assert.equal(await page.getByLabel("Review suggestion").inputValue(), "First");
  await page.getByLabel("Review suggestion").fill("Final"); await page.getByRole("button", { name: "Use idea" }).click();
  assert.equal(await page.getByLabel("Title").inputValue(), "Final"); assert.equal(mutations.length, 0);
  await close(context);
});

test("AC-6: invalid review edits cannot be applied", async () => {
  const { context, page, mutations } = await setup(); await preview(page); await page.getByRole("button", { name: "Review First" }).first().click();
  for (const invalid of [" ", "line\nbreak", "x".repeat(161), "bad\0text"]) {
    await page.getByLabel("Review suggestion").fill(invalid); assert.equal(await page.getByRole("button", { name: "Use idea" }).isEnabled(), false, `invalid review was enabled: ${JSON.stringify(invalid)}`);
  }
  await page.getByLabel("Review suggestion").evaluate((node) => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(node, "\ud800");
    node.dispatchEvent(new Event("input", { bubbles: true }));
  });
  assert.equal(await page.getByRole("button", { name: "Use idea" }).isEnabled(), false, "unpaired surrogate cannot be applied");
  await page.getByLabel("Review suggestion").fill("x".repeat(160));
  assert.equal(await page.getByRole("button", { name: "Use idea" }).isEnabled(), true, "a 160-code-point topic review is allowed");
  await page.getByLabel("Review suggestion").fill("x".repeat(160) + " ");
  assert.equal(await page.getByRole("button", { name: "Use idea" }).isEnabled(), false, "trailing padding does not shrink an over-limit topic edit");
  await page.getByLabel("Review suggestion").fill(" " + "x".repeat(160));
  assert.equal(await page.getByRole("button", { name: "Use idea" }).isEnabled(), false, "leading padding does not shrink an over-limit topic edit");
  await page.getByLabel("Review suggestion").fill(" First ");
  assert.equal(await page.getByRole("button", { name: "Use idea" }).isEnabled(), true, "a padded edit under the limit stays applicable");
  assert.equal(mutations.length, 0); await close(context);
});

test("AC-13: an edited review holds the next request until it is applied or discarded", async () => {
  const { context, page, suggestions, mutations } = await setup({ results: [{ body: ok({ items: ["First"] }) }, { status: 503, body: ok(null) }] });
  await preview(page);
  await page.getByRole("button", { name: "Review First" }).first().click();
  await page.getByLabel("Review suggestion").fill("Edited topic");
  assert.equal(await page.getByRole("button", { name: "Preview request" }).isDisabled(), true, "the open review holds the next request");
  assert.equal(await page.getByLabel("Suggestion query").isDisabled(), true, "the reviewed request's controls are locked");
  assert.equal(await page.getByLabel("Suggestion provider").isDisabled(), true);
  await page.waitForTimeout(100);
  assert.equal(suggestions.length, 1, "no request left while the edit was open");
  assert.equal(await page.getByLabel("Review suggestion").inputValue(), "Edited topic");
  await page.getByRole("button", { name: "Discard" }).click();
  assert.equal(await page.getByLabel("Review suggestion").count(), 0);
  assert.equal(await page.getByRole("button", { name: "Preview request" }).isDisabled(), false);
  await page.getByRole("button", { name: "Preview request" }).click();
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await page.getByRole("alert").getByText("Suggestions unavailable", { exact: false }).waitFor();
  assert.equal(suggestions.length, 2);
  assert.equal(await page.getByLabel("Review suggestion").count(), 0, "the failed request leaves no review");
  assert.equal(await page.getByRole("list", { name: "Unverified suggestions" }).count(), 0, "the failed request leaves no items");
  assert.equal(await page.getByLabel("Suggestion query").inputValue(), "Photography");
  assert.equal(mutations.length, 0);
  await close(context);
});

test("AC-9, AC-13: an applied review survives a later failed request", async () => {
  const { context, page, suggestions, mutations } = await setup({ results: [{ body: ok({ items: ["First"] }) }, { status: 503, body: ok(null) }] });
  await preview(page);
  await page.getByRole("button", { name: "Review First" }).first().click();
  await page.getByLabel("Review suggestion").fill("Applied topic");
  await page.getByRole("button", { name: "Use idea" }).click();
  assert.equal(await page.getByLabel("Title").inputValue(), "Applied topic");
  await page.getByRole("button", { name: "Preview request" }).click();
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await page.getByRole("alert").getByText("Suggestions unavailable", { exact: false }).waitFor();
  assert.equal(suggestions.length, 2);
  assert.equal(await page.getByLabel("Title").inputValue(), "Applied topic");
  assert.equal(mutations.length, 0);
  await close(context);
});

test("AC-7, AC-8: Title typed during pending Send remains unchanged by apply or discard", async () => {
  const gate = defer(); const { context, page, mutations } = await setup({ results: [{ gate, body: ok({ items: ["First"] }) }] });
  await page.getByRole("button", { name: "Explore ideas" }).click(); await page.getByLabel("Suggestion provider").selectOption("alpha"); await page.getByLabel("Suggestion model").selectOption("one");
  await page.getByLabel("Suggestion query").fill("Photography"); await page.getByRole("button", { name: "Preview request" }).click(); await page.getByRole("button", { name: "Send" }).click();
  await page.getByRole("status").filter({ hasText: "Sending suggestions" }).waitFor(); await page.getByLabel("Title").fill("Manual"); gate.resolve();
  await page.getByRole("button", { name: "Review First" }).click(); await page.getByLabel("Review suggestion").fill("Other");
  assert.equal(await page.getByRole("button", { name: "Use idea" }).isDisabled(), true);
  await page.getByRole("button", { name: "Discard" }).click(); assert.equal(await page.getByLabel("Title").inputValue(), "Manual"); assert.equal(mutations.length, 0); await close(context);
});

test("AC-9: only explicit Create topic saves the final applied and edited payload", async () => {
  const { context, page, mutations } = await setup(); await preview(page); await page.getByRole("button", { name: "Review First" }).first().click();
  await page.getByLabel("Review suggestion").fill("Final"); await page.getByRole("button", { name: "Use idea" }).click();
  await page.getByLabel("Format", { exact: false }).getByText("Both").click().catch(async () => page.getByRole("radio", { name: "Both" }).check());
  await page.getByLabel("Video style").selectOption("Color"); await page.getByRole("button", { name: "Create topic" }).click();
  // A click resolves before its request reaches the stub, so wait for it.
  await waitUntil(() => mutations.length > 0);
  assert.deepEqual(mutations, [{ title: "Final", format: "Both", style: "Color" }]); await close(context);
});

for (const [label, fixture] of [
  ["network", { abort: true }], ["http", { status: 503, body: ok(null) }], ["json", { body: "no json" }], ["ret", { body: { ret: -1, data: { items: ["safe"] } } }],
  ["malformed sibling", { body: ok({ items: ["safe", " "] }) }], ["malformed items", { body: { ret: 0, data: { items: ["safe", { text: "not a string" }] } } }],
]) test(`AC-10, AC-11: ${label} failure clears items and reports unavailable`, async () => {
  const { context, page } = await setup({ results: [fixture] }); await preview(page);
  await page.getByRole("alert").getByText("Suggestions unavailable", { exact: false }).waitFor();
  assert.equal(await page.getByRole("list", { name: "Unverified suggestions" }).count(), 0); await close(context);
});

test("AC-12, AC-13, AC-14: failure retains query and manual edits and consumes preview", async () => {
  const { context, page } = await setup({ results: [{ body: { ret: -1, data: null } }] });
  await page.getByLabel("Title").fill("Manual"); await page.getByRole("button", { name: "Explore ideas" }).click();
  await page.getByLabel("Suggestion provider").selectOption("alpha"); await page.getByLabel("Suggestion model").selectOption("one"); await page.getByLabel("Suggestion query").fill("Photography"); await page.getByRole("button", { name: "Preview request" }).click(); await page.getByRole("button", { name: "Send" }).click();
  await page.getByRole("alert").getByText("Suggestions unavailable", { exact: false }).waitFor(); assert.equal(await page.getByLabel("Suggestion query").inputValue(), "Photography"); assert.equal(await page.getByLabel("Title").inputValue(), "Manual");
  assert.equal(await page.getByRole("button", { name: "Send" }).count(), 0); assert.equal(await page.getByRole("button", { name: "Preview request" }).count(), 1); await close(context);
});

test("AC-15: dismissing assistance invalidates a late settlement before a new panel session", async () => {
  const gate = defer(); const { context, page } = await setup({ results: [{ gate, body: ok({ items: ["Late"] }) }] });
  await page.getByRole("button", { name: "Explore ideas" }).click(); await page.getByLabel("Suggestion provider").selectOption("alpha"); await page.getByLabel("Suggestion model").selectOption("one"); await page.getByLabel("Suggestion query").fill("Photography"); await page.getByRole("button", { name: "Preview request" }).click(); await page.getByRole("button", { name: "Send" }).click();
  await page.getByRole("button", { name: "Dismiss" }).click(); await page.getByRole("button", { name: "Explore ideas" }).click(); gate.resolve(); await page.waitForTimeout(150);
  assert.equal(await page.getByRole("list", { name: "Unverified suggestions" }).count(), 0); assert.equal(await page.getByLabel("Suggestion query").inputValue(), ""); await close(context);
});

test("AC-15: closing New topic invalidates a late failure before reopening", async () => {
  const gate = defer(); const { context, page } = await setup({ results: [{ gate, status: 503, body: ok(null) }] });
  await page.getByRole("button", { name: "Explore ideas" }).click(); await page.getByLabel("Suggestion provider").selectOption("alpha"); await page.getByLabel("Suggestion model").selectOption("one"); await page.getByLabel("Suggestion query").fill("Photography"); await page.getByRole("button", { name: "Preview request" }).click(); await page.getByRole("button", { name: "Send" }).click();
  await page.getByRole("button", { name: "Cancel", exact: true }).click(); await page.getByRole("button", { name: "New topic" }).click(); gate.resolve(); await page.waitForTimeout(150);
  assert.equal(await page.getByText("Suggestions unavailable", { exact: true }).count(), 0); assert.equal(await page.getByRole("list", { name: "Unverified suggestions" }).count(), 0); await close(context);
});
