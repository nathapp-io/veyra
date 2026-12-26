import test from "node:test";
import { sharedStudioCases } from "./studio-store-cases.mjs";
import { createClock } from "./render-store-cases.mjs";
import { openStorage } from "./storage-context.mjs";

for (const [ac, name, scenario] of sharedStudioCases) {
  test(`${ac} ${name} in memory`, async (t) => {
    const clock = createClock();
    const store = await openStorage(null, { defer: fn => t.after(fn) }, { now: clock.now });
    await scenario(store, clock);
  });
}
