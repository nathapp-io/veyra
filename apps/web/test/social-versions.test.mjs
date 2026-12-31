// SPEC-028 in the browser. After bun run build. Synthetic data only: every API
// request is answered here and no model is called.
import test from "node:test";
import assert from "node:assert/strict";
import { studio, studioBase } from "./brief-browser.mjs";
import nextConfig from "../next.config.mjs";
import { captionNote } from "../app/social/caption-length.ts";

const account = (id, name, network, language, brand = "Herbs") => ({ id, name, network, language, brand, paused: false });
const COPY = "Grow mint at home.";
const version = (id, text, extra = {}) => ({ account: id, text, numbers: [], links: [], lost: [], avoided: [], ...extra });
const profile = { id: "p", name: "Herbs", revision: 2, voice: "Calm <b>voice</b>", readers: "Gardeners", examples: ["Synthetic example"], avoidWords: ["leverage"], avoidTopics: "Politics", hashtags: ["#mint"] };

async function compose(t, { versions, brand = profile, width = 1440, accounts, model = { provider: "test", modelId: "one" }, choose = ["Mint", "Basil"] } = {}) {
  const h = await studio(t, { width, height: 900 });
  const { page } = h;
  const list = accounts ?? [account("a", "Mint", "instagram", "Malay"), account("b", "Basil", "x", "Chinese (Simplified)")];
  const board = { version: 1, brands: ["Herbs", "Other"], accounts: list, posts: [], inbox: [], stale: [], durable: true, live: false, model };
  const state = { previews: [], sends: [], changes: [], fail: [], hold: null,
    versions: versions ?? [version("a", "Tanam pudina di rumah."), version("b", "在家种薄荷。")] };
  await page.route("**/api/**", async (route) => {
    const request = route.request(), path = new URL(request.url()).pathname;
    const answer = (data) => route.fulfill({ json: { ret: 0, data } });
    if (path === "/api/social/versions/preview") {
      const body = request.postDataJSON();
      state.previews.push(body);
      const failure = state.fail.shift();
      if (failure) return route.fulfill({ json: { ret: 422, message: failure, data: null } });
      return answer({ token: "t" + state.previews.length, expiresAt: new Date(Date.now() + 600000).toISOString(), model, prompt: "Synthetic prompt " + state.previews.length,
        accounts: body.accounts.map((id) => { const { network, language } = list.find((a) => a.id === id); return { account: id, network, language }; }), ...(brand ? { brand } : {}) });
    }
    if (path === "/api/social/versions") {
      state.sends.push(request.postDataJSON());
      if (state.hold) await state.hold;
      const failure = state.fail.shift();
      if (failure) return route.fulfill({ json: { ret: 422, message: failure, data: null } });
      return answer(state.versions);
    }
    // A durable planner also reads its health, which is not part of these cases.
    if (path === "/api/social/health") return route.fulfill({ status: 503, json: {} });
    if (path === "/api/social") {
      if (request.method() === "POST") {
        const { change } = request.postDataJSON();
        state.changes.push(change);
        if (change.op === "language") list.find((a) => a.id === change.id).language = change.language;
      }
      return answer(board);
    }
    return answer([]);
  });
  await page.goto(studioBase() + "/social?section=Posts");
  await page.getByRole("button", { name: "＋ New post" }).click();
  await page.getByLabel("Title", { exact: true }).fill("Mint tea");
  await page.getByLabel("Starting copy").fill(COPY);
  for (const name of choose) await page.locator(".destination", { hasText: name }).getByRole("checkbox").check();
  const write = page.getByRole("button", { name: "Write versions with AI" });
  const dialog = page.getByRole("dialog", { name: "Review versions request" });
  return { ...h, state, write, dialog,
    card: (name) => page.getByRole("group", { name: "Post for " + name + " on" }),
    caption: (name) => page.getByLabel("Caption for " + name),
    async send() { await write.click(); await dialog.getByText("Synthetic prompt").waitFor(); await dialog.getByRole("button", { name: "Send to model" }).click(); await dialog.waitFor({ state: "hidden" }); } };
}

