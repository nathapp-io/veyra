import test from "node:test";
import { sharedDecisionHttpCases, withDecisionsHttpApp } from "../decision-http-cases.mjs";
import { createTopicFixture, databaseSkipReason } from "./fixtures.mjs";

for (const [acceptance, name, scenario] of sharedDecisionHttpCases) {
  test(`${acceptance} ${name} with PostgreSQL`, { skip: databaseSkipReason() }, async (t) => {
    const fixture = await createTopicFixture();
    try {
      await withDecisionsHttpApp(fixture.url, t, scenario);
    } finally {
      // The application closes first, on the hook registered by the helper.
      t.after(() => fixture.close());
    }
  });
}
