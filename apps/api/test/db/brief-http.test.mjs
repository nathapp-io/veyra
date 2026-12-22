import test from "node:test";
import { exerciseBriefHttp } from "../brief-http-cases.mjs";
import { createTopicFixture, databaseSkipReason } from "./fixtures.mjs";
test("US-004 brief HTTP boundary with PostgreSQL", { skip: databaseSkipReason() }, async () => {
  const fixture = await createTopicFixture();
  try { await exerciseBriefHttp(fixture.url); } finally { await fixture.close(); }
});