test("R4 caption lengths follow each network", () => {
  const cases = [
    ["x", "a".repeat(280), "280 of 280 characters", false], ["x", "a".repeat(281), "281 of 280 characters. Too long for X.", true],
    ["x", "茶".repeat(140), "280 of 280 characters", false], ["x", "茶".repeat(141), "282 of 280 characters. Too long for X.", true],
    ["x", "👩‍👩‍👧‍👦", "2 of 280 characters", false], ["x", "🇲🇾", "2 of 280 characters", false], ["x", "👍🏽", "2 of 280 characters", false], ["x", "é", "1 of 280 characters", false], ["x", "e\u0301", "1 of 280 characters", false],
    ["x", "https://example.com/" + "a".repeat(200), "23 of 280 characters", false], ["x", "看https://example.com/abc。", "27 of 280 characters", false], ["x", "example.com now", "27 of 280 characters", false], ["x", "https://zh.wikipedia.org/wiki/薄荷", "23 of 280 characters", false], ["x", "zip.The", "7 of 280 characters", false],
    ["instagram", "👍".repeat(2200), "2200 of 2200 characters", false], ["instagram", "a".repeat(2201), "2201 of 2200 characters. Too long for Instagram.", true],
    ["tiktok", "👍".repeat(1100), "2200 of 2200 characters", false], ["tiktok", "👍".repeat(1101), "2202 of 2200 characters. Too long for TikTok.", true],
    ["facebook", "a".repeat(9000), "9000 characters", false],
    ["instagram", "#a #b #c #d #e", "14 of 2200 characters", false], ["instagram", "#a #b #c #d #e #f", "17 of 2200 characters. Instagram may allow only 5 hashtags.", true],
  ];
  for (const [network, text, note, warn] of cases) assert.deepEqual(captionNote(network, text), { note, warn }, network + " " + text.slice(0, 20));
});

test("the browser reaches both routes", async () => {
  const rules = await nextConfig.rewrites();
  for (const path of ["/social/versions", "/social/versions/preview"])
    assert.ok(rules.some((rule) => rule.source === "/api" + path && rule.destination === "http://127.0.0.1:8080" + path), path);
});

test("R1 the review shows everything and only Send to model sends", async (t) => {
  const { page, write, dialog, state } = await compose(t);
  await write.click();
  await dialog.getByText("Synthetic prompt 1").waitFor();
  const text = await dialog.innerText();
  for (const part of ["test · one", "Instagram · Mint · Malay", "X · Basil · Chinese (Simplified)", "Brand: Herbs, version 2", "Calm <b>voice</b>", "Gardeners", "Synthetic example", "leverage", "Politics", "#mint"]) assert.ok(text.includes(part), part);
  assert.deepEqual(state.previews, [{ title: "Mint tea", text: COPY, accounts: ["a", "b"] }]);
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  assert.equal(state.sends.length, 0);
  await page.waitForFunction(() => document.activeElement?.textContent.trim() === "Write versions with AI");
  await write.click();
  await dialog.getByText("Synthetic prompt 2").waitFor();
  await dialog.getByRole("button", { name: "Send to model" }).click();
  await dialog.waitFor({ state: "hidden" });
  assert.deepEqual(state.sends, [{ token: "t2", confirmed: true }]);
});

test("R2 without a profile the review says so and links to Brands", async (t) => {
  const { write, dialog } = await compose(t, { brand: null });
  await write.click();
  await dialog.getByText("No brand profile named Herbs is used.").waitFor();
  assert.equal(await dialog.getByRole("link", { name: "Brands" }).getAttribute("href"), "/brands");
});

test("R1 the button explains when it cannot be used", async (t) => {
  const many = Array.from({ length: 7 }, (_, i) => account("m" + i, "Leaf" + i, "facebook", "English"));
  const { page, write } = await compose(t, { accounts: many, choose: many.map((a) => a.name) });
  assert.equal(await write.isDisabled(), true);
  await page.getByText("Choose at most 6 accounts to write versions.").waitFor();
  await page.locator(".destination", { hasText: "Leaf6" }).getByRole("checkbox").uncheck();
  assert.equal(await write.isEnabled(), true);
  await page.getByLabel("Starting copy").fill(" ");
  assert.equal(await write.isDisabled(), true);
  await page.getByText("Write the starting copy first.").waitFor();
  const bare = await compose(t, { model: null });
  assert.equal(await bare.write.isDisabled(), true);
  await bare.page.getByText("Versions need a configured model.").waitFor();
});

