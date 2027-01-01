// SPEC-029: what waits for the creator, and the page that lists it. The built
// studio runs on a free loopback port with every API request intercepted.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { waiting } from "../app/review/waiting.ts";
import { both, httpError, ok, post, studio, studioBase, video } from "./outputs-browser.mjs";

const topic = both(70, "Synthetic topic", "Color");
const head = (extra = {}) => ({ version: 2, status: "Draft", needsReview: false, ...extra });
const board = (extra = {}) => head({ status: "Approved", storyboard: true, previewReady: true, cut: { id: "cut-1", status: null }, ...extra });
const run = (extra = {}) => ({ status: "review", post: true, video: true, mark: "1.4", ...extra });
const row = (extra = {}, id = topic.id) => ({ id, hasSource: true, verified: true, brief: 1, Post: null, Video: null, ...extra });
const list = (extra, t = topic) => waiting([t], new Map([[t.id, row(extra, t.id)]]));
const brief = (rows) => rows.map(({ group, text, href }) => [group, text, new URLSearchParams(href.slice(2)).get("section")]);

test("R1 each state asks for one decision in the right place", () => {
  const cases = [
    [{ run: run({ status: "blocked", post: false, video: false, example: true }) }, [["Check the example", "The draft run asks if its example fits", "studio"]]],
    [{ Post: head({ needsReview: true, status: "Approved" }) }, [["Recheck evidence", "Evidence behind Post r2 changed", "brief"]]],
    [{ Post: head({ needsReview: true }), Video: board({ needsReview: true }) }, [["Recheck evidence", "Evidence behind Post r2 and script r2 changed", "brief"]]],
    [{ openClaims: 1 }, [["Verify claims", "1 claim to check", "research"]]],
    [{ openClaims: 3 }, [["Verify claims", "3 claims to check", "research"]]],
    [{ run: run() }, [["Read a draft", "A Post and a script are drafted, not saved yet", "studio"]]],
    [{ run: run({ video: false }) }, [["Read a draft", "A Post is drafted, not saved yet", "studio"]]],
    [{ Post: head({ status: "Approved" }), run: run() }, [["Read a draft", "A script is drafted, not saved yet", "studio"]]],
    [{ Post: head() }, [["Review a post or script", "Post r2 is saved, not reviewed yet", "post"]]],
    [{ Video: head({ status: "In review" }) }, [["Review a post or script", "Script r2 waits for your decision", "video"]]],
    [{ Video: board() }, [["Review a cut", "The cut of script r2 is ready to watch", "preview"]]],
    [{ Post: head({ status: "Changes requested" }) }, [["Make requested changes", "You asked for changes to Post r2", "post"]]],
    [{ Video: board({ cut: { id: "c", status: "Changes requested" } }) }, [["Make requested changes", "You asked for changes to the cut of script r2", "preview"]]],
    [{ run: run({ status: "blocked", post: false, video: false }) }, [["Look at a stopped run", "The draft run stopped and needs you", "studio"]]],
    [{ run: run({ status: "failed", video: false }) }, [["Look at a stopped run", "The draft run stopped and needs you", "studio"]]],
    [{ Post: head({ status: "Approved" }), run: run({ status: "blocked", held: true }) }, [["Look at a stopped run", "The draft run stopped and needs you", "studio"]]],
  ];
  for (const [extra, expected] of cases) assert.deepEqual(brief(list(extra)), expected, JSON.stringify(extra));
});

test("R1 work that needs nobody is not listed", () => {
  for (const extra of [
    {}, { run: run({ status: "queued", post: false, video: false }) }, { run: run({ status: "running", video: false }) }, { run: run({ status: "stopped" }) }, { run: run({ status: "approved" }) },
    { Post: head({ status: "Approved" }), Video: board({ cut: { id: "c", status: "Approved" } }) },
    { Post: head({ status: "Approved" }), Video: head({ status: "Approved" }), run: run({ status: "blocked", held: true }) },
    { Post: head({ status: "Approved" }), Video: head({ status: "Approved" }), run: run() },
  ])
    assert.deepEqual(list(extra), [], JSON.stringify(extra));
  // A cut cannot be decided before its script is approved.
  for (const status of ["Draft", "In review", "Changes requested"])
    assert.ok(!list({ Video: board({ status }) }).some((item) => item.group === "Review a cut" || /cut/.test(item.text)));
  // A run stopped for its own reasons still counts beside saved work.
  assert.equal(list({ Post: head({ status: "Approved" }), Video: head({ status: "Approved" }), run: run({ status: "blocked" }) }).length, 1);
});

