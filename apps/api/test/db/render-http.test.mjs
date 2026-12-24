import test from "node:test";
import { exerciseHttpLifecycle } from "../render-http.test.mjs";
import { createTopicFixture, databaseSkipReason } from "./fixtures.mjs";

test("US-004 render HTTP lifecycle and finish replay on isolated PostgreSQL", { skip: databaseSkipReason() }, async () => {
  const fixture = await createTopicFixture();
  try { await exerciseHttpLifecycle(fixture.url); } finally { await fixture.close(); }
});
