// SPEC-033: what stands between a planned post and its network. Synthetic data only.
import test from "node:test";
import assert from "node:assert/strict";
import { createApp } from "../dist/app-wiring.js";
import { TOPIC_STORE } from "../dist/modules/topics/topic-store.js";
import { StudioRunner } from "../dist/modules/topics/studio-runner.js";
import { archive, recover } from "../dist/modules/social/archive.js";
import { changeBoard, emptyBoard } from "../dist/modules/social/board.js";
import { dispatchDue } from "../dist/modules/social/dispatch.js";
import { deliver } from "../dist/modules/social/providers.js";
import { NETWORKS, hashtags, mentions } from "../dist/modules/social/caption-limits.js";
import { alike, captionCheck, factCheck, leftoverCheck, limitChecks, missingWords, prepare } from "../dist/modules/social/ready-rules.js";
import { mediaOf, readyPosts, sendGate } from "../dist/modules/social/ready.js";
import { xConflict } from "../dist/modules/social/providers.js";
import { captionNote } from "../../web/app/social/caption-length.ts";
import { reviewFixture } from "./studio-review-cases.mjs";
import { newBrand } from "./brand-store-cases.mjs";
for (const name of ["VEYRA_DATABASE_URL", "VEYRA_SOCIAL_OWNER_KEY", "VEYRA_SOCIAL_LIVE"]) delete process.env[name];

const soon = (days = 1) => new Date(Date.now() + days * 86_400_000).toISOString();
const result = (checks, name) => checks.find(({ check }) => check === name)?.result;
const texts = (checks, name) => checks.find(({ check }) => check === name)?.text;
const edit = { ratio: "original", fit: "contain", start: 0, end: 0, cover: 0 };

