// SPEC-034 in the browser. After bun run build. Synthetic data only, and every request is answered here.
import test from "node:test";
import assert from "node:assert/strict";
import { studio, studioBase } from "./brief-browser.mjs";
import { choice, post, revisionEntry, revisionView, settled, studio as topicStudio } from "./outputs-browser.mjs";

const account = (id, name, network, extra = {}) => ({ id, name, network, language: "English", brand: "Herbs", paused: false, ...extra });
const accounts = [account("x", "Mint", "x"), account("f", "Mint Page", "facebook", { language: "Malay" }), account("i", "Mint Pics", "instagram"), account("t", "Mint Clips", "tiktok")];
const delivery = (id, extra = {}) => ({ id, plan: "p", account: "x", title: "Mint tea", text: "Grow mint at home.", at: "2030-01-08T12:00:00.000Z", state: "scheduled", metrics: [], history: [], ...extra });
const provider = { provider: "test", modelId: "one" };
const row = (extra = {}) => ({ brand: "Herbs", missing: null, on: false, paused: false, until: "2030-02-01", accounts: [], hour: 20, perWeek: 3, today: 0, ...extra });
const fits = (page) => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);

async function social(t, { width = 1440, brands = [row()], failed = [], posts = [], section = "Automatic reminders", reply } = {}) {
  const { page } = await studio(t, { width, height: 900 }), sent = [], changes = [];
  const board = { version: 1, brands: ["Herbs"], accounts, posts, inbox: [], stale: [], durable: true, live: false };
  await page.route("**/api/**", async (route) => {
    const request = route.request(), path = new URL(request.url()).pathname, ok = (data) => route.fulfill({ json: { ret: 0, data } });
    if (path === "/api/social/reminders") {
      if (request.method() === "GET") return ok({ provider, prompt: "Synthetic rules", perDay: 10, brands, failed });
      const body = request.postDataJSON(); sent.push(body); if (reply) return route.fulfill({ json: reply });
      const next = body.op === "agree" ? [row({ on: true, accounts: body.accounts, hour: body.hour, perWeek: body.perWeek })] : body.op === "off" ? [row()] : brands;
      return ok({ provider, prompt: "Synthetic rules", perDay: 10, brands: next, failed: body.op === "dismiss" ? [] : failed });
    }
    if (path === "/api/social") { if (request.method() === "POST") { const { change } = request.postDataJSON(); changes.push(change); if (change.op === "read") board.posts.find((p) => p.id === change.id).auto.read = "2030-01-01T00:00:00.000Z"; board.version++; } return ok(board); }
    if (path === "/api/social/health") return route.fulfill({ status: 503, json: {} });
    return ok([]);
  });
  await page.goto(studioBase() + "/social?section=" + encodeURIComponent(section));
  await page.getByRole("heading", { name: "Social studio" }).waitFor();
  return { page, sent, changes };
}

for (const width of [320, 390, 1000, 1440])
  test(`R1 the agreement is set by keyboard at ${width} px`, async (t) => {
    const { page, sent } = await social(t, { width });
    await page.getByRole("button", { name: "Set up: automatic reminders for Herbs" }).press("Enter");
    const form = page.getByRole("form", { name: "Prepare posts for Herbs" }); await form.waitFor();
    assert.equal(await page.evaluate(() => document.activeElement.id), "reminders-agreement");
    for (const name of [/Mint Pics.*needs an image or a video/, /Mint Clips.*needs an image or a video/]) assert.equal(await form.getByRole("checkbox", { name }).isDisabled(), true);
    const agree = form.getByRole("button", { name: "Agree and turn on" }); assert.equal(await agree.isDisabled(), true);
    await form.getByRole("checkbox", { name: /X · Mint/ }).press("Space"); await form.getByRole("checkbox", { name: /Mint Page/ }).press("Space");
    await form.getByLabel("Time · MYT").selectOption("9"); await form.getByLabel("Posts a week for each account").selectOption("2");
    for (const text of ["Destination: test · one", "the title and text of the Post", "the whole brand profile"]) await form.getByText(text).waitFor();
    assert.ok(await fits(page)); assert.equal(sent.length, 0); await agree.press("Enter");
    await page.getByText("On until").waitFor(); await page.getByText("9:00 am · up to 2 posts a week each").waitFor();
    assert.deepEqual(sent, [{ op: "agree", confirmed: true, brand: "Herbs", provider, accounts: ["x", "f"], hour: 9, perWeek: 2 }]);
    assert.equal(await page.evaluate(() => document.activeElement.id), "auto-reminders-title"); assert.ok(await fits(page));
    await page.getByRole("button", { name: "Turn off: automatic reminders for Herbs" }).click(); await page.getByText("Turned off. Reminders that exist stay.").waitFor();
  });
