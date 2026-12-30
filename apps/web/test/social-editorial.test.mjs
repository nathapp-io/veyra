import assert from "node:assert/strict";
import test from "node:test";
import { weeklyBrief, editorialPrompt } from "../app/social/performance.ts";
const accounts = ["a", "b"].map((id) => ({
  id,
  name: "Private handle",
  brand: "Private brand",
  network: "instagram",
  language: "Private language",
}));
const week = "2026-12-28";
const now = Date.parse("2027-01-12T00:00:00Z");
function batch(review = false) {
  return (review ? [1, 2, 3, 7, 8, 9] : [7, 8, 9, 1, 2, 3]).map(
    (interactions, i) => ({
      account: "a",
      id: (review ? "review" : "private") + i,
      state: "recorded",
      title: "Private topic",
      url: "https://instagram.com/p/" + i,
      at: review ? "2026-12-27T16:00:00.000Z" : "2026-12-02T00:00:00.000Z",
      metrics: [
        {
          hours: 24,
          views: 100,
          interactions,
          capturedAt: review
            ? "2026-12-29T00:00:00.000Z"
            : "2026-12-03T00:00:00.000Z",
          details: {
            format: "Video",
            promotion: "Organic",
            definition: "All interactions",
            hook: i < 3 ? "Question" : "Statement",
            completionPercent: i < 3 ? 0 : 75,
          },
        },
      ],
    }),
  );
}
const run = (posts, at = now) =>
  weeklyBrief(accounts, posts, 24, week, at).cards[0];
test("later results and late entries cannot alter the original brief or enter the prompt", () => {
  const history = batch(),
    review = batch(true);
  const card = run([...history, ...review]);
  assert.equal(card.lead, "Question");
  assert.equal(card.review.state, "reversed");
  assert.equal(card.tradeoff, true);
  assert.equal(card.samples[0].completion?.median, 0);
  assert.equal(card.samples[0].example.title, "Private topic");
  assert.equal(card.samples[0].median, 8);
  assert.deepEqual(card.samples[0].range, [7, 9]);
  const prompt = editorialPrompt(card, 24);
  assert.equal(prompt, editorialPrompt(run(history), 24));
  assert.doesNotMatch(prompt, /private|https|reversed|2026/i);
  assert.equal(
    run([...history, ...review], Date.parse("2026-12-31")).review.state,
    "pending",
  );
  assert.equal(run(history).review.state, "insufficient");
  history[0].metrics[0].capturedAt = "2026-12-27T16:00:00.000Z";
  assert.equal(run([...history, ...review]).lead, undefined);
});
test("sparse, tied and unstable comparisons never enable a prompt", () => {
  for (const mutate of [
    (p) => (p.account = "b"),
    (p) => (p.metrics[0].details.promotion = "Paid"),
    (p) => (p.metrics[0].details.definition = "Likes and comments"),
    (p) => (p.metrics[0].details.format = "Post"),
    (p) => (p.metrics[0].hours = 168),
    (p) => (p.at = "2026-11-29T15:59:59.999Z"),
    (p) => (p.metrics[0].views = 0),
  ]) {
    const posts = batch();
    mutate(posts[0]);
    for (const card of weeklyBrief(accounts, posts, 24, week, now).cards) {
      assert.equal(card.lead, undefined);
      assert.equal(editorialPrompt(card, 24), undefined);
    }
  }
  const posts = batch();
  for (const [i, v] of [0, 3, 4, 2, 2, 2].entries())
    posts[i].metrics[0].interactions = v;
  assert.equal(run(posts).lead, undefined);
  posts[1].metrics[0].interactions = 2;
  assert.equal(run(posts).lead, undefined);
});
test("consistent results, missing retention and Monday cutoff", () => {
  const posts = batch(),
    review = batch(true);
  for (const [i, p] of review.entries())
    p.metrics[0].interactions = i < 3 ? 10 : 3;
  posts[0].at = "2026-11-29T16:00:00.000Z";
  delete posts[0].metrics[0].details.completionPercent;
  const card = run([...posts, ...review]);
  assert.equal(card.review.state, "repeated");
  assert.equal(card.samples[0].completion, undefined);
  assert.equal(card.tradeoff, false);
});

test("seven-day windows wait until the last post can mature and account for every exclusion", () => {
  const posts = [...batch(), ...batch(true)];
  for (const p of posts) {
    p.metrics[0].hours = 168;
    p.metrics[0].capturedAt = new Date(
      Date.parse(p.at) + 168 * 3600000,
    ).toISOString();
  }
  const ready = Date.parse("2027-01-11T00:00:00+08:00");
  const brief = (at) => weeklyBrief(accounts, posts, 168, week, at);
  assert.equal(brief(ready - 1).cards[0].review.state, "pending");
  assert.equal(brief(ready).cards[0].review.state, "reversed");
  posts[0].metrics[0].details.hook = "Unknown";
  posts[1].metrics[0].capturedAt = "2026-12-30T00:00:00.000Z";
  posts[2].metrics = [];
  const result = brief(ready);
  assert.equal(result.considered, 6);
  assert.equal(result.used, 3);
  assert.deepEqual(
    result.exclusions.map((r) => r.reason),
    [
      "Other or unknown opening",
      "Saved after the cutoff",
      "Missing measurement",
    ],
  );
  assert.equal(result.cards[0].lead, undefined);
});
