import test from "node:test";
import assert from "node:assert/strict";
import { changeBoard } from "../dist/modules/social/board.js";
import { experimentResults } from "../dist/modules/social/experiments.js";
import { archive, recover } from "../dist/modules/social/archive.js";
import { plan, reminders } from "./social-experiment-fixture.mjs";
const start = new Date("2029-12-31T00:00:00.000Z");
const apply = (b, c, at = start) => changeBoard(b, c, [], at);
const create = (p = plan) =>
  apply(reminders(p.variable === "hour"), { op: "startExperiment", plan: p });
const pair = (b, n = 0) =>
  apply(b, {
    op: "addCycle",
    id: b.experiments[0].id,
    baseline: "r" + 2 * n,
    test: "r" + (2 * n + 1),
  });
const result = (b) => experimentResults(b)[0];
function complete(p = plan, values = [1, 5, 2, 5, 4, 6]) {
  let b = create(p);
  for (let i = 0; i < p.target; i++) b = pair(b, i);
  for (const [i, post] of b.posts.entries()) {
    const id = post.id,
      at = new Date(post.at);
    b = apply(
      b,
      { op: "record", id, url: "https://instagram.com/p/" + id },
      at,
    );
    const details = {
      format: p.format,
      hook: p.variable === "hook" && i % 2 ? "Question" : "Statement",
      promotion: "Organic",
      definition: plan.definition,
      ...(p.format === "Video" ? { completionPercent: values[i] } : {}),
    };
    b = apply(
      b,
      {
        op: "measure",
        id,
        measurement: {
          hours: p.hours,
          views: p.outcome === "Views" ? values[i] : 100,
          interactions: values[i],
          details,
        },
      },
      new Date(+at + p.hours * 3600000),
    );
  }
  return b;
}
test("locks the outcome, one variable and target before assigning two future reminders", () => {
  for (const changes of [
    { variable: "both" },
    { testHour: 8 },
    { target: 2 },
    { target: 4.5 },
    { outcome: "Video completion", definition: undefined },
    { account: "bad" },
    { hours: 48 },
    { baselineHour: 24 },
    { variable: "hour", testHour: 9 },
    { outcome: "Views" },
  ])
    assert.throws(() => create({ ...plan, ...changes }));
  const b = create();
  assert.deepEqual(pair(b).posts, b.posts);
  assert.throws(() => pair(pair(b)));
  assert.throws(() => pair(pair(b, 1), 0));
  assert.throws(() =>
    apply(
      b,
      { op: "addCycle", id: b.experiments[0].id, baseline: "r0", test: "r1" },
      new Date(b.posts[0].at),
    ),
  );
  for (const change of [
    { account: "a1" },
    { text: " BASIL GUIDE 0! https://example.invalid" },
    { state: "recorded" },
    { dispatch: { state: "queued" } },
    { at: "2030-01-02T03:00:00.000Z" },
    { source: { kind: "Video" } },
  ]) {
    const bad = structuredClone(b);
    Object.assign(bad.posts[1], change);
    assert.throws(() => pair(bad));
  }
  const second = apply(pair(b), { op: "startExperiment", plan });
  assert.throws(() => pair(second));
});
test("paired medians require a full target and consistent direction", () => {
  const b = complete(),
    r = result(b);
  assert.equal(r.state, "Test higher");
  assert.throws(() =>
    apply(
      b,
      {
        op: "stopExperiment",
        id: b.experiments[0].id,
        reason: "Discard outcome",
      },
      new Date("2030-02-01"),
    ),
  );
  assert.equal(r.baselineMedian, 2);
  assert.equal(r.testMedian, 5);
  assert.equal(r.medianDifference, 3);
  assert.equal(
    result(complete(plan, [9, 2, 9, 2, 8, 3])).state,
    "Baseline higher",
  );
  assert.equal(
    result(complete(plan, [9, 2, 1, 2, 8, 3])).state,
    "Inconclusive",
  );
  assert.equal(
    result(complete(plan, [1, 1, 2, 5, 3, 4])).state,
    "Inconclusive",
  );
  b.posts[5].metrics = [];
  assert.equal(result(b).state, "Collecting");
  assert.equal(result(b).measured, 2);
});
test("time tests hold the opening fixed, honor MYT and distinguish zero from missing", () => {
  const timed = {
    ...plan,
    variable: "hour",
    testHour: 18,
    outcome: "Views",
    definition: undefined,
    hours: 168,
  };
  const b = complete(timed, [0, 1, 0, 2, 1, 3]);
  assert.equal(result(b).state, "Test higher");
  b.posts[1].metrics[0].details.hook = "Question";
  assert.equal(result(b).state, "Inconclusive");
  const video = complete({
    ...timed,
    format: "Video",
    outcome: "Video completion",
  });
  assert.equal(result(video).state, "Test higher");
  delete video.posts[1].metrics[0].details.completionPercent;
  assert.equal(result(video).state, "Inconclusive");
});
test("deviations cannot be discarded and notes and assignments survive recovery", () => {
  for (const change of [
    (p) => (p.text = "Changed"),
    (p) => (p.at = "2030-01-01T03:00:00.000Z"),
    (p) => (p.metrics[0].details.promotion = "Paid"),
    (p) => (p.metrics[0].details.definition = "All interactions"),
    (p) => (p.metrics[0].views = 0),
  ]) {
    const b = complete();
    change(b.posts[0]);
    assert.equal(result(b).state, "Inconclusive");
  }
  let b = complete();
  const id = b.experiments[0].id;
  b = apply(
    b,
    { op: "noteCycle", id, cycle: 0, text: "Holiday campaign" },
    new Date("2030-02-01"),
  );
  const restored = recover(archive(b, () => undefined));
  assert.equal(result(restored).state, "Inconclusive");
  assert.equal(
    restored.experiments[0].cycles[0].notes[0].text,
    "Holiday campaign",
  );
  assert.equal(restored.experiments[0].plan.account, restored.accounts[0].id);
  b.experiments[0].cycles[0].baseline.post = "r1";
  assert.throws(() => archive(b, () => undefined));
  const open = pair(create());
  const stopId = open.experiments[0].id;
  const stopped = apply(open, {
    op: "stopExperiment",
    id: stopId,
    reason: "Product changed",
  });
  assert.equal(result(stopped).state, "Inconclusive");
  assert.throws(() => pair(stopped, 1));
  assert.deepEqual(stopped.posts, open.posts);
});
