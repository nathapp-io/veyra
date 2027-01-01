import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { createApp } from "../dist/app-wiring.js";
import { noticeText, quiet, topicItems } from "../dist/modules/notices/notice-rules.js";
import { malformed, telegramClient } from "../dist/modules/notices/telegram-client.js";
import { MORNING } from "./automation-cases.mjs";
import { notified, sharedNoticeCases } from "./notice-cases.mjs";
import { openStorage } from "./storage-context.mjs";

const clockAt = (time) => ({ now: () => new Date(time), advance: (ms) => { time += ms; } });
const TOKEN = "123456:" + "synthetic-MARKED-token_".padEnd(35, "x"), env = { VEYRA_TELEGRAM_BOT_TOKEN: TOKEN, VEYRA_TELEGRAM_CHAT_ID: "4242" };

for (const [rule, name, scenario] of sharedNoticeCases)
  test(`${rule} ${name} in memory`, async (t) => {
    const clock = clockAt(MORNING), store = await openStorage(null, { defer: (fn) => t.after(fn) }, { now: clock.now });
    await scenario(notified(store, clock), notified(store, clock));
  });

test("R3 the server and the Review page agree on every shared row", () => {
  const rows = JSON.parse(readFileSync(new URL("../../../packages/contracts/test/waiting-rows.json", import.meta.url), "utf8"));
  assert.ok(rows.length > 15);
  for (const { name, format, row, notices } of rows) assert.deepEqual(topicItems(format, { id: "t", ...row }).map(({ kind }) => kind), notices, name);
});
test("R3 a draft keeps its key while narration moves on", () => {
  const row = (mark, status = "running") => topicItems("Both", { id: "t", Post: null, Video: null, run: { status, post: true, video: true, mark } }).map(({ key }) => key);
  assert.deepEqual(row("3.9"), ["draft|t|Post3"]); assert.deepEqual(row("3.20"), row("3.9")); assert.deepEqual(row("3.30", "review"), ["draft|t|Post3", "draft|t|Video3"]); assert.notDeepEqual(row("4.1"), row("3.9"));
});
test("R4 quiet hours follow Malaysia", () => {
  for (const [time, expected] of [["13:59", false], ["14:00", true], ["23:59", true], ["00:00", false]]) assert.equal(quiet(Date.parse(`2026-01-04T${time}:00Z`)), expected, time);
});
test("R5 a message counts topics and uses fixed words", () => {
  const item = (kind, subject) => ({ kind, subject });
  assert.equal(noticeText([item("draft", "a"), item("draft", "a"), item("draft", "b"), item("cut", "a"), item("stopped", "c"), item("paused", "x"), item("paused", "y")]),
    "Veyra is waiting for you\n2 drafts to read\n1 stopped draft\n1 cut to review\nAutomatic work is paused\n\nOpen Review in Veyra");
});
test("R1 only a whole token and a private chat count as set up", () => {
  assert.ok(telegramClient(env)); assert.deepEqual(malformed({}), []);
  for (const [name, values] of [["VEYRA_TELEGRAM_BOT_TOKEN", ["short", TOKEN + "/../x", TOKEN + "\n", "MARKED"]], ["VEYRA_TELEGRAM_CHAT_ID", ["-100123", "@channel", "0", "1.5"]]])
    for (const value of values) { const bad = { ...env, [name]: value }; assert.equal(telegramClient(bad), null, value); assert.deepEqual(malformed(bad), [name]); }
  assert.equal(telegramClient({ VEYRA_TELEGRAM_BOT_TOKEN: TOKEN }), null);
});
test("R5 and R6 the client sends one request and turns every outcome into an answer", async (t) => {
  let reply; const seen = [];
  const server = createServer((request, response) => { let body = ""; request.on("data", (part) => body += part).on("end", () => { seen.push({ url: request.url, method: request.method, body: JSON.parse(body) }); reply(response); }); });
  await new Promise((done) => server.listen(0, "127.0.0.1", done)); t.after(() => { server.closeAllConnections(); server.close(); });
  const asked = [], local = (url, init) => { asked.push([String(url), init.redirect]); return fetch(String(url).replace("https://api.telegram.org", "http://127.0.0.1:" + server.address().port), init); };
  const client = telegramClient(env, local), answer = (status, body, headers = {}) => { reply = (r) => { r.writeHead(status, headers); r.end(typeof body === "string" ? body : JSON.stringify(body)); }; return client.send("Hello"); };
  assert.deepEqual(await answer(200, { ok: true }), { ok: true });
  assert.deepEqual(seen, [{ url: `/bot${TOKEN}/sendMessage`, method: "POST", body: { chat_id: "4242", text: "Hello" } }]);
  assert.deepEqual(asked[0], [`https://api.telegram.org/bot${TOKEN}/sendMessage`, "error"]);
  const unreachable = { ok: false, problem: "unreachable" };
  for (const status of [400, 401, 403, 404]) assert.deepEqual(await answer(status, { ok: false }), { ok: false, problem: "refused" });
  for (const [status, body] of [[500, "<html>"], [200, "<html>"], [200, { ok: false }], [429, "x"], [429, { parameters: { retry_after: -5 } }], [429, { parameters: { retry_after: "soon" } }]]) assert.deepEqual(await answer(status, body), unreachable, status + String(body));
  assert.deepEqual(await answer(429, { parameters: { retry_after: 30 } }), { ...unreachable, after: 30_000 });
  const count = seen.length; assert.deepEqual(await answer(302, "", { location: "/elsewhere" }), unreachable); assert.equal(seen.length, count + 1);
  reply = () => {}; assert.deepEqual(await telegramClient(env, local, 300).send("Hello"), unreachable);
});
test("the routes hold no secret, and nothing is asked without them", async (t) => {
  delete process.env.VEYRA_DATABASE_URL; const real = globalThis.fetch; let app, status = 200;
  const start = async (values) => { await app?.close(); for (const name of Object.keys(env)) delete process.env[name]; Object.assign(process.env, values); app = await createApp(); await app.init(); };
  const call = async (method, url, payload) => { const r = await app.getHttpAdapter().getInstance().inject({ method, url, payload }); return [r.statusCode, r.json().data, r.body]; };
  t.after(async () => { globalThis.fetch = real; await app.close(); for (const name of Object.keys(env)) delete process.env[name]; });
  const calls = []; globalThis.fetch = async (url) => { calls.push(String(url)); if (status === 0) throw Error("failed " + url); return Response.json({ ok: status === 200 }, { status }); };
  await start({}); assert.equal((await call("GET", "/notices"))[1].state, "unset");
  assert.equal((await call("PUT", "/notices", { on: true, confirmed: true }))[0], 409); assert.equal((await call("POST", "/notices/test"))[0], 409); assert.equal((await call("PUT", "/notices", { on: 1 }))[0], 400);
  await start({ ...env, VEYRA_TELEGRAM_CHAT_ID: "-100777" }); assert.equal((await call("GET", "/notices"))[1].state, "unset");
  await start(env); const bodies = [];
  for (const [method, url, body, want] of [["GET", "/notices", undefined, 200], ["PUT", "/notices", { on: true, confirmed: true }, 200], ["POST", "/notices/test", undefined, 200], ["POST", "/notices/test", undefined, 429], ["PUT", "/notices", { on: false }, 200]]) {
    const [code, , text] = await call(method, url, body); assert.equal(code, want, method + url); bodies.push(text); }
  assert.equal(calls.length, 1);
  for (status of [0, 401]) { await start(env); const [, data, text] = await call("POST", "/notices/test"); assert.equal(data.sent, false); bodies.push(text); }
  assert.ok(!bodies.join("").includes("MARKED")); assert.ok(!bodies.join("").includes("4242"));
  const rules = await (await import("../../web/next.config.mjs")).default.rewrites(); for (const path of ["/api/notices", "/api/notices/test"]) assert.ok(rules.some((r) => r.source === path), path);
});
test("R7 the log names a setting and a failure, never a value", () => {
  const script = `globalThis.fetch = async (url) => { throw Error("failed " + url); };
    const { createApp } = await import(${JSON.stringify(new URL("../dist/app-wiring.js", import.meta.url).href)}); const { NoticesService } = await import(${JSON.stringify(new URL("../dist/modules/notices/notices.service.js", import.meta.url).href)});
    const { TOPIC_STORE } = await import(${JSON.stringify(new URL("../dist/modules/topics/topic-store.js", import.meta.url).href)});
    const app = await createApp(); await app.init(); const notices = app.get(NoticesService), store = app.get(TOPIC_STORE);
    if ((await notices.read()).state === "off") { await notices.change({ on: true, confirmed: true });
      store.progress = async () => [{ id: "t", run: { status: "blocked", post: false, video: false, example: true, mark: "1.1" } }]; store.list = async () => [{ id: "t", format: "Post", title: "MARKED" }];
      await notices.tick(); await store.changeNotices((s) => ({ ...s, items: Object.fromEntries(Object.keys(s.items).map((k) => [k, { seen: 0, told: false }])) }));
      const day = Date.parse("2026-01-05T04:00:00Z"); notices.now = () => day; await notices.tick(); console.log("PROBLEM " + (await notices.read()).problem); }
    await app.close(); process.exit(0);`;
  const run = (extra) => { const { VEYRA_DATABASE_URL, ...rest } = process.env, r = spawnSync(process.execPath, ["--input-type=module", "-e", script], { env: { ...rest, ...env, ...extra }, encoding: "utf8", timeout: 20_000 }); return r.stdout + r.stderr; };
  const sent = run({}); assert.match(sent, /PROBLEM unreachable/); assert.match(sent, /Telegram notice not sent: unreachable/); assert.ok(!sent.includes("MARKED"));
  const bad = run({ VEYRA_TELEGRAM_CHAT_ID: "-100777" }); assert.match(bad, /VEYRA_TELEGRAM_CHAT_ID is not usable/); assert.ok(!bad.includes("100777") && !bad.includes("MARKED"));
});