test("R3 use, undo and dismiss change only their own card", async (t) => {
  const { page, card, caption, send, state } = await compose(t);
  await send();
  await page.getByText("2 versions to review. Nothing is saved yet.").waitFor();
  assert.equal(await caption("Mint").inputValue(), COPY);
  const mint = card("Mint"), basil = card("Basil");
  await mint.getByText("Tanam pudina di rumah.").waitFor();
  assert.equal(await mint.locator('[lang="ms"]').count(), 1);
  assert.equal(await basil.locator('[lang="zh-Hans"]').count(), 1);
  await mint.getByRole("button", { name: "Use this" }).click();
  assert.equal(await caption("Mint").inputValue(), "Tanam pudina di rumah.");
  assert.equal(await caption("Basil").inputValue(), COPY);
  await page.waitForFunction(() => document.activeElement.name === "a");
  await mint.getByRole("button", { name: "Undo" }).click();
  assert.equal(await caption("Mint").inputValue(), COPY);
  await mint.getByRole("button", { name: "Use this" }).click();
  await caption("Mint").fill("Edited after");
  assert.equal(await mint.getByRole("button", { name: "Undo" }).count(), 0);
  await basil.getByRole("button", { name: "Dismiss" }).click();
  assert.equal(await basil.getByText("在家种薄荷。").count(), 0);
  assert.equal(await caption("Basil").inputValue(), COPY);
  assert.deepEqual(state.changes, []);
  await page.getByRole("button", { name: "Save drafts" }).click();
  await page.waitForFunction(() => !document.querySelector(".composing"));
  assert.deepEqual(state.changes[0].variants.map((v) => v.text), ["Edited after", COPY]);
});

test("R3 Use all skips warnings and asks before replacing an edit", async (t) => {
  const { page, card, caption, send } = await compose(t, { versions: [version("a", "Bersih."), version("b", "价格 5", { numbers: ["5"], links: ["https://new.example"], lost: ["https://old.example"], avoided: ["leverage"] })] });
  await caption("Mint").fill("My own words");
  await send();
  for (const text of ["Numbers not in the starting copy: 5", "Links not in the starting copy: https://new.example", "Links it left out: https://old.example", "Uses words this brand avoids: leverage"])
    await card("Basil").getByText(text).waitFor();
  const asked = [];
  let accept = false;
  page.on("dialog", (d) => { asked.push(d.message()); return accept ? d.accept() : d.dismiss(); });
  await page.getByRole("button", { name: "Use all" }).click();
  assert.deepEqual(asked, ["Replace captions you edited? Each one can be undone."]);
  assert.equal(await caption("Mint").inputValue(), "My own words");
  accept = true;
  await page.getByRole("button", { name: "Use all" }).click();
  assert.equal(await caption("Mint").inputValue(), "Bersih.");
  assert.equal(await caption("Basil").inputValue(), COPY, "a version with a warning waits for the creator");
  await page.getByRole("button", { name: "Use all" }).waitFor({ state: "hidden" });
  await card("Mint").getByRole("button", { name: "Undo" }).click();
  assert.equal(await caption("Mint").inputValue(), "My own words");
});

test("R3 a missing version says so and a failed answer keeps every caption", async (t) => {
  const { page, write, dialog, card, caption, send, state } = await compose(t, { versions: [version("a", null), version("b", "在家种薄荷。")] });
  state.fail = ["", "The answer could not be read. Nothing changed. Preview again to retry."];
  await write.click();
  await dialog.getByText("Synthetic prompt 1").waitFor();
  await dialog.getByRole("button", { name: "Send to model" }).click();
  await dialog.getByRole("alert").filter({ hasText: "could not be read" }).waitFor();
  assert.equal(state.sends.length, 1);
  await dialog.getByRole("button", { name: "Preview again" }).click();
  await dialog.getByText("Synthetic prompt 2").waitFor();
  await dialog.getByRole("button", { name: "Close" }).click();
  assert.equal(await caption("Mint").inputValue(), COPY);
  await send();
  await card("Mint").getByText("The model gave no usable version for this account.").waitFor();
  await card("Basil").getByRole("button", { name: "Use this" }).waitFor();
  await page.getByText("1 version to review. Nothing is saved yet.").waitFor();
});

test("R3 the review cannot close or send twice while it waits", async (t) => {
  const { page, write, dialog, state } = await compose(t);
  let release;
  state.hold = new Promise((resolve) => { release = resolve; });
  await write.click();
  await dialog.getByText("Synthetic prompt").waitFor();
  await dialog.getByRole("button", { name: "Send to model" }).dblclick();
  await dialog.getByText("Waiting for the model…").waitFor();
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  assert.equal(await dialog.isVisible(), true);
  release();
  await dialog.waitFor({ state: "hidden" });
  assert.equal(state.sends.length, 1);
});

