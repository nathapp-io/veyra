import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createApp } from "../dist/app-wiring.js";
import { TOPIC_STORE } from "../dist/modules/topics/topic-store.js";

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const good = { name: "demo.png", mime: "image/png", base64: PNG.toString("base64"), approved: true, rights: "Original work" };
const scenarioList = [];
function scenario(name, fn) { scenarioList.push([name, fn]); }
const SLOTS = ["Hook", "Setup", "Change", "Result", "Takeaway", "Audio"];

let databaseUrl = null;

async function harness() {
  if (databaseUrl) process.env.VEYRA_DATABASE_URL = databaseUrl;
  else delete process.env.VEYRA_DATABASE_URL;
  const app = await createApp();
  await app.init();
  const store = app.get(TOPIC_STORE);
  const calls = [];
  for (const m of ["importMedia", "readMedia", "setMedia", "listMedia"]) {
    const orig = store[m].bind(store);
    store[m] = (...a) => { calls.push([m, ...a]); return orig(...a); };
  }
  const topicId = randomUUID();
  const rev = randomUUID();
  const inject = (method, url, payload) => app.getHttpAdapter().getInstance().inject({
    method, url, ...(payload === undefined ? {} : { payload: typeof payload === "string" ? payload : JSON.stringify(payload) }),
    headers: { "content-type": "application/json" },
  });
  return { app, store, calls, topicId, rev, inject, post: (b) => inject("POST", `/topics/${topicId}/media`, b),
    path: `/topics/${topicId}/outputs/Video/revisions/${rev}/media` };
}

async function seeded() {
  const h = await harness();
  await h.store.insert({ id: h.topicId, title: "Media", format: "Video", style: "Simple" });
  const source = { id: randomUUID(), kind: "citation", value: "Evidence" };
  await h.store.addSource(h.topicId, source);
  const claim = { id: randomUUID(), sourceId: source.id, text: "Supported", status: "open" };
  await h.store.addClaim(h.topicId, claim);
  await h.store.setClaimStatus(h.topicId, claim.id, "verified");
  const brief = await h.store.freezeBrief(h.topicId, { direction: "D", previewToken: (await h.store.readBrief(h.topicId)).previewToken });
  const saved = await h.store.saveRevision(h.topicId, "Video", { snapshotId: brief.history[0].snapshot.id, expectedHeadId: null, text: "scene" });
  h.rev = saved.history[0].revision.id;
  h.path = `/topics/${h.topicId}/outputs/Video/revisions/${h.rev}/media`;
  h.calls.length = 0;
  return h;
}

scenario("AC-1/2: valid import and each signature return metadata only", async () => {
  const h = await seeded();
  try {
    const r = await h.post(good);
    assert.equal(r.statusCode, 201, r.body);
    assert.deepEqual(r.json(), { ret: 0, data: { id: r.json().data.id, name: "demo.png", mime: "image/png", size: 8, rights: "Original work" } });
    assert.deepEqual(h.calls, [["importMedia", h.topicId, good]]);
    const wav = Buffer.concat([Buffer.from("RIFF"), Buffer.alloc(4), Buffer.from("WAVE")]);
    const cases = [
      ["image/jpeg", Buffer.from([0xff, 0xd8, 0xff, 1])], ["audio/wav", wav],
      ["video/mp4", Buffer.concat([Buffer.alloc(4), Buffer.from("ftyp")])],
    ];
    for (const [mime, bytes] of cases) {
      const res = await h.post({ ...good, name: " x ", mime, base64: bytes.toString("base64"), rights: " r " });
      assert.equal(res.statusCode, 201, res.body);
      assert.deepEqual(Object.keys(res.json().data).sort(), ["id", "mime", "name", "rights", "size"]);
      assert.equal(res.json().data.name, "x");
      assert.equal(res.json().data.rights, "r");
      assert.equal(res.json().data.size, bytes.length);
    }
  } finally { await h.app.close(); }
});

