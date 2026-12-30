// Requires a disposable migrated _test database and a second migrated recovery schema.
import assert from "node:assert/strict";
import { mkdtemp, stat, unlink, rmdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { createApp } from "../dist/app-wiring.js";
import { run } from "../dist/modules/backup/cli.js";
import { PlannerStorage } from "../dist/modules/social/storage.js";
import { sample } from "./social-fixture.mjs";
import { plan, reminders } from "./social-experiment-fixture.mjs";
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
    if (action === "create") {
      const change = async (version, change) =>
        fetch(origin + "/social", {
          method: "POST",
          headers: { ...headers, "content-type": "application/json" },
          body: JSON.stringify({ version, change }),
        });
      const created = (
        await (
          await change(health.version, { op: "startExperiment", plan })
        ).json()
      ).data;
      const pair = {
        op: "addCycle",
        id: created.experiments[0].id,
        baseline: "r0",
        test: "r1",
      };
      const attempts = await Promise.all([
        change(created.version, pair),
        change(created.version, pair),
      ]);
      assert.deepEqual(attempts.map((r) => r.status).sort(), [200, 409]);
      const current = (
        await (await fetch(origin + "/social", { headers })).json()
      ).data;
      assert.equal(current.experiments[0].cycles.length, 1);
      assert.equal(current.results[0].state, "Collecting");
      const propose = {
        op: "propose",
        account: "a0",
        seed: "Gardening",
        audience: "Beginners",
      };
      const first = (await (await change(current.version, propose)).json())
        .data;
      const accept = { op: "acceptIdea", id: first.ideas[0].id };
      const competing = await Promise.all([
        change(first.version, accept),
        change(first.version, accept),
      ]);
      assert.deepEqual(competing.map((r) => r.status).sort(), [200, 409]);
      const saved = (
        await (await fetch(origin + "/social", { headers })).json()
      ).data;
      const topics = (await (await fetch(origin + "/topics")).json()).data;
      assert.equal(topics.length, 1);
      assert.equal(saved.ideas[0].topic, topics[0].id);
      const next = (await (await change(saved.version, propose)).json()).data;
      assert.equal(next.matches[0].exact, true);
      const duplicate = await change(next.version, {
        op: "acceptIdea",
        id: next.ideas[0].id,
      });
      assert.match((await duplicate.json()).message, /already exists/);
      const unchanged = (
        await (await fetch(origin + "/social", { headers })).json()
      ).data;
      assert.equal(unchanged.version, next.version);
      assert.equal(unchanged.ideas[0].status, "pending");
      assert.equal(
        (await (await fetch(origin + "/topics")).json()).data.length,
        1,
      );
    }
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
    board.posts.push(...reminders().posts.slice(0, 2));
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
    assert.equal(b.experiments[0].plan.account, b.accounts[0].id);
    assert.equal(b.experiments[0].cycles[0].test.post, "r1");
    assert.equal(b.ideas.length, 10);
    assert.equal(b.ideas.filter((i) => i.status === "accepted").length, 1);
    assert.ok(b.ideas.every((i) => i.account === b.accounts[0].id));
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
