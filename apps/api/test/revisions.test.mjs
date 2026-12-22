import test from "node:test";
import assert from "node:assert/strict";
import { sharedRevisionCases } from "./revision-cases.mjs";
import { openStorage } from "./storage-context.mjs";

/** One memory store per test, closed when the test finishes. */
const memoryStore = (t) =>
  openStorage(null, { defer: (fn) => t.after(fn) });

for (const [acceptance, name, scenario] of sharedRevisionCases) {
  test(`${acceptance} ${name} in the memory store`, async (t) => {
    await scenario(await memoryStore(t));
  });
}

test("a second memory application has its own revision view", async (t) => {
  const first = await memoryStore(t);
  const subject = { id: "6f3d3a5c-1f4e-4a6e-9d3d-6b6f9f4c1a02", title: "A", format: "Both" };
  await first.insert(subject);
  const view = await first.readRevisions(subject.id, "Post");
  assert.deepEqual(view, { topicId: subject.id, kind: "Post", history: [], choices: [] });

  const second = await memoryStore(t);
  assert.equal(await second.readRevisions(subject.id, "Post"), null);
  await second.insert(subject);
  assert.deepEqual(await second.readRevisions(subject.id, "Post"), view);
  assert.deepEqual(await first.readRevisions(subject.id, "Post"), view);
});
