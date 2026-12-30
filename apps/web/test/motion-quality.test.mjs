import assert from "node:assert/strict";
import test from "node:test";
import { measureFrames, rating } from "../app/motion-quality.ts";

test("diagnostics distinguish static, abrupt and clipped frames", () => {
  const frames = Array.from({ length: 49 }, (_, i) =>
    new Uint8ClampedArray(10).fill(90 + i),
  );
  assert.deepEqual(measureFrames(frames), {
    longest: 0,
    dark: 0,
    bright: 0,
    jumps: 0,
  });
  assert.equal(measureFrames(frames.fill(frames[0])).longest, 48);
  frames[0] = new Uint8ClampedArray(10);
  frames[1] = new Uint8ClampedArray(10).fill(255);
  assert.deepEqual(measureFrames(frames), {
    longest: 46,
    dark: 1,
    bright: 1,
    jumps: 2,
  });
  assert.throws(() => measureFrames(frames.slice(1)));
});
test("a misleading action overrides the comparison score", () => {
  assert.equal(rating([5, 5, 5, 5, 5], true), "Rejected");
  assert.equal(rating([5, 5, 5, 0, 5], false), "Unrated");
  assert.equal(rating([5, 5, 5, 3, 5], false), "4.6/5 · Review");
  assert.equal(rating([4, 4, 4, 4, 4], false), "4.0/5 · Strong");
});