test("SPEC-032 the page and the server agree on every shared row", () => {
  const rows = JSON.parse(readFileSync(new URL("../../../packages/contracts/test/waiting-rows.json", import.meta.url), "utf8"));
  assert.ok(rows.length > 15);
  for (const { name, format, row: extra, groups } of rows) assert.deepEqual(list(extra, { ...topic, format }).map(({ group }) => group), groups, name);
});
test("SPEC-032 a written Post is listed while narration waits, and stays skipped while it moves", () => {
  const written = (mark, status = "running") => list({ run: run({ status, mark }) })[0];
  assert.equal(written("3.9").text, "A Post is drafted, not saved yet");
  assert.equal(written("3.9").key, written("3.20").key);
  assert.notEqual(written("3.9").key, written("4.1").key);
  assert.notEqual(written("3.9").key, written("3.30", "review").key);
});

test("R1 only the outputs of the format count", () => {
  const p = post(71, "Post only"), v = video(72, "Video only");
  assert.deepEqual(brief(list({ run: run() }, p)), [["Read a draft", "A Post is drafted, not saved yet", "studio"]]);
  assert.deepEqual(brief(list({ run: run() }, v)), [["Read a draft", "A script is drafted, not saved yet", "studio"]]);
  assert.deepEqual(list({ Post: head({ status: "Approved" }), run: run({ status: "blocked", held: true }) }, p), []);
});

test("R1 groups keep their order and topics keep the library's", () => {
  const other = both(73, "Second");
  const rows = new Map([
    [topic.id, row({ openClaims: 1, Post: head(), Video: board() })],
    [other.id, row({ openClaims: 2, run: run({ status: "blocked", post: false, video: false }) }, other.id)],
  ]);
  const items = waiting([topic, other, both(74, "No row")], rows);
  assert.deepEqual(items.map((item) => [item.group, item.title]), [
    ["Verify claims", "Synthetic topic"], ["Verify claims", "Second"], ["Review a post or script", "Synthetic topic"],
    ["Review a cut", "Synthetic topic"], ["Look at a stopped run", "Second"]]);
  assert.equal(items[0].href, "/?topic=" + topic.id + "&section=research");
  assert.equal(new Set(items.map((item) => item.key)).size, items.length);
});

test("R3 a key changes with what it asks about and holds no title", () => {
  const key = (extra) => list(extra)[0].key;
  for (const [a, b] of [
    [{ openClaims: 1 }, { openClaims: 2 }], [{ Post: head() }, { Post: head({ version: 3 }) }], [{ Post: head() }, { Post: head({ status: "In review" }) }],
    [{ Video: board() }, { Video: board({ cut: { id: "cut-2", status: null } }) }], [{ run: run() }, { run: run({ mark: "1.5" }) }],
    [{ run: run({ status: "blocked" }) }, { run: run({ status: "blocked", mark: "2.1" }) }],
    [{ Post: head({ needsReview: true }) }, { Post: head({ needsReview: true, version: 3 }) }],
  ]) {
    assert.notEqual(key(a), key(b), JSON.stringify(b));
    assert.equal(key(a), key({ ...a, verified: false }));
    assert.doesNotMatch(key(a), /Synthetic/);
  }
});

