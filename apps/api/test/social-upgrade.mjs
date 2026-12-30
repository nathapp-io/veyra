// Run seed on migration 0020 and verify through 0023, using a disposable database.
import assert from "node:assert/strict";
import pg from "pg";
const connectionString = process.env.VEYRA_DATABASE_URL;
assert.ok(new URL(connectionString).pathname.endsWith("_test"));
const board = {
  version: 8,
  brands: ["Studio", "Local"],
  groups: [{ brand: "Studio", name: "Both", ids: ["one", "two"] }],
  charges: [{ month: "2026-12", amount: 15 }],
  accounts: ["one", "two"].map((id) => ({
    id,
    name: id,
    network: "facebook",
    language: "English",
    brand: "Studio",
    paused: false,
  })),
  posts: ["one", "two"].map((account) => ({
    id: "p" + account,
    account,
    plan: "test",
    text: "Original",
    at: "2026-12-30T09:30:00.000Z",
    title: "Hello",
    state: "draft",
    history: [{ at: "2026-12-30T09:00:00.000Z", action: "Created" }],
    metrics: [{ hours: 24, views: 42, interactions: 2 }],
  })),
  inbox: [
    {
      id: "m",
      account: "one",
      postId: "pone",
      kind: "comment",
      text: "Question",
      reply: "",
      closed: false,
    },
  ],
};
if (process.argv[2] === "seed") {
  const db = new pg.Client({ connectionString });
  await db.connect();
  try {
    await db.query('INSERT INTO "SocialBoard" VALUES(1,8,$1)', [board]);
  } finally {
    await db.end();
  }
} else {
  const { PlannerStorage } = await import("../dist/modules/social/storage.js");
  const { changeBoard } = await import("../dist/modules/social/board.js");
  const a = new PlannerStorage(connectionString),
    b = new PlannerStorage(connectionString);
  try {
    const original = await a.read();
    assert.deepEqual(original, board);
    const edit = (id, text) =>
      changeBoard(original, { op: "edit", id, text, at: board.posts[0].at });
    await Promise.all([
      a.save(edit("pone", "A"), original),
      b.save(edit("ptwo", "B"), original),
    ]);
    const latest = await b.read();
    assert.equal(latest.version, 10);
    assert.deepEqual(
      latest.posts.map((p) => p.text),
      ["A", "B"],
    );
    await assert.rejects(a.save(edit("pone", "Overwrite"), original), {
      status: 409,
    });
    const current = await a.read();
    assert.deepEqual(current, latest);
    console.log(
      "Migration parity, independent writes, and collision rollback passed.",
    );
  } finally {
    await a.close();
    await b.close();
  }
}
