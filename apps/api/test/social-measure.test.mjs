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
