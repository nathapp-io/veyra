import { test } from "node:test";
import assert from "node:assert/strict";
import { createApp } from "../dist/app-wiring.js";
import { changeBoard, emptyBoard } from "../dist/modules/social/board.js";
import {
  PlannerStorage,
  authorize,
} from "../dist/modules/social/social.controller.js";
import { dispatchDue } from "../dist/modules/social/dispatch.js";
delete process.env.VEYRA_DATABASE_URL;
delete process.env.VEYRA_SOCIAL_OWNER_KEY;
delete process.env.VEYRA_SOCIAL_LIVE;
test("concurrent and repeated planner shutdown drains the pool once", async () => {
  const store = new PlannerStorage(
    "postgresql://test:test@127.0.0.1:5432/test",
  );
  await Promise.all([store.close(), store.close()]);
  await store.close();
  assert.equal(store.durable, true);
});

const future = new Date(Date.now() + 3_600_000).toISOString();
function fixture(network = "instagram") {
  let b = emptyBoard();
  for (const brand of ["Alpha", "Beta"]) {
    b = changeBoard(b, { op: "brand", name: brand });
    for (const name of ["One", "Two"])
      b = changeBoard(b, {
        op: "account",
        name: brand + name,
        language: "English",
        network,
        brand,
      });
  }
  return b;
}
function plan(b, accounts = b.accounts.slice(0, 2)) {
  return {
    op: "plan",
    title: "Test",
    schedule: true,
    variants: accounts.map((a, i) => ({
      account: a.id,
      text: "Variant " + i,
      at: future,
    })),
  };
}
test("changing an account's language changes nothing else", () => {
  let b = fixture();
  b = changeBoard(b, plan(b));
  const [first] = b.accounts;
  const next = changeBoard(b, {
    op: "language",
    id: first.id,
    language: "  Chinese (Simplified) ",
  });
  assert.deepEqual(next, {
    ...b,
    version: b.version + 1,
    accounts: b.accounts.map((a) =>
      a.id === first.id ? { ...a, language: "Chinese (Simplified)" } : a,
    ),
  });
  for (const language of ["", "   ", "x".repeat(51), "Mal\0ay", 7, undefined])
    assert.throws(
      () => changeBoard(b, { op: "language", id: first.id, language }),
      /required fields/,
    );
  assert.throws(
    () => changeBoard(b, { op: "language", id: "missing", language: "Malay" }),
    /Choose an account/,
  );
});
test("account isolation, schedule changes and stale evidence", () => {
  let b = fixture();
  assert.throws(() => changeBoard(b, plan(b, b.accounts)));
  b = changeBoard(b, plan(b));
  const [first, second] = b.posts;
  assert.throws(() => changeBoard(b, plan(b)));
  b = changeBoard(b, { op: "toggle", id: first.account });
  assert.deepEqual(
    b.posts.map((p) => p.state),
    ["paused", "scheduled"],
  );
  b = changeBoard(b, { op: "toggle", id: first.account });
  assert.throws(() =>
    changeBoard(b, { op: "schedule", ids: [first.id] }, [first.id]),
  );
  b = changeBoard(b, { op: "edit", id: first.id, text: "Edited", at: future });
  assert.equal(b.posts[0].state, "draft");
  assert.deepEqual(b.posts[1], second);
  b = changeBoard(b, { op: "cancel", ids: [first.id, second.id] });
  assert.throws(() => changeBoard(b, { op: "schedule", ids: [first.id] }));
});
test("receipt normalization, metrics zero, independent inbox", () => {
  let b = fixture();
  const account = b.accounts[0].id;
  const imp = {
    op: "import",
    text: "A",
    title: "B",
    url: "https://www.instagram.com/p/123/?igsh=a",
    account,
    at: new Date(Date.now() - 86400000).toISOString(),
  };
  assert.throws(() =>
    changeBoard(b, { ...imp, url: "https://instagram.com.invalid/p/1" }),
  );
  b = changeBoard(b, imp);
  assert.throws(() =>
    changeBoard(b, { ...imp, url: "https://instagram.com/p/123" }),
  );
  const id = b.posts[0].id;
  b = changeBoard(b, {
    op: "measure",
    id,
    measurement: { hours: 24, views: 0, interactions: 0 },
  });
  assert.equal(b.posts[0].metrics.length, 1);
  b = changeBoard(b, {
    op: "receive",
    account,
    kind: "message",
    text: "Question",
  });
  b = changeBoard(b, {
    op: "reply",
    id: b.inbox[0].id,
    reply: "Thanks",
    closed: true,
  });
  assert.equal(b.inbox[0].closed, true);
});
test("a stale language change is refused only for the changed account", async (t) => {
  const app = await createApp();
  t.after(() => app.close());
  await app.init();
  const api = app.getHttpAdapter().getInstance();
  const send = (version, change) =>
    api.inject({
      method: "POST",
      url: "/social",
      payload: { version, change },
    });
  let b = (await api.inject("/social")).json().data;
  b = (await send(b.version, { op: "brand", name: "Tongues" })).json().data;
  for (const name of ["One", "Two"])
    b = (
      await send(b.version, {
        op: "account",
        brand: "Tongues",
        network: "x",
        name,
        language: "English",
      })
    ).json().data;
  const [one, two] = b.accounts.slice(-2).map((a) => a.id);
  const language = (id, to) =>
    send(b.version, { op: "language", id, language: to });
  assert.equal((await language(one, "Malay")).statusCode, 200);
  assert.equal((await language(one, "English")).statusCode, 409);
  const last = (await language(two, "Malay")).json();
  assert.equal(last.ret, 0);
  assert.deepEqual(
    last.data.accounts.slice(-2).map((a) => a.language),
    ["Malay", "Malay"],
  );
});
test("owner and API version conflicts", async (t) => {
  const secret = "a".repeat(32);
  assert.throws(() => authorize("", secret));
  authorize("Bearer " + secret, secret);
  const app = await createApp();
  t.after(() => app.close());
  await app.init();
  const api = app.getHttpAdapter().getInstance();
  const send = (change) =>
    api.inject({
      method: "POST",
      url: "/social",
      payload: { version: 0, change },
    });
  assert.equal((await api.inject("/social")).json().data.live, false);
  assert.notEqual((await send({ op: "unknown" })).json().ret, 0);
  assert.equal(
    (await send({ op: "brand", name: "News" })).json().data.version,
    1,
  );
  assert.equal((await send({ op: "brand", name: "Old" })).statusCode, 409);
  assert.equal(
    (
      await api.inject({
        method: "POST",
        url: "/social/dispatch",
        payload: { confirmed: true },
      })
    ).statusCode,
    503,
  );
});
async function queued(network = "facebook") {
  let b = fixture(network);
  b = changeBoard(b, plan(b, b.accounts.slice(0, 1)));
  b.posts[0].dispatch = {
    approval: "test",
    generation: "grant",
    identity: "123",
    state: "queued",
    next: new Date().toISOString(),
    attempt: "",
    tries: 0,
  };
  const store = new PlannerStorage();
  await store.save({ ...b, version: 1 });
  return store;
}
const grant = async () => ({
  nativeId: "123",
  token: "test",
  generation: "grant",
  expiresAt: Date.now() + 100000,
});
const yes = async () => true;
test("dispatch uses a token renewed during the final approval check", async () => {
  const store = await queued();
  let checks = 0,
    header;
  await dispatchDue(
    store,
    async () => ({
      ...(await grant()),
      token: checks === 3 ? "renewed" : "old",
    }),
    async () => {
      checks++;
      return true;
    },
    async (request) => {
      header = request.headers.Authorization;
      return { status: 200, body: { id: "123_45" } };
    },
    0,
    () => true,
  );
  assert.equal(header, "Bearer renewed");
});
test("concurrent workers send once, unknown results cannot replay", async () => {
  const store = await queued();
  let sent = 0;
  const run = () =>
    dispatchDue(
      store,
      grant,
      yes,
      async () => {
        sent++;
        throw Error("network");
      },
      0,
      () => true,
    );
  await Promise.allSettled([run(), run()]);
  await run();
  assert.equal(sent, 1);
  const b = await store.read();
  assert.equal(b.posts[0].dispatch.state, "uncertain");
  assert.throws(() => changeBoard(b, { op: "schedule", ids: [b.posts[0].id] }));
});
test("block stale content, wrong identity or exhausted budget before transport", async () => {
  for (const [network, read, check] of [
    ["facebook", grant, async () => false],
    ["facebook", async () => ({ nativeId: "456" }), yes],
    ["x", grant, yes],
  ]) {
    const store = await queued(network);
    let sent = 0;
    await dispatchDue(
      store,
      read,
      check,
      async () => {
        sent++;
      },
      0,
      () => true,
    );
    assert.equal(sent, 0);
    assert.equal((await store.read()).posts[0].state, "paused");
  }
});
test("successful X delivery reserves spend once and persists receipt", async () => {
  const store = await queued("x");
  await dispatchDue(
    store,
    grant,
    yes,
    async () => ({ status: 201, body: { data: { id: "456" } } }),
    15,
    () => true,
  );
  const b = await store.read();
  assert.equal(b.charges[0].amount, 15);
  assert.equal(b.posts[0].remoteId, "456");
  assert.equal(b.posts[0].state, "recorded");
});
test("grant replacement and restore block sends, retry respects rate limits", async () => {
  for (const scenario of ["reconnect", "replay", "rate"]) {
    const store = await queued();
    let calls = 0;
    await dispatchDue(
      store,
      async () => ({
        ...(await grant()),
        generation: scenario === "reconnect" ? "new" : "grant",
      }),
      yes,
      async () => {
        calls++;
        return { status: 429, retryAfterSeconds: 300 };
      },
      0,
      () => scenario !== "replay",
    );
    const p = (await store.read()).posts[0];
    assert.equal(calls, scenario === "rate" ? 1 : 0);
    if (scenario === "rate") {
      assert.equal(p.dispatch.state, "queued");
      assert.ok(Date.parse(p.dispatch.next) > Date.now() + 295000);
    } else if (scenario === "replay")
      assert.equal(p.dispatch.state, "uncertain");
    else assert.equal(p.state, "paused");
  }
});
test("groups belong to one brand, plans freeze destinations and caption revisions", () => {
  let b = fixture();
  const group = {
    op: "group",
    brand: "Alpha",
    ids: b.accounts.slice(0, 2).map((a) => a.id),
    name: "Both",
  };
  assert.throws(() =>
    changeBoard(b, { ...group, ids: b.accounts.map((a) => a.id) }),
  );
  b = changeBoard(b, group);
  const source = {
    topic: "Demo",
    kind: "Video",
    revision: "v1",
    captionRevision: "p2",
  };
  b = changeBoard(b, { ...plan(b), source });
  group.ids.splice(0);
  assert.equal(b.groups[0].ids.length, 2);
  assert.deepEqual(b.posts[1].source, source);
});

