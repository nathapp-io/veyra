import test from "node:test";
import { sharedDecisionCases } from "./decision-cases.mjs";
import { openStorage } from "./storage-context.mjs";

for (const [acceptance, name, scenario] of sharedDecisionCases) {
  test(`${acceptance} ${name} in the memory store`, async (t) => {
    await scenario(await openStorage(null, { defer: (fn) => t.after(fn) }));
  });
}