scenario("AC-3/4: size boundaries", async () => {
  const h = await seeded();
  try {
    const big = (n) => Buffer.concat([PNG, Buffer.alloc(n - 8)]).toString("base64");
    const ok = await h.post(JSON.stringify({ ...good, base64: big(10485760) }));
    assert.equal(ok.statusCode, 201, ok.body.slice(0, 200));
    assert.equal(ok.json().data.size, 10485760);
    h.calls.length = 0;
    const over = await h.post(JSON.stringify({ ...good, base64: big(10485761) }));
    assert.equal(over.statusCode, 413);
    assert.deepEqual(h.calls, []);
    // ASCII JSON + trailing whitespace isolates the wire limit from decoded size.
    const wire = JSON.stringify(good).padEnd(16 * 1024 * 1024);
    const accepted = await h.post(wire);
    assert.equal(accepted.statusCode, 201);
    assert.equal(accepted.json().data.size, PNG.length);
    h.calls.length = 0;
    assert.equal((await h.post(wire + " ")).statusCode, 413);
    assert.deepEqual(h.calls, []);
    const topic = JSON.stringify({ title: "Small", format: "Post" }).padEnd(1024 * 1024 + 1);
    assert.equal((await h.inject("POST", "/topics", topic)).statusCode, 413);
  } finally { await h.app.close(); }
});

scenario("AC-1/5/6/7/12: rejected imports never reach the store", async () => {
  const h = await seeded();
  try {
    const bad = [
      ...["", "!!!!", "iVBORw0KGgo", "iVBORw0KGgo=\n", "iVBORw0KGgp=", "iVBORw0KGg==", "iVBO Rw0KGgo="].map((base64) => ({ ...good, base64 })),
      null, [], {}, { ...good, extra: 1 }, { name: "a", mime: "image/png", base64: good.base64, approved: true },
      { ...good, name: 4 }, { ...good, approved: false }, { ...good, approved: "true" },
      { ...good, name: "  " }, { ...good, name: "a".repeat(121) }, { ...good, name: "a/b" }, { ...good, name: "a\\b" },
      { ...good, name: "a\nb" }, { ...good, name: "\tdemo.png" }, { ...good, name: "demo.png\n" }, { ...good, name: "a\0b" }, { ...good, name: "\ud800" }, { ...good, rights: "" },
      { ...good, rights: "x".repeat(501) }, { ...good, rights: "\ud800" }, { ...good, rights: "a\0" },
      { ...good, mime: "image/gif" }, { ...good, mime: "image/jpeg" },
      { ...good, mime: "audio/wav" }, { ...good, mime: "video/mp4" },
    ];
    for (const b of bad) {
      const res = await h.post(JSON.stringify(b));
      assert.equal(res.statusCode, 400, JSON.stringify(b).slice(0, 100));
    }
    assert.equal((await h.inject("POST", "/topics/bad/media", good)).statusCode, 400);
    assert.deepEqual(h.calls, []);
    assert.equal((await h.post(good)).statusCode, 201);
    assert.equal(h.calls.length, 1);
  } finally { await h.app.close(); }
});

