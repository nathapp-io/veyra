/**
 * Cut export in the memory store. The shared cases are the same ones the
 * PostgreSQL suite runs; the case below adds what only the memory store can
 * assert here: bytes never outlive the store that served them and no other
 * store is handed a copy.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { sharedCutExportCases, markerPair } from "./cut-export-cases.mjs";
import { approvedDecision, eligibleCut } from "./cut-review-cases.mjs";
import { openStorage } from "./storage-context.mjs";

const memoryStore = (t) =>
  openStorage(null, { defer: (fn) => t.after(fn) });

for (const [acceptance, name, scenario] of sharedCutExportCases) {
  test(`${acceptance} ${name} in the memory store`, async (t) => {
    await scenario(await memoryStore(t));
  });
}

test("a new memory store serves no approved export of another store", async (t) => {
  const first = await memoryStore(t);
  const pair = markerPair("M");
  const { seed, job } = await eligibleCut(first, "Forgotten approved cut", { pair });
  await first.decideCut(seed.subject.id, seed.revisionId, job.id, approvedDecision);
  assert.deepEqual(
    await first.exportCut(seed.subject.id, seed.revisionId, job.id, "video"),
    pair.mp4Bytes,
  );

  // The second store holds nothing of the first store's job or artifacts.
  const second = await memoryStore(t);
  assert.equal(await second.exportCut(seed.subject.id, seed.revisionId, job.id, "video"), null);
  await second.insert(seed.subject);
  assert.equal(await second.exportCut(seed.subject.id, seed.revisionId, job.id, "video"), null);
  assert.equal(await second.exportCut(seed.subject.id, seed.revisionId, job.id, "captions"), null);
});
