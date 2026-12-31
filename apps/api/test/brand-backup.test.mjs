import test from "node:test";
import { brandBackupCases, brandRecordCases } from "./brand-backup-cases.mjs";
import { openStorage } from "./storage-context.mjs";

for (const [name, scenario] of brandRecordCases) test(name, scenario);
for (const [name, scenario] of brandBackupCases)
  test(`${name} in memory`, (t) => scenario(() => openStorage(null, { defer: fn => t.after(fn) })));
