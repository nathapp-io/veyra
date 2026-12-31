// SPEC-031 in the browser: the agreement of a brand, a topic's pick and the
// run page. Every API request is intercepted. Synthetic data only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { both, httpError, id, ok, post, studio, studioBase } from "./outputs-browser.mjs";

const A = "44444444-4444-4444-8444-000000000001", B = "44444444-4444-4444-8444-000000000002";
const brand = (brandId, name) => ({ id: brandId, name, revision: 1, voice: "Calm.", readers: "Owners", examples: [], avoidWords: [], avoidTopics: "", topics: 2 });
const day = (n) => new Date(Date.now() + 8 * 3_600_000 + n * 86_400_000).toISOString().slice(0, 10);
const on = (brandId, extra = {}) => ({ brandId, state: "on", pause: null, perDay: 3, until: day(20), confirmedAt: "2026-01-05T00:00:00Z", provider: { provider: "synthetic", modelId: "one" }, today: 1, requestsToday: 2, requestsMonth: 14, ...extra });
const terms = { provider: { provider: "synthetic", modelId: "one" }, inputs: ["topic", "source-excerpts", "brand-profile"], prompts: [{ number: 1, stage: "evidence", template: "Synthetic instruction" }], completions: 8 };
const topic = { ...both(80, "Synthetic picked topic", "Color"), brandId: A };

function api(rows = []) {
  const state = { rows, terms, calls: [], fail: null, readFails: false, pick: { available: true, picked: false, waits: null }, posts: [] };
  state.intercept = async ({ route, request, url }) => {
    const path = url.pathname, method = request.method(), reply = async (r) => { await route.fulfill(r); return true; };
    const body = request.postData() ? JSON.parse(request.postData()) : null;
    if (method !== "GET") {
      if (path === "/api/topics") { state.posts.push(body); return reply(ok({ id: id(81), ...body }, 201)); }
      if (/automation/.test(path)) { state.calls.push([method, path, body]); if (state.fail) { const s = state.fail; state.fail = null; return reply(httpError(s)); } }
    }
    if (path === "/api/brands") return reply(ok([brand(A, "Bakery"), brand(B, "Cafe")]));
    if (path === "/api/automation/terms") return reply(ok(state.terms));
    if (path.startsWith("/api/topics/") && path.endsWith("/automation")) {
      if (state.readFails) return reply(httpError(503));
      if (method === "PUT") state.pick = { available: true, picked: body.picked, waits: body.picked ? "off" : null };
      return reply(ok(state.pick));
    }
    if (path === "/api/automation" || path.endsWith("/automation") || path.endsWith("/continue")) {
      if (state.readFails) return reply(httpError(503));
      const which = path.split("/")[3];
      if (method === "DELETE") state.rows = which ? state.rows.filter((r) => r.brandId !== which) : [];
      if (method === "PUT") state.rows = [...state.rows.filter((r) => r.brandId !== which), on(which, { perDay: body.perDay, until: body.until })];
      if (method === "POST") state.rows = state.rows.map((r) => (r.brandId === which ? on(which) : r));
      return reply(ok(state.rows));
    }
    return false;
  };
  return state;
}
async function brandsPage(t, state, options = {}) {
  const h = await studio(t, { intercept: state.intercept, ...options });
  await h.page.goto(studioBase() + "/brands"); await h.page.getByRole("region", { name: "Automatic work for Bakery" }).waitFor();
  return h.page;
}
const work = (page, name = "Bakery") => page.getByRole("region", { name: "Automatic work for " + name });
const button = (page, name) => page.getByRole("button", { name, exact: true });
const focus = (page, text) => page.waitForFunction((want) => document.activeElement?.textContent === want, text);

