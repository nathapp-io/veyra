import test from "node:test";
import assert from "node:assert/strict";
import { planMotion } from "../dist/modules/ai/motion-plan.js";

const pair = { provider: "test", modelId: "local" };
const request = {
  ...pair,
  confirmed: true,
  beat: "Hook",
  scene: {
    line: "A useful test",
    seconds: 4,
    caption: "Look",
    note: "",
    private: "DO_NOT_SEND",
  },
};
const suggestion = {
  treatment: "motion",
  reason: "Show the setup",
  direction: "Slide right.",
};

test("motion planning limits disclosure to the confirmed scene and configured pair", async () => {
  const calls = [];
  const complete = async (input) => {
    calls.push(input);
    return { stopReason: "stop", text: JSON.stringify(suggestion) };
  };
  for (const patch of [
    { confirmed: false },
    { provider: "other" },
    { beat: "Audio" },
    { scene: null },
  ]) {
    await assert.rejects(planMotion({ ...request, ...patch }, pair, complete), {
      status: 400,
    });
  }
  assert.equal(calls.length, 0);
  assert.deepEqual(await planMotion(request, pair, complete), suggestion);
  assert.equal(calls.length, 1);
  assert.doesNotMatch(calls[0].prompt, /DO_NOT_SEND/);
  assert.match(calls[0].prompt, /A useful test/);
});

test("motion advice rejects unsafe or incomplete model responses", async () => {
  for (const result of [
    { stopReason: "length", text: JSON.stringify(suggestion) },
    { stopReason: "stop", text: "invalid" },
    { stopReason: "stop", text: JSON.stringify(suggestion), toolCalls: [{}] },
    ...[
      { direction: "" },
      { direction: "x".repeat(501) },
      { treatment: "graphic" },
      { treatment: "other" },
    ].map((p) => ({
      stopReason: "stop",
      text: JSON.stringify({ ...suggestion, ...p }),
    })),
  ])
    await assert.rejects(
      planMotion(request, pair, async () => result),
      { status: 503 },
    );
});
