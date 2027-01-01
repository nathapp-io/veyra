// SPEC-034: what Veyra plans after an approval. Runs against both stores. Nothing leaves this process.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Logger } from "@nestjs/common";
import { noticeText } from "../dist/modules/notices/notice-rules.js";
import { RemindersService } from "../dist/modules/reminders/reminders.service.js";
import { changeBoard } from "../dist/modules/social/board.js";
import { studio } from "./automation-cases.mjs";
import { freezeBrief } from "./revision-cases.mjs";

export const MINUTE = 60_000, HOUR = 60 * MINUTE, DAY = 24 * HOUR;
export const COPY = "Save RM20 on mint tea. Read https://example.com/mint for the recipe.";
const plan = (error) => error.constructor.name === "InvalidPlan";
const refused = (promise, status) => assert.rejects(promise, (error) => error.getStatus?.() === status);

/** A studio with a Social board and a model that answers from `reply`. */
export function planned(store, clock, board, shared = {}) {
  const h = studio(store, clock), now = () => clock.now().getTime(), box = Object.assign(shared, { asked: shared.asked ?? [], reply: shared.reply ?? ((n) => Array.from({ length: n }, (_, i) => `Save RM20 on tea ${"abcdef"[i].repeat(40)}. https://example.com/mint`)) });
  const ai = { options: () => ({ pairs: h.pair ? [h.pair] : [] }) };
  const complete = async (request) => {
    box.asked.push(request); await box.during?.();
    const count = JSON.parse(request.prompt.slice(request.prompt.lastIndexOf("\n\n{") + 2)).versions.length, reply = box.reply(count);
    if (reply instanceof Error) throw reply;
    return Array.isArray(reply) ? { stopReason: "stop", text: JSON.stringify({ versions: reply.flatMap((text, i) => text === null ? [] : [{ id: "v" + (i + 1), text }]) }) } : reply;
  };
  h.restart = () => { h.reminders = new RemindersService(store, { read: () => board.read(), save: (...args) => box.save ? box.save(...args) : board.save(...args), close: async () => {} }, ai, { complete, enabled: true, now }); };
  h.restart();
  h.change = async (change) => { const b = await board.read(); await board.save(changeBoard(b, change, [], clock.now()), b); return board.read(); };
  h.posts = async () => (await board.read()).posts;
  h.level = (extra = {}) => h.reminders.change({ op: "agree", confirmed: true, brand: "Herbs", accounts: [h.x, h.fb], hour: 20, perWeek: 3, provider: h.pair, ...extra });
  /** The brand on both sides, two text accounts and two that need media. */
  h.ready = async ({ level = true } = {}) => {
    h.brandId = await h.brand("herbs"); await h.change({ op: "brand", name: "Herbs" });
    for (const [name, network] of [["MARKEDx", "x"], ["MARKEDfb", "facebook"], ["ig", "instagram"]]) await h.change({ op: "account", brand: "Herbs", name, network, language: "English" });
    const id = (network) => async () => (await board.read()).accounts.find((a) => a.network === network).id;
    [h.x, h.fb, h.ig] = [await id("x")(), await id("facebook")(), await id("instagram")()];
    await h.agree(h.brandId); if (level) await h.level();
  };
  h.written = async (text = COPY, title = "MARKED title", brandId = h.brandId) => {
    const topic = await h.topic(brandId, title), source = { id: randomUUID(), kind: "citation", value: "Synthetic" };
    await store.addSource(topic, source); await store.addClaim(topic, { id: randomUUID(), sourceId: source.id, text: "Fact", status: "verified" });
    await h.revise(topic, text); return topic;
  };
  h.revise = async (topic, text) => {
    const brief = await freezeBrief(store, topic, "Explain"), head = (await store.readRevisions(topic, "Post")).history[0]?.revision.id ?? null;
    const view = await store.saveRevision(topic, "Post", { snapshotId: brief.id, expectedHeadId: head, text }); return view.history[0].revision.id;
  };
  h.approve = async (topic) => {
    const { history: [{ revision }] } = await store.readRevisions(topic, "Post");
    for (const status of ["In review", "Approved"]) assert.ok((await store.recordDecision(topic, "Post", { revisionId: revision.id, status })).history);
    return revision.id;
  };
  h.approved = async (...args) => { const topic = await h.written(...args); await h.approve(topic); return topic; };
  /** One look after that much time. */
  h.after = async (ms) => { clock.advance(ms); await h.reminders.tick(); };
  h.record = async (topic) => (await store.listTopicPosts()).find(({ topicId }) => topicId === topic) ?? null;
  return Object.assign(h, { box });
}
const shape = (posts) => posts.map(({ account, state, at }) => [account, state, at]);