test("R2 lengths count as the composer counts them", () => {
  const samples = ["", "a".repeat(280), "a".repeat(281), "茶".repeat(140), "茶".repeat(141), "👩‍👩‍👧‍👦", "🇲🇾👍🏽", "e\u0301", "https://example.com/" + "a".repeat(200), "看https://example.com/abc。", "example.com now", "zip.The", "a".repeat(2200), "a".repeat(2201), "👍".repeat(1101), "#a #b #c #d #e #f", "“quoted” — ½"];
  for (const network of ["x", "instagram", "tiktok", "facebook"]) for (const text of samples) {
    const shown = captionNote(network, text).note;
    assert.equal(String(NETWORKS[network].size(text)), shown.match(/^\d+/)[0], network + text.slice(0, 20));
    assert.equal(limitChecks(network, text)[0].result !== "fine", /Too long/.test(shown), network + text.slice(0, 20));
  }
});
test("R2 only Instagram's documented limits are a fix", () => {
  const tags = (n) => Array.from({ length: n }, (_, i) => "#tag" + i).join(" "), names = (n) => Array.from({ length: n }, (_, i) => "@name" + i).join(" ");
  const of = (network, text, name) => result(limitChecks(network, text), name);
  assert.deepEqual([2200, 2201].map((n) => of("instagram", "a".repeat(n), "length")), ["fine", "fix"]);
  assert.deepEqual([of("x", "a".repeat(281), "length"), of("tiktok", "a".repeat(2201), "length"), of("facebook", "a".repeat(9000), "length")], ["look", "look", "fine"]);
  assert.deepEqual([5, 6, 30, 31].map((n) => of("instagram", tags(n), "hashtags")), ["fine", "look", "look", "fix"]); assert.equal(of("x", tags(31), "hashtags"), undefined);
  assert.deepEqual([20, 21].map((n) => of("instagram", names(n), "mentions")), ["fine", "fix"]);
  assert.equal(mentions("mail me@example.com or @a.b, @c. and https://x.com/@d"), 2); assert.equal(mentions("感谢@mint和@basil"), 2); assert.equal(hashtags("#1 #2026年 C# #薄荷"), 2);
});
test("R2 leftovers are found and ordinary captions are not", () => {
  for (const text of ["**Bold** words", "Line\n## Heading", "See [the guide](https://a.co)", "Use `code` here", "__Strong__ tea", "TODO add price", "Ask [link] today", "At {{time}}", "See [insert photo here]", "Lorem ipsum", "**a*b**"]) assert.equal(leftoverCheck(text).result, "look", text);
  for (const text of ["5 * 4 * 3", "#mint tea", "Mint * tea", "Todo el mundo", "todo listo", "snake_case__name", "[Update] New hours", "- One\n- Two", "I ♥ C#", "薄荷茶 #薄荷", "**", "a ** b ** c"]) assert.equal(leftoverCheck(text).result, "fine", text);
});
test("R2 long and odd captions are judged quickly", () => {
  for (const part of ["{", "[", "*", "_", "`", "#", "@a", "** a", "**a*", "[a](", "@a.", "# ", "{{ a"]) { const text = part.repeat(Math.floor(10_000 / part.length)), began = performance.now(); leftoverCheck(text); mentions(text); hashtags(text); assert.ok(performance.now() - began < 150, part); }
});
test("R2 facts use the version rules", () => {
  assert.equal(factCheck("RM18.00 from 8.30am, January", "RM18 dari 8:30, 1月").result, "fine");
  assert.match(factCheck("Save 20%", "Save 30% at https://b.co").text, /30, https:\/\/b\.co/);
});
test("R2 similar texts are the ones the X rule stops", () => {
  const base = "Grow mint at home in a small pot with morning sun and water it twice a week";
  for (const other of [base, base + " #mint", base.toUpperCase(), "Basil needs warmth and a bright window all year", "", "ab", "在家种薄荷很容易", base.slice(0, 40)]) assert.equal(alike(prepare(base), prepare(other)), xConflict(base, [other]), other);
  assert.equal(alike(prepare("😀"), prepare("🎉")), false, "two captions without words are not the same");
});
test("R2 captions are compared word by word", () => {
  const vtt = (text) => `WEBVTT\n\n1\n00:00.000 --> 00:02.000 line:80%\n${text}\n\n00:02.000 --> 00:04.000\n<b>so zip</b> once &amp; stop\n`;
  assert.deepEqual(missingWords(["It’s RAM, not 4,217 disks.", "So zip once & stop"], vtt("it's ram not 4,217 disks")), []);
  assert.deepEqual(missingWords(["zip zip once more"], vtt("first")), ["zip", "more"]); assert.deepEqual(missingWords(["在家种茶"], vtt("在家种")), ["茶"]);
  assert.deepEqual([captionCheck(["so zip"], vtt(""), false), captionCheck(["no tea"], vtt(""), false), captionCheck(["no tea"], vtt(""), true), captionCheck(["a"], null, false), captionCheck(null, vtt(""), false)].map(({ result }) => result), ["fine", "look", "unknown", "look", "unknown"]);
});
test("R5 only Instagram receives the label, and nothing goes out without it", async () => {
  const sent = [], send = (body) => async (request) => { sent.push(new URLSearchParams(request.body)); return body; };
  const input = { platform: "instagram", nativeId: "12", token: "t", text: "Tea", mediaUrl: "https://media.example/a.mp4" };
  await deliver(input, send({ status: 200, body: { id: "5" } })); assert.equal(sent[0].has("is_ai_generated"), false);
  await deliver({ ...input, aiLabel: true }, send({ status: 200, body: { id: "5" } })); assert.equal(sent[1].get("is_ai_generated"), "true");
  assert.equal((await deliver({ ...input, aiLabel: true }, send({ status: 400, body: {} }))).status, "failed"); assert.equal(sent.length, 3); assert.ok(sent[2].has("is_ai_generated"));
  for (const platform of ["x", "facebook"]) assert.equal((await deliver({ platform, nativeId: "12", token: "t", text: "Tea", aiLabel: true }, send({}))).status, "failed"); assert.equal(sent.length, 3);
});

