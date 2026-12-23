import test from "node:test";
import { exerciseMediaHttp } from "../media-http-cases.mjs";
import { createTopicFixture, databaseSkipReason } from "./fixtures.mjs";
test("US-004 media HTTP routes on PostgreSQL", { skip: databaseSkipReason() }, async () => {
  const fixture = await createTopicFixture();
  try { await exerciseMediaHttp(fixture.url); } finally { await fixture.close(); }
});