export const sharedReminderCases = [
  ["R2 R3", "an approval is used once, five minutes later, across a restart and two processes", async (h, other) => {
    await h.ready(); const topic = await h.approved();
    await h.after(0); await h.after(5 * MINUTE - 1); assert.equal(h.box.asked.length, 0);
    h.clock.advance(1); await Promise.all([h.reminders.tick(), other.reminders.tick()]);
    h.restart(); await h.after(MINUTE); await other.after(DAY);
    assert.equal(h.box.asked.length, 1);
    const posts = await h.posts(), tuesday = "2026-01-06T12:00:00.000Z";
    assert.deepEqual(new Set(shape(posts).map(String)), new Set([[h.x, "scheduled", tuesday], [h.fb, "scheduled", tuesday]].map(String)));
    assert.equal(new Set(posts.map(({ plan }) => plan)).size, 1);
    for (const p of posts) { assert.equal(p.source.topic, topic); assert.equal(p.dispatch, undefined); assert.ok(p.auto.at); assert.equal(p.auto.read, undefined); assert.equal(p.title, "MARKED title"); }
    const row = await h.record(topic); assert.equal(row.state, "done"); assert.equal(row.answer, null);
    const { prompt } = h.box.asked[0]; assert.ok(prompt.includes(COPY)); assert.doesNotMatch(prompt, /MARKEDx|MARKEDfb/); for (const id of [h.x, h.fb, topic, h.brandId]) assert.ok(!prompt.includes(id));
    await h.revise(topic, COPY + " More."); await h.approve(topic); await h.after(HOUR); assert.equal(h.box.asked.length, 1, "a topic is used once");
  }],
  ["R1", "only a brand at Draft only with a matching name can turn it on, and drafts-only brands stay as they are", async (h) => {
    await h.ready({ level: false }); const before = await h.store.listStanding(), early = await h.approved();
    assert.equal(before[0].reminders, undefined); assert.equal(await h.record(early), null); assert.equal((await h.service.list())[0].reminders, undefined);
    assert.deepEqual(await h.reminders.waiting(), { due: 0, drafts: 0, failed: 0 }); assert.deepEqual(await h.reminders.topic(early), { accounts: 0, skipped: false, state: null });
    for (const bad of [{ accounts: [] }, { accounts: [h.x, h.x] }, { accounts: [h.ig] }, { accounts: ["no"] }, { hour: 7 }, { hour: 22 }, { hour: 9.5 }, { perWeek: 0 }, { perWeek: 8 }, { confirmed: false }, { more: 1 }, { brand: "No" }, { provider: { provider: "fixture", modelId: "two" } }])
      await assert.rejects(h.level(bad), plan, JSON.stringify(bad));
    for (const bad of [null, [], "x", {}, { op: "off" }, { op: "dismiss", topic: "no" }]) await assert.rejects(h.reminders.change(bad), plan);
    const [view] = (await h.level()).brands; assert.deepEqual([view.on, view.paused, view.missing, view.hour, view.perWeek, view.until], [true, false, null, 20, 3, "2026-01-31"]);
    await h.after(HOUR); assert.equal(h.box.asked.length, 0, "an older approval is not used");
    assert.equal((await h.service.list())[0].reminders, true);
    await h.service.off(h.brandId); await assert.rejects(h.level(), plan); assert.equal((await h.reminders.view()).brands[0].missing, "draft-only");
  }],
  ["R1", "a changed end date keeps the level, another model and a turn-off end it", async (h) => {
    await h.ready(); const id = (await h.store.listStanding())[0].reminders.id;
    await h.agree(h.brandId, { perDay: 5, until: "2026-02-20" }); await h.level({ hour: 9 });
    assert.deepEqual([(await h.store.listStanding())[0].reminders.id, (await h.store.listStanding())[0].reminders.hour], [id, 9]);
    h.pair = { provider: "fixture", modelId: "two" }; await h.agree(h.brandId); assert.equal((await h.store.listStanding())[0].reminders, undefined);
    await h.level(); const waiting = await h.approved(); assert.equal((await h.reminders.topic(waiting)).state, "waiting");
    await h.reminders.change({ op: "off", brand: "Herbs" }); assert.equal((await h.service.list())[0].state, "on", "drafts stay on");
    await h.level(); assert.equal((await h.reminders.topic(waiting)).state, null); await h.after(HOUR); assert.equal(h.box.asked.length, 0, "off and on again does not revive an approval");
  }],
  ["R2 R3 R8", "whatever ends the agreement or the approval prevents the request", async (h) => {
    await h.ready(); const ask = async (change, ...args) => { const topic = await h.approved(...args), before = h.box.asked.length; await change(topic); await h.after(6 * MINUTE); assert.equal(h.box.asked.length, before); return topic; };
    await ask((topic) => h.reminders.skip(topic, true)); await ask((topic) => h.revise(topic, "Newer")); await ask((topic) => h.store.patchTopic(topic, { archived: true }));
    await ask(async (topic) => { const { claims } = await h.store.research(topic); assert.ok(await h.store.setClaimStatus(topic, claims[0].id, "disputed")); });
    await ask(async (topic) => h.change({ op: "plan", title: "By hand", source: { topic, kind: "Post", revision: (await h.record(topic)).revisionId }, variants: [{ account: h.fb, text: "By hand", at: "2026-01-20T12:00:00.000Z" }], schedule: false }));
    const first = { ...h.pair }; const waiting = await ask(() => { h.pair = { provider: "fixture", modelId: "two" }; }); h.pair = first;
    await h.store.changeStanding(h.brandId, (row) => ({ ...row, paused: true })); await h.after(0); assert.equal(h.box.asked.length, 0);
    await h.service.resume(h.brandId); await h.after(0); assert.equal(h.box.asked.length, 1, "a pause only holds it back"); assert.equal((await h.record(waiting)).state, "done");
    await ask(() => h.service.stopAll()); await h.agree(h.brandId, { until: "2026-01-05" }); await h.level(); await ask(() => h.clock.advance(DAY));
  }],
  ["R2", "a new approval takes the place of an overtaken one, and a skip can be taken back", async (h) => {
    await h.ready(); const topic = await h.approved(); await h.after(4 * MINUTE); await h.revise(topic, COPY + " Newer."); await h.after(2 * MINUTE); assert.equal(await h.record(topic), null);
    await h.approve(topic); await h.after(4 * MINUTE); assert.equal(h.box.asked.length, 0); await h.after(MINUTE); assert.ok(h.box.asked[0].prompt.includes("Newer."));
    await refused(h.reminders.skip(topic, true), 409); assert.deepEqual(await h.reminders.topic(topic), { accounts: 0, skipped: false, state: "sent" });
    const second = await h.written(); assert.deepEqual(await h.reminders.topic(second), { accounts: 2, skipped: false, state: null });
    assert.equal((await h.reminders.skip(second, true)).skipped, true); await h.approve(second); await h.after(HOUR); assert.equal(h.box.asked.length, 1);
    assert.deepEqual(await h.reminders.skip(second, false), { accounts: 2, skipped: false, state: "waiting" }); await h.after(0); assert.equal(h.box.asked.length, 2);
    await refused(h.reminders.skip(randomUUID(), true), 404); await refused(h.reminders.skip(await h.topic(), true), 409);
  }],
  ["R3", "a crash after the answer plans the posts, a crash before it is listed and never repeated", async (h, other) => {
    await h.ready(); const topic = await h.approved(); h.box.save = async () => { throw new Error("crash"); };
    await h.after(5 * MINUTE); assert.equal((await h.record(topic)).state, "answered"); assert.equal((await h.posts()).length, 0);
    h.box.save = undefined; await Promise.all([h.reminders.tick(), other.reminders.tick()]); assert.equal((await h.posts()).length, 2); assert.equal(h.box.asked.length, 1);
    // The board was saved, and the process died before the record was closed.
    await h.store.changeTopicPosts(topic, (row) => ({ ...row, state: "answered", answer: { copy: COPY, title: "T", texts: [{ account: h.x, text: "Again" }] } })); await h.after(0);
    assert.equal((await h.posts()).length, 2); assert.equal((await h.record(topic)).state, "done");
    const lost = await h.approved(); h.clock.advance(5 * MINUTE); const sentAt = h.clock.now().getTime();
    await h.store.changeTopicPosts(lost, (row) => ({ ...row, state: "sending", sentAt })); await h.after(9 * MINUTE); assert.equal((await h.record(lost)).state, "sending");
    await h.after(MINUTE); await h.after(DAY); assert.equal((await h.record(lost)).state, "failed"); assert.equal(h.box.asked.length, 1);
    assert.deepEqual((await h.reminders.view()).failed, [{ topic: lost, title: "MARKED title", brand: "herbs" }]); assert.equal((await h.reminders.waiting()).failed, 1);
    assert.deepEqual((await h.reminders.change({ op: "dismiss", topic: lost })).failed, []); assert.equal((await h.reminders.waiting()).failed, 0);
  }],
  ["R3", "no answer twice pauses the brand, an unreadable one does not", async (h) => {
    await h.ready(); const fail = async (reply) => { h.box.reply = () => reply; const topic = await h.approved(); await h.after(5 * MINUTE); assert.equal((await h.record(topic)).state, "failed"); await h.service.tick(); return (await h.service.list())[0].state; };
    assert.equal(await fail({ stopReason: "stop", text: "no" }), "on"); assert.equal(await fail({ stopReason: "length", text: "{}" }), "on");
    assert.equal(await fail(new Error("MARKED")), "on"); assert.equal(await fail(new Error("MARKED")), "paused");
    const held = await h.approved(); h.box.reply = () => ["One RM20 https://example.com/mint", "Two words RM20 https://example.com/mint"]; await h.after(HOUR); assert.equal((await h.record(held)).state, "waiting");
    await h.service.resume(h.brandId); await h.after(0); assert.equal((await h.record(held)).state, "done"); await h.service.tick(); assert.equal((await h.service.list())[0].state, "on");
  }],
  ["R3", "ten requests a day, oldest approval first", async (h) => {
    await h.ready(); const topics = []; for (let i = 0; i < 11; i++) { topics.push(await h.approved(COPY, "Topic " + i)); h.clock.advance(1000); }
    h.clock.advance(5 * MINUTE); for (let i = 0; i < 12; i++) { await h.reminders.tick(); assert.equal(h.box.asked.length, Math.min(i + 1, 10)); }
    assert.ok(h.box.asked[0].prompt.includes('"Topic 0"')); assert.equal((await h.record(topics[10])).state, "waiting"); assert.equal((await h.reminders.view()).brands[0].today, 10);
    await h.after(16 * HOUR); assert.equal(h.box.asked.length, 11);
  }],
  ["R3 R8", "an answer after a turn-off is dropped", async (h) => {
    await h.ready(); const topic = await h.approved(); h.box.during = () => h.service.stopAll(); await h.after(5 * MINUTE);
    assert.equal(h.box.asked.length, 1); assert.equal((await h.posts()).length, 0); assert.equal((await h.record(topic)).state, "dropped"); assert.equal((await h.reminders.waiting()).failed, 0);
  }],
  ["R4", "a version with anything to look at is a draft that says why, and holds nobody back", async (h) => {
    await h.ready();
    for (const [bad, why] of [["Save RM30 on tea https://example.com/mint", /facts/], ["Save RM20 on tea", /link is missing/], ["**Save** RM20 https://example.com/mint", /leftovers/], ["Save RM20 " + "a".repeat(300) + " https://example.com/mint", /length/], ["Leverage RM20 https://example.com/mint", /avoided/]]) {
      const topic = await h.approved(); h.box.reply = () => [bad, randomUUID().replace(/\d/g, "k") + " RM20 https://example.com/mint"]; await h.after(5 * MINUTE);
      const own = (await h.posts()).filter((p) => p.source.topic === topic), x = own.find((p) => p.account === h.x), fb = own.find((p) => p.account === h.fb);
      assert.equal(x.state, "draft", bad); assert.match(x.history.at(-1).action, why); assert.equal(fb.state, "scheduled");
      await h.change({ op: "cancel", ids: own.map(({ id }) => id) });
    }
    const gone = await h.approved(); h.box.reply = () => [null, "Only this one RM20 https://example.com/mint"]; await h.after(5 * MINUTE);
    const own = (await h.posts()).filter((p) => p.source.topic === gone); assert.equal(own.length, 1); assert.ok(own[0].history.some(({ action }) => /1 of 2 accounts got no version/.test(action)));
  }],
  ["R4", "of two similar X versions the first has the reminder", async (h) => {
    await h.ready(); await h.change({ op: "account", brand: "Herbs", name: "second", network: "x", language: "English" });
    const second = (await h.change({ op: "brand", name: "Else" })).accounts.find((a) => a.name === "second").id; await h.level({ accounts: [h.x, second] });
    const text = "Save RM20 on fresh mint tea this week with our simple recipe https://example.com/mint"; h.box.reply = () => [text, text]; await h.approved(); await h.after(5 * MINUTE);
    const posts = await h.posts(); assert.equal(posts.find((p) => p.account === h.x).state, "scheduled"); assert.equal(posts.find((p) => p.account === second).state, "draft");
  }],
  ["R5", "days and weeks that are taken move the reminder on", async (h) => {
    await h.ready(); await h.level({ accounts: [h.fb] }); let n = 0;
    const byHand = (at) => h.change({ op: "plan", title: "T", variants: [{ account: h.fb, text: "Own words " + "abcdefghijklmnopqrst"[n++].repeat(12), at }], schedule: true });
    const next = async () => { h.box.reply = () => [randomUUID().replace(/\d/g, "q") + " RM20 https://example.com/mint"]; const topic = await h.approved(); await h.after(5 * MINUTE); return (await h.posts()).find((p) => p.source?.topic === topic); };
    await byHand("2026-01-06T02:00:00.000Z"); assert.equal((await next()).at, "2026-01-07T12:00:00.000Z"); await byHand("2026-01-10T02:00:00.000Z");
    assert.equal((await next()).at, "2026-01-12T12:00:00.000Z", "three this week, so next Monday");
    for (const day of ["13", "14"]) await byHand(`2026-01-${day}T02:00:00.000Z`); const last = await next(); assert.equal(last.at, "2026-01-19T12:00:00.000Z", "the fourteenth day");
    const none = await next(); assert.deepEqual([none.state, none.at], ["draft", "2026-01-06T12:00:00.000Z"]); assert.match(none.history.at(-1).action, /no free day/);
  }],
  ["R9", "a post added at the same moment is kept and its day is respected", async (h) => {
    await h.ready(); await h.level({ accounts: [h.fb] }); await h.approved(); h.box.reply = () => ["Save RM20 https://example.com/mint"]; const save = h.boardSave; let raced = 0;
    h.box.save = async (...args) => { if (!raced++) await h.change({ op: "plan", title: "Mine", variants: [{ account: h.fb, text: "My own text", at: "2026-01-06T03:00:00.000Z" }], schedule: true }); return save(...args); };
    await h.after(5 * MINUTE); assert.equal(raced, 2); assert.equal(h.box.asked.length, 1);
    assert.deepEqual((await h.posts()).map((p) => [p.title, p.state, p.at]), [["MARKED title", "scheduled", "2026-01-07T12:00:00.000Z"], ["Mine", "scheduled", "2026-01-06T03:00:00.000Z"]]);
  }],
  ["R6", "reading is what the creator did with the text, never a new time", async (h) => {
    await h.ready(); await h.approved(); await h.after(5 * MINUTE); const read = async (id) => !!(await h.posts()).find((p) => p.id === id).auto.read;
    const [a, b] = await h.posts(); await h.change({ op: "move", id: a.id, at: "2026-01-08T12:00:00.000Z" }); await h.change({ op: "edit", id: a.id, text: a.text, at: "2026-01-09T12:00:00.000Z" }); assert.equal(await read(a.id), false);
    assert.deepEqual(await h.reminders.waiting(), { due: 0, drafts: 1, failed: 0 });
    await h.change({ op: "schedule", ids: [a.id] }); assert.equal(await read(a.id), true); assert.equal((await h.reminders.waiting()).drafts, 0);
    await h.change({ op: "pause", ids: [b.id] }); assert.equal(await read(b.id), false); await h.change({ op: "read", id: b.id }); assert.equal(await read(b.id), true);
    const mine = (await h.change({ op: "plan", title: "Mine", variants: [{ account: h.fb, text: "Mine", at: "2026-01-20T12:00:00.000Z" }], schedule: false })).posts[0]; await assert.rejects(h.change({ op: "read", id: mine.id }), plan);
  }],
  ["R7", "what is due is counted until it is dealt with, and told for a day", async (h) => {
    await h.ready(); const kinds = async () => (await h.reminders.notices()).items.map(({ kind }) => kind).sort();
    await h.change({ op: "plan", title: "Mine", variants: [{ account: h.fb, text: "Mine alone", at: "2026-01-06T02:00:00.000Z" }], schedule: true }); await h.approved(); await h.after(5 * MINUTE);
    assert.deepEqual(await kinds(), []); h.clock.advance(26 * HOUR); assert.deepEqual(await kinds(), ["due"]); assert.equal((await h.reminders.waiting()).due, 1);
    h.clock.advance(17 * HOUR); assert.deepEqual(await kinds(), ["due", "due"]); const x = (await h.posts()).find((p) => p.account === h.x), key = (await h.reminders.notices()).items.find(({ subject }) => subject === x.id).key;
    await h.change({ op: "move", id: x.id, at: "2026-01-07T02:00:00.000Z" }); assert.deepEqual(await kinds(), ["due"]); h.clock.advance(DAY); const moved = (await h.reminders.notices()).items.find(({ subject }) => subject === x.id); assert.notEqual(moved.key, key);
    await h.revise(x.source.topic, "Newer"); assert.deepEqual(await kinds(), ["unread", "unread"]); assert.deepEqual(await h.reminders.waiting(), { due: 1, drafts: 2, failed: 0 });
    h.clock.advance(5 * DAY); assert.deepEqual(await kinds(), []); assert.equal((await h.reminders.waiting()).due, 1, "Review still lists it");
    await h.reminders.change({ op: "off", brand: "Herbs" }); assert.deepEqual(await h.reminders.waiting(), { due: 0, drafts: 2, failed: 0 }, "Veyra's own posts stay counted");
  }],
  ["R7", "turning the level on tells nothing of old reminders", async (h) => {
    await h.ready({ level: false }); await h.change({ op: "plan", title: "Old", variants: [{ account: h.fb, text: "Old one", at: "2026-01-05T03:00:00.000Z" }], schedule: true }); h.clock.advance(5 * HOUR);
    assert.deepEqual(await h.reminders.waiting(), { due: 0, drafts: 0, failed: 0 }); await h.level(); assert.deepEqual((await h.reminders.notices()).items, []); assert.equal((await h.reminders.waiting()).due, 1);
  }],
  ["R3", "a record that cannot be handled holds nobody back", async (h) => {
    await h.ready(); const bad = await h.approved(COPY, "Bad"); h.clock.advance(1000); const good = await h.approved(COPY, "Good"), read = h.store.readRevisions;
    h.store.readRevisions = async (id, kind) => { if (id === bad) throw new Error("MARKED"); return read.call(h.store, id, kind); };
    await h.after(5 * MINUTE); assert.equal((await h.record(good)).state, "done"); assert.equal((await h.record(bad)).state, "waiting"); h.store.readRevisions = read;
    await h.after(MINUTE); assert.equal((await h.record(bad)).state, "done");
    // A text the board refuses is listed instead of tried forever.
    const refusedText = await h.approved(COPY, "Refused"); await h.store.changeTopicPosts(refusedText, (row) => ({ ...row, state: "answered", sentAt: 1, answer: { copy: COPY, title: "T", texts: [{ account: h.x, text: "a".repeat(10_001) }] } }));
    await h.after(0); assert.equal((await h.record(refusedText)).state, "failed");
  }],
  ["R3", "an approval without a usable account is not sent by surprise later", async (h) => {
    await h.ready(); for (const id of [h.x, h.fb]) await h.change({ op: "toggle", id }); const topic = await h.approved(); await h.after(5 * MINUTE); assert.equal(await h.record(topic), null);
    for (const id of [h.x, h.fb]) await h.change({ op: "toggle", id }); await h.after(DAY); assert.equal(h.box.asked.length, 0);
    const moved = await h.approved(); h.box.during = () => h.change({ op: "toggle", id: h.x }); await h.after(5 * MINUTE); assert.deepEqual((await h.posts()).filter((p) => p.source.topic === moved).map((p) => p.account), [h.fb]);
  }],
  ["R7", "a source that cannot be read is neither told nor forgotten", async (h) => {
    await h.ready(); await h.approved(); await h.after(5 * MINUTE); h.clock.advance(37 * HOUR); const before = await h.reminders.notices(), read = h.store.readRevisions; assert.equal(before.items.length, 2);
    h.store.readRevisions = async () => { throw new Error("MARKED"); }; const during = await h.reminders.notices(); assert.deepEqual(during.items, []);
    for (const { key } of before.items) assert.ok(during.unsure.some((item) => item.key === key)); assert.deepEqual(await h.reminders.waiting(), { due: 0, drafts: 2, failed: 0 });
    h.store.readRevisions = read; assert.deepEqual(await h.reminders.notices(), before);
  }],
  ["R7", "an old reminder whose source changed is no news when the level is turned on", async (h) => {
    await h.ready({ level: false }); const topic = await h.approved(), { history: [{ revision }] } = await h.store.readRevisions(topic, "Post");
    await h.change({ op: "plan", title: "Old", source: { topic, kind: "Post", revision: revision.id }, variants: [{ account: h.fb, text: "Old one", at: "2026-01-05T03:00:00.000Z" }], schedule: true }); h.clock.advance(5 * HOUR); await h.revise(topic, "Newer");
    await h.level(); assert.deepEqual((await h.reminders.notices()).items, []); assert.equal((await h.reminders.waiting()).drafts, 1);
  }],
  ["R9", "no name, title, text or id leaves through a log, a message or a keyless answer", async (h) => {
    const lines = [], keep = (...args) => lines.push(args.map(String).join(" ")); Logger.overrideLogger({ log: keep, warn: keep, error: keep, debug: keep, verbose: keep, fatal: keep });
    try {
      await h.ready(); await h.approved("MARKED copy RM20 https://example.com/mint"); h.box.reply = () => ["MARKED RM30", "MARKED two RM20 https://example.com/mint"]; await h.after(5 * MINUTE);
      h.box.reply = () => new Error("MARKED"); const failed = await h.approved(); await h.after(5 * MINUTE); h.box.save = async () => { throw new Error("MARKED"); }; h.box.reply = () => ["MARKED three RM20 https://example.com/mint", null]; await h.approved(); await h.after(5 * MINUTE); h.clock.advance(37 * HOUR);
      const counts = await h.reminders.waiting(); assert.deepEqual(counts, { due: 1, drafts: 1, failed: 1 }); const message = noticeText((await h.reminders.notices()).items); assert.match(message, /1 post to put out\n1 post draft to check\n1 Post without versions/);
      const open = JSON.stringify([counts, await h.reminders.topic(failed), message]); assert.ok(lines.length >= 3);
      for (const text of [open, lines.join("\n")]) assert.doesNotMatch(text, /MARKED|Herbs|herbs/); for (const id of [h.x, h.fb, h.brandId]) assert.ok(!open.includes(id));
    } finally { Logger.overrideLogger(undefined); }
  }],
];
