import test from "node:test";
import { sharedBrandCases } from "../brand-store-cases.mjs";
import { openStorage } from "../storage-context.mjs";
import { createTopicFixture, databaseSkipReason } from "./fixtures.mjs";

for (const [rule, name, scenario] of sharedBrandCases)
  test(`${rule} ${name} in PostgreSQL across sessions`, { skip: databaseSkipReason() }, async (t) => {
    const fixture = await createTopicFixture({ schema: `brand "${crypto.randomUUID()}"` });
    t.after(() => fixture.close());
    const cleanup = { defer: fn => t.after(fn) };
    await scenario(await openStorage(fixture.url, cleanup), await openStorage(fixture.url, cleanup));
  });