const second = both(73, "Second topic");
/** The two reads of the page. Either can be made to fail, and `rows` may change between reads. */
function api(rows, topics = [topic, second]) {
  const state = { rows, topics, fails: false, reads: 0, writes: [] };
  state.intercept = async ({ route, request, url }) => {
    if (request.method() !== "GET") state.writes.push(url.pathname);
    if (url.pathname === "/api/topics") { await route.fulfill(state.fails === "topics" ? httpError(503) : ok(url.search.includes("archived=true") ? [] : state.topics)); return true; }
    if (url.pathname === "/api/topic-progress") { state.reads++; await route.fulfill(state.fails === "progress" ? httpError(503) : ok(state.rows)); return true; }
    return false;
  };
  return state;
}
async function reviewPage(t, state, options = {}) {
  const h = await studio(t, { active: state.topics, intercept: state.intercept, ...options });
  if (options.init) await h.page.addInitScript(options.init);
  await h.page.goto(studioBase() + "/review");
  await h.page.getByText("Checking your topics…").waitFor({ state: "hidden" });
  return h;
}
const mixed = () => [row({ openClaims: 2, Post: head({ status: "In review" }) }), row({ run: run() }, second.id)];
const focused = (page, name) => page.waitForFunction((n) => (document.activeElement?.getAttribute("aria-label") ?? document.activeElement?.textContent) === n, name);
const refocus = (page) => page.evaluate(() => window.dispatchEvent(new Event("focus")));
const waitingCount = (page, n) => page.waitForFunction((want) => document.querySelector(".review-page .count")?.textContent === want, String(n));

test("R2 the page lists each group and links to where the decision is made", async (t) => {
  const state = api(mixed());
  const { page } = await reviewPage(t, state);
  await waitingCount(page, 3);
  assert.equal(await page.title(), "Review · Veyra");
  assert.equal(await page.locator('#studio-rail [aria-current="page"]').innerText(), "Review");
  assert.deepEqual(await page.locator("#studio-rail nav > *").allInnerTexts(), ["Review", "Topics", "Archive", "Brands", "Social studio", "Nax-AI"]);
  assert.deepEqual(await page.locator("main h2").allInnerTexts(), ["Verify claims 1", "Read a draft 1", "Review a post or script 1", "Telegram not set up"]);
  await page.getByText("Post r2 waits for your decision").waitFor();
  assert.deepEqual(state.writes, []);
  await page.getByRole("link", { name: "Check claims: Synthetic topic" }).click();
  await page.waitForURL("**/?topic=" + topic.id + "&section=research");
  await page.getByRole("heading", { name: "Synthetic topic" }).first().waitFor();
});

test("R2 nothing waiting, and a list that cannot be read, say so", async (t) => {
  const state = api([row(), row({}, second.id)]);
  const { page } = await reviewPage(t, state);
  await page.getByText("Nothing is waiting for you.").waitFor();
  for (const fails of ["topics", "progress"]) {
    state.fails = fails;
    await refocus(page);
    await page.getByText("The list could not be read, so something may be waiting.").waitFor();
    assert.equal(await page.getByText(/Nothing/).count(), 0);
    state.fails = false;
    await page.getByRole("button", { name: "Retry" }).click();
    await page.getByText("Nothing is waiting for you.").waitFor();
    await focused(page, "Review");
  }
  state.rows = [row(), { ...row({}, second.id), verified: "yes" }];
  await refocus(page);
  await page.getByText("1 topic could not be checked and may be waiting.").waitFor();
  assert.equal(await page.getByText(/Nothing/).count(), 0);
  // An API from before the new fields still gives a list.
  state.rows = [row({ run: { status: "review", post: true, video: true } }), row({}, second.id)];
  await refocus(page);
  await page.getByText("A Post and a script are drafted, not saved yet").waitFor();
});

