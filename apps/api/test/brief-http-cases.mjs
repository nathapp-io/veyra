import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { EventEmitter2 } from "@nestjs/event-emitter";
import { createApp } from "../dist/app-wiring.js";
import { TOPIC_STORE } from "../dist/modules/topics/topic-store.js";

export async function exerciseBriefHttp(databaseUrl) {
  const old = process.env.VEYRA_DATABASE_URL;
  if (databaseUrl) process.env.VEYRA_DATABASE_URL = databaseUrl;
  else delete process.env.VEYRA_DATABASE_URL;
  const app = await createApp();
  try {
    await app.init();
    const store = app.get(TOPIC_STORE);
    const topic = { id: randomUUID(), title: "Brief", format: "Post" };
    await store.insert(topic);
    const source = { id: randomUUID(), kind: "citation", value: "Verified notes" };
    await store.addSource(topic.id, source);
    const claim = { id: randomUUID(), sourceId: source.id, text: "Supported result", status: "open" };
    await store.addClaim(topic.id, claim);
    await store.setClaimStatus(topic.id, claim.id, "verified");
    const calls = [];
    for (const key of ["readBrief", "freezeBrief"]) {
      const original = store[key].bind(store);
      store[key] = (...args) => { calls.push([key, ...args]); return original(...args); };
    }
    const events = [];
    app.get(EventEmitter2).on("topic.created", event => events.push(event));
    const inject = (method, id, payload) => app.getHttpAdapter().getInstance().inject({
      method, url: `/topics/${id}/brief`, ...(payload === undefined ? {} : { payload }),
    });
    const initial = await store.readBrief(topic.id);
    const beforeGet = calls.length;
    const get = await inject("GET", topic.id.toUpperCase());
    assert.equal(get.statusCode, 200, get.body);
    assert.deepEqual(get.json(), { ret: 0, data: initial });
    assert.equal(calls.length - beforeGet, 1);
    assert.deepEqual(calls.slice(beforeGet), [["readBrief", topic.id]]);

    const input = { direction: "  Improve reliability  ", previewToken: initial.previewToken };
    const beforePost = calls.length;
    const post = await inject("POST", topic.id.toUpperCase(), input);
    assert.equal(post.statusCode, 201, post.body);
    assert.equal(post.json().ret, 0);
    assert.equal(calls.length - beforePost, 1);
    assert.deepEqual(calls.slice(beforePost), [["freezeBrief", topic.id, { direction: "Improve reliability", previewToken: input.previewToken }]]);
    assert.deepEqual(post.json(), { ret: 0, data: await store.readBrief(topic.id) });
    for (const evidence of post.json().data.history[0].snapshot.evidence) {
      assert.deepEqual(Object.keys(evidence).sort(), ["claimId", "kind", "sourceId", "text", "value"]);
    }
    const research = await app.getHttpAdapter().getInstance().inject({ method: "GET", url: `/topics/${topic.id}/research` });
    assert.equal(research.statusCode, 200, research.body);
    assert.equal(research.body.includes("verificationLosses"), false);
    assert.deepEqual(events, []);

    const beforeInvalidId = calls.length;
    for (const method of ["GET", "POST"]) {
      const response = await inject(method, "not-a-uuid", method === "POST" ? input : undefined);
      assert.equal(response.statusCode, 400);
    }
    assert.equal(calls.length, beforeInvalidId);
    const before = calls.length;
    for (const body of [[], null]) {
      assert.equal((await inject("POST", topic.id, body)).statusCode, 400);
    }
    assert.equal(calls.length, before);
    const invalid = [
      {}, { direction: "x" }, { direction: "x", previewToken: initial.previewToken, extra: true },
      { direction: 1, previewToken: initial.previewToken }, { direction: "x", previewToken: "A".repeat(64) },
      { direction: "x", previewToken: "a".repeat(63) }, { direction: "x", previewToken: "g".repeat(64) },
      { direction: "x\0", previewToken: initial.previewToken }, { direction: "\ud800", previewToken: initial.previewToken },
      { direction: "   ", previewToken: initial.previewToken },
      { direction: "x".repeat(4000) + " ", previewToken: initial.previewToken },
      { direction: "x", previewToken: initial.previewToken, evidence: [] },
      { direction: "x", previewToken: initial.previewToken, version: 1 },
      { direction: "x", previewToken: initial.previewToken, snapshotId: topic.id },
    ];
    for (const body of invalid) assert.equal((await inject("POST", topic.id, body)).statusCode, 400, JSON.stringify(body).slice(0, 100));
    assert.equal(calls.length, before);

    const unknown = randomUUID();
    assert.equal((await inject("GET", unknown)).statusCode, 404);
    assert.equal((await inject("POST", unknown, { direction: "valid", previewToken: initial.previewToken })).statusCode, 404);
    const current = await store.readBrief(topic.id);
    const max = { direction: "😀".repeat(4000), previewToken: current.previewToken };
    assert.equal(Array.from(max.direction).length, 4000, "the fixture is exactly 4000 code points");
    const beforeOverLimit = calls.length;
    const overLimit = await inject("POST", topic.id, { ...max, direction: max.direction + " " });
    assert.equal(overLimit.statusCode, 400);
    assert.equal(calls.length, beforeOverLimit, "reject excess padding before storage");
    const accepted = await inject("POST", topic.id, max);
    assert.equal(accepted.statusCode, 201);
    assert.equal(accepted.json().data.history[0].snapshot.direction, max.direction);
    const stale = await inject("POST", topic.id, { direction: "stale attempt", previewToken: current.previewToken });
    assert.equal(stale.statusCode, 409);
    assert.equal((await store.readBrief(topic.id)).history.length, 2);

    const latest = await store.readBrief(topic.id);
    const claimId = latest.verified[0].claimId;
    const statusResponse = await app.getHttpAdapter().getInstance().inject({
      method: "PATCH", url: `/topics/${topic.id}/claims/${claimId}`, payload: { status: "disputed" },
    });
    assert.equal(statusResponse.statusCode, 200, statusResponse.body);
    assert.equal((await inject("GET", topic.id)).json().data.history[0].needsReview, true);
    const noEvidenceView = await store.readBrief(topic.id);
    const historyBeforeConflict = noEvidenceView.history;
    const noEvidence = await inject("POST", topic.id, { direction: "cannot freeze", previewToken: noEvidenceView.previewToken });
    assert.equal(noEvidence.statusCode, 409);
    assert.deepEqual((await store.readBrief(topic.id)).history, historyBeforeConflict);

    for (const key of ["readBrief", "freezeBrief"]) {
      const original = store[key];
      store[key] = async () => { throw new Error("synthetic-secret driver detail"); };
      const method = key === "readBrief" ? "GET" : "POST";
      const response = await inject(method, topic.id, method === "POST" ? { direction: "valid", previewToken: latest.previewToken } : undefined);
      assert.equal(response.statusCode, 503);
      assert.equal(response.body.includes("synthetic-secret"), false);
      store[key] = original;
    }
  } finally {
    await app.close();
    if (old === undefined) delete process.env.VEYRA_DATABASE_URL;
    else process.env.VEYRA_DATABASE_URL = old;
  }
}
