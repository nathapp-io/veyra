import test from "node:test";
import { exerciseRevisionHttp } from "../revision-http-cases.mjs";
import { createTopicFixture, databaseSkipReason } from "./fixtures.mjs";
test("US-004 revision HTTP boundary and PostgreSQL round trip", { skip: databaseSkipReason() }, async () => {
  const fixture = await createTopicFixture();
  try { await exerciseRevisionHttp(fixture.url); } finally { await fixture.close(); }
});