test("R3 a skip moves a row aside, survives a reload and ends when the item changes", async (t) => {
  const state = api(mixed());
  const { page } = await reviewPage(t, state);
  const skip = (name) => page.getByRole("button", { name: "Skip for now: " + name });
  await skip("Synthetic topic, 2 claims to check").click();
  await focused(page, "Open draft run: Second topic");
  await waitingCount(page, 2);
  const stored = await page.evaluate(() => Object.values(localStorage).join());
  assert.match(stored, new RegExp(topic.id));
  assert.doesNotMatch(stored, /Synthetic|Second|claims to check/);
  await page.reload();
  await waitingCount(page, 2);
  await page.getByText("Skipped · 1").click();
  await page.getByRole("button", { name: "Bring back: Synthetic topic, 2 claims to check" }).click();
  await focused(page, "Review");
  await waitingCount(page, 3);
  await skip("Synthetic topic, 2 claims to check").click();
  await waitingCount(page, 2);
  state.rows = [row({ openClaims: 3, Post: head({ status: "In review" }) }), state.rows[1]];
  await refocus(page);
  await waitingCount(page, 3);
  assert.equal(await page.getByText(/^Skipped/).count(), 0);
  assert.equal(await page.evaluate(() => localStorage.getItem("veyra.review.skipped")), "[]");
  for (const name of ["Synthetic topic, 3 claims to check", "Second topic, A Post and a script are drafted, not saved yet", "Synthetic topic, Post r2 waits for your decision"])
    await skip(name).click();
  await focused(page, "Review");
  await page.getByText("Nothing else is waiting for you.").waitFor();
  assert.deepEqual(state.writes, []);
});

test("R2 a refresh keeps focus on a row, or gives it to the page when the row is gone", async (t) => {
  const state = api(mixed());
  const { page } = await reviewPage(t, state);
  const link = page.getByRole("link", { name: "Check claims: Synthetic topic" });
  await link.focus();
  const reads = state.reads;
  await refocus(page);
  while (state.reads === reads) await page.waitForTimeout(20);
  await focused(page, "Check claims: Synthetic topic");
  state.rows = [row(), state.rows[1]];
  await refocus(page);
  await link.waitFor({ state: "detached" });
  await focused(page, "Review");
});

test("R2 a topic archived while the page reads is not reported", async (t) => {
  const state = api(mixed());
  const { page } = await reviewPage(t, state);
  state.topics = [topic];
  await refocus(page);
  await waitingCount(page, 2);
  assert.equal(await page.getByText(/could not be checked/).count(), 0);
});

test("R3 skips made in another tab count here", async (t) => {
  const state = api(mixed());
  const { page } = await reviewPage(t, state);
  await page.getByRole("button", { name: /^Skip for now: Second topic/ }).click();
  await waitingCount(page, 2);
  // The other tab brought that row back and skipped a different one.
  const other = list({ openClaims: 2 })[0].key;
  await page.evaluate((key) => localStorage.setItem("veyra.review.skipped", JSON.stringify([key])), other);
  await page.getByRole("button", { name: /^Skip for now: Synthetic topic, Post r2/ }).click();
  await waitingCount(page, 1);
  await page.getByRole("link", { name: "Open draft run: Second topic" }).waitFor();
});

test("R3 a partly unreadable list forgets no skip", async (t) => {
  const state = api(mixed());
  const { page } = await reviewPage(t, state);
  await page.getByRole("button", { name: /^Skip for now: Second topic/ }).click();
  await waitingCount(page, 2);
  const good = state.rows;
  state.rows = [good[0], null];
  await refocus(page);
  await page.getByText(/could not be checked/).waitFor();
  state.rows = good;
  await refocus(page);
  await page.getByText(/could not be checked/).waitFor({ state: "hidden" });
  await waitingCount(page, 2);
});

test("R3 a browser that keeps nothing says so, and damaged data is ignored", async (t) => {
  const refused = await reviewPage(t, api(mixed()), { init: () => { Storage.prototype.setItem = () => { throw new Error("refused"); }; } });
  await refused.page.getByRole("button", { name: /^Skip for now: Second topic/ }).click();
  await refused.page.getByText("This browser cannot keep skipped rows.", { exact: false }).waitFor();
  await waitingCount(refused.page, 2);
  await refocus(refused.page);
  await refused.page.getByRole("button", { name: /^Skip for now: Synthetic topic, 2/ }).click();
  await waitingCount(refused.page, 1);
  for (const damaged of ["{", '{"a":1}', "[1,null]"]) {
    await refused.page.evaluate((value) => { Object.getPrototypeOf(localStorage); localStorage["veyra.review.skipped"] = value; }, damaged);
    await refused.page.reload();
    await waitingCount(refused.page, 3);
  }
});

