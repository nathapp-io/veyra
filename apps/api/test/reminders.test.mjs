import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createApp } from "../dist/app-wiring.js";
import { noticeText, planNotice, turnedOn } from "../dist/modules/notices/notice-rules.js";
import { freeTime } from "../dist/modules/reminders/reminder-rules.js";
import { archive, recover } from "../dist/modules/social/archive.js";
import { changeBoard, emptyBoard } from "../dist/modules/social/board.js";
import { PlannerStorage } from "../dist/modules/social/storage.js";
import { MORNING } from "./automation-cases.mjs";
import { planned, sharedReminderCases } from "./reminder-cases.mjs";
import { openStorage } from "./storage-context.mjs";

const clockAt = (time) => ({ now: () => new Date(time), advance: (ms) => { time += ms; } });
for (const [rule, name, scenario] of sharedReminderCases)
  test(`${rule} ${name} in memory`, async (t) => {
    const clock = clockAt(MORNING), store = await openStorage(null, { defer: (fn) => t.after(fn) }, { now: clock.now }), board = new PlannerStorage(), box = {};
    const h = planned(store, clock, board, box); h.boardSave = (...args) => board.save(...args);
    await scenario(h, planned(store, clock, board, box));
  });

test("R5 weeks run from Monday in Malaysia, also across a year", () => {
  const post = (at, state = "scheduled", account = "a") => ({ account, at, state }), choice = { hour: 20, perWeek: 2 }, thursday = Date.parse("2026-12-31T04:00:00Z");
  assert.equal(freeTime([], "a", choice, thursday), "2027-01-01T12:00:00.000Z");
  // Monday 28 December belongs to the week of 1 January.
  const week = [post("2026-12-28T02:00:00Z", "recorded"), post("2026-12-29T02:00:00Z", "recorded")];
  assert.equal(freeTime(week, "a", choice, thursday), "2027-01-04T12:00:00.000Z"); assert.equal(freeTime(week, "b", choice, thursday), "2027-01-01T12:00:00.000Z");
  for (const state of ["draft", "paused", "cancelled"]) assert.equal(freeTime([post("2027-01-01T02:00:00Z", state)], "a", choice, thursday), "2027-01-01T12:00:00.000Z");
  assert.equal(freeTime([post("2026-12-31T17:00:00Z")], "a", choice, thursday), "2027-01-02T12:00:00.000Z", "one in the morning is the next day");
});
test("R7 a due reminder is told at once, the others after five minutes", () => {
  const now = MORNING + 3_600_000, item = (kind, subject) => ({ key: kind + "|" + subject + "|", kind, subject }), state = turnedOn([], now);
  assert.deepEqual(planNotice(state, [item("due", "a"), item("unread", "b")], now, "c").claim.keys, ["due|a|"]);
  assert.equal(planNotice(state, [item("unread", "b")], now, "c").claim, null);
  assert.equal(noticeText([item("due", "a"), item("unread", "b"), item("unread", "c"), item("unwritten", "d")]), "Veyra is waiting for you\n1 post to put out\n2 post drafts to check\n1 Post without versions\n\nOpen Review in Veyra");
});
test("the routes need a key for names, and without a database nothing is offered", async (t) => {
  for (const name of ["VEYRA_DATABASE_URL", "VEYRA_SOCIAL_OWNER_KEY"]) delete process.env[name]; const key = "k".repeat(40);
  const app = await createApp(); await app.init(); t.after(() => app.close()); t.after(() => { delete process.env.VEYRA_SOCIAL_OWNER_KEY; });
  const call = async (method, url, payload, headers) => { const r = await app.getHttpAdapter().getInstance().inject({ method, url, payload, headers }); return [r.statusCode, r.json()]; };
  const [, { data }] = await call("GET", "/social/reminders"); assert.deepEqual([data.brands, data.failed], [[], []]); assert.equal((await call("POST", "/social/reminders", { op: "off", brand: "x" }))[1].ret, 422);
  process.env.VEYRA_SOCIAL_OWNER_KEY = key; for (const method of ["GET", "POST"]) assert.equal((await call(method, "/social/reminders", method === "POST" ? {} : undefined))[0], 401);
  assert.equal((await call("GET", "/social/reminders", undefined, { authorization: "Bearer " + key }))[0], 200);
  assert.deepEqual((await call("GET", "/reminders/waiting"))[1].data, { due: 0, drafts: 0, failed: 0 });
  const topic = crypto.randomUUID(); assert.deepEqual((await call("GET", `/topics/${topic}/reminders`))[1].data, { accounts: 0, skipped: false, state: null });
  assert.equal((await call("GET", "/topics/nope/reminders"))[0], 400); for (const body of [{}, { skipped: 1 }, { skipped: true, x: 1 }]) assert.equal((await call("PUT", `/topics/${topic}/reminders`, body))[0], 400); assert.equal((await call("PUT", `/topics/${topic}/reminders`, { skipped: true }))[0], 404);
  const rules = await (await import("../../web/next.config.mjs")).default.rewrites(); for (const path of ["/api/social/reminders", "/api/reminders/waiting", "/api/topics/:id/reminders"]) assert.ok(rules.some((r) => r.source === path), path);
});
test("R9 the social backup keeps the marks, and reminders return paused", () => {
  let b = emptyBoard(); for (const change of [{ op: "brand", name: "B" }, { op: "account", brand: "B", name: "n", network: "facebook", language: "English" }]) b = changeBoard(b, change);
  b = changeBoard(b, { op: "plan", title: "T", variants: [{ account: b.accounts[0].id, text: "Text", at: new Date(Date.now() + 86_400_000).toISOString() }], schedule: true });
  const at = new Date().toISOString(), back = (auto) => recover(JSON.parse(JSON.stringify(archive({ ...b, posts: [{ ...b.posts[0], ...(auto ? { auto } : {}) }] }, () => undefined)))).posts[0];
  for (const auto of [undefined, { at }, { at, read: at }]) { const post = back(auto); assert.deepEqual(post.auto, auto); assert.equal(post.state, "paused"); }
  for (const bad of [{}, { at: "x" }, { at, read: 1 }, { at, more: 1 }]) assert.throws(() => back(bad));
});
test("R7 trouble in Social neither silences the studio nor tells a reminder twice", async (t) => {
  const { notified } = await import("./notice-cases.mjs"), { NoticesService } = await import("../dist/modules/notices/notices.service.js");
  const clock = clockAt(MORNING + 3_600_000), store = await openStorage(null, { defer: (fn) => t.after(fn) }, { now: clock.now }), h = notified(store, clock), sent = []; let social = { items: [], unsure: [] };
  const notices = new NoticesService(store, { options: () => ({ pairs: [h.pair] }) }, { send: async (text) => { sent.push(text); return { ok: true }; } }, { now: () => clock.now().getTime(), social: async () => { if (social instanceof Error) throw social; return social; } });
  const after = async (minutes) => { clock.advance(minutes * 60_000); await notices.tick(); }, due = { key: "due|a|1", kind: "due", subject: "a" };
  await notices.change({ on: true, confirmed: true }); social = { items: [due], unsure: [] }; await after(1); assert.equal(sent.length, 1); assert.match(sent[0], /1 post to put out/);
  const brand = await h.brand(); await h.agree(brand); await h.example(brand); social = new Error("MARKED"); await after(1); await after(40); assert.equal(sent.length, 2); assert.match(sent[1], /1 example to check/); assert.doesNotMatch(sent[1], /put out/);
  social = { items: [], unsure: [due] }; await after(40); social = { items: [due], unsure: [] }; await after(40); assert.equal(sent.length, 2, "it was told once");
  social = { items: [], unsure: [] }; await after(40); assert.ok(!Object.keys((await store.readNotices()).items).includes(due.key));
});
