// SPEC-033 in the browser. Synthetic data only: every API request is answered here.
import test from "node:test";
import assert from "node:assert/strict";
import { studio, studioBase } from "./brief-browser.mjs";

const at = new Date(Date.now() + 86_400_000).toISOString();
const check = (name, result, text) => ({ check: name, result, text });
const fine = [check("length", "fine", "3 of 2200 characters."), check("source", "fine", "The source is approved.")];
const made = { of: "cut:1", kind: "video", origin: "made", label: "on" };
async function open(t, { rows, live = false, post = {}, width = 1440, language = "English", network = "instagram" } = {}) {
  const h = await studio(t, { width, height: 900 }), { page } = h;
  const state = { rows: rows ?? [{ id: "p", checks: fine, media: null }], changes: [], reads: 0, fail: false, hold: null, dialogs: [], sent: [] };
  const board = { version: 1, brands: ["Herbs"], accounts: [{ id: "a", name: "Mint", network, language, brand: "Herbs", paused: false }], inbox: [], stale: [], durable: true, live,
    posts: [{ id: "p", plan: "p", title: "Tea", account: "a", text: "Tea", at, state: "scheduled", metrics: [], history: [], ...post }] };
  page.on("dialog", (d) => { state.dialogs.push(d.message()); void d.dismiss(); });
  await page.route("**/api/**", async (route) => {
    const request = route.request(), path = new URL(request.url()).pathname, answer = (data) => route.fulfill({ json: { ret: 0, data } });
    if (path === "/api/social/ready") { state.reads++; if (state.hold) await state.hold; return state.fail ? route.fulfill({ status: 503, json: {} }) : answer(state.rows); }
    if (path === "/api/social/health") return route.fulfill({ status: 503, json: {} });
    if (path === "/api/social/grants") return answer({ connected: true, nativeId: "12" });
    if (path === "/api/social/dispatch") { state.sent.push(1); return answer({}); }
    if (path === "/api/social") { if (request.method() === "POST") { const { change } = request.postDataJSON(); state.changes.push(change); board.version++; state.after?.(change); } return answer(board); }
    return answer([]);
  });
  await page.goto(studioBase() + "/social?section=Posts");
  const line = page.locator("details.ready"), press = (name) => page.getByRole("button", { name, exact: true }).click();
  return { page, state, line, press, board, show: async (text) => { await line.locator("summary strong", { hasText: text }).waitFor(); if (!await line.evaluate((el) => el.open)) await line.locator("summary").click(); } };
}
const onSummary = (page) => page.waitForFunction(() => document.activeElement?.tagName === "SUMMARY" && document.activeElement.textContent.startsWith("Ready to post"));

