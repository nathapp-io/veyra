import test from "node:test";
import { brandBackupCases } from "../brand-backup-cases.mjs";
import { openStorage } from "../storage-context.mjs";
import { createTopicFixture, databaseSkipReason } from "./fixtures.mjs";

const stores = (t) => {
  const cleanup = { defer: fn => t.after(fn) };
  return {
    memory: () => openStorage(null, cleanup),
    database: async () => {
      const fixture = await createTopicFixture();
      t.after(() => fixture.close());
      return openStorage(fixture.url, cleanup);
    },
  };
};
for (const [name, scenario] of brandBackupCases)
  test(`${name} in PostgreSQL`, { skip: databaseSkipReason() }, (t) => scenario(stores(t).database));
for (const [from, to] of [["memory", "database"], ["database", "memory"]])
  test(`${brandBackupCases[0][0]} from ${from} to ${to}`, { skip: databaseSkipReason() },
    (t) => brandBackupCases[0][1](stores(t)[from], stores(t)[to]));