test("R1 the agreement shows what is sent, and nothing is on before it is confirmed", async (t) => {
  const state = api(), page = await brandsPage(t, state);
  await work(page).getByText("Automatic work: Off").waitFor(); assert.equal(await button(page, "Stop all automatic work").count(), 0);
  await button(page, "Set up: automatic work for Bakery").click(); await focus(page, "Let Veyra draft for Bakery");
  for (const text of ["Destination: synthetic · one", "The topic's title, format and style", "The whole brand profile, without hashtags", "Instructions sent with it"]) await page.getByText(text).waitFor();
  await page.getByText("At most 24 AI requests a day, 8 for each draft.", { exact: false }).waitFor();
  assert.deepEqual([await page.getByLabel("Drafts a day").inputValue(), await page.getByLabel("Last day").inputValue()], ["3", day(30)]);
  await button(page, "Cancel").click(); await focus(page, "Brands"); assert.deepEqual(state.calls, []);
  await button(page, "Set up: automatic work for Bakery").click(); await page.getByLabel("Drafts a day").selectOption("5"); await page.getByText("At most 40 AI requests", { exact: false }).waitFor();
  await page.getByLabel("Last day").fill(day(91)); await button(page, "Agree and turn on").click(); await page.getByText("Choose an end date", { exact: false }).waitFor(); assert.deepEqual(state.calls, []);
  await page.getByLabel("Last day").fill(day(10)); await button(page, "Agree and turn on").click();
  await page.getByText("Automatic work is on for Bakery.", { exact: false }).waitFor(); await focus(page, "Brands");
  assert.deepEqual(state.calls, [["PUT", `/api/brands/${A}/automation`, { confirmed: true, perDay: 5, until: day(10), provider: terms.provider, inputs: terms.inputs }]]);
  await work(page).getByText("Draft only until", { exact: false }).waitFor(); await work(page, "Cafe").getByText("Automatic work: Off").waitFor();
});
test("R1 changed terms are shown again, and no model turns nothing on", async (t) => {
  const state = api(), page = await brandsPage(t, state);
  await button(page, "Set up: automatic work for Bakery").click(); await page.getByText("synthetic · one").waitFor();
  state.fail = 409; state.terms = { ...terms, provider: { provider: "synthetic", modelId: "two" } }; await button(page, "Agree and turn on").click();
  await page.getByText("The AI model changed.", { exact: false }).waitFor(); await page.getByText("synthetic · two").waitFor();
  state.fail = 503; await button(page, "Agree and turn on").click(); await page.getByText("Automatic work was not turned on. Try again.").waitFor(); assert.equal(state.rows.length, 0);
  await button(page, "Cancel").click(); state.terms = { ...terms, provider: null }; await button(page, "Set up: automatic work for Bakery").click();
  await page.getByText("No AI model is configured", { exact: false }).waitFor(); assert.equal(await button(page, "Agree and turn on").isDisabled(), true);
});
test("R5 a brand is turned off, continued, renewed and everything is stopped", async (t) => {
  const state = api([on(A), on(B, { state: "paused", pause: "unanswered" })]), page = await brandsPage(t, state);
  await work(page).getByText("Today 1 of 3 drafts, 2 AI requests. 14 AI requests in 30 days.").waitFor();
  await work(page, "Cafe").getByText("The AI did not answer two drafts in a row.", { exact: false }).waitFor();
  await button(page, "Continue: automatic work for Cafe").click(); await page.getByText("Automatic work continues for Cafe.").waitFor();
  state.fail = 503; await button(page, "Turn off: automatic work for Bakery").click(); await page.getByText("Automatic work was not turned off. Try again.").waitFor();
  await work(page).getByText("Draft only until", { exact: false }).waitFor();
  await button(page, "Turn off: automatic work for Bakery").click(); await page.getByText("Automatic work is off for Bakery.").waitFor(); await focus(page, "Brands");
  await button(page, "Stop all automatic work").click(); await page.getByText("All automatic work stopped. Finished drafts stay.").waitFor();
  assert.equal(await button(page, "Stop all automatic work").count(), 0);
  assert.deepEqual(state.calls.map(([method, path]) => method + " " + path.replace(A, "A").replace(B, "B")), ["POST /api/brands/B/automation/continue", "DELETE /api/brands/A/automation", "DELETE /api/brands/A/automation", "DELETE /api/automation"]);
});
test("R1 paused for another model and ended say what to do", async (t) => {
  const page = await brandsPage(t, api([on(A, { state: "paused", pause: "changed" }), on(B, { state: "ended", until: "2026-01-02" })]));
  await work(page).getByText("no longer what you agreed to", { exact: false }).waitFor(); await button(page, "Review again: automatic work for Bakery").waitFor();
  await work(page, "Cafe").getByText("Ended on Fri 2 Jan", { exact: false }).waitFor(); await button(page, "Renew: automatic work for Cafe").click();
  assert.equal(await page.getByLabel("Last day").inputValue(), day(30));
});
test("R5 an unreadable state says it may be on and keeps the stop button", async (t) => {
  const state = api([on(A)]); state.readFails = true; const h = await studio(t, { intercept: state.intercept }); await h.page.goto(studioBase() + "/brands");
  await h.page.getByText("so it may be on.", { exact: false }).waitFor(); assert.equal(await work(h.page).count(), 0); await button(h.page, "Stop all automatic work").waitFor();
  state.readFails = false; await button(h.page, "Retry").click(); await work(h.page).getByText("Draft only until", { exact: false }).waitFor();
});

