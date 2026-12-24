/**
 * Motion lease, finish and candidate bytes in the memory store. The shared
 * cases are the same ones the PostgreSQL suite runs; the cases below add the
 * 10 MiB decoded clip limit and the decoder rules only a store without a
 * database should have to store.
 */
import assert from "node:assert/strict";
import test from "node:test";
import {
  MAX_MOTION_CLIP_BYTES,
  MOTION_CLIP,
  MOTION_CLIP_BYTES,
  claimedMotion,
  paddedClip,
  sharedMotionLeaseCases,
} from "./motion-lease-cases.mjs";
import { createClock } from "./render-store-cases.mjs";
import { openStorage } from "./storage-context.mjs";

const memoryStore = async (t) => {
  const clock = createClock();
  const store = await openStorage(null, { defer: (fn) => t.after(fn) }, { now: clock.now });
  return { store, clock };
};

for (const [acceptance, name, scenario] of sharedMotionLeaseCases) {
  test(`${acceptance} ${name} in the memory store`, async (t) => {
    const { store, clock } = await memoryStore(t);
    await scenario(store, clock);
  });
}

test("decodeMotionClip refuses an oversized clip before any format rule", async () => {
  const { MAX_MOTION_CLIP_BYTES, decodeMotionClip } = await import(
    "../dist/modules/topics/motion-lease.js"
  );
  assert.equal(MAX_MOTION_CLIP_BYTES, 10 * 1024 * 1024);
  // At the decoded limit the valid synthetic clip is accepted and its bytes are
  // the exact decoded ones.
  const atLimit = paddedClip(MAX_MOTION_CLIP_BYTES);
  const accepted = decodeMotionClip(atLimit.toString("base64"));
  assert.equal(accepted.kind, "ok");
  assert.equal(accepted.clip.length, MAX_MOTION_CLIP_BYTES);
  // One byte past the limit is refused on its length, whatever it holds: a
  // payload that is not even an MP4 is still reported as too large.
  assert.deepEqual(decodeMotionClip(paddedClip(MAX_MOTION_CLIP_BYTES + 1).toString("base64")), {
    kind: "tooLarge",
  });
  assert.deepEqual(
    decodeMotionClip(Buffer.alloc(MAX_MOTION_CLIP_BYTES + 1, 7).toString("base64")),
    { kind: "tooLarge" },
  );
  // Nothing that is not canonical base64 of a complete clip is ever accepted.
  assert.deepEqual(decodeMotionClip("not base64 !!"), { kind: "invalid" });
  assert.deepEqual(decodeMotionClip(null), { kind: "invalid" });
  assert.deepEqual(decodeMotionClip(""), { kind: "invalid" });
  assert.deepEqual(decodeMotionClip(MOTION_CLIP), { kind: "ok", clip: MOTION_CLIP_BYTES });
});