async function setup(t) {
  const app = await createApp(); t.mock.method(app.get(StudioRunner), "onModuleInit", () => {}); await app.init(); t.after(() => app.close());
  const store = app.get(TOPIC_STORE), api = app.getHttpAdapter().getInstance();
  const post = async (url, payload) => (await api.inject({ method: "POST", url, payload })).json(), read = async () => (await api.inject("/social")).json().data;
  const change = async (c) => post("/social", { version: (await read()).version, change: c });
  const ready = async () => { const r = await api.inject("/social/ready"); assert.equal(r.statusCode, 200); return r.json().data; };
  await change({ op: "brand", name: "Garden" });
  for (const network of ["instagram", "facebook", "tiktok", "x"]) await change({ op: "account", brand: "Garden", network, name: "Test " + network, language: "English" });
  const { accounts } = await read(), of = (network) => accounts.find((a) => a.network === network).id;
  const plan = async (network, text, extra = {}) => { const r = await change({ op: "plan", title: "Tea", variants: [{ account: of(network), text, at: soon() }], schedule: false, ...extra }); assert.equal(r.ret, 0, r.message); return r.data.posts[0]; };
  return { api, store, post, read, change, ready, plan, one: async (id) => (await ready()).find((r) => r.id === id) };
}
async function video(t, settings = edit) {
  const s = await setup(t), h = await reviewFixture(s.store); await h.save(); await h.approve(); await h.approveCut();
  const p = await s.plan("instagram", "Tea", { video: { topic: h.topic.id } });
  const cutFor = async (e) => (await s.post("/social/video", { id: p.id, edit: e })).data.cut;
  const cut = await cutFor(settings); assert.equal((await s.change({ op: "approveVideo", id: p.id, confirmed: true, cut })).ret, 0);
  return { ...s, h, id: p.id, cut, topic: h.topic.id };
}

