import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { createApp } from "../dist/app-wiring.js";
import { TOPIC_STORE } from "../dist/modules/topics/topic-store.js";
import { brandFields } from "./brand-store-cases.mjs";

const SECRET = "Private voice of the synthetic brand";
const body = (name, extra = {}) => ({ name, ...brandFields(extra) });

async function app(t) {
  const old = process.env.VEYRA_DATABASE_URL;
  delete process.env.VEYRA_DATABASE_URL;
  const nest = await createApp();
  t.after(async () => { await nest.close(); if (old !== undefined) process.env.VEYRA_DATABASE_URL = old; });
  await nest.init();
  const server = nest.getHttpAdapter().getInstance();
  await server.ready();
  const send = async (method, url, payload) => {
    const r = await server.inject({ method, url, ...(payload === undefined ? {} : { payload }) });
    return { status: r.statusCode, data: r.json().data, body: r.body, headers: r.headers };
  };
  return { send, store: nest.get(TOPIC_STORE) };
}

test("R6 the four brand routes create, list, save and delete", async (t) => {
  const { send } = await app(t);
  assert.deepEqual((await send("GET", "/brands")).data, []);
  const made = await send("POST", "/brands", body(" Synthetic "));
  assert.equal(made.status, 201);
  assert.deepEqual(made.data, { id: made.data.id, name: "Synthetic", revision: 1, ...brandFields(), topics: 0 });
  const saved = await send("PUT", `/brands/${made.data.id}`, { revision: 1, ...brandFields({ voice: "Bold." }) });
  assert.equal(saved.status, 200);
  assert.deepEqual(saved.data, { ...made.data, revision: 2, voice: "Bold." });
  const list = await send("GET", "/brands");
  assert.deepEqual(list.data, [saved.data]);
  assert.equal(list.headers["cache-control"], "no-store");
  assert.equal((await send("DELETE", `/brands/${made.data.id}`)).status, 200);
  assert.deepEqual((await send("GET", "/brands")).data, []);
});

test("R6 refusals name no profile text", async (t) => {
  const { send } = await app(t);
  const made = (await send("POST", "/brands", body("Synthetic", { voice: SECRET }))).data;
  const edit = { revision: 1, ...brandFields({ voice: SECRET }) };
  const cases = [
    [400, "POST", "/brands", { ...body("Other", { voice: SECRET }), extra: SECRET }],
    [400, "POST", "/brands", body("Other", { voice: SECRET.repeat(30) })],
    [409, "POST", "/brands", body("SYNTHETIC", { voice: SECRET })],
    [400, "PUT", `/brands/${made.id}`, { ...edit, name: SECRET }],
    [409, "PUT", `/brands/${made.id}`, { ...edit, revision: 9 }],
    [400, "PUT", "/brands/nope", edit],
    [404, "PUT", `/brands/${randomUUID()}`, edit],
    [400, "DELETE", "/brands/nope", undefined],
    [404, "DELETE", `/brands/${randomUUID()}`, undefined],
  ];
  for (const [status, method, url, payload] of cases) {
    const r = await send(method, url, payload);
    assert.equal(r.status, status, `${method} ${url}`);
    assert.doesNotMatch(r.body, /Private voice/);
  }
  assert.deepEqual((await send("GET", "/brands")).data, [made]);
});

test("R6 a failed brand read is the sanitized 503", async (t) => {
  const { send, store } = await app(t);
  store.listBrands = async () => { throw new Error(SECRET); };
  const r = await send("GET", "/brands");
  assert.equal(r.status, 503);
  assert.doesNotMatch(r.body, /Private voice/);
});

test("R6 a topic is created with a brand, changed and cleared", async (t) => {
  const { send } = await app(t);
  const brand = (await send("POST", "/brands", body("Synthetic"))).data;
  const made = await send("POST", "/topics", { title: "Branded", format: "Post", brandId: brand.id });
  assert.equal(made.status, 201);
  assert.equal(made.data.brandId, brand.id);
  const plain = (await send("POST", "/topics", { title: "Plain", format: "Post" })).data;
  assert.equal(Object.hasOwn(plain, "brandId"), false);
  assert.equal((await send("PATCH", `/topics/${plain.id}`, { brandId: brand.id })).data.brandId, brand.id);
  const cleared = await send("PATCH", `/topics/${plain.id}`, { brandId: null });
  assert.equal(cleared.status, 200);
  assert.deepEqual(cleared.data, plain);
});

test("R6 an unknown or malformed brand on a topic is refused", async (t) => {
  const { send } = await app(t);
  const plain = (await send("POST", "/topics", { title: "Plain", format: "Post" })).data;
  const missing = randomUUID();
  assert.equal((await send("POST", "/topics", { title: "New", format: "Post", brandId: missing })).status, 409);
  assert.equal((await send("POST", "/topics", { title: "New", format: "Post", brandId: "nope" })).status, 400);
  assert.equal((await send("PATCH", `/topics/${plain.id}`, { brandId: missing })).status, 409);
  for (const bad of [{ brandId: "nope" }, { brandId: 1 }, { brandId: null, title: "Two" }])
    assert.equal((await send("PATCH", `/topics/${plain.id}`, bad)).status, 400);
  assert.deepEqual((await send("GET", "/topics")).data, [plain]);
});
