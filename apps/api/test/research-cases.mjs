import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { EventEmitter2 } from "@nestjs/event-emitter";
import { createApp } from "../dist/app-wiring.js";
import { TOPIC_STORE } from "../dist/modules/topics/topic-store.js";

const topic = () => ({ id: randomUUID(), title: "Sample", format: "Post" });
const source = () => ({
  id: randomUUID(),
  kind: "citation",
  value: "Lab notes",
});
export async function exerciseStore(store) {
  const a = topic(),
    b = topic(),
    s = source(),
    other = source();
  const c = {
    id: randomUUID(),
    sourceId: s.id,
    text: "Sample size",
    status: "open",
  };
  const d = { ...c, id: randomUUID(), text: "Duration" };
  assert.equal(await store.research(a.id), null);
  assert.equal(await store.addSource(a.id, s), null);
  assert.equal(await store.addClaim(a.id, c), null);
  assert.equal(await store.setClaimStatus(a.id, c.id, "verified"), null);
  await store.insert(a);
  await store.insert(b);
  const empty = { sources: [], claims: [] };
  assert.deepEqual(await store.research(a.id), empty);
  const [snapshot] = await Promise.all([
    store.research(a.id),
    (async () => {
      await store.addSource(a.id, s);
      await store.addClaim(a.id, c);
    })(),
  ]);
  for (const row of snapshot.claims)
    assert(snapshot.sources.some((x) => x.id === row.sourceId));
  await store.addSource(a.id, other);
  await store.addClaim(a.id, d);
  assert.equal(await store.addClaim(b.id, { ...c, id: randomUUID() }), null);
  assert.equal(await store.setClaimStatus(b.id, c.id, "verified"), null);
  assert.deepEqual(await store.research(b.id), empty);
  const expected = { sources: [s, other], claims: [c, d] };
  const read = await store.research(a.id);
  assert.deepEqual(read, expected);
  read.sources[0].value = "changed";
  read.claims[0].text = "changed";
  await store.patchTopic(a.id, { title: "Updated" });
  await store.patchTopic(a.id, { archived: true });
  for (const status of ["verified", "disputed", "open", "verified"]) {
    assert.deepEqual(await store.setClaimStatus(a.id, c.id, status), {
      ...c,
      status,
    });
    c.status = status;
  }
  await store.patchTopic(a.id, { archived: false });
  assert.deepEqual(await store.research(a.id), expected);
  const pair = [source(), source()];
  await Promise.all(pair.map((row) => store.addSource(b.id, row)));
  assert.deepEqual(
    new Set((await store.research(b.id)).sources),
    new Set(pair),
  );
  return { a, b, s, expected };
}

export async function exerciseHttp(databaseUrl, extra) {
  const old = process.env.VEYRA_DATABASE_URL;
  if (databaseUrl) process.env.VEYRA_DATABASE_URL = databaseUrl;
  else delete process.env.VEYRA_DATABASE_URL;
  const app = await createApp();
  try {
    await app.init();
    const store = app.get(TOPIC_STORE),
      a = topic(),
      b = topic(),
      calls = [],
      events = [];
    await store.insert(a);
    await store.insert(b);
    app.get(EventEmitter2).on("topic.created", (e) => events.push(e));
    for (const key of ["research", "addSource", "addClaim", "setClaimStatus"]) {
      const orig = store[key].bind(store);
      store[key] = (...args) => {
        calls.push([key, ...args]);
        return orig(...args);
      };
    }
    const request = async (
      method,
      path,
      payload,
      code = method === "POST" ? 201 : 200,
      id = a.id,
    ) => {
      const res = await app
        .getHttpAdapter()
        .getInstance()
        .inject({
          method,
          url: "/topics/" + id.toUpperCase() + "/" + path,
          payload,
        });
      assert.equal(res.statusCode, code, res.body);
      const json = res.json();
      if (code >= 400) {
        assert(!res.body.includes("synthetic-secret"));
        return;
      }
      assert.equal(json.ret, 0);
      return json.data;
    };
    const sources = [];
    for (const [kind, value] of [
      ["citation", "Measurements"],
      ["url", "https://example.org"],
    ]) {
      const row = await request("POST", "sources", {
        kind,
        value: " " + value + " ",
      });
      assert.deepEqual(row, { id: row.id, kind, value });
      assert.match(row.id, /^[a-f0-9-]{36}$/);
      assert.deepEqual(calls.at(-1), ["addSource", a.id, row]);
      sources.push(row);
    }
    const input = {
      sourceId: sources[0].id.toUpperCase(),
      text: "  Results  ",
    };
    const c = await request("POST", "claims", input);
    assert.deepEqual(c, {
      id: c.id,
      sourceId: sources[0].id,
      text: "Results",
      status: "open",
    });
    assert.deepEqual(calls.at(-1), ["addClaim", a.id, c]);
    const path = "claims/" + c.id.toUpperCase();
    for (const status of ["disputed", "open", "verified"]) {
      const updated = await request("PATCH", path, { status });
      c.status = status;
      assert.deepEqual(updated, c);
      assert.deepEqual(calls.at(-1), ["setClaimStatus", a.id, c.id, status]);
    }
    await request("POST", "claims", input, 404, b.id);
    await request("PATCH", path, { status: "open" }, 404, b.id);
    assert.deepEqual(await request("GET", "research"), {
      sources,
      claims: [c],
    });
    assert.deepEqual(calls.at(-1), ["research", a.id]);
    assert.deepEqual(events, []);
    if (extra) await extra({ request, calls, input, path, store });
  } finally {
    await app.close();
    if (old === undefined) delete process.env.VEYRA_DATABASE_URL;
    else process.env.VEYRA_DATABASE_URL = old;
  }
}
