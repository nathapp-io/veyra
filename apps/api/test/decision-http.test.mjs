import test from "node:test";
import { sharedDecisionHttpCases, withDecisionsHttpApp } from "./decision-http-cases.mjs";

for (const [acceptance, name, scenario] of sharedDecisionHttpCases) {
  test(`${acceptance} ${name} with the memory store`, async (t) => {
    await withDecisionsHttpApp(null, t, scenario);
  });
}
