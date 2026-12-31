import test from "node:test";
import { inputCases, sharedBrandCases } from "./brand-store-cases.mjs";
import { openStorage } from "./storage-context.mjs";

for (const [name, scenario] of inputCases) test(`R1 brand input ${name}`, scenario);
for (const [rule, name, scenario] of sharedBrandCases)
  test(`${rule} ${name} in memory`, async (t) => scenario(await openStorage(null, { defer: fn => t.after(fn) })));
