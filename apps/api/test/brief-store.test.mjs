import test from "node:test";
import assert from "node:assert/strict";
import { sharedBriefCases } from "./brief-cases.mjs";
import { openStorage } from "./storage-context.mjs";

/** One memory store per test, closed when the test finishes. */
const memoryStore = (t) =>
  openStorage(null, { defer: (fn) => t.after(fn) });

for (const [acceptance, name, scenario] of sharedBriefCases) {
  test(`${acceptance} ${name} in the memory store`, async (t) => {
    await scenario(await memoryStore(t));
  });
}

test("a second memory application has its own brief view", async (t) => {
  const first = await memoryStore(t);
  const subject = { id: "6f3d3a5c-1f4e-4a6e-9d3d-6b6f9f4c1a01", title: "A", format: "Post" };
  await first.insert(subject);
  await first.readBrief(subject.id);
  const second = await memoryStore(t);
  assert.equal(await second.readBrief(subject.id), null);
  assert.deepEqual(await second.list(), []);
});
