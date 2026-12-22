import test from "node:test";
import { exerciseHttp } from "../research-cases.mjs";
import { createTopicFixture, databaseSkipReason } from "./fixtures.mjs";
test(
  "Research HTTP with PostgreSQL",
  { skip: databaseSkipReason() },
  async () => {
    const fixture = await createTopicFixture();
    try {
      await exerciseHttp(fixture.url);
    } finally {
      await fixture.close();
    }
  },
);