test("R1 a clean post is ready, and a closed one has no list", async (t) => {
  const { plan, one, change, ready } = await setup(t), p = await plan("x", "Mint grows well in shade");
  const { checks, media } = await one(p.id); assert.equal(media, null); assert.equal(result(checks, "source"), "look"); assert.equal(result(checks, "label"), undefined);
  assert.ok(checks.filter(({ check }) => check !== "source").every(({ result }) => result === "fine"));
  await change({ op: "cancel", ids: [p.id] }); assert.deepEqual(await ready(), []);
});
test("R2 a caption edited after approval is compared with its source and brand", async (t) => {
  const { plan, one, store, change } = await setup(t), h = await reviewFixture(store); await h.save(); await h.approve();
  const titled = await plan("tiktok", "Save 47%", { title: "Save 47%", source: { topic: h.topic.id, kind: "Post", revision: (await store.readRevisions(h.topic.id, "Post")).history[0].revision.id } }); assert.match(texts((await one(titled.id)).checks, "facts"), /47/);
  await store.createBrand({ ...newBrand("garden"), avoidWords: ["cheap"] });
  const view = await store.readRevisions(h.topic.id, "Post"), { id: revision, text } = view.history[0].revision;
  const p = await plan("facebook", text, { source: { topic: h.topic.id, kind: "Post", revision } });
  const clean = (await one(p.id)).checks; assert.ok(clean.every(({ result }) => result === "fine"), JSON.stringify(clean));
  await change({ op: "edit", id: p.id, text: text + "\nA cheap 47% **deal** TODO", at: soon() });
  const { checks } = await one(p.id); assert.match(texts(checks, "facts"), /47/, "the title is not a source"); assert.match(texts(checks, "avoided"), /cheap/); assert.match(texts(checks, "leftovers"), /\*\*.*TODO/); assert.equal(checks.filter(({ result }) => result !== "fine").length, 3);
  await store.updateTopic?.(h.topic.id, { archived: true }); const again = (await one(p.id)).checks; assert.ok(["fix", "fine"].includes(result(again, "source")));
});
test("R2 repeats count one account, and every account of X", async (t) => {
  const { plan, one, change } = await setup(t), same = "Mint grows well in shade and likes damp soil";
  const a = await plan("instagram", same), b = await plan("facebook", same); assert.equal(result((await one(a.id)).checks, "repeats"), "fine");
  await plan("instagram", same + "!", { variants: [{ account: a.account, text: same + "!", at: soon(92) }] }); assert.equal(result((await one(a.id)).checks, "repeats"), "fine", "91 days apart");
  await plan("instagram", same + "?", { variants: [{ account: a.account, text: same + "?", at: soon(90) }] }); assert.match(texts((await one(a.id)).checks, "repeats"), /^Another post/);
  await change({ op: "account", brand: "Garden", network: "x", name: "Second", language: "English" });
  const x = await plan("x", same), y = (await change({ op: "plan", title: "Tea", variants: [{ account: (await change({ op: "group", brand: "Garden", name: "g", ids: [x.account] })).data.accounts.at(-1).id, text: same, at: soon() }], schedule: false })).data.posts[0];
  assert.equal(result((await one(x.id)).checks, "repeats"), "look"); assert.equal(result((await one(y.id)).checks, "repeats"), "look"); assert.ok(b.id);
});
test("R4 a video with Veyra's voice starts labeled, and switching it off needs a reason", async (t) => {
  const { one, change, read, id, cut, store } = await video(t);
  const { media, checks } = await one(id); assert.deepEqual(media, { of: "cut:" + cut.digest, kind: "video", origin: "made", label: "on" }); assert.equal(result(checks, "label"), "fine"); assert.match(texts(checks, "captions"), /lack words of the script/, "the fixture's captions are not its script");
  for (const bad of [{ on: false }, { on: false, reason: "  " }, { on: false, reason: "x".repeat(201) }, { on: true, reason: "no" }, { on: "no", reason: "a" }, { on: false, reason: "a", of: "cut:other" }, { on: false, reason: "a", of: "" }]) assert.notEqual((await change({ op: "label", id, of: media.of, ...bad })).ret, 0, JSON.stringify(bad));
  assert.equal((await change({ op: "label", id, of: media.of, on: false, reason: " Stylized drawing " })).ret, 0);
  const off = await one(id); assert.deepEqual([off.media.label, off.media.reason, result(off.checks, "label")], ["off", "Stylized drawing", "look"]);
  const saved = (await read()).posts.find((p) => p.id === id); assert.match(saved.history.at(-1).action, /AI label off · Stylized drawing/);
  assert.notEqual((await change({ op: "describe", id, of: media.of, text: "A cup" })).ret, 0);
  assert.equal((await sendGate(store, saved, "instagram")).label, false); assert.equal((await change({ op: "label", id, of: media.of, on: true })).ret, 0); assert.equal((await one(id)).media.reason, undefined);
});
test("R4 another cut starts the setting again, and a stale one is unknown", async (t) => {
  const { one, change, read, id, cut, h, store, topic, plan } = await video(t);
  await change({ op: "label", id, of: "cut:" + cut.digest, on: false, reason: "Drawing" });
  assert.equal((await change({ op: "approveVideo", id, confirmed: true, cut: { ...cut, cover: 1 } })).ret, 0);
  const again = (await read()).posts.find((p) => p.id === id); assert.equal(again.label, undefined); assert.equal((await one(id)).media.label, "on");
  const moved = { ...again, label: { of: "cut:" + "0".repeat(64), on: false, reason: "Old" } }; assert.equal((await mediaOf(store, moved)).label, "on");
  const other = await plan("facebook", "Basil tea", { source: { topic: topic, kind: "Post", revision: (await store.readRevisions(topic, "Post")).history[0].revision.id } });
  store.readPreview = async () => { throw Error("synthetic"); };
  const broken = await one(id); assert.equal(broken.media, null); assert.deepEqual([result(broken.checks, "label"), result(broken.checks, "source"), result(broken.checks, "length")], ["unknown", "unknown", "fine"]); assert.match((await sendGate(store, again, "instagram")).problem, /not known/);
  assert.equal(result((await one(other.id)).checks, "source"), "fine", "one unreadable source stays on its own post"); assert.ok(h && topic);
});
test("R4 the same video rendered again keeps its choice, and another one does not", async (t) => {
  const { store, topic, cut } = await video(t); let job = "j1", bytes = "one"; const head = { revision: cut.revision };
  const fake = { readRevisions: store.readRevisions.bind(store), list: () => store.list(), listMedia: async () => [], listBrands: async () => [], readCutReview: async () => ({ canExport: true }),
    readPreview: async () => ({ lastReady: { id: job, soundtrack: { kind: "silent" }, visuals: [] } }), exportCut: async () => Buffer.from(bytes) };
  const p = { id: "p", account: "a", text: "Tea", at: soon(), state: "scheduled", source: { topic, kind: "Video", revision: head.revision }, metrics: [], history: [] };
  const first = await mediaOf(fake, p); assert.equal(first.label, "undecided"); p.label = { of: first.of, on: true };
  job = "j2"; assert.deepEqual(await sendGate(fake, p, "instagram"), { problem: null, label: true }); job = "j3"; bytes = "two"; assert.equal((await mediaOf(fake, p)).label, "undecided");
});
test("R3 and R4 the gate passes only what it can label", async (t) => {
  const { read, id, store } = await video(t), p = (await read()).posts.find((p) => p.id === id);
  assert.deepEqual(await sendGate(store, p, "instagram"), { problem: null, label: true });
  for (const network of ["x", "facebook"]) assert.match((await sendGate(store, p, network)).problem, /cannot receive/);
  assert.match((await sendGate(store, { ...p, text: "a".repeat(2201) }, "instagram")).problem, /2201 of 2200/);
  assert.deepEqual(await sendGate(store, { ...p, production: undefined, source: { topic: "t", kind: "Post", revision: "r" }, text: "a".repeat(9000) }, "x"), { problem: null, label: false });
});
test("R4 and R6 an imported image asks about AI and needs a description, which a copy keeps", async (t) => {
  const { store, plan, one, change, read } = await setup(t), h = await reviewFixture(store); await h.save(); await h.approve();
  const image = (await store.listMedia(h.topic.id)).find((a) => a.mime === "image/png"), attachment = { topic: h.topic.id, asset: image.id }, of = "file:" + h.topic.id + ":" + image.id;
  const p = await plan("instagram", "Tea", { attachment }); let now = await one(p.id);
  assert.deepEqual(now.media, { of, kind: "image", origin: "unknown", label: "undecided" }); assert.deepEqual([result(now.checks, "label"), result(now.checks, "description")], ["look", "look"]);
  assert.equal((await change({ op: "label", id: p.id, of, on: false })).ret, 0, "no reason is needed here"); assert.notEqual((await change({ op: "describe", id: p.id, of, text: "茶".repeat(1001) })).ret, 0);
  assert.equal((await change({ op: "describe", id: p.id, of, text: "茶".repeat(1000) })).ret, 0); now = await one(p.id); assert.deepEqual([result(now.checks, "label"), result(now.checks, "description"), now.media.label], ["fine", "fine", "off"]);
  await change({ op: "describe", id: p.id, of, text: null }); assert.equal((await one(p.id)).media.alt, null); await change({ op: "describe", id: p.id, of, text: "" }); assert.equal("alt" in (await one(p.id)).media, false);
  const copy = await plan("facebook", "Tea two", { attachment, alt: "A cup of tea" }); assert.deepEqual(copy.alt, { of, text: "A cup of tea" }); assert.equal((await one(copy.id)).media.label, "undecided");
  const board = await read(); for (const key of ["stale", "durable", "live", "productionTitles", "model"]) delete board[key];
  const restored = recover(JSON.parse(JSON.stringify(archive(board, () => undefined)))); assert.deepEqual(restored.posts.find((q) => q.id === copy.id).alt, copy.alt); assert.equal(restored.posts.find((q) => q.id === p.id).label.on, false);
  for (const bad of [{ label: { of, on: "yes" } }, { label: { of: "<b>", on: true } }, { label: { of, on: true, reason: "x" } }, { alt: { of, text: "a".repeat(1001) } }, { alt: { of, text: 1 } }, { label: { of, on: true, more: 1 } }]) assert.throws(() => archive({ ...board, posts: [{ ...copy, ...bad }] }, () => undefined), JSON.stringify(bad));
});
test("R4 a new label choice withdraws a queued approval and keeps the reminder", () => {
  let b = changeBoard(emptyBoard(), { op: "brand", name: "A" }); b = changeBoard(b, { op: "account", brand: "A", network: "instagram", name: "a", language: "English" });
  b = changeBoard(b, { op: "plan", title: "T", variants: [{ account: b.accounts[0].id, text: "T", at: soon() }], schedule: true }); const id = b.posts[0].id;
  b.posts[0].dispatch = { state: "queued" }; b = changeBoard(b, { op: "label", id, of: "cut:1", on: true }); assert.equal(b.posts[0].dispatch, undefined); assert.equal(b.posts[0].state, "scheduled");
  b.posts[0].dispatch = { state: "sending" }; assert.throws(() => changeBoard(b, { op: "label", id, of: "cut:1", on: false }));
});
test("R3 a queued post that stopped passing is held before anything is sent", async () => {
  const at = new Date(Date.now() - 1000).toISOString(), make = () => ({ version: 1, brands: ["A"], inbox: [], accounts: [{ id: "a", brand: "A", network: "instagram", name: "a", language: "English", paused: false }],
    posts: [{ id: "p", plan: "p", title: "T", account: "a", text: "T", at, state: "scheduled", metrics: [], history: [], dispatch: { approval: "x", generation: "g", identity: "12", state: "queued", media: "https://m.example/a.mp4", next: at, attempt: "", tries: 0 } }] });
  const run = async (gate, label) => { let b = make(); b.posts[0].dispatch.label = label; const sent = []; const store = { read: async () => structuredClone(b), save: async (next) => { b = structuredClone(next); } };
    await dispatchDue(store, async () => ({ nativeId: "12", token: "t", generation: "g", expiresAt: Date.now() + 1e6 }), async () => true, async (r) => { sent.push(r.body); return { status: 400, body: {} }; }, 0, () => true, gate); return { post: b.posts[0], sent }; };
  const held = await run(async () => ({ problem: "Too long.", label: false })); assert.deepEqual(held.sent, []); assert.equal(held.post.state, "paused"); assert.equal(held.post.dispatch, undefined); assert.match(held.post.history.at(-1).action, /Not ready to post: Too long/);
  const refused = await run(async () => ({ problem: null, label: true })); assert.equal(refused.sent.length, 1); assert.match(refused.sent[0], /is_ai_generated=true/); assert.equal(refused.post.state, "paused");
  for (const [approved, now] of [[true, false], [false, true]]) { const moved = await run(async () => ({ problem: null, label: now }), approved); assert.deepEqual(moved.sent, []); assert.match(moved.post.history.at(-1).action, /AI label changed/); }
  assert.equal((await run(async () => ({ problem: null, label: true }), true)).sent.length, 1);
});
test("R7 one unreadable post hides no other, and the log holds no text", async (t) => {
  const { store, read, plan, h } = { ...(await video(t)) }, { Logger } = await import("@nestjs/common"), lines = []; t.mock.method(Logger.prototype, "warn", (line) => lines.push(line));
  await plan("facebook", "MARKED words"); const board = await read(), calls = []; const { readRevisions } = store;
  store.readRevisions = async (...args) => { calls.push(args[1]); if (args[1] === "Video") throw Error("MARKED"); return readRevisions.apply(store, args); }; store.listBrands = async () => { throw Error("MARKED"); };
  const rows = await readyPosts(store, board, { stale: [], unread: [] }); assert.equal(rows.length, 2); assert.ok(rows.every(({ checks }) => result(checks, "avoided") === "unknown")); assert.equal(result(rows.find((r) => r.media).checks, "facts"), "unknown");
  assert.equal(lines.length, 1); assert.doesNotMatch(lines[0], /MARKED/); assert.ok(h);
});
test("R7 many posts of one source read it once", async (t) => {
  const { store, read, id } = await video(t), board = await read(), p = board.posts.find((q) => q.id === id); let reads = 0; const { exportCut } = store; store.exportCut = (...args) => { reads++; return exportCut.apply(store, args); };
  let late = 0, last = performance.now(); const beat = setInterval(() => { const now = performance.now(); late = Math.max(late, now - last); last = now; }, 5); t.after(() => clearInterval(beat));
  const began = Date.now(), rows = await readyPosts(store, { ...board, posts: Array.from({ length: 500 }, (_, i) => ({ ...p, id: "p" + i, text: "Synthetic caption number " + i + " about " + "tea ".repeat(100) + i * 7 })) }, { stale: [], unread: [] });
  assert.equal(rows.length, 500); assert.equal(reads, 1); assert.ok(Date.now() - began < 10_000, "took " + (Date.now() - began)); assert.ok(late < 500, "held up the server for " + late);
});
test("R2 hundreds of long posts are compared without holding up the server", async () => {
  const words = Array.from({ length: 400 }, (_, i) => "w" + (i * 7919 % 997).toString(36)), caption = (seed, length) => Array.from({ length: length / 5 }, (_, i) => words[(seed * 31 + i * (seed % 13 + 1)) % words.length]).join(" ");
  const store = { listBrands: async () => [] }, board = (length) => ({ accounts: [{ id: "a", network: "x", brand: "A" }], posts: Array.from({ length: 500 }, (_, i) => ({ id: "p" + i, account: "a", at: soon(1 + i / 10), state: "draft", text: caption(i, length) })) });
  for (const length of [600, 9000]) { let late = 0, last = performance.now(); const beat = setInterval(() => { const now = performance.now(); late = Math.max(late, now - last); last = now; }, 5);
    const began = performance.now(), rows = await readyPosts(store, board(length), { stale: [], unread: [] }); clearInterval(beat); console.log(`# ${length} characters: ${Math.round(performance.now() - began)} ms, longest wait ${Math.round(late)} ms`); assert.equal(rows.length, 500); assert.ok(performance.now() - began < 20_000); assert.ok(late < 800, "held up for " + late); }
});
