// Requires a disposable migrated _test database and a second migrated recovery schema.
import assert from "node:assert/strict";
import { mkdtemp, stat, unlink, rmdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { createApp } from "../dist/app-wiring.js";
import { run } from "../dist/modules/backup/cli.js";
import { PlannerStorage } from "../dist/modules/social/storage.js";
import { sample } from "./social-fixture.mjs";
const url = new URL(process.env.VEYRA_DATABASE_URL);
assert.ok(
  url.pathname.endsWith("_test") && url.hostname === "127.0.0.1" && !url.search,
);
for (const name of Object.keys(process.env))
  if (name.startsWith("VEYRA_SOCIAL_")) delete process.env[name];
const key = "s".repeat(48),
  headers = { authorization: "Bearer " + key };
process.env.VEYRA_SOCIAL_OWNER_KEY = key;
const dir = await mkdtemp(tmpdir() + "/veyra-social-"),
  path = dir + "/social.json";
async function exercise(action) {
  const app = await createApp();
  try {
    await app.listen(0, "127.0.0.1");
    const origin = await app.getUrl();
    for (const route of ["/social/archive", "/social/health"]) {
      assert.equal((await fetch(origin + route)).status, 401);
    }
    assert.equal(
      (
        await fetch(origin + "/social/archive", {
          headers: { ...headers, origin: "http://localhost" },
        })
      ).status,
      403,
    );
    const status = await fetch(origin + "/social/health", { headers });
    assert.equal(status.status, 200);
    const health = (await status.json()).data;
    assert.equal(health.dispatch.state, "disabled");
    assert.ok(
      health.issues.some((i) => i.reason === "uncertain") ||
        action === "restore",
    );
    const args = ["social", action, path];
    assert.equal(await run(args, { origin }), 0);
    assert.equal(await run(args, { origin }), 1);
  } finally {
    await app.close();
  }
}
try {
  const source = new PlannerStorage(url.href);
  try {
    const old = await source.read();
    assert.equal(old.version, 0);
    const board = sample();
    Object.assign(board.posts[3].metrics[0], {
      capturedAt: "2026-12-30T00:00:00.000Z",
      details: {
        format: "Post",
        promotion: "Organic",
        definition: "Likes and comments",
        hook: "Question",
        costSen: 250,
      },
    });
    await source.save(board, old);
  } finally {
    await source.close();
  }
  await exercise("create");
  assert.equal((await stat(path)).mode & 0o777, 0o600);
  delete process.env.VEYRA_SOCIAL_OWNER_KEY;
  assert.equal(await run(["social", "verify", path]), 0);
  process.env.VEYRA_SOCIAL_OWNER_KEY = key;
  url.searchParams.set("schema", "recovery");
  process.env.VEYRA_DATABASE_URL = url.href;
  await exercise("restore");
  const target = new PlannerStorage(url.href);
  try {
    const b = await target.read();
    assert.equal(b.accounts.length, 6);
    assert.ok(b.accounts.every((a) => a.paused));
    assert.equal(
      b.posts.filter((p) => p.dispatch?.state === "uncertain").length,
      2,
    );
    assert.ok(b.posts.every((p) => ["paused", "recorded"].includes(p.state)));
    assert.equal(b.inbox[0].delivery.state, "unknown");
    assert.equal(b.groups[0].ids[0], b.accounts[0].id);
    assert.equal(b.posts[3].metrics[0].views, 100);
    assert.equal(b.posts[3].metrics[0].details.costSen, 250);
  } finally {
    await target.close();
  }
  console.log("Social recovery passed.");
} finally {
  await unlink(path).catch(() => {});
  await rmdir(dir);
}