test("a disconnect during Reel processing prevents the final publish request", async () => {
  const store = await queued("instagram");
  const b = await store.read();
  b.posts[0].dispatch.upload = "12345";
  b.version++;
  await store.save(b);
  let disconnected = false;
  const methods = [];
  await dispatchDue(
    store,
    async () => (disconnected ? undefined : grant()),
    yes,
    async (request) => {
      methods.push(request.method);
      disconnected = true;
      return { status: 200, body: { status_code: "FINISHED" } };
    },
    0,
    () => true,
  );
  assert.deepEqual(methods, ["GET"]);
  assert.equal((await store.read()).posts[0].state, "paused");
});

test("a pause during final eligibility invalidates the send even after immediate resume", async () => {
  for (const resume of [false, true]) {
    const store = await queued();
    let checks = 0,
      calls = 0;
    await dispatchDue(
      store,
      grant,
      async (p) => {
        if (++checks === 3) {
          const toggle = { op: "toggle", id: p.account };
          await store.save(changeBoard(await store.read(), toggle));
          if (resume) await store.save(changeBoard(await store.read(), toggle));
        }
        return true;
      },
      async () => {
        calls++;
        return { status: 200, body: { id: "123_45" } };
      },
      0,
      () => true,
    );
    assert.equal(checks, 3);
    assert.equal(calls, 0);
    assert.equal((await store.read()).posts[0].state, "paused");
  }
});
test("retries cannot extend the original publication window", async () => {
  for (const overdue of [false, true]) {
    const store = await queued();
    const b = await store.read();
    b.posts[0].at = new Date(
      Date.now() - (overdue ? 3600000 : 1000),
    ).toISOString();
    await store.save({ ...b, version: b.version + 1 });
    let calls = 0;
    await dispatchDue(
      store,
      grant,
      yes,
      async () => {
        calls++;
        return { status: 429, retryAfterSeconds: 3600 };
      },
      0,
      () => true,
    );
    assert.equal(calls, overdue ? 0 : 1);
    assert.equal(!!(await store.read()).posts[0].retryable, !overdue);
    assert.equal((await store.read()).posts[0].state, "paused");
  }
});
test("reconciliation preserves the plan, metrics and linked conversation, with account isolation", async () => {
  let b = await (await queued()).read();
  const p = b.posts[0];
  p.dispatch.state = "uncertain";
  const imp = {
    op: "import",
    title: "Synced",
    text: p.text,
    url: "https://facebook.com/123/posts/55",
    at: new Date().toISOString(),
  };
  b = changeBoard(b, { ...imp, account: b.accounts[1].id });
  assert.throws(() =>
    changeBoard(b, { op: "reconcile", id: p.id, receiptId: b.posts[0].id }),
  );
  b = changeBoard(b, { ...imp, account: p.account });
  const receipt = b.posts[0];
  receipt.remoteId = "123_55";
  receipt.metrics.push({ hours: 24, views: 3, interactions: 1 });
  b.inbox.push({ postId: receipt.id, account: p.account });
  const next = changeBoard(b, {
    op: "reconcile",
    id: p.id,
    receiptId: receipt.id,
  });
  assert.equal(next.posts.length, 2);
  const linked = next.posts.find((q) => q.id === p.id);
  assert.equal(linked.state, "recorded");
  assert.equal(linked.plan, p.plan);
  assert.equal(linked.remoteId, receipt.remoteId);
  assert.deepEqual(linked.metrics, receipt.metrics);
  assert.equal(next.inbox[0].postId, p.id);
  assert.ok(!linked.dispatch);
});

