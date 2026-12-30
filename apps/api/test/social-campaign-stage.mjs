// Local synthetic stage only. Session-local tables disappear when the pool closes.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PlannerStorage } from "../dist/modules/social/storage.js";
import { changeBoard } from "../dist/modules/social/board.js";
const password = readFileSync(join(process.argv[2], "postgres.key"), "utf8");
const store = new PlannerStorage(
  "postgresql://postgres:" +
    encodeURIComponent(password) +
    "@127.0.0.1:51845/veyra_social_stage?schema=pg_temp",
);
try {
  for (const kind of [
    "Board",
    "Brand",
    "Account",
    "Group",
    "Idea",
    "Experiment",
    "Post",
    "Metric",
    "Event",
    "Conversation",
    "Charge",
  ]) {
    await store.pool.query(
      'CREATE TEMP TABLE "Social' +
        kind +
        '" (LIKE public."Social' +
        kind +
        '" INCLUDING ALL)',
    );
  }
  await store.pool.query(
    'INSERT INTO pg_temp."SocialBoard" (id,version) VALUES (1,0)',
  );
  const change = async (cmd) => {
    const current = await store.read();
    const next = changeBoard(current, cmd);
    await store.save(next, current);
    return store.read();
  };
  await change({ op: "brand", name: "Test garden" });
  for (const network of ["facebook", "instagram", "tiktok", "x"])
    await change({
      op: "account",
      brand: "Test garden",
      name: "Test " + network,
      language: "English",
      network,
    });
  const board = await store.read();
  const at = new Date(Date.now() + 86400000).toISOString();
  const rows = [
    {
      title: "Mint",
      variants: board.accounts.map((a) => ({
        account: a.id,
        text: "Mint " + a.network,
        at,
      })),
    },
  ];
  const scheduled = await change({
    op: "batch",
    campaign: "Garden",
    rows,
    schedule: true,
  });
  assert.equal(scheduled.posts.length, 4);
  assert.ok(
    scheduled.posts.every((p) => p.campaign === "Garden" && !p.dispatch),
  );
  await assert.rejects(() =>
    change({ op: "batch", campaign: "Duplicate", rows, schedule: true }),
  );
  const failed = structuredClone(scheduled);
  for (const p of failed.posts) {
    p.state = "paused";
    p.retryable = true;
  }
  failed.version++;
  await store.save(failed, scheduled);
  const paused = await store.read();
  assert.ok(paused.posts.every((p) => p.retryable));
  const next = await change({
    op: "retryFailed",
    ids: paused.posts.map((p) => p.id),
    at,
    confirmed: true,
  });
  assert.ok(
    next.posts.every(
      (p) =>
        p.state === "scheduled" &&
        !p.retryable &&
        !p.dispatch &&
        p.history.at(-1).action.includes("fresh approval"),
    ),
  );
  assert.equal(next.version, scheduled.version + 2);
  await store.pool.query(
    "CREATE TEMP TABLE topics (LIKE public.topics INCLUDING ALL)",
  );
  const draft = changeBoard(next, {
    op: "plan",
    title: "Synthetic AI video",
    schedule: false,
    campaign: "Spring",
    video: { style: "Simple" },
    variants: rows[0].variants,
  });
  const topic = {
    id: draft.posts[0].production.topic,
    title: "Synthetic AI video",
    format: "Both",
    style: "Simple",
  };
  await store.save(draft, next, { topic, insertMemory: async () => topic });
  const linked = await store.read();
  assert.equal(
    linked.posts.filter((p) => p.production?.topic === topic.id).length,
    4,
  );
  assert.equal(
    (await store.pool.query("SELECT id FROM pg_temp.topics")).rows[0].id,
    topic.id,
  );
  for (let i = 0; i < 16; i++) {
    await change({
      op: "account",
      brand: "Test garden",
      name: "Bulk " + i,
      language: "English",
      network: "facebook",
    });
  }
  const destinations = (await store.read()).accounts;
  const bulk = await change({
    op: "batch",
    campaign: "Bulk",
    schedule: false,
    rows: Array.from({ length: 25 }, (_, i) => ({
      title: "Draft " + i,
      variants: destinations.map((a) => ({
        account: a.id,
        text: "Draft " + i,
        at,
      })),
    })),
  });
  const ids = bulk.posts.filter((p) => p.campaign === "Bulk").map((p) => p.id);
  assert.equal(ids.length, 500);
  const bulkPaused = await change({ op: "pause", ids });
  assert.equal(
    bulkPaused.posts.filter(
      (p) =>
        p.campaign === "Bulk" && p.state === "paused" && p.history.length >= 2,
    ).length,
    500,
  );
  console.log("PASS · 500 draft inserts and updates with history");
  console.log(
    "PASS · shared video topic and four draft variants committed together",
  );
  console.log(
    "PASS · PostgreSQL campaign, conflict rollback, retry eligibility and fresh manual reminders",
  );
} finally {
  await store.close();
}
