// SPEC-032: what Veyra tells on Telegram, and when. Runs against both stores.
import assert from "node:assert/strict";
import { AUTOMATIC_INPUTS } from "../dist/modules/automation/automation.service.js";
import { NoticesService } from "../dist/modules/notices/notices.service.js";
import { studio } from "./automation-cases.mjs";

export const MINUTE = 60_000, HOUR = 60 * MINUTE;
const refused = (promise, status) => assert.rejects(promise, (error) => error.getStatus?.() === status);
const stream = async function* (records) { yield* records; };
const one = (line) => `Veyra is waiting for you\n${line}\n\nOpen Review in Veyra`;

/** A studio whose Telegram is a list. `reply` decides what the next message meets. */
export function notified(store, clock, sent = [], client = undefined) {
  const h = studio(store, clock), box = { reply: { ok: true } };
  const telegram = client === undefined ? { send: async (text) => { sent.push(text); await box.during?.(); return box.reply; } } : client;
  const ai = { options: () => ({ pairs: h.pair ? [h.pair] : [] }) };
  h.restart = () => { h.notices = new NoticesService(store, ai, telegram, { now: () => clock.now().getTime() }); };
  h.restart();
  return Object.assign(h, { sent, box, on: () => h.notices.change({ on: true, confirmed: true }),
    /** One look after that much time. */
    after: async (ms) => { clock.advance(ms); await h.notices.tick(); },
    /** A topic whose automatic draft waits at its example. */
    example: async (brand, title) => { const id = await h.picked(brand, title); await h.service.tick(); await h.drive(); return id; } });
}