test("R3 changed copy or language marks the versions written before it", async (t) => {
  const { page, card, send, caption } = await compose(t);
  await send();
  await page.getByRole("button", { name: "Use all" }).waitFor();
  await page.getByLabel("Starting copy").fill("Grow basil instead.");
  await card("Mint").getByText("Written from earlier starting copy").waitFor();
  assert.equal(await page.getByRole("button", { name: "Use all" }).count(), 0);
  await page.getByLabel("Starting copy").fill(COPY);
  await page.getByRole("button", { name: "Use all" }).click();
  assert.equal(await caption("Mint").inputValue(), "Tanam pudina di rumah.");
  assert.ok(await page.evaluate(() => document.activeElement.closest(".versions-bar") !== null), "focus stays in the bar");
  await card("Mint").getByRole("button", { name: "Undo" }).click();
  await page.getByRole("button", { name: "Settings", exact: true }).first().click();
  await page.getByLabel("Language for Mint").selectOption("English");
  await page.getByText("Instagram · Mint · English").first().waitFor();
  await page.goBack();
  await card("Mint").getByText("Written in Malay, before the language changed").waitFor();
  assert.equal(await card("Mint").locator('[lang="ms"]').count(), 1);
});

test("R3 Use all does not call untouched captions edited", async (t) => {
  const { page, send, caption } = await compose(t);
  const asked = [];
  page.on("dialog", (d) => { asked.push(d.message()); return d.dismiss(); });
  await page.getByLabel("Starting copy").fill("Grow basil instead.");
  await send();
  await page.getByRole("button", { name: "Use all" }).click();
  assert.deepEqual(asked, []);
  assert.equal(await caption("Mint").inputValue(), "Tanam pudina di rumah.");
});

test("R3 a second answer keeps what is still useful", async (t) => {
  const { card, send, state, caption } = await compose(t);
  await send();
  await card("Mint").getByRole("button", { name: "Use this" }).click();
  state.versions = [version("a", "Versi kedua."), version("b", null)];
  await send();
  await card("Mint").getByText("Versi kedua.").waitFor();
  assert.equal(await card("Mint").getByRole("button", { name: "Undo" }).count(), 0, "undo would discard the new version");
  assert.equal(await caption("Mint").inputValue(), "Tanam pudina di rumah.");
  await card("Basil").getByText("在家种薄荷。").waitFor();
});

test("R3 leaving asks while versions wait, and Back closes the review", async (t) => {
  const { page, send, write, dialog } = await compose(t);
  await send();
  await write.click();
  await dialog.getByText("Synthetic prompt 2").waitFor();
  await page.goBack();
  await dialog.waitFor({ state: "hidden" });
  assert.equal(await page.locator("dialog[open]").count(), 0);
  const types = [];
  page.on("dialog", (d) => { types.push(d.type()); return d.dismiss(); });
  await page.locator("#studio-rail").getByText("Topics", { exact: true }).click();
  for (let i = 0; i < 50 && !types.length; i++) await page.waitForTimeout(20);
  assert.deepEqual(types, ["beforeunload"]);
});

test("R3 another brand starts without versions", async (t) => {
  const { page, send, write } = await compose(t);
  await send();
  page.on("dialog", (d) => d.accept());
  await page.getByLabel("Brand", { exact: true }).selectOption("Other");
  await page.getByLabel("Brand", { exact: true }).selectOption("Herbs");
  await page.locator(".destination", { hasText: "Mint" }).getByRole("checkbox").check();
  await write.waitFor();
  assert.equal(await page.getByText("Version from AI").count(), 0);
});

test("R3 unchoosing an account hides its version until it is chosen again", async (t) => {
  const { page, card, send } = await compose(t);
  await send();
  const mint = page.locator(".destination", { hasText: "Mint" }).getByRole("checkbox");
  await mint.uncheck();
  await page.getByText("1 version to review. Nothing is saved yet.").waitFor();
  await mint.check();
  await card("Mint").getByRole("button", { name: "Use this" }).waitFor();
});

for (const width of [320, 390, 1000, 1440])
  test(`versions and their review fit at ${width} px`, async (t) => {
    const { page, write, dialog, send, card } = await compose(t, { width, versions: [version("a", "Pudina ".repeat(60), { links: ["https://example.com/" + "a".repeat(90)] }), version("b", "薄荷".repeat(150))] });
    const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
    await write.click();
    await dialog.getByText("Synthetic prompt").waitFor();
    assert.ok(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth));
    if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/review-${width}.png` });
    await dialog.getByRole("button", { name: "Close" }).click();
    await send();
    await card("Basil").getByText("Too long for X").first().waitFor();
    assert.ok(await fits());
    if (process.env.SHOTS) { await card("Mint").scrollIntoViewIfNeeded(); await page.screenshot({ path: `${process.env.SHOTS}/versions-${width}.png` }); }
  });
