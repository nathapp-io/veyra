import test from "node:test";
import assert from "node:assert/strict";
import { monday, performanceReport } from "../app/social/performance.ts";
const accounts = ["a", "b"].map((id) => ({
  id,
  name: id,
  network: "instagram",
  brand: "Demo",
  language: "Malay",
}));
const week = "2026-12-28";
function sample() {
  return [2, 9, 5, 1, 2, 3].map((interactions, i) => ({
    account: "a",
    id: String(i),
    at: "2026-12-27T16:00:00.000Z",
    state: "recorded",
    title: "Private",
    text: "Hidden",
    dispatch: { token: "secret" },
    metrics: [
      {
        hours: 24,
        views: 100,
        interactions,
        capturedAt: "2026-12-29T12:00:00.000Z",
        details: {
          format: "Post",
          hook: i < 3 ? "Question" : "Statement",
          definition: "Likes and comments",
          promotion: "Organic",
        },
      },
    ],
  }));
}
const report = (posts, hours = 24) =>
  performanceReport(accounts, posts, hours, week).rows[0];
test("MYT weeks, deterministic report, medians and sparse comparisons", () => {
  assert.equal(monday("2026-12-27T15:59:59.999Z"), "2026-12-21");
  const posts = sample();
  const r = report(posts);
  assert.deepEqual(r, report(posts));
  assert.doesNotMatch(JSON.stringify(r), /Hidden|secret/);
  assert.equal(r.groups[0].median, 2.5);
  assert.deepEqual(
    r.groups[0].hooks.map((h) => h.median),
    [5, 2],
  );
  assert.match(r.groups[0].suggestion, /a question/);
  assert.equal(report(posts.slice(1)).groups[0].suggestion, undefined);
  assert.equal(report(posts, 168).groups.length, 0);
  assert.equal(report(posts, 168).records[0].excluded, "Missing measurement");
});
test("separate accounts, formats, definitions and explain exclusions", () => {
  for (const mutate of [
    (p) => (p.account = "b"),
    (p) => (p.metrics[0].details.format = "Video"),
    (p) => (p.metrics[0].details.definition = "All interactions"),
    (p) => (p.at = "2026-12-27T15:00:00.000Z"),
  ]) {
    const posts = sample();
    mutate(posts[0]);
    assert.ok(report(posts).groups.every((g) => !g.suggestion));
  }
  const posts = sample();
  posts[0].metrics[0].details.promotion = "Paid";
  posts[1].metrics[0].views = 0;
  delete posts[2].metrics[0].capturedAt;
  posts[3].metrics[0].details.promotion = "Unknown";
  assert.deepEqual(
    report(posts)
      .records.slice(0, 4)
      .map((r) => r.excluded),
    [
      "Paid promotion",
      "Zero views",
      "Legacy or unattributed",
      "Unknown promotion",
    ],
  );
});
