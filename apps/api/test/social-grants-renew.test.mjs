import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  boundIdentity,
  Connections,
  grantHealth,
  readGrant,
  renewGrants,
} from "../dist/modules/social/grants.js";

const day = 86400000;
async function setup(t, network) {
  const dir = mkdtempSync(join(tmpdir(), "veyra-renew-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "vault");
  const a = { id: "local", network };
  const prefix = "VEYRA_SOCIAL_" + network.toUpperCase() + "_";
  const redirect = "https://example.invalid/login";
  Object.assign(process.env, {
    VEYRA_SOCIAL_RENEW: "1",
    VEYRA_SOCIAL_GRANTS_KEY: "ab".repeat(32),
    VEYRA_SOCIAL_GRANTS_FILE: file,
    VEYRA_SOCIAL_OWNER_KEY: "o".repeat(40),
    VEYRA_DATABASE_URL: "postgres://example.invalid/test",
    [prefix + "CLIENT_ID"]: "app",
    [prefix + "CLIENT_SECRET"]: "secret",
    [prefix + "REDIRECT_URI"]: redirect,
  });
  const service = new Connections();
  let now = Date.UTC(2026, 0, 1),
    scope,
    attempts = 0;
  t.mock.method(Date, "now", () => now);
  const ctx = {
    a,
    service,
    advance(ms) {
      now += ms;
    },
    get attempts() {
      return attempts;
    },
    async connect(account = a) {
      const auth = new URL((await service.run(account, { op: "start" })).url);
      scope = auth.searchParams.get("scope");
      if (network === "x") assert.match(scope, /offline\.access/);
      await service.run(account, {
        op: "discover",
        redirect: redirect + "?code=ok&state=" + auth.searchParams.get("state"),
      });
      return service.run(account, { op: "select", nativeId: "123" });
    },
    async exchange() {
      return Response.json({
        access_token: "renewed",
        expires_in: network === "x" ? 7200 : 60 * 86400,
        refresh_token: "replacement",
        scope,
      });
    },
  };
  t.mock.method(globalThis, "fetch", async (url, options) => {
    const params = new URL(url).searchParams;
    if (
      options.body?.get("grant_type") === "refresh_token" ||
      (params.has("grant_type") &&
        params.get("grant_type") === "ig_refresh_token")
    ) {
      attempts++;
      return ctx.exchange(url, options);
    }
    if (params.has("grant_type")) {
      assert.equal(
        params.get("grant_type"),
        network === "instagram" ? "ig_exchange_token" : "fb_exchange_token",
      );
      return Response.json({
        access_token: "long-term",
        expires_in: 60 * 86400,
      });
    }
    if (options.body)
      return Response.json({
        access_token: "short-term",
        expires_in: 7200,
        refresh_token: "private-refresh",
        scope,
        permissions: scope.split(","),
      });
    if (network === "x")
      return Response.json({ data: { id: "123", username: "example" } });
    assert.equal(options.headers.Authorization, "Bearer long-term");
    if (network === "instagram")
      return Response.json({
        user_id: "123",
        username: "example",
        account_type: "CREATOR",
      });
    if (url.endsWith("/permissions"))
      return Response.json({
        data: scope
          .split(",")
          .map((permission) => ({ permission, status: "granted" })),
      });
    return Response.json({
      data: [
        {
          id: "123",
          name: "example",
          tasks: ["CREATE_CONTENT"],
          access_token: "page-token",
        },
      ],
    });
  });
  assert.equal(grantHealth(a).state, "missing");
  await assert.rejects(ctx.connect({ ...a, restoredIdentity: "124" }));
  const status = await ctx.connect();
  assert.equal(JSON.stringify(status).includes("private-refresh"), false);
  assert.equal(readFileSync(file).includes("private-refresh"), false);
  return ctx;
}

test("X refresh coalesces, rotates both tokens and preserves approval generation", async (t) => {
  const c = await setup(t, "x");
  const first = await readGrant(c.a);
  assert.equal(first.refreshToken, undefined);
  c.advance(110 * 60000);
  assert.equal(grantHealth(c.a).state, "expiring");
  await renewGrants([{ ...c.a, paused: true }]);
  process.env.VEYRA_SOCIAL_RENEW = "0";
  assert.equal((await readGrant(c.a)).renewable, false);
  assert.equal(c.attempts, 0);
  process.env.VEYRA_SOCIAL_RENEW = "1";
  const [next] = await Promise.all([readGrant(c.a), renewGrants([c.a])]);
  assert.equal(c.attempts, 1);
  assert.equal(next.generation, first.generation);
  assert.equal(next.token, "renewed");
  c.advance(3 * 3600000);
  let seen;
  c.exchange = async (_, options) => {
    seen = options.body.get("refresh_token");
    return Response.json({ access_token: "again", expires_in: 7200 });
  };
  assert.equal((await readGrant(c.a)).token, "again");
  assert.equal(seen, "replacement");
});

for (const op of ["disconnect", "reconnect"])
  test("in-flight refresh loses to " + op, async (t) => {
    const c = await setup(t, "x");
    const before = await readGrant(c.a);
    c.advance(110 * 60000);
    const deferred = Promise.withResolvers();
    c.exchange = () => deferred.promise;
    const pending = readGrant(c.a);
    if (op === "disconnect") await c.service.run(c.a, { op });
    else await c.connect();
    deferred.resolve(
      Response.json({ access_token: "stale", expires_in: 7200 }),
    );
    assert.equal(await pending, undefined);
    const after = await readGrant(c.a);
    assert.equal(boundIdentity(c.a), "123");
    assert.notEqual(after?.generation, before.generation);
    assert.equal(after?.token, op === "disconnect" ? undefined : "short-term");
  });

test("Instagram refresh retries after failure and stops at expiry", async (t) => {
  const c = await setup(t, "instagram");
  const refresh = c.exchange;
  c.advance(54 * day);
  c.exchange = async () => Response.json({}, { status: 503 });
  await assert.rejects(renewGrants([c.a]), /renewal unavailable/);
  assert.equal((await readGrant(c.a)).token, "long-term");
  assert.equal(c.attempts, 1);
  c.advance(day);
  c.exchange = refresh;
  assert.equal((await readGrant(c.a)).token, "renewed");
  c.advance(61 * day);
  assert.equal(await readGrant(c.a), undefined);
  assert.equal(c.attempts, 2);
  assert.equal(grantHealth(c.a).renewable, false);
});

test("Facebook Page has a local reconnect deadline and never refreshes", async (t) => {
  const c = await setup(t, "facebook");
  c.advance(54 * day);
  assert.equal(grantHealth(c.a).state, "expiring");
  assert.equal((await readGrant(c.a)).token, "page-token");
  assert.equal(grantHealth(c.a).renewable, false);
  c.advance(7 * day);
  assert.equal(await readGrant(c.a), undefined);
  assert.equal(c.attempts, 0);
});

test("a rejected X grant needs reconnection and stops refreshing", async (t) => {
  const c = await setup(t, "x");
  c.advance(110 * 60000);
  c.exchange = async () =>
    Response.json({ error: "invalid_grant" }, { status: 400 });
  assert.equal(await readGrant(c.a), undefined);
  c.advance(day);
  assert.equal(await readGrant(c.a), undefined);
  assert.equal(c.attempts, 1);
  assert.equal(grantHealth(c.a).state, "expired");
  assert.equal(grantHealth(c.a).renewable, false);
});

for (const network of ["facebook", "instagram", "x"])
  test(
    network + " synthetic OAuth through scheduled delivery and disconnect",
    async (t) => {
      const { dispatchDue } =
        await import("../dist/modules/social/dispatch.js");
      const { PlannerStorage } =
        await import("../dist/modules/social/storage.js");
      const { reserveStep } = await import("../dist/modules/social/vault.js");
      const c = await setup(t, network),
        store = new PlannerStorage();
      const before = await readGrant(c.a);
      if (network === "instagram") c.advance(54 * day);
      if (network === "x") c.advance(110 * 60000);
      const at = new Date(Date.now()).toISOString();
      const post = {
        id: "p",
        plan: "plan",
        account: c.a.id,
        title: "Trial",
        state: "scheduled",
        text: "Synthetic",
        metrics: [],
        history: [],
        at,
        dispatch: {
          identity: "123",
          generation: before.generation,
          approval: "trial",
          state: "queued",
          next: at,
          tries: 0,
          attempt: "",
          ...(network === "instagram"
            ? { media: "https://assets.invalid/demo.mp4" }
            : {}),
        },
      };
      await store.save({
        version: 1,
        accounts: [{ ...c.a, brand: "Demo", paused: false }],
        brands: ["Demo"],
        inbox: [],
        posts: [post],
      });
      const results =
        network === "instagram"
          ? [
              { id: "456" },
              { status_code: "FINISHED" },
              { id: "789" },
              { permalink: "https://www.instagram.com/reel/test/" },
            ]
          : network === "facebook"
            ? [{ id: "123_789" }]
            : [{ data: { id: "789" } }];
      const send = async (req) => {
        assert.equal(
          req.headers.Authorization,
          "Bearer " + (network === "facebook" ? "page-token" : "renewed"),
        );
        assert.ok(results.length);
        return { status: 200, body: results.shift() };
      };
      const poll = () =>
        dispatchDue(
          store,
          readGrant,
          async () => true,
          send,
          1000,
          reserveStep,
        );
      await poll();
      c.advance(31000);
      await poll();
      await poll();
      const board = await store.read();
      assert.equal(board.posts[0].state, "recorded");
      assert.equal(results.length, 0);
      assert.doesNotMatch(
        JSON.stringify(board),
        /page-token|renewed|private-refresh/,
      );
      await c.service.run(c.a, { op: "disconnect" });
      assert.equal(await readGrant(c.a), undefined);
    },
  );

for (const network of ["facebook", "instagram", "x"])
  test(
    network +
      " read-only check requires the approved local and remote identity",
    async (t) => {
      const { checkIdentity } = await import("./social-identity.mjs");
      const c = await setup(t, network);
      let calls = 0;
      const send = async (url, options) => {
        calls++;
        assert.equal(options.method, "GET");
        assert.equal(options.redirect, "error");
        assert.ok(!url.includes("token"));
        assert.equal(
          new URL(url).hostname,
          {
            x: "api.x.com",
            instagram: "graph.instagram.com",
            facebook: "graph.facebook.com",
          }[network],
        );
        const id = calls === 1 ? "123" : "999";
        return Response.json(
          network === "x"
            ? { data: { id } }
            : network === "instagram"
              ? { user_id: id }
              : { id },
        );
      };
      assert.equal(await checkIdentity(c.a, "999", send), false);
      assert.equal(
        await checkIdentity({ ...c.a, paused: true }, "123", send),
        false,
      );
      assert.equal(calls, 0);
      assert.equal(await checkIdentity(c.a, "123", send), true);
      assert.equal(await checkIdentity(c.a, "123", send), false);
      c.advance(70 * day);
      assert.equal(await checkIdentity(c.a, "123", send), false);
      assert.equal(calls, 2);
      assert.equal(c.attempts, 0);
    },
  );
