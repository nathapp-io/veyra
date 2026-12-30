import test from "node:test";
import assert from "node:assert/strict";
import {
  SyncController,
  runSync,
} from "../dist/modules/social/sync.controller.js";
import { changeBoard, emptyBoard } from "../dist/modules/social/board.js";

const auth = async () => ({
  nativeId: "42",
  token: "test-token",
  expiresAt: Date.now() + 50000,
});
const action = { op: "sync", confirmed: true, account: "one", version: 0 };
function fixture(network = "facebook") {
  const board = emptyBoard();
  board.accounts.push({ id: "one", network, paused: false });
  return {
    board,
    durable: true,
    async read() {
      return structuredClone(this.board);
    },
    async save(next) {
      assert.equal(next.version, this.board.version + 1);
      this.board = structuredClone(next);
    },
  };
}
const fb = {
  id: "42_88",
  message: "test",
  created_time: "2025-01-01T00:00:00Z",
  permalink_url: "https://www.facebook.com/test/posts/88?tracking=secret",
  comments: {
    data: [{ id: "88_44", message: "Question" }],
    summary: { total_count: 1 },
  },
  likes: { summary: { total_count: 0 } },
};
const ig = {
  id: "88",
  timestamp: fb.created_time,
  permalink: "https://www.instagram.com/p/example/",
  comments_count: 0,
  comments: { data: [{ id: "44", text: "Question" }] },
};
const respond =
  (...data) =>
  async () =>
    Response.json({ data, paging: { next: "https://untrusted.invalid/" } });
process.env.VEYRA_SOCIAL_LIVE = "yes";
process.env.VEYRA_SOCIAL_SYNC = "1";
test("demo, missing owner, wrong auth, disabled, stale, paused and unconfirmed actions fail closed", async () => {
  delete process.env.VEYRA_DATABASE_URL;
  delete process.env.VEYRA_SOCIAL_OWNER_KEY;
  const c = new SyncController();
  await assert.rejects(c.change(undefined, action), { status: 401 });
  process.env.VEYRA_SOCIAL_OWNER_KEY = "a".repeat(32);
  await assert.rejects(c.change("Bearer wrong", action), { status: 401 });
  await assert.rejects(c.change("Bearer " + "a".repeat(32), action), {
    status: 503,
  });
  const s = fixture();
  let calls = 0;
  const reject = async (input = action) =>
    assert.rejects(runSync(s, input, auth, () => calls++));
  process.env.VEYRA_SOCIAL_SYNC = "0";
  await reject();
  process.env.VEYRA_SOCIAL_SYNC = "1";
  await reject({ ...action, version: 1 });
  await reject({ ...action, confirmed: false });
  s.board.accounts[0].paused = true;
  await reject();
  s.board.accounts[0].paused = false;
  s.durable = false;
  await reject();
  assert.equal(calls, 0);
});
for (const [network, item] of [
  ["facebook", fb],
  ["instagram", ig],
]) {
  test(
    network +
      " imports once, preserves missing metrics, sends exact approved draft only once",
    async () => {
      const s = fixture(network);
      await runSync(s, action, auth, async (url, init) => {
        assert.equal(init.redirect, "error");
        assert.equal(init.headers.Authorization, "Bearer test-token");
        assert.ok(
          url.startsWith("https://graph." + network + ".com/v27.0/42/"),
        );
        assert.equal(init.method, "GET");
        return respond(item)();
      });
      await runSync(s, { ...action, version: 1 }, auth, respond(item));
      assert.equal(s.board.posts.length, 1);
      assert.equal(s.board.inbox.length, 1);
      assert.ok(!JSON.stringify(s.board).includes("secret"));
      assert.equal(
        s.board.posts[0].latest.likes,
        network === "facebook" ? 0 : undefined,
      );
      assert.equal(s.board.posts[0].metrics.length, 0);
      const id = s.board.inbox[0].id;
      s.board = changeBoard(s.board, {
        op: "reply",
        id,
        reply: "Approved & saved",
        closed: false,
      });
      const input = {
        ...action,
        id,
        version: 3,
        op: "send",
        reply: "Approved & saved",
      };
      let calls = 0;
      const post = async (url, init) => {
        calls++;
        assert.equal(s.board.inbox[0].delivery.state, "unknown");
        assert.ok(
          url.endsWith(
            network === "facebook" ? "/88_44/comments" : "/44/replies",
          ),
        );
        assert.equal(init.method, "POST");
        assert.equal(init.body.get("message"), input.reply);
        return Response.json({ id: "56" });
      };
      await assert.rejects(
        runSync(s, { ...input, reply: "changed" }, auth, post),
      );
      process.env.VEYRA_SOCIAL_LIVE = "no";
      await assert.rejects(runSync(s, input, auth, post));
      process.env.VEYRA_SOCIAL_LIVE = "yes";
      await runSync(s, input, auth, post);
      assert.equal(s.board.inbox[0].delivery.receipt, "56");
      assert.equal(s.board.inbox[0].closed, true);
      await assert.rejects(
        runSync(s, { ...input, version: s.board.version }, auth, post),
      );
      assert.equal(calls, 1);
    },
  );
}
test("failed sync rolls back the batch, ambiguous post blocks replay", async () => {
  const s = fixture();
  await assert.rejects(
    runSync(
      s,
      action,
      auth,
      respond(fb, { ...fb, permalink_url: "https://untrusted.invalid/" }),
    ),
  );
  assert.equal(s.board.posts.length, 0);
  await runSync(s, action, auth, respond(fb));
  const thread = s.board.inbox[0];
  thread.reply = "ok";
  const input = {
    ...action,
    op: "send",
    version: 1,
    id: thread.id,
    reply: "ok",
  };
  const result = await runSync(s, input, auth, async () => {
    throw Error("secret");
  });
  assert.match(result.message, /unconfirmed/);
  assert.equal(s.board.inbox[0].delivery.state, "unknown");
  await assert.rejects(runSync(s, { ...input, version: 2 }, auth, respond()));
});

