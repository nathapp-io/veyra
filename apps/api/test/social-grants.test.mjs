import { reserveStep, revokeApproval } from "../dist/modules/social/vault.js";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import {
  Connections,
  GrantsController,
  readGrant,
} from "../dist/modules/social/grants.js";

test("OAuth requires an owner and durable planner", async () => {
  delete process.env.VEYRA_SOCIAL_OWNER_KEY;
  delete process.env.VEYRA_DATABASE_URL;
  const api = new GrantsController();
  await assert.rejects(api.change(undefined, {}), { status: 401 });
  process.env.VEYRA_SOCIAL_OWNER_KEY = "o".repeat(40);
  await assert.rejects(api.change("Bearer wrong", {}), { status: 401 });
  await assert.rejects(api.change("Bearer " + "o".repeat(40), {}), {
    status: 503,
  });
  await api.onModuleDestroy();
});
for (const network of ["facebook", "instagram", "x"])
  test(
    network + " authorization, isolation, reconnect and disconnect",
    async (t) => {
      const dir = mkdtempSync(join(tmpdir(), "veyra-grant-"));
      t.after(() => rmSync(dir, { recursive: true, force: true }));
      const file = join(dir, "grants.sqlite");
      const redirect = "https://example.invalid/" + network;
      const prefix = "VEYRA_SOCIAL_" + network.toUpperCase() + "_";
      Object.assign(process.env, {
        VEYRA_SOCIAL_GRANTS_KEY: "01".repeat(32),
        VEYRA_SOCIAL_GRANTS_FILE: file,
        VEYRA_SOCIAL_OWNER_KEY: "o".repeat(40),
        VEYRA_DATABASE_URL: "postgres://example.invalid/test",
        [prefix + "CLIENT_ID"]: "app",
        [prefix + "CLIENT_SECRET"]: "secret",
        [prefix + "REDIRECT_URI"]: redirect,
      });
      const service = new Connections();
      const a = { network, id: "a" };
      const token = "fake-provider-token";
      let id = "123",
        auth,
        deny = false;
      const fake = t.mock.method(globalThis, "fetch", async (url, options) => {
        assert.equal(options.redirect, "error");
        const scopes = deny ? [] : auth.searchParams.get("scope").split(/[, ]/);
        if (url.endsWith("/token")) {
          assert.equal(
            auth.searchParams.get("code_challenge"),
            createHash("sha256")
              .update(options.body.get("code_verifier"))
              .digest("base64url"),
          );
        }
        if (url.endsWith("token"))
          return Response.json({
            access_token: token,
            expires_in: 3600,
            permissions: scopes,
            scope: scopes.join(" "),
          });
        assert.equal(options.headers.Authorization, "Bearer " + token);
        if (url.endsWith("permissions"))
          return Response.json({
            data: scopes.map((permission) => ({
              permission,
              status: "granted",
            })),
          });
        if (url.includes("/accounts?"))
          return Response.json({
            data: [
              {
                id,
                name: "eligible",
                tasks: ["PROFILE_PLUS_CREATE_CONTENT"],
                access_token: token,
              },
              { id: "999", tasks: ["ANALYZE"] },
            ],
          });
        if (url.includes("instagram"))
          return Response.json({
            user_id: id,
            username: "eligible",
            account_type: "BUSINESS",
          });
        return Response.json({ data: { id, username: "eligible" } });
      });
      async function start(account = a) {
        auth = new URL((await service.run(account, { op: "start" })).url);
        return {
          op: "discover",
          redirect:
            redirect + "?code=example&state=" + auth.searchParams.get("state"),
        };
      }
      const bad = await start();
      await assert.rejects(
        service.run(a, { ...bad, redirect: bad.redirect + "x" }),
      );
      await assert.rejects(service.run(a, bad));
      const other = await start();
      await assert.rejects(
        service.run(a, {
          ...other,
          redirect: other.redirect.replace(".invalid", ".test"),
        }),
      );
      assert.equal(fake.mock.callCount(), 0);
      deny = true;
      await assert.rejects(service.run(a, await start()));
      deny = false;
      async function select(account = a) {
        const input = await start(account);
        assert.deepEqual(await service.run(account, input), {
          choices: [{ nativeId: id, name: "eligible" }],
        });
        await assert.rejects(service.run(account, input));
        return service.run(account, { op: "select", nativeId: id });
      }
      const result = await select();
      assert.equal(result.connected, true);
      assert.equal(JSON.stringify(result).includes(token), false);
      assert.equal(readFileSync(file).includes(token), false);
      assert.equal((await readGrant(a)).token, token);
      assert.equal(reserveStep("sample", 1), true);
      assert.equal(reserveStep("sample", 1), false);
      assert.equal(reserveStep("sample", 2), true);
      revokeApproval("cancelled");
      assert.equal(reserveStep("cancelled", 1), false);
      process.env.VEYRA_SOCIAL_GRANTS_KEY = "02".repeat(32);
      assert.equal(await readGrant(a), undefined);
      process.env.VEYRA_SOCIAL_GRANTS_KEY = "01".repeat(32);
      await assert.rejects(select({ ...a, id: "b" }));
      await service.run(a, { op: "disconnect" });
      assert.equal(await readGrant(a), undefined);
      id = "456";
      await assert.rejects(select());
      id = "123";
      assert.equal((await select()).connected, true);
      t.mock.method(Date, "now", () => result.expiresAt + 7200000);
      assert.equal(await readGrant(a), undefined);
    },
  );