test("R1 what is missing is named, and a refusal keeps the form", async (t) => {
  const first = await social(t, { brands: [row({ missing: "profile" }), row({ brand: "Other", missing: "draft-only" })] });
  await first.page.getByText("This needs a brand profile named Herbs.").waitFor(); await first.page.getByText("Automatic work for this brand has to be on").waitFor();
  assert.equal(await first.page.getByRole("button", { name: /Set up/ }).count(), 0);
  const { page } = await social(t, { brands: [row({ on: true, accounts: ["x"] })], reply: { ret: 422, message: "The AI model changed. Read the agreement again.", data: null } });
  await page.getByRole("button", { name: "Change: automatic reminders for Herbs" }).click(); await page.getByRole("button", { name: "Agree and turn on" }).click();
  await page.getByRole("alert").filter({ hasText: "The AI model changed" }).waitFor(); assert.equal(await page.getByRole("checkbox", { name: /X · Mint/ }).isChecked(), true);
});
test("R3 and R8 failed Posts and unread reminders can be dealt with", async (t) => {
  const posts = [delivery("a", { auto: { at: "2030-01-01T00:00:00.000Z" } }), delivery("b", { auto: { at: "2030-01-01T00:00:00.000Z", read: "2030-01-01T00:00:00.000Z" } }), delivery("c")];
  const { page, sent, changes } = await social(t, { posts, failed: [{ topic: "t1", title: "Basil", brand: "herbs" }] });
  await page.getByText("1 reminder that Veyra set is not read yet.").waitFor(); await page.getByRole("button", { name: "Pause unread reminders" }).click();
  await page.waitForFunction(() => !document.querySelector("fieldset")?.disabled); assert.deepEqual(changes, [{ op: "pause", ids: ["a"] }]); await page.waitForFunction(() => document.activeElement.id === "auto-reminders-title");
  await page.getByRole("button", { name: "Dismiss: Basil" }).click(); await page.getByRole("button", { name: "Dismiss: Basil" }).waitFor({ state: "detached" }); assert.deepEqual(sent, [{ op: "dismiss", topic: "t1" }]);
});
test("R3 Write versions opens the composer for that topic", async (t) => {
  const { page } = await social(t, { failed: [{ topic: "t1", title: "Basil", brand: "herbs" }] });
  await page.getByRole("button", { name: "Write versions: Basil" }).click(); await page.getByLabel("Starting copy").waitFor();
});
test("R6 an unread post says so until it is marked", async (t) => {
  const at = "2030-01-01T00:00:00.000Z", { page, changes } = await social(t, { section: "Posts", posts: [delivery("a", { account: "f", auto: { at } }), delivery("c", { title: "Mine" })] });
  await page.getByText("Prepared by Veyra · Not read yet").waitFor(); await page.getByText("Someone who reads Malay should check the wording.").first().waitFor();
  await page.getByLabel("Status filter").selectOption("unread"); await page.getByRole("heading", { name: "Mine" }).waitFor({ state: "detached" });
  await page.getByRole("button", { name: /^Mark as read: Mint tea/ }).click(); await page.getByText("No matching posts").waitFor(); await page.waitForFunction(() => document.activeElement.ariaLabel === "Status filter"); assert.deepEqual(changes, [{ op: "read", id: "a" }]);
  await page.getByLabel("Status filter").selectOption(""); assert.equal(await page.getByText("Prepared by Veyra", { exact: true }).count(), 1);
});
for (const [counts, expected] of [[{ due: 1, drafts: 2, failed: 1 }, "Social: 1 post to put out · 2 post drafts to check · 1 Post without versions"], [{ due: 0, drafts: 0, failed: 0 }, null], [null, "could not be read"]])
  test("R7 Review shows " + (expected ?? "nothing when nothing waits"), async (t) => {
    const { page } = await studio(t, { width: 390, height: 844 });
    await page.route("**/api/**", (route) => new URL(route.request().url()).pathname === "/api/reminders/waiting" ? route.fulfill(counts ? { json: { ret: 0, data: counts } } : { status: 503, json: {} }) : route.fulfill({ json: { ret: 0, data: [] } }));
    await page.goto(studioBase() + "/review"); await page.getByText(counts && expected ? "Nothing else is waiting for you." : "Nothing is waiting for you.").waitFor();
    if (expected) await page.getByText(expected).waitFor(); else assert.equal(await page.getByRole("link", { name: "Open Social studio" }).count(), 0); assert.ok(await fits(page));
  });
test("R2 the Post says what an approval leads to, and can be left out", async (t) => {
  const topic = post(1, "Mint topic"), views = { [`${topic.id}:Post`]: revisionView(topic.id, "Post", { history: [revisionEntry({ topicId: topic.id, kind: "Post", version: 1, briefVersion: 1, text: "Mint", revision: 101 })], choices: [choice(1)] }) };
  const h = await topicStudio(t, { active: [topic], archived: [], views }), sent = []; let skipped = false, fail = false;
  await h.page.route("**/api/topics/*/reminders", (route) => { const r = route.request(); if (r.method() === "PUT") { if (fail) return route.fulfill({ status: 409, json: {} }); sent.push(r.postDataJSON()); skipped = r.postDataJSON().skipped; } return route.fulfill({ json: { ret: 0, data: { accounts: 2, skipped, state: null } } }); });
  await h.waitForCollection([topic.id]); await h.openOutputs(topic.id); await settled(h.page);
  await h.page.getByText("Veyra prepares posts for 2 accounts after you approve.").waitFor(); await h.page.getByRole("button", { name: "Not this one" }).press("Enter");
  await h.page.getByText("Veyra leaves this Post out of Social.").waitFor(); assert.deepEqual(sent, [{ skipped: true }]);
  assert.equal(await h.page.evaluate(() => document.activeElement.textContent), "Prepare posts after all"); fail = true; await h.page.keyboard.press("Enter"); await h.page.getByText("This was not changed.").waitFor();
});
