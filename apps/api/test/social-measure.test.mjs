import test from "node:test";
import assert from "node:assert/strict";
import { sample } from "./social-fixture.mjs";
import { changeBoard } from "../dist/modules/social/board.js";
import { archive, recover } from "../dist/modules/social/archive.js";
test("measurement windows lock independently, exclude forged fields and round-trip with attribution", () => {
  const board = sample(),
    p = board.posts[3];
  p.metrics = [];
  const details = {
    format: "Post",
    promotion: "Organic",
    hook: "Question",
    definition: "All interactions",
    costSen: 0,
  };
  const add = (b, hours, d = details, age = hours) =>
    changeBoard(
      b,
      {
        op: "measure",
        id: p.id,
        measurement: {
          hours,
          views: 0,
          interactions: 0,
          details: d,
          capturedAt: "forged",
        },
      },
      [],
      new Date(Date.parse(p.at) + age * 3600000),
    );
  assert.throws(() => add(board, 24, details, 23));
  assert.throws(() => add(board, 24, { ...details, costSen: -1 }));
  assert.throws(() => add(board, 24, { ...details, promotion: "yes" }));
  assert.throws(() => add(board, 24, { ...details, completionPercent: 20 }));
  assert.throws(() =>
    add(board, 24, { ...details, format: "Video", completionPercent: 0 }),
  );
  const first = add(board, 24, { ...details, token: "private" });
  assert.throws(() => add(first, 24));
  const next = add(first, 168);
  const metrics = next.posts[3].metrics;
  assert.deepEqual(
    metrics.map((m) => m.hours),
    [24, 168],
  );
  assert.equal(
    metrics[0].capturedAt,
    new Date(Date.parse(p.at) + 86400000).toISOString(),
  );
  assert.deepEqual(metrics[0].details, details);
  assert.deepEqual(
    recover(archive(next, () => undefined)).posts[3].metrics,
    metrics,
  );
});

test("video completion is bounded, optional and survives archive recovery", () => {
  const board = sample(),
    p = board.posts[3];
  p.metrics = [];
  const save = (completionPercent) =>
    changeBoard(
      board,
      {
        op: "measure",
        id: p.id,
        measurement: {
          hours: 24,
          views: 120,
          interactions: 3,
          details: {
            format: "Video",
            hook: "Question",
            promotion: "Organic",
            definition: "All interactions",
            completionPercent,
          },
        },
      },
      [],
      new Date(Date.parse(p.at) + 86400000),
    );
  for (const invalid of [-1, 101, null, "12", NaN])
    assert.throws(() => save(invalid));
  for (const n of [0, 56.25, 100]) {
    const saved = archive(save(n), () => undefined);
    assert.equal(
      recover(saved).posts[3].metrics[0].details.completionPercent,
      n,
    );
  }
});
