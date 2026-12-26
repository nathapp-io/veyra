import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { exerciseStore } from "../research-cases.mjs";
import { openStorage } from "../storage-context.mjs";
import { createTopicFixture, databaseSkipReason } from "./fixtures.mjs";
test(
  "Research migration, ownership and restart",
  { skip: databaseSkipReason() },
  async () => {
    const fixture = await createTopicFixture({
      migrate: async (client, schema) => {
        await client.query('SET search_path TO "' + schema + '"');
        const apply = async (name) =>
          client.query(
            await readFile(
              new URL(
                "../../prisma/migrations/" + name + "/migration.sql",
                import.meta.url,
              ),
              "utf8",
            ),
          );
        await apply("0001_topics");
        await apply("0002_topic_archive");
        await client.query(
          "INSERT INTO topics(id,title,format,archived) VALUES ($1,'One','Post',true),($2,'Two','Post',false)",
          [randomUUID(), randomUUID()],
        );
        const rows = async () =>
          (await client.query("SELECT * FROM topics ORDER BY seq")).rows;
        const before = await rows();
        await apply("0003_research");
        assert.deepEqual(await rows(), before);
        // The current client reads the claim counter added by 0004.
        await apply("0004_evidence_brief");
        // It also touches tables added later (archiving a topic fences its
        // studio runs), so finish at today's schema before exercising it.
        const migrationsRoot = new URL(
          "../../prisma/migrations/",
          import.meta.url,
        );
        const later = (await readdir(migrationsRoot, { withFileTypes: true }))
          .filter(
            (entry) =>
              entry.isDirectory() && entry.name > "0004_evidence_brief",
          )
          .map((entry) => entry.name)
          .sort();
        for (const name of later) await apply(name);
      },
    });
    const cleanup = new AsyncDisposableStack();
    cleanup.defer(() => fixture.close());
    try {
      const { a, b, s, expected } = await exerciseStore(
        await openStorage(fixture.url, cleanup),
      );
      await assert.rejects(
        fixture.query(
          'INSERT INTO claims(id,"topicId","sourceId",text,status) VALUES ($1,$2,$3,$4,$5)',
          [randomUUID(), b.id, s.id, "x", "open"],
        ),
        { code: "23503" },
      );
      assert.deepEqual(
        await (await openStorage(fixture.url, cleanup)).research(a.id),
        expected,
      );
    } finally {
      await cleanup.disposeAsync();
    }
  },
);
