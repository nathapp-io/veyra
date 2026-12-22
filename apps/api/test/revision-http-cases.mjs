import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createApp } from "../dist/app-wiring.js";
import { TOPIC_STORE } from "../dist/modules/topics/topic-store.js";

export async function exerciseRevisionHttp(databaseUrl) {
  const old = process.env.VEYRA_DATABASE_URL;
  if (databaseUrl) process.env.VEYRA_DATABASE_URL = databaseUrl;
  else delete process.env.VEYRA_DATABASE_URL;
  const app = await createApp();
  try {
    await app.init();
    const store = app.get(TOPIC_STORE);
    const topicId = randomUUID();
    await store.insert({ id: topicId, title: "Revision", format: "Both" });
    const originalRead = store.readRevisions.bind(store);
    const originalSave = store.saveRevision.bind(store);
    const source = { id: randomUUID(), kind: "citation", value: "Evidence" };
    await store.addSource(topicId, source);
    const claim = { id: randomUUID(), sourceId: source.id, text: "Supported", status: "open" };
    await store.addClaim(topicId, claim);
    await store.setClaimStatus(topicId, claim.id, "verified");
    const brief = await store.freezeBrief(topicId, { direction: "Draft", previewToken: (await store.readBrief(topicId)).previewToken });
    const snapshotId = brief.history[0].snapshot.id;
    const calls = [];
    store.readRevisions = (...args) => { calls.push(["readRevisions", ...args]); return originalRead(...args); };
    store.saveRevision = (...args) => { calls.push(["saveRevision", ...args]); return originalSave(...args); };
    const inject = (method, id, kind, payload) => app.getHttpAdapter().getInstance().inject({
      method, url: `/topics/${id}/outputs/${kind}/revisions`, ...(payload === undefined ? {} : { payload }),
    });
    const initial = await originalRead(topicId, "Post");
    const get = await inject("GET", topicId.toUpperCase(), "Post");
    assert.equal(get.statusCode, 200, get.body);
    assert.deepEqual(get.json(), { ret: 0, data: initial });
    assert.deepEqual(calls.splice(0), [["readRevisions", topicId, "Post"]]);

    const firstPost = await inject("POST", topicId, "Video", { snapshotId, expectedHeadId: null, text: "first" });
    assert.equal(firstPost.statusCode, 201, firstPost.body);
    const firstView = firstPost.json().data;
    assert.equal(firstView.history[0].revision.version, 1);
    assert.equal(firstView.history[0].revision.text, "first");
    const headId = firstView.history[0].revision.id;
    assert.deepEqual(calls.splice(0), [["saveRevision", topicId, "Video", { snapshotId, expectedHeadId: null, text: "first" }]]);

    const post = await inject("POST", topicId.toUpperCase(), "Video", { snapshotId: snapshotId.toUpperCase(), expectedHeadId: headId.toUpperCase(), text: " cut " });
    assert.equal(post.statusCode, 201, post.body);
    const savedView = post.json().data;
    assert.equal(savedView.history[0].revision.version, 2);
    assert.equal(savedView.history[0].revision.text, "cut");
    assert.deepEqual(calls.splice(0), [["saveRevision", topicId, "Video", { snapshotId, expectedHeadId: headId, text: "cut" }]]);
    assert.deepEqual(await originalRead(topicId, "Video"), savedView, "route save is persisted by the real store");

    const beforeInvalid = calls.length;
    const base = { snapshotId, expectedHeadId: null, text: "ok" };
    for (const kind of ["Both", "post"]) {
      assert.equal((await inject("GET", topicId, kind)).statusCode, 400);
      assert.equal((await inject("POST", topicId, kind, {})).statusCode, 400);
    }
    assert.equal((await inject("GET", "bad", "Post")).statusCode, 400);
    assert.equal((await inject("POST", "bad", "Post", base)).statusCode, 400);
    const invalid = [null, [], {}, { ...base, extra: true }, { expectedHeadId: null, text: "ok" },
      { ...base, snapshotId: "bad" }, { ...base, expectedHeadId: "bad" }, { ...base, text: 4 },
      { ...base, text: "   " }, { ...base, text: "a\0b" }, { ...base, text: "\ud800" },
      { ...base, text: "x".repeat(4000) + " " }];
    for (const body of invalid) assert.equal((await inject("POST", topicId, "Video", body)).statusCode, 400, JSON.stringify(body));
    assert.equal(calls.length, beforeInvalid);
    let postHead = null;
    for (const text of ["x", "😀", "a\nb", "😀".repeat(4000)]) {
      const response = await inject("POST", topicId, "Post", { ...base, expectedHeadId: postHead, text });
      assert.equal(response.statusCode, 201, response.body);
      const call = calls.pop();
      assert.equal(call[3].text, text);
      postHead = response.json().data.history[0].revision.id;
    }

    store.readRevisions = async (...args) => { calls.push(["readRevisions", ...args]); return null; };
    store.saveRevision = async (...args) => { calls.push(["saveRevision", ...args]); return null; };
    assert.equal((await inject("GET", topicId, "Post")).statusCode, 404);
    assert.equal((await inject("POST", topicId, "Video", base)).statusCode, 404);
    store.readRevisions = async () => ({ conflict: true });
    store.saveRevision = async () => ({ conflict: true });
    assert.equal((await inject("GET", topicId, "Post")).statusCode, 409);
    assert.equal((await inject("POST", topicId, "Video", base)).statusCode, 409);
    store.readRevisions = async () => { throw new Error("synthetic-secret"); };
    store.saveRevision = async () => { throw new Error("synthetic-secret"); };
    for (const [method, body] of [["GET", undefined], ["POST", base]]) {
      const response = await inject(method, topicId, "Video", body);
      assert.equal(response.statusCode, 503);
      assert.equal(response.body.includes("synthetic-secret"), false);
    }

    // Restore the real store methods for a persistence round trip.
    store.readRevisions = originalRead;
    store.saveRevision = originalSave;
    postHead = (await originalRead(topicId, "Post")).history[0].revision.id;
    const roundTripInput = { snapshotId, expectedHeadId: postHead, text: "persisted" };
    const persistedPost = await inject("POST", topicId, "Post", roundTripInput);
    assert.equal(persistedPost.statusCode, 201, persistedPost.body);
    const persisted = persistedPost.json().data;
    const persistedGet = await inject("GET", topicId, "Post");
    assert.equal(persistedGet.statusCode, 200, persistedGet.body);
    assert.deepEqual(persistedGet.json(), { ret: 0, data: persisted });
    assert.equal(JSON.stringify(persisted).includes("verificationLosses"), false);
  } finally {
    await app.close();
    if (old === undefined) delete process.env.VEYRA_DATABASE_URL;
    else process.env.VEYRA_DATABASE_URL = old;
  }
}
