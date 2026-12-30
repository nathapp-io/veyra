import test from "node:test";
import assert from "node:assert/strict";
import { candidates, propose, outcomes } from "../app/social/planning.ts";

const now = Date.parse("2026-12-30T00:00:00Z");
const limits = {
  brand: "A",
  week: "2027-01-04",
  account: "",
  budget: 300,
  frequency: 2,
  hour: 12,
  costs: { a: 100, b: 100, c: 200 },
};
const choices = { locked: [], dismissed: [] };
function board() {
  const accounts = ["one", "two", "other", "paused"].map((id) => ({
    id,
    brand: id === "other" ? "B" : "A",
    paused: id === "paused",
  }));
  const posts = ["a", "b", "c", "d", "e", "f"].map((id, i) => ({
    id,
    account: ["one", "one", "two", "other", "paused", "one"][i],
    text: id === "b" ? "Ready?" : "Here.",
    state: "draft",
  }));
  return { posts, accounts, stale: ["f"] };
}
test("production drafts need an approved cut before reserving a slot", () => {
  const b = board();
  b.posts[0].production = { topic: "mint" };
  const eligible = () => candidates(b, "A", "").includes(b.posts[0]);
  assert.equal(eligible(), false);
  b.posts[0].production.cut = { job: "ready" };
  assert.equal(eligible(), true);
});
test("brand boundaries, cost in sen, rotation and occupied MYT days", () => {
  const b = board();
  b.posts.push({
    id: "old",
    account: "one",
    state: "scheduled",
    at: "2027-01-03T16:00:00Z",
  });
  const copy = structuredClone(b);
  assert.deepEqual(
    candidates(b, "A", "").map((p) => p.id),
    ["a", "b", "c"],
  );
  const plan = propose(b, limits, choices, [], now);
  assert.equal(plan.spent, 300);
  assert.deepEqual(
    plan.slots.map((s) => [s.id, s.at]),
    [
      ["c", "2027-01-04T04:00:00.000Z"],
      ["a", "2027-01-07T04:00:00.000Z"],
    ],
  );
  assert.deepEqual(b, copy);
  assert.equal(
    propose(b, { ...limits, account: "one", frequency: 1 }, choices, [], now)
      .slots.length,
    0,
  );
  assert.equal(
    propose(b, { ...limits, costs: { a: 0 } }, choices, [], now).slots.length,
    1,
  );
  assert.throws(() =>
    propose(b, { ...limits, week: "2027-01-05" }, choices, [], now),
  );
});
test("locked proposals reserve their cost and day, invalidated locks fail closed", () => {
  const b = board();
  const slot = propose(b, limits, choices, [], now).slots.find(
    (s) => s.id === "c",
  );
  const locked = { locked: [slot], dismissed: ["a"] };
  const plan = propose(b, { ...limits, hour: 1 }, locked, [], now);
  assert.deepEqual(
    plan.slots.find((s) => s.id === "c"),
    slot,
  );
  assert.deepEqual(
    plan.slots.map((s) => s.id),
    ["b", "c"],
  );
  assert.throws(() => propose(b, { ...limits, budget: 199 }, locked, [], now));
  b.stale.push("c");
  assert.throws(() => propose(b, limits, locked, [], now));
});
test("brief priority and timing require compatible outcomes and matching accounts", () => {
  const b = board();
  const cards = [
    {
      account: b.accounts[0],
      definition: "All interactions",
      format: "Post",
      lead: "Question",
      samples: [{ n: 4 }, { n: 5 }],
    },
  ];
  const plan = {
    account: "one",
    format: "Post",
    variable: "hour",
    baselineHook: "Question",
    baselineHour: 8,
    testHour: 21,
    hours: 24,
    outcome: "Interactions per 100 views",
    definition: "All interactions",
  };
  b.experiments = [{ id: "x", plan, cycles: [] }];
  b.results = [{ id: "x", state: "Test higher" }];
  const first = () =>
    propose(b, { ...limits, account: "one", frequency: 1 }, choices, cards, now)
      .slots[0];
  assert.equal(first().id, "b");
  assert.equal(first().at, "2027-01-04T13:00:00.000Z");
  b.experiments.push({ id: "y", plan, cycles: [] });
  b.results.push({ id: "y", state: "Baseline higher" });
  assert.match(first().reason, /Conflicting/);
  plan.account = "two";
  assert.equal(first().at, "2027-01-04T04:00:00.000Z");
  cards[0].tradeoff = true;
  assert.equal(first().id, "a");
});
test("weekly review separates missing costs, true zero, paid posts and retention", () => {
  const m = {
    hours: 24,
    views: 10,
    interactions: 2,
    capturedAt: "2026-12-09T00:00:00Z",
    details: {
      format: "Video",
      promotion: "Organic",
      definition: "All interactions",
      completionPercent: 0,
      costSen: 0,
    },
  };
  const post = {
    state: "recorded",
    account: "one",
    at: "2026-12-07T16:00:00Z",
    metrics: [m],
  };
  const paid = structuredClone(post);
  paid.metrics[0].details.promotion = "Paid";
  const review = () =>
    outcomes(
      [post, paid, { ...post, account: "two" }],
      { id: "one" },
      "2026-12-07",
      "Video",
      now,
    );
  assert.deepEqual(review(), { n: 1, total: 2, cost: 0, retention: 0 });
  assert.equal(
    outcomes(
      [post],
      { id: "one" },
      "2026-12-07",
      "Video",
      now,
      "Likes and comments",
    ).n,
    0,
  );
  m.details.costSen = 375;
  assert.equal(review().cost, 187.5);
  delete m.details.costSen;
  delete m.details.completionPercent;
  assert.deepEqual(review(), {
    n: 1,
    total: 2,
    cost: undefined,
    retention: undefined,
  });
  m.capturedAt = post.at;
  assert.equal(review().n, 0);
});
