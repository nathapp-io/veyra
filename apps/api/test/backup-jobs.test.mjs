/**
 * Media, slot and job backup in the memory store. The shared cases are the
 * same ones the PostgreSQL suite runs; each one opens fresh memory stores for
 * its source and target sides, so the two never share state. The case below
 * adds what only the memory store can say: a restored artifact serves detached
 * bytes that never leak into another store.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { sharedBackupJobCases } from "./backup-jobs-cases.mjs";
import { approvedDecision, eligibleCut } from "./cut-review-cases.mjs";
import { openStorage } from "./storage-context.mjs";

const memoryOpener = (t) => () => openStorage(null, { defer: (fn) => t.after(fn) });

for (const [acceptance, name, scenario] of sharedBackupJobCases) {
  test(`${acceptance} ${name} in the memory store`, async (t) => {
    await scenario(memoryOpener(t));
  });
}

test("a restored preview artifact serves detached bytes private to its store", async (t) => {
  const source = await memoryOpener(t)();
  const { seed, job } = await eligibleCut(source, "Restored artifact privacy");
  const approved = await source.decideCut(seed.subject.id, seed.revisionId, job.id, approvedDecision);
  assert.equal(approved?.canExport, true, "the seeded cut must be approved");

  const target = await memoryOpener(t)();
  const counts = await target.restoreBackup(iterateRecords(source));
  assert.equal(counts.previewArtifact, 2, "the pair is two artifact records");

  const ids = [seed.subject.id, seed.revisionId, job.id, "video"];
  const restored = await target.readPreviewMedia(...ids);
  const expected = await source.readPreviewMedia(...ids);
  assert.ok(Buffer.isBuffer(restored) && restored.length > 0, "the restored artifact has bytes");
  assert.deepEqual(restored, expected);

  // The bytes the caller receives are its own: mutating them reaches nothing.
  restored.fill(0);
  assert.deepEqual(await target.readPreviewMedia(...ids), expected);

  // The restored artifact is private to the store that restored it.
  const other = await memoryOpener(t)();
  assert.equal(await other.readPreviewMedia(...ids), null);
  await other.insert(seed.subject);
  assert.equal(await other.readPreviewMedia(...ids), null);
});

/** Yields every record of one store's export, as restoreBackup consumes them. */
async function* iterateRecords(store) {
  for await (const record of store.exportBackup()) yield record;
}