export const sharedNoticeCases = [
  ["R2", "nothing is sent while notices are off, and old work is no news once they are on", async (h) => {
    const brand = await h.brand(); await h.agree(brand); await h.example(brand);
    await h.after(0); await h.after(HOUR);
    assert.deepEqual(h.sent, []); assert.equal((await h.notices.read()).state, "off"); assert.equal(await h.store.readNotices(), null);
    for (const bad of [undefined, null, [], {}, { on: true }, { on: "true", confirmed: true }, { on: true, confirmed: false }, { on: false, confirmed: true }, { on: false, more: 1 }]) await refused(h.notices.change(bad), 400);
    assert.equal((await h.on()).state, "on"); await h.after(0); await h.after(HOUR);
    assert.deepEqual(h.sent, []);
    await h.example(brand, "Synthetic compression again"); await h.after(0); await h.after(5 * MINUTE);
    assert.deepEqual(h.sent, [one("1 example to check")]);
    assert.equal((await h.notices.change({ on: false })).state, "off"); assert.equal(await h.store.readNotices(), null);
  }],
  ["R4", "one item is told once, across a restart and two processes", async (h, other) => {
    const brand = await h.brand(); await h.agree(brand); await h.on(); await h.example(brand);
    await h.after(0); await h.after(5 * MINUTE - 1); assert.deepEqual(h.sent, []);
    h.clock.advance(1); await Promise.all([h.notices.tick(), other.notices.tick()]);
    assert.deepEqual([...h.sent, ...other.sent], [one("1 example to check")]);
    h.restart(); await h.after(HOUR); await other.after(HOUR);
    assert.equal(h.sent.length + other.sent.length, 1);
  }],
  ["R4", "something handled within five minutes is never sent", async (h) => {
    const brand = await h.brand(); await h.agree(brand); await h.on(); const topic = await h.example(brand);
    await h.after(0); await h.after(4 * MINUTE); await h.stop(topic); await h.after(MINUTE); await h.after(HOUR);
    assert.deepEqual(h.sent, []);
    assert.deepEqual((await h.store.readNotices()).items, {});
  }],
  ["R4", "what comes within half an hour shares one message", async (h) => {
    const brand = await h.brand(); await h.agree(brand, { perDay: 10 }); await h.on();
    await h.example(brand, "Synthetic compression one"); await h.after(0); await h.after(5 * MINUTE);
    await h.example(brand, "Synthetic compression two"); const done = await h.example(brand, "Synthetic compression three");
    await h.accept(done); await h.drive();
    await h.after(0); await h.after(29 * MINUTE); assert.equal(h.sent.length, 1);
    await h.after(MINUTE);
    assert.deepEqual(h.sent.slice(1), [one("1 example to check\n1 draft to read")]);
  }],
  ["R4", "the night is quiet, and only what still waits is told in the morning", async (h) => {
    const brand = await h.brand(); await h.agree(brand, { perDay: 10 }); await h.on();
    h.clock.advance(14 * HOUR - MINUTE); // 21:59
    const kept = await h.example(brand, "Synthetic compression one"), gone = await h.example(brand, "Synthetic compression two");
    await h.after(0); await h.after(6 * MINUTE); await h.after(5 * HOUR); await h.stop(gone);
    await h.after(5 * HOUR - 6 * MINUTE); assert.deepEqual(h.sent, []); // 07:59
    await h.after(MINUTE); assert.deepEqual(h.sent, [one("1 example to check")]); assert.ok(kept);
  }],
  ["R4", "redone work is told again", async (h) => {
    const brand = await h.brand(); await h.agree(brand); await h.on(); const topic = await h.example(brand);
    await h.after(0); await h.after(5 * MINUTE); assert.equal(h.sent.length, 1);
    const run = await h.store.readRun(topic), action = { kind: "example", requestId: crypto.randomUUID(), expectedVersion: run.version, decision: "another", candidateId: run.candidates.findLast((c) => c.output === "Brief").id };
    await h.store.applyStudioAction({ topicId: topic, runId: run.runId, action, payload: JSON.stringify(action) }); await h.drive();
    await h.after(0); await h.after(30 * MINUTE); assert.equal(h.sent.length, 2);
  }],
  ["R3", "a brand that paused itself or ends soon is told once", async (h) => {
    const brand = await h.brand(); await h.agree(brand, { until: "2026-01-12" }); await h.on();
    await h.store.changeStanding(brand, (row) => ({ ...row, paused: true }));
    await h.after(0); await h.after(5 * MINUTE); assert.deepEqual(h.sent, [one("Automatic work is paused")]);
    await h.service.resume(brand); await h.after(4 * 24 * HOUR); await h.after(5 * MINUTE); assert.equal(h.sent.length, 1);
    await h.after(HOUR + 24 * HOUR); await h.after(5 * MINUTE); await h.after(HOUR);
    assert.deepEqual(h.sent.slice(1), [one("Automatic work ends soon")]);
  }],
  ["R6", "a failure is tried again later each time, and as late as Telegram asks", async (h) => {
    const brand = await h.brand(); await h.agree(brand); await h.on(); await h.example(brand); await h.after(0);
    h.box.reply = { ok: false, problem: "unreachable" };
    await h.after(5 * MINUTE); assert.equal(h.sent.length, 1); assert.equal((await h.notices.read()).problem, "unreachable");
    await h.after(MINUTE - 1); assert.equal(h.sent.length, 1); await h.after(1); assert.equal(h.sent.length, 2);
    await h.after(MINUTE); assert.equal(h.sent.length, 2);
    h.box.reply = { ok: false, problem: "unreachable", after: 90 * MINUTE }; await h.after(MINUTE); assert.equal(h.sent.length, 3);
    h.box.reply = { ok: true }; await h.after(90 * MINUTE - 1); assert.equal(h.sent.length, 3);
    await h.after(1); assert.equal(h.sent.length, 4); assert.equal((await h.notices.read()).problem, null);
    await h.after(HOUR); assert.equal(h.sent.length, 4);
  }],
  ["R6", "a restart keeps the time Telegram asked for", async (h) => {
    const brand = await h.brand(); await h.agree(brand); await h.on(); await h.example(brand); await h.after(0);
    h.box.reply = { ok: false, problem: "unreachable", after: HOUR }; await h.after(5 * MINUTE); h.restart(); h.box.reply = { ok: true };
    await h.after(HOUR - 1); assert.equal(h.sent.length, 1); await h.after(1); assert.equal(h.sent.length, 2);
  }],
  ["R7", "a restore starts with notices off, and a refused one changes nothing", async (h) => {
    await h.on(); const records = []; for await (const record of h.store.exportBackup()) records.push(record);
    assert.ok(!JSON.stringify(records, (key, value) => typeof value === "bigint" ? String(value) : value).includes("notice"));
    const topic = await h.topic(); assert.ok("conflict" in await h.store.restoreBackup(stream(records))); assert.equal((await h.notices.read()).state, "on");
    assert.ok(topic);
  }],
  ["R7", "a restore into an empty studio turns notices off", async (h) => {
    await h.on(); const records = []; for await (const record of h.store.exportBackup()) records.push(record);
    assert.ok(!("conflict" in await h.store.restoreBackup(stream(records)))); assert.equal((await h.notices.read()).state, "off");
  }],
  ["R6", "a failure that no longer matters is forgotten", async (h) => {
    const brand = await h.brand(); await h.agree(brand); await h.on(); const topic = await h.example(brand); await h.after(0);
    h.box.reply = { ok: false, problem: "unreachable" }; await h.after(5 * MINUTE); await h.stop(topic); await h.after(HOUR);
    assert.equal((await h.notices.read()).problem, null); assert.equal(h.sent.length, 1);
  }],
  ["R6", "a refusal stops until a test or a restart", async (h) => {
    const brand = await h.brand(); await h.agree(brand); await h.on(); await h.example(brand); await h.after(0);
    h.box.reply = { ok: false, problem: "refused" };
    await h.after(5 * MINUTE); await h.after(6 * HOUR); assert.equal(h.sent.length, 1); assert.equal((await h.notices.read()).problem, "refused");
    assert.deepEqual([(await h.notices.test()).sent, (await h.notices.read()).problem], [false, "refused"]); await refused(h.notices.test(), 429);
    h.clock.advance(10_000); h.box.reply = { ok: true };
    const tested = await h.notices.test(); assert.deepEqual([tested.sent, tested.problem, tested.notices.problem], [true, null, null]);
    await h.after(0); assert.equal(h.sent.at(-1), one("1 example to check")); assert.equal(h.sent.length, 4);
    await h.store.changeNotices((state) => ({ ...state, problem: "refused" })); h.restart(); await h.after(0); assert.equal((await h.notices.read()).problem, null);
  }],
  ["R7", "a turn-off while a message leaves stays off, and a lost claim is taken over", async (h) => {
    const brand = await h.brand(); await h.agree(brand); await h.on(); await h.example(brand); await h.after(0);
    h.box.during = async () => { h.box.during = undefined; await h.notices.change({ on: false }); };
    await h.after(5 * MINUTE); assert.equal(h.sent.length, 1); assert.equal((await h.notices.read()).state, "off");
    await h.on(); await h.store.changeNotices((state) => ({ ...state, claim: { id: "gone", at: h.clock.now().getTime(), keys: [] },
      items: Object.fromEntries(Object.keys(state.items).map((key) => [key, { seen: 0, told: false }])) }));
    await h.after(MINUTE); assert.equal(h.sent.length, 1); await h.after(MINUTE); assert.equal(h.sent.length, 2);
  }],
  ["R7", "a read that fails changes nothing", async (h) => {
    const brand = await h.brand(); await h.agree(brand); await h.on(); await h.example(brand); await h.after(0); await h.after(5 * MINUTE);
    const before = await h.store.readNotices(), { progress } = h.store;
    h.store.progress = async () => { throw Error("synthetic"); };
    await assert.rejects(h.after(HOUR)); await assert.rejects(h.on()); h.store.progress = progress;
    assert.deepEqual(await h.store.readNotices(), before); await h.after(HOUR); assert.equal(h.sent.length, 1);
  }],
  ["R5", "no title, brand or id leaves or is stored as words", async (h) => {
    const brand = await h.brand("MARKED brand"); await h.agree(brand); await h.on(); const topic = await h.example(brand, "Synthetic compression MARKED"); await h.after(0); await h.after(5 * MINUTE);
    await h.notices.test(); assert.equal(h.sent.length, 2);
    for (const text of [...h.sent, JSON.stringify(await h.notices.read())]) for (const secret of ["MARKED", brand, topic]) assert.ok(!text.includes(secret));
    assert.ok(!JSON.stringify(await h.store.readNotices()).includes("MARKED")); assert.ok(AUTOMATIC_INPUTS.length);
  }],
];