import { archive, recover } from "../dist/modules/social/archive.js";
import { SocialController } from "../dist/modules/social/social.controller.js";
test("calendar moves preserve state and protect approval, assignments and occupied slots", () => {
  let b = fixture();
  b = changeBoard(b, plan(b));
  const id = b.posts[0].id,
    at = new Date(Date.now() + 7200000).toISOString(),
    move = { op: "move", id, at };
  assert.throws(() => changeBoard(b, move, [id]));
  assert.throws(() =>
    changeBoard(b, { ...move, at: new Date(0).toISOString() }),
  );
  const locked = structuredClone(b);
  locked.posts[0].dispatch = { state: "approved" };
  assert.throws(() => changeBoard(locked, move));
  assert.throws(() =>
    changeBoard(
      {
        ...b,
        experiments: [
          { cycles: [{ baseline: { post: id }, test: { post: "other" } }] },
        ],
      },
      move,
    ),
  );
  b = changeBoard(b, move);
  assert.equal(b.posts[0].state, "scheduled");
  assert.equal(b.posts[0].at, at);
  b = changeBoard(
    b,
    plan(b, [b.accounts.find((a) => a.id === b.posts[0].account)]),
  );
  assert.throws(() => changeBoard(b, { ...move, at: future }));
  b = changeBoard(b, { ...plan(b), schedule: false });
  assert.equal(
    changeBoard(b, { ...move, id: b.posts[0].id }).posts[0].state,
    "draft",
  );
});
test("campaigns and media survive recovery, and cannot mix brands", () => {
  let b = fixture();
  const attachment = { topic: crypto.randomUUID(), asset: crypto.randomUUID() };
  b = changeBoard(b, { ...plan(b), campaign: "Launch", attachment });
  const ids = b.posts.map((p) => p.id);
  b = changeBoard(b, { op: "campaign", ids, name: "Spring" });
  const copy = recover(JSON.parse(JSON.stringify(archive(b, () => undefined))));
  assert.deepEqual(copy.posts[0].attachment, attachment);
  assert.equal(copy.posts[1].campaign, "Spring");
  b = changeBoard(b, plan(b, b.accounts.slice(2)));
  assert.throws(() =>
    changeBoard(b, {
      op: "campaign",
      ids: [...ids, b.posts[0].id],
      name: null,
    }),
  );
  assert.equal(b.posts.at(-1).campaign, "Spring");
  assert.equal(
    changeBoard(b, { op: "campaign", ids, name: null }).posts.at(-1).campaign,
    undefined,
  );
});
test("social media reads require configured owner and exclude foreign or generated assets", async (t) => {
  t.after(() => {
    delete process.env.VEYRA_SOCIAL_OWNER_KEY;
  });
  const key = (process.env.VEYRA_SOCIAL_OWNER_KEY = "v".repeat(40)),
    auth = "Bearer " + key,
    topic = crypto.randomUUID();
  const controller = new SocialController(
    {
      list: async () => [{ id: topic }],
      listMedia: async () => [
        { id: "a", mime: "audio/wav" },
        { id: "b", mime: "image/png", generated: true },
        { id: "c", mime: "video/mp4" },
      ],
      readMediaBytes: async () => Buffer.from("clip"),
    },
    {},
    {},
  );
  await assert.rejects(controller.media(undefined, { topic }));
  await assert.rejects(controller.media(auth, { topic: crypto.randomUUID() }));
  for (const asset of ["a", "b", "d"])
    await assert.rejects(controller.media(auth, { topic, asset }));
  assert.equal(
    (await controller.media(auth, { topic, asset: "c" })).data.base64,
    "Y2xpcA==",
  );
});

