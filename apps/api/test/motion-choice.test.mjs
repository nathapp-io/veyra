/**
 * Motion choice — promoting a ready clip to a generated MP4 and restoring the
 * original still — in the memory store. The shared cases are the same ones the
 * PostgreSQL suite runs; the cases below add the projection rules and the
 * generated name only a store without a database holds directly.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { sharedMotionChoiceCases } from "./motion-choice-cases.mjs";
import { openStorage } from "./storage-context.mjs";

const memoryStore = async (t) => openStorage(null, { defer: (fn) => t.after(fn) });

for (const [acceptance, name, scenario] of sharedMotionChoiceCases) {
  test(`${acceptance} ${name} in the memory store`, async (t) => {
    const store = await memoryStore(t);
    await scenario(store);
  });
}

test("generatedMotionName derives one MP4 name from the source file stem", async () => {
  const { generatedMotionName } = await import("../dist/modules/topics/motion-choice.js");
  assert.equal(generatedMotionName("hook-still.png"), "hook-still-motion.mp4");
  assert.equal(generatedMotionName("  Setup photo.JPG  "), "Setup photo-motion.mp4");
  assert.equal(generatedMotionName("photo.jpeg"), "photo-motion.mp4");
  // A name with no stem keeps a readable fallback, and no import is renamed.
  assert.equal(generatedMotionName(".png"), "still-motion.mp4");
  assert.equal(generatedMotionName("   "), "still-motion.mp4");
});

test("motionChoiceInput refuses anything but a use or restore of one UUID", async () => {
  const { motionChoiceInput } = await import("../dist/modules/topics/motion-choice.js");
  const id = "6f9619ff-8b86-d011-b42d-00c04fc964ff";
  assert.deepEqual(motionChoiceInput({ action: "use", expectedAssetId: id }), {
    action: "use",
    expectedAssetId: id,
  });
  assert.deepEqual(
    motionChoiceInput({ action: "restore", expectedAssetId: id.toUpperCase() }),
    { action: "restore", expectedAssetId: id },
    "an expected id compares canonically, as PostgreSQL compares UUIDs",
  );
  for (const choice of [
    { action: "use", expectedAssetId: null },
    { action: "use", expectedAssetId: "not-a-uuid" },
    { action: "restore", expectedAssetId: 42 },
    { action: "publish", expectedAssetId: id },
    { expectedAssetId: id },
    null,
    undefined,
  ]) {
    assert.equal(motionChoiceInput(choice), null, `${JSON.stringify(choice)} is unreadable`);
  }
});