scenario("AC-8..11: read and select through the real store", async () => {
  const h = await seeded();
  try {
    const asset = (await h.post(good)).json().data;
    h.calls.length = 0;
    const get = await h.inject("GET", `/topics/${h.topicId.toUpperCase()}/outputs/Video/revisions/${h.rev.toUpperCase()}/media`);
    assert.equal(get.statusCode, 200, get.body);
    assert.deepEqual(h.calls.map((c) => c[0]), ["readMedia", "listMedia"]);
    assert.deepEqual(h.calls[0].slice(1), [h.topicId, h.rev]);
    assert.deepEqual(h.calls[1].slice(1), [h.topicId]);
    assert.deepEqual(get.json(), { ret: 0, data: { revisionId: h.rev, assets: [asset], slots: Object.fromEntries(SLOTS.map((s) => [s, null])) } });
    h.calls.length = 0;
    const put = await h.inject("PUT", h.path, { slot: "Hook", assetId: asset.id });
    assert.equal(put.statusCode, 200, put.body);
    assert.deepEqual(h.calls.filter((c) => c[0] === "setMedia"), [["setMedia", h.topicId, h.rev, { slot: "Hook", assetId: asset.id }]]);
    assert.equal(put.json().data.slots.Hook, asset.id);
    assert.equal(put.json().ret, 0);
    const clear = await h.inject("PUT", h.path, { slot: "Hook", assetId: null });
    assert.equal(clear.statusCode, 200);
    assert.equal(clear.json().data.slots.Hook, null);
    assert.deepEqual(h.calls.filter((c) => c[0] === "setMedia")[1], ["setMedia", h.topicId, h.rev, { slot: "Hook", assetId: null }]);
    // wrong-topic style conflict leaves selections alone
    await h.inject("PUT", h.path, { slot: "Setup", assetId: asset.id });
    const conflict = await h.inject("PUT", h.path, { slot: "Audio", assetId: asset.id });
    assert.equal(conflict.statusCode, 409);
    assert.equal((await h.inject("GET", h.path)).json().data.slots.Setup, asset.id);
  } finally { await h.app.close(); }
});

scenario("AC-12: malformed UUIDs and selection bodies", async () => {
  const h = await seeded();
  try {
    h.calls.length = 0;
    const a = randomUUID();
    for (const b of [null, [], {}, { slot: "Hook" }, { slot: "Hook", assetId: a, x: 1 }, { slot: "hook", assetId: a },
      { slot: "Nope", assetId: a }, { slot: "Hook", assetId: "bad" }, { slot: "Hook", assetId: 4 }, { slot: 1, assetId: null }]) {
      assert.equal((await h.inject("PUT", h.path, b)).statusCode, 400, JSON.stringify(b));
    }
    assert.equal((await h.inject("GET", `/topics/bad/outputs/Video/revisions/${h.rev}/media`)).statusCode, 400);
    assert.equal((await h.inject("GET", `/topics/${h.topicId}/outputs/Video/revisions/bad/media`)).statusCode, 400);
    assert.equal((await h.inject("PUT", `/topics/${h.topicId}/outputs/Video/revisions/bad/media`, { slot: "Hook", assetId: null })).statusCode, 400);
    assert.deepEqual(h.calls, []);
  } finally { await h.app.close(); }
});

scenario("AC-13/14/15: null, private errors and conflict mapping", async () => {
  const h = await seeded();
  try {
    const sel = { slot: "Hook", assetId: randomUUID() };
    h.store.importMedia = async () => null; h.store.readMedia = async () => null; h.store.setMedia = async () => null;
    assert.equal((await h.post(good)).statusCode, 404);
    assert.equal((await h.inject("GET", h.path)).statusCode, 404);
    assert.equal((await h.inject("PUT", h.path, sel)).statusCode, 404);
    h.store.setMedia = async () => ({ conflict: true });
    assert.equal((await h.inject("PUT", h.path, sel)).statusCode, 409);
    const boom = async () => { throw new Error("synthetic-secret postgres://u:p@h/db"); };
    h.store.importMedia = boom; h.store.readMedia = boom; h.store.setMedia = boom;
    for (const res of [await h.post(good), await h.inject("GET", h.path), await h.inject("PUT", h.path, sel)]) {
      assert.equal(res.statusCode, 503);
      assert.equal(res.body.includes("synthetic-secret"), false);
      assert.equal(res.json().ret, -503);
    }
  } finally { await h.app.close(); }
});

export async function exerciseMediaHttp(url) {
  const old = process.env.VEYRA_DATABASE_URL;
  databaseUrl = url;
  try {
    for (const [name, fn] of scenarioList) {
      try { await fn(); } catch (error) { error.message = `${name}: ${error.message}`; throw error; }
    }
  } finally {
    if (old === undefined) delete process.env.VEYRA_DATABASE_URL;
    else process.env.VEYRA_DATABASE_URL = old;
  }
}