test("owner campaign batches are atomic and preserve distinct captions without live approvals", () => {
  const b = fixture();
  const one = plan(b);
  const two = {
    title: "Second",
    variants: one.variants.map((v) => ({
      ...v,
      at: new Date(Date.parse(future) + 86400000).toISOString(),
    })),
  };
  const batch = {
    op: "batch",
    rows: [one, two],
    campaign: "Garden",
    schedule: true,
  };
  const next = changeBoard(b, batch);
  assert.equal(next.version, b.version + 1);
  assert.equal(next.posts.length, 4);
  assert.equal(new Set(next.posts.map((p) => p.plan)).size, 2);
  assert.ok(
    next.posts.every(
      (p) =>
        p.state === "scheduled" &&
        p.campaign === "Garden" &&
        !p.dispatch &&
        !p.source,
    ),
  );
  assert.ok(
    changeBoard(b, { ...batch, schedule: false }).posts.every(
      (p) => p.state === "draft",
    ),
  );
  for (const rows of [
    [one, one],
    [one, plan(b, b.accounts.slice(2))],
    [one, { ...two, variants: [null] }],
    Array(32).fill(one),
  ])
    assert.throws(() => changeBoard(b, { ...batch, rows }));
  assert.throws(() =>
    changeBoard(changeBoard(b, { op: "toggle", id: b.accounts[0].id }), batch),
  );
  assert.deepEqual(b.posts, []);
});
test("confirmed failure retries create reminders and reject stale, uncertain or mixed requests atomically", () => {
  let b = fixture();
  b = changeBoard(b, plan(b));
  for (const p of b.posts) {
    p.retryable = true;
    p.state = "paused";
  }
  const ids = b.posts.map((p) => p.id);
  const retry = { op: "retryFailed", at: future, confirmed: true, ids };
  assert.throws(() => changeBoard(b, { ...retry, confirmed: false }));
  assert.throws(() => changeBoard(b, { op: "schedule", ids }));
  assert.throws(() => changeBoard(b, retry, [ids[1]]));
  assert.throws(() => changeBoard(b, { ...retry, ids: [ids[0], ids[0]] }));
  const uncertain = structuredClone(b);
  uncertain.posts[1].dispatch = { state: "uncertain" };
  assert.throws(() => changeBoard(uncertain, retry));
  const held = structuredClone(b);
  delete held.posts[1].retryable;
  assert.throws(() => changeBoard(held, retry));
  const mixed = changeBoard(b, plan(b, b.accounts.slice(2)));
  Object.assign(mixed.posts[0], { state: "paused", retryable: true });
  assert.throws(() =>
    changeBoard(mixed, { ...retry, ids: [ids[0], mixed.posts[0].id] }),
  );
  const restored = recover(
    JSON.parse(JSON.stringify(archive(b, () => undefined))),
  );
  assert.ok(restored.posts.every((p) => p.retryable));
  assert.throws(() => changeBoard(restored, retry));
  const next = changeBoard(b, retry);
  assert.ok(
    next.posts.every(
      (p) => p.state === "scheduled" && !p.dispatch && !p.retryable,
    ),
  );
  assert.throws(() => changeBoard(next, retry));
  assert.ok(b.posts.every((p) => p.state === "paused" && p.retryable));
});