test("R1 the line counts what needs attention and lists the worst first", async (t) => {
  const { show, line } = await open(t, { language: "Malay", rows: [{ id: "p", media: null, checks: [...fine, check("repeats", "look", "Another post."), check("hashtags", "fix", "31 hashtags."), check("captions", "unknown", "Not read."), check("facts", "look", "Not in the source: 9.")] }] });
  await show("1 to fix · 2 to look at · 1 could not be checked");
  assert.deepEqual((await line.locator("li strong").allInnerTexts()), ["To fix", "Look at", "Look at", "Could not check", "Fine", "Fine"]); await line.getByText("Someone who reads Malay should check the wording.").waitFor();
});
test("R1 a clean post is ready, and a failed or slow read never says so", async (t) => {
  let free; const { page, state, show, press } = await open(t); await show("Ready");
  state.fail = true; await press("↻ Refresh").catch(() => page.reload()); await page.getByText("Ready to post · Could not check").waitFor(); assert.equal(await page.locator("details.ready").count(), 0);
  state.fail = false; state.hold = new Promise((done) => { free = done; }); await press("Check again"); await page.getByText("Ready to post · Checking…").waitFor(); free(); await show("Ready"); await onSummary(page);
  state.rows = []; await page.reload(); await page.getByText("Ready to post · Could not check").waitFor();
});
test("R1 closed posts have no line and ask for nothing", async (t) => {
  const { page, state } = await open(t, { post: { state: "cancelled" } }); await page.getByRole("heading", { name: "Tea" }).waitFor(); assert.equal(await page.getByText("Ready to post").count(), 0); assert.equal(state.reads, 0);
});
test("R4 switching the label off asks for a reason, and it can come back", async (t) => {
  const { page, state, show, press, line } = await open(t, { rows: [{ id: "p", checks: [...fine, check("label", "fine", "Labeled as made with AI.")], media: made }] });
  state.after = (c) => { state.rows = [{ ...state.rows[0], media: { ...made, label: c.on ? "on" : "off", ...(c.reason ? { reason: c.reason } : {}) } }]; };
  await page.getByText("Switch on the setting for AI-made content in Instagram").waitFor(); await show("Ready");
  await press("Switch the AI label off…"); const why = page.getByLabel("Why does it need no label?"); assert.ok(await why.evaluate((el) => el === document.activeElement)); assert.ok(await page.getByRole("button", { name: "Switch off", exact: true }).isDisabled());
  await press("Keep the label"); await onSummary(page); await press("Switch the AI label off…"); await why.fill(" Line drawing "); await page.keyboard.press("Enter");
  await line.getByText("Reason · Line drawing").waitFor(); await onSummary(page); assert.equal(await page.getByText("Posting by hand?").count(), 0);
  await press("Label as made with AI"); await page.getByText("Posting by hand?").waitFor();
  assert.deepEqual(state.changes, [{ op: "label", id: "p", of: "cut:1", on: false, reason: "Line drawing" }, { op: "label", id: "p", of: "cut:1", on: true }]);
});
test("R4 and R6 an imported image asks about AI and takes a description", async (t) => {
  const media = { of: "file:t:a", kind: "image", origin: "unknown", label: "undecided" }, { page, state, show, press } = await open(t, { rows: [{ id: "p", media, checks: [check("label", "look", "Made with AI?"), check("description", "look", "None.")] }] });
  state.after = (c) => { const now = state.rows[0].media; state.rows = [{ ...state.rows[0], media: c.op === "label" ? { ...now, label: c.on ? "on" : "off" } : { ...now, alt: c.text } }]; };
  await show("2 to look at"); await press("No label"); await page.getByRole("button", { name: "Label as made with AI" }).waitFor(); const field = page.getByLabel("Describe the image");
  await field.fill("茶".repeat(1001)); assert.ok(await page.getByRole("button", { name: "Save description" }).isDisabled()); await field.fill("A cup <b>of</b> tea");
  let free; state.hold = new Promise((done) => { free = done; }); await press("Save description"); await page.locator("details.ready[open] summary strong", { hasText: "Checking…" }).waitFor(); state.hold = null; free();
  await onSummary(page); await page.getByRole("button", { name: "Copy", exact: true }).waitFor(); assert.equal(await field.inputValue(), "A cup <b>of</b> tea");
  await field.fill("Half written"); await page.getByRole("button", { name: "Media", exact: true }).click(); await page.getByRole("button", { name: "Posts", exact: true }).click(); await show("2 to look at"); assert.equal(await field.inputValue(), "Half written"); await field.fill("A cup <b>of</b> tea");
  await press("No description needed"); await page.getByRole("button", { name: "No description needed" }).waitFor({ state: "detached" });
  assert.deepEqual(state.changes.map(({ on, text }) => on ?? text), [false, "A cup <b>of</b> tea", null]);
});
test("R3 a fix holds back live publishing, and the confirmation repeats the hints", async (t) => {
  const source = { topic: "t", kind: "Post", revision: "r" }, options = { live: true, network: "facebook", post: { source } };
  const { page, state, show } = await open(t, { ...options, rows: [{ id: "p", media: null, checks: [check("source", "fix", "Changed.")] }] }); await show("1 to fix"); const live = page.getByRole("button", { name: "Review live publishing" }); assert.ok(await live.isDisabled()); await page.getByText("First fix what Ready to post lists.").waitFor();
  state.rows = [{ id: "p", media: null, checks: [check("facts", "look", "Not in the approved source: 9.")] }]; await page.reload(); await show("1 to look at"); await live.click();
  await page.waitForFunction(() => true); while (!state.dialogs.length) await new Promise((r) => setTimeout(r, 20)); assert.match(state.dialogs[0], /Look at this first:\nNot in the approved source: 9\./); assert.equal(state.sent.length, 0);
});
test("R1 open edits are named, because the checks do not know them", async (t) => {
  const { page, show } = await open(t); await show("Ready"); await page.getByText("Manage post").click(); await page.getByLabel("Edited copy").fill("Other"); await page.getByText("These checks are about the saved post, not your open edits.").waitFor();
});
for (const width of [320, 390, 1000, 1440])
  test(`the list fits at ${width} px`, async (t) => {
    const { page, show, line, press } = await open(t, { width, rows: [{ id: "p", media: { ...made, kind: "image" }, checks: [check("facts", "look", "Not in the approved source: https://example.com/" + "a".repeat(90)), ...fine] }] });
    await show("1 to look at"); await press("Switch the AI label off…"); assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    assert.deepEqual(await line.locator("button, summary").evaluateAll((els) => els.filter((el) => el.getBoundingClientRect().height < 44).map((el) => el.textContent)), []);
    if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/ready-${width}.png`, fullPage: true });
  });