const box = (h) => h.detail().getByRole("checkbox", { name: "Let Veyra draft this" });
test("R2 a topic is picked on its Overview and says what it waits for", async (t) => {
  const state = api(), h = await studio(t, { active: [topic], intercept: state.intercept }); await h.openTopic(topic.id);
  await box(h).waitFor(); assert.equal(await box(h).isChecked(), false);
  await box(h).click(); await h.detail().getByText("Automatic work is off for this brand", { exact: false }).waitFor(); assert.equal(await box(h).isChecked(), true);
  assert.equal(await h.detail().getByRole("link", { name: "Open Brands" }).getAttribute("href"), "/brands");
  state.fail = 503; await box(h).click(); await h.detail().getByText("That was not saved. Try again.").waitFor(); assert.equal(await box(h).isChecked(), true);
  for (const [waits, text] of [["source", "It needs a source"], ["limit", "Today's drafts are used up"], ["full", "Five automatic drafts"], ["turn", "It is in line"]]) {
    state.pick = { available: true, picked: true, waits }; await h.page.evaluate(() => window.dispatchEvent(new Event("focus"))); await h.detail().getByText(text, { exact: false }).waitFor();
  }
  state.pick = { available: false, picked: false, waits: null }; await h.page.evaluate(() => window.dispatchEvent(new Event("focus"))); await box(h).waitFor({ state: "detached" });
});
test("R2 a look at another window never undoes a choice that is being saved", async (t) => {
  const state = api(), inner = state.intercept; let release; const hold = new Promise((r) => { release = r; });
  state.intercept = async (c) => { if (c.request.method() === "PUT" && c.url.pathname.endsWith("/automation")) await hold; return inner(c); };
  const h = await studio(t, { active: [topic], intercept: state.intercept }); await h.openTopic(topic.id); await box(h).click(); await h.detail().getByText("Saving…").waitFor();
  await h.page.evaluate(() => window.dispatchEvent(new Event("focus"))); await h.page.waitForTimeout(150); release();
  await h.detail().getByText("Automatic work is off for this brand", { exact: false }).waitFor(); assert.equal(await box(h).isChecked(), true);
});
test("R2 a topic without a brand offers no pick", async (t) => {
  const plain = post(82, "Plain"), state = api(), h = await studio(t, { active: [plain], intercept: state.intercept }); await h.openTopic(plain.id);
  await h.detail().getByLabel("Brand").waitFor(); assert.equal(await box(h).count(), 0);
});
test("R2 New topic offers the pick with a brand only, never ticked in advance", async (t) => {
  const state = api(), h = await studio(t, { active: [], intercept: state.intercept }), pick = h.page.getByRole("checkbox", { name: "Let Veyra draft this once it is created" });
  const open = async (title) => { await h.page.getByRole("button", { name: "New topic" }).click(); await h.page.getByLabel("Title").fill(title); await h.page.getByRole("dialog").getByLabel("Brand").waitFor(); };
  await open("First"); assert.equal(await pick.count(), 0);
  await h.page.getByRole("dialog").getByLabel("Brand").selectOption(A); assert.equal(await pick.isChecked(), false); await pick.check();
  await h.page.getByRole("dialog").getByLabel("Brand").selectOption(B); assert.equal(await pick.isChecked(), false, "a pick belongs to one brand");
  await button(h.page, "Create topic").click(); await h.page.getByRole("dialog").waitFor({ state: "hidden" }); assert.deepEqual(state.calls, []);
  await open("Second"); await h.page.getByRole("dialog").getByLabel("Brand").selectOption(A); await pick.check(); state.fail = 503; await button(h.page, "Create topic").click();
  await h.page.getByText("Second was created, but Veyra will not draft it yet.", { exact: false }).waitFor();
  assert.deepEqual(state.calls, [["PUT", `/api/topics/${id(81)}/automation`, { picked: true }]]); assert.equal(state.posts.length, 2);
});
for (const width of [320, 390, 1000, 1440])
  test(`automatic work fits at ${width} px`, async (t) => {
    const page = await brandsPage(t, api([on(A), on(B, { state: "paused", pause: "changed" })]), { width }), fits = () => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
    assert.ok(await fits()); if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/auto-brands-${width}.png`, fullPage: true });
    await button(page, "Change: automatic work for Bakery").click(); await page.getByLabel("Last day").waitFor(); await page.getByText("Instructions sent with it").click();
    assert.ok(await fits()); if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/auto-agree-${width}.png`, fullPage: true });
  });
