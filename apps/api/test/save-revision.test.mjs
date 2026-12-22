import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { coherentDuringStatusChange, exactEntry, freezeBrief } from "./revision-cases.mjs";
import { cleanBrief, saveRevisionSeed, sharedSaveCases } from "./save-revision-cases.mjs";
import { openStorage } from "./storage-context.mjs";

/** One memory store per test, closed when the test finishes. */
const memoryStore = (t) =>
  openStorage(null, { defer: (fn) => t.after(fn) });

for (const [acceptance, name, scenario] of sharedSaveCases) {
  test(`${acceptance} ${name} in the memory store`, async (t) => {
    await scenario(await memoryStore(t));
  });
}

// US-002's populated read scenarios repeated over revisions written by the
// store's own saveRevision, not over a projection fed directly.
test("US-003 the exact stored entry scenario runs over memory saveRevision", async (t) => {
  const store = await memoryStore(t);
  await exactEntry(store, saveRevisionSeed(store));
});

test("US-003 the read during a status change scenario runs over memory saveRevision", async (t) => {
  const store = await memoryStore(t);
  await coherentDuringStatusChange(store, saveRevisionSeed(store));
});

/** AC-2 */
test("AC-2 memory readRevisions after the first save returns a head with editorial absent", async (t) => {
  const store = await memoryStore(t);
  const { subject, brief } = await cleanBrief(store, "Post", "Draft head");
  const saved = await store.saveRevision(subject.id, "Post", {
    snapshotId: brief.id,
    expectedHeadId: null,
    text: "First draft",
  });
  assert.ok(saved.history, "the first save must succeed");
  assert.equal("editorial" in saved.history[0], false);
  assert.deepEqual(Object.keys(saved.history[0]).sort(), [
    "briefVersion",
    "needsReview",
    "revision",
  ]);

  const view = await store.readRevisions(subject.id, "Post");
  assert.equal(view.history.length, 1);
  assert.equal(view.history[0].revision.id, saved.history[0].revision.id);
  assert.equal("editorial" in view.history[0], false);
  assert.deepEqual(Object.keys(view.history[0]).sort(), [
    "briefVersion",
    "needsReview",
    "revision",
  ]);
  assert.deepEqual(view, saved);
});

/** AC-14 */
test("AC-14 memory saves return detached views whose mutation cannot alter stored revisions", async (t) => {
  const store = await memoryStore(t);
  const subject = { id: randomUUID(), title: "Detached", format: "Both" };
  await store.insert(subject);
  const citation = { id: randomUUID(), kind: "citation", value: "Lab notes" };
  await store.addSource(subject.id, citation);
  const kept = { id: randomUUID(), sourceId: citation.id, text: "Sample size", status: "open" };
  await store.addClaim(subject.id, kept);
  await store.setClaimStatus(subject.id, kept.id, "verified");
  const brief = await freezeBrief(store, subject.id, "First");

  const saved = await store.saveRevision(subject.id, "Post", {
    snapshotId: brief.id,
    expectedHeadId: null,
    text: "First draft",
  });
  assert.ok(saved.history, "the save must succeed");
  const expected = structuredClone(saved);

  saved.topicId = "mutated";
  saved.kind = "Video";
  saved.history[0].revision.text = "Mutated text";
  saved.history[0].revision.version = 99;
  saved.history[0].revision.snapshotId = randomUUID();
  saved.history[0].briefVersion = 99;
  saved.history[0].needsReview = true;
  saved.history.push({ ...structuredClone(saved.history[0]) });
  saved.choices[0].snapshotId = randomUUID();
  saved.choices[0].briefVersion = 42;
  saved.choices.push({ snapshotId: randomUUID(), briefVersion: 7 });

  assert.deepEqual(await store.readRevisions(subject.id, "Post"), expected);

  // The caller's input object is not retained either: changing it afterwards
  // leaves the stored revision alone.
  const input = { snapshotId: brief.id, expectedHeadId: expected.history[0].revision.id, text: "Second" };
  const second = await store.saveRevision(subject.id, "Post", input);
  assert.deepEqual(second.history.map((entry) => entry.revision.version), [2, 1]);
  const stored = structuredClone(second);
  input.text = "Mutated input";
  input.snapshotId = randomUUID();
  input.expectedHeadId = randomUUID();
  assert.deepEqual(await store.readRevisions(subject.id, "Post"), stored);
  assert.equal(stored.history[0].revision.text, "Second");
});
