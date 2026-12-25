/**
 * Editorial backup and restore in the memory store. The shared cases are the
 * same ones the PostgreSQL suite runs; each one opens fresh memory stores for
 * its source and target sides, so the two never share state.
 */
import test from "node:test";
import { sharedBackupCases } from "./backup-store-cases.mjs";
import { openStorage } from "./storage-context.mjs";

const memoryOpener = (t) => () => openStorage(null, { defer: (fn) => t.after(fn) });

for (const [acceptance, name, scenario] of sharedBackupCases) {
  test(`${acceptance} ${name} in the memory store`, async (t) => {
    await scenario(memoryOpener(t));
  });
}