test("unrelated updates do not block replies or discard provider confirmation", async () => {
  const s = fixture();
  await runSync(s, action, auth, respond(fb));
  const thread = s.board.inbox[0];
  thread.reply = "OK";
  let checks = 0,
    writes = 0;
  await runSync(
    s,
    { ...action, op: "send", version: 1, id: thread.id, reply: "OK" },
    async () => {
      if (++checks === 2)
        s.board = changeBoard(s.board, { op: "brand", name: "Other" });
      return auth();
    },
    async () => {
      writes++;
      s.board = changeBoard(s.board, { op: "brand", name: "Another" });
      return Response.json({ id: "57" });
    },
  );
  assert.equal(writes, 1);
  assert.equal(s.board.inbox[0].delivery.receipt, "57");
  assert.equal(s.board.brands.length, 2);
});
test("preflight failures release unsent replies and ambiguous writes can be closed without replay", async () => {
  const s = fixture();
  await runSync(s, action, auth, respond(fb));
  const thread = s.board.inbox[0];
  thread.reply = "OK";
  const send = {
    ...action,
    op: "send",
    version: 1,
    id: thread.id,
    reply: "OK",
  };
  let calls = 0;
  const stopped = await runSync(
    s,
    send,
    async () => (++calls === 1 ? auth() : undefined),
    async () => assert.fail(),
  );
  assert.match(stopped.message, /not sent/i);
  assert.equal(s.board.inbox[0].delivery, undefined);
  await runSync(s, { ...send, version: s.board.version }, auth, async () => {
    throw Error();
  });
  s.board = changeBoard(s.board, { op: "resolveReply", id: thread.id });
  assert.equal(s.board.inbox[0].closed, true);
  assert.equal(s.board.inbox[0].delivery.state, "unknown");
  await assert.rejects(
    runSync(s, { ...send, version: s.board.version }, auth, async () =>
      assert.fail(),
    ),
  );
});

test("sync after an unrelated edit commits against the snapshot it actually read", async () => {
  const s = fixture();
  s.board = changeBoard(s.board, { op: "brand", name: "Other" });
  s.assertFresh = (b, v, targets) => {
    assert.equal(v, 0);
    assert.equal(b.version, 1);
    assert.deepEqual(targets, ["Account:one"]);
  };
  await runSync(s, action, auth, respond(fb));
  assert.equal(s.board.version, 2);
  assert.deepEqual(s.board.brands, ["Other"]);
  assert.equal(s.board.posts.length, 1);
});

for (const interruption of ["pause", "disconnect", "edit"])
  test(
    "reply checks for " + interruption + " after committing its claim",
    async () => {
      const s = fixture();
      await runSync(s, action, auth, respond(fb));
      const thread = s.board.inbox[0];
      thread.reply = "Approved";
      const save = s.save.bind(s);
      let connected = true;
      s.save = async (next) => {
        await save(next);
        if (!next.inbox[0].delivery) return;
        if (interruption === "pause")
          s.board = changeBoard(s.board, { op: "toggle", id: "one" });
        if (interruption === "disconnect") connected = false;
        if (interruption === "edit") s.board.inbox[0].text = "Updated comment";
      };
      let writes = 0;
      const result = await runSync(
        s,
        { ...action, op: "send", version: 1, id: thread.id, reply: "Approved" },
        async () => (connected ? auth() : undefined),
        async () => {
          writes++;
          return Response.json({ id: "57" });
        },
      );
      assert.equal(writes, 0);
      assert.match(result.message, /not sent/i);
      assert.equal(s.board.inbox[0].delivery, undefined);
      assert.equal(s.board.inbox[0].reply, "Approved");
    },
  );

test("sync waits for in-flight publication receipts on the selected account", async () => {
  const s = fixture();
  s.board.posts.push({ account: "one", dispatch: { state: "sending" } });
  let requests = 0;
  await assert.rejects(
    runSync(s, action, auth, async () => {
      requests++;
      return respond(fb)();
    }),
  );
  assert.equal(requests, 0);
  s.board.posts[0].account = "another";
  await runSync(s, action, auth, respond(fb));
  assert.equal(s.board.posts.length, 2);
});

test("provider permalink with www and trailing slash cannot be imported twice", async () => {
  const s = fixture("instagram");
  s.board.posts.push({
    account: "one",
    state: "recorded",
    url: "https://www.instagram.com/p/example/",
  });
  assert.throws(
    () =>
      changeBoard(s.board, {
        op: "import",
        account: "one",
        url: "https://instagram.com/p/example",
        text: "Example",
        title: "Example",
        at: "2025-01-01T00:00:00.000Z",
      }),
    /already in/,
  );
});