for (const width of [320, 390, 1000, 1440])
  test(`the Review page fits at ${width} px`, async (t) => {
    const long = { ...topic, title: "A".repeat(120) };
    const { page } = await reviewPage(t, api(mixed(), [long, second]), { width });
    await waitingCount(page, 3);
    await page.getByRole("button", { name: /^Skip for now: Second topic/ }).click();
    await page.getByText("Skipped · 1").click();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/review-${width}.png`, fullPage: true });
    const small = await page.locator(".review-page :is(a.button, button, summary)").evaluateAll((els) => els.filter((el) => el.getBoundingClientRect().height < 44).length);
    assert.equal(small, 0);
    const bar = await page.locator("#studio-rail nav > *").evaluateAll((els) => els.filter((el) => el.getBoundingClientRect().height).map((el) => ({ y: el.getBoundingClientRect().y, over: el.scrollWidth > el.clientWidth })));
    assert.equal(bar.length, width < 900 ? 5 : 6);
    if (width < 900) assert.equal(new Set(bar.map(({ y }) => y)).size, 1);
    assert.ok(bar.every(({ over }) => !over));
  });

test("SPEC-031 rows say what Veyra prepared, and notices name what ends or paused", async (t) => {
  const soon = new Date(Date.now() + 8 * 3_600_000 + 86_400_000).toISOString().slice(0, 10), base = { pause: null, perDay: 3, confirmedAt: "2026-01-05T00:00:00Z", provider: { provider: "p", modelId: "m" }, today: 1, requestsToday: 2, requestsMonth: 9 };
  let rows = [{ ...base, brandId: "b1", state: "on", until: soon }, { ...base, brandId: "b2", state: "paused", pause: "unanswered", until: "2099-01-01" }], fail = true;
  const state = api([row({ run: run({ auto: true }), openClaims: 1 }), row({}, second.id)]), inner = state.intercept, calls = [];
  const names = [["b1", "Bakery"], ["b2", "Cafe"]].map(([id, name]) => ({ id, name, revision: 1, voice: "", readers: "", examples: [], avoidWords: [], avoidTopics: "", topics: 1 }));
  state.intercept = async (c) => {
    if (c.url.pathname === "/api/brands") { await c.route.fulfill(ok(names)); return true; }
    if (c.url.pathname !== "/api/automation") return inner(c);
    if (c.request.method() === "DELETE") { calls.push("stop"); if (fail) { fail = false; await c.route.fulfill(httpError(503)); return true; } rows = []; }
    await c.route.fulfill(ok(rows)); return true;
  };
  const { page } = await reviewPage(t, state);
  await page.getByText("Automatic work for Bakery ends on", { exact: false }).waitFor(); await page.getByText("Automatic work for Cafe is paused.").waitFor();
  assert.equal(await page.getByText("Prepared by Veyra").count(), 1, "the claims row is not Veyra's");
  assert.equal(await page.getByRole("link", { name: "Renew or let it end" }).getAttribute("href"), "/brands");
  await page.getByRole("button", { name: "Stop all automatic work" }).click(); await page.getByText("Automatic work was not stopped. Try again.").waitFor();
  await page.getByRole("button", { name: "Stop all automatic work" }).click(); await page.getByText("All automatic work stopped. Finished drafts stay.").waitFor();
  await page.getByRole("button", { name: "Stop all automatic work" }).waitFor({ state: "detached" }); await focused(page, "Review"); assert.deepEqual(calls, ["stop", "stop"]);
});
test("SPEC-031 an unknown state keeps the stop button", async (t) => {
  const state = api(mixed()), inner = state.intercept;
  state.intercept = async (c) => { if (c.url.pathname !== "/api/automation") return inner(c); await c.route.fulfill(httpError(503)); return true; };
  const { page } = await reviewPage(t, state);
  await page.getByText("so it may be on.", { exact: false }).waitFor(); await page.getByRole("button", { name: "Stop all automatic work" }).waitFor(); await waitingCount(page, 3);
});
