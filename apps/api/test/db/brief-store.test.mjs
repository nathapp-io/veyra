import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { TRANSACTION_MANAGER } from "@nathapp/nestjs-data";
import { NestFactory } from "@nestjs/core";
import { TopicStorageModule } from "../../dist/modules/topics/topic-storage.module.js";
import { TOPIC_STORE } from "../../dist/modules/topics/topic-store.js";
import { sharedBriefCases } from "../brief-cases.mjs";
import { openStorage } from "../storage-context.mjs";
import { createTopicFixture, databaseSkipReason } from "./fixtures.mjs";

const databaseCase = (name, fn) => test(name, { skip: databaseSkipReason() }, fn);

/** A migrated fixture plus a store connected to it, both released afterwards. */
async function openFixture(t) {
  const fixture = await createTopicFixture();
  t.after(() => fixture.close());
  const cleanup = new AsyncDisposableStack();
  t.after(() => cleanup.disposeAsync());
  return { fixture, store: await openStorage(fixture.url, cleanup) };
}

const migrationSql = (name) =>
  readFile(
    new URL(`../../prisma/migrations/${name}/migration.sql`, import.meta.url),
    "utf8",
  );

/** Fixed ids keep the seeded V03 rows comparable before and after 0004. */
const V03 = {
  current: {
    id: "11111111-1111-4111-8111-111111111111",
    title: "Current",
    format: "Post",
    style: null,
    archived: false,
  },
  shelved: {
    id: "22222222-2222-4222-8222-222222222222",
    title: "Shelved",
    format: "Both",
    style: "Color",
    archived: true,
  },
  source: {
    id: "33333333-3333-4333-8333-333333333333",
    topicId: "11111111-1111-4111-8111-111111111111",
    kind: "citation",
    value: "Lab notes",
  },
  claim: {
    id: "44444444-4444-4444-8444-444444444444",
    topicId: "11111111-1111-4111-8111-111111111111",
    sourceId: "33333333-3333-4333-8333-333333333333",
    text: "Sample size",
    status: "verified",
  },
};

/** The public V03 columns: the same selection before and after 0004. */
async function publicCollections(client) {
  const rows = async (sql) => (await client.query(sql)).rows;
  return {
    topics: await rows(
      "SELECT id::text, title, format, style, archived, seq FROM topics ORDER BY seq",
    ),
    sources: await rows(
      'SELECT id::text, "topicId"::text, kind, value, seq FROM research_sources ORDER BY seq',
    ),
    claims: await rows(
      'SELECT id::text, "topicId"::text, "sourceId"::text, text, status, seq FROM claims ORDER BY seq',
    ),
  };
}

/**
 * Creates a fixture whose migration hook stops at 0003 with real V03 rows in
 * it, then applies 0004 and records what the migration did to those rows.
 */
async function v03Fixture() {
  const seen = {};
  const fixture = await createTopicFixture({
    migrate: async (client, schema) => {
      await client.query(`SET search_path TO "${schema}"`);
      const applied = [];
      const apply = async (name) => {
        await client.query(await migrationSql(name));
        applied.push(name);
      };
      await apply("0001_topics");
      await apply("0002_topic_archive");
      await apply("0003_research");
      await client.query(
        'INSERT INTO topics (id, title, format, style, archived) VALUES ($1,$2,$3,$4,$5),($6,$7,$8,$9,$10)',
        [
          V03.current.id,
          V03.current.title,
          V03.current.format,
          V03.current.style,
          V03.current.archived,
          V03.shelved.id,
          V03.shelved.title,
          V03.shelved.format,
          V03.shelved.style,
          V03.shelved.archived,
        ],
      );
      await client.query(
        'INSERT INTO research_sources (id, "topicId", kind, value) VALUES ($1,$2,$3,$4)',
        [V03.source.id, V03.source.topicId, V03.source.kind, V03.source.value],
      );
      await client.query(
        'INSERT INTO claims (id, "topicId", "sourceId", text, status) VALUES ($1,$2,$3,$4,$5)',
        [
          V03.claim.id,
          V03.claim.topicId,
          V03.claim.sourceId,
          V03.claim.text,
          V03.claim.status,
        ],
      );
      seen.before = await publicCollections(client);
      await apply("0004_evidence_brief");
      seen.after = await publicCollections(client);
      seen.losses = (
        await client.query('SELECT "verificationLosses" AS losses FROM claims ORDER BY seq')
      ).rows;
      return applied;
    },
  });
  return { fixture, seen };
}

databaseCase("AC-1 0004 preserves the topic and research collections of populated V03 fixtures", async (t) => {
  const { fixture, seen } = await v03Fixture();
  t.after(() => fixture.close());
  assert.deepEqual(fixture.migrations, [
    "0001_topics",
    "0002_topic_archive",
    "0003_research",
    "0004_evidence_brief",
  ]);
  assert.deepEqual(seen.after, seen.before);

  // Today's store reads the topic columns, so the later brand column comes along.
  await fixture.query(await migrationSql("0025_brand_profiles"));
  const cleanup = new AsyncDisposableStack();
  t.after(() => cleanup.disposeAsync());
  const store = await openStorage(fixture.url, cleanup);
  assert.deepEqual(await store.list(), [
    { id: V03.current.id, title: "Current", format: "Post" },
  ]);
  assert.deepEqual(await store.list(true), [
    { id: V03.shelved.id, title: "Shelved", format: "Both", style: "Color" },
  ]);
  assert.deepEqual(await store.research(V03.current.id), {
    sources: [{ id: V03.source.id, kind: "citation", value: "Lab notes" }],
    claims: [
      {
        id: V03.claim.id,
        sourceId: V03.source.id,
        text: "Sample size",
        status: "verified",
      },
    ],
  });
});

databaseCase("AC-2 existing claim rows and newly stored claims start with counter zero", async (t) => {
  const { fixture, seen } = await v03Fixture();
  t.after(() => fixture.close());
  assert.deepEqual(seen.losses, [{ losses: 0 }]);

  const cleanup = new AsyncDisposableStack();
  t.after(() => cleanup.disposeAsync());
  const store = await openStorage(fixture.url, cleanup);
  const added = {
    id: randomUUID(),
    sourceId: V03.source.id,
    text: "Added later",
    status: "open",
  };
  await store.addClaim(V03.current.id, added);
  const { rows } = await fixture.query(
    'SELECT "verificationLosses" AS losses FROM claims WHERE id = $1',
    [added.id],
  );
  assert.deepEqual(rows, [{ losses: 0 }]);
  // The counter stays private: the public claim projection keeps its fields.
  assert.deepEqual((await store.research(V03.current.id)).claims, [
    {
      id: V03.claim.id,
      sourceId: V03.source.id,
      text: "Sample size",
      status: "verified",
    },
    added,
  ]);
});

databaseCase("AC-3 PostgreSQL rejects a snapshot that references a nonexistent topic", async (t) => {
  const { fixture } = await openFixture(t);
  await assert.rejects(
    fixture.query(
      'INSERT INTO brief_snapshots ("topicId", version, direction, evidence) VALUES ($1, 1, $2, $3)',
      [randomUUID(), "Direction", JSON.stringify([])],
    ),
    { code: "23503" },
  );
});

databaseCase("AC-4 PostgreSQL rejects duplicate version numbers within a topic", async (t) => {
  const { fixture, store } = await openFixture(t);
  const subject = { id: randomUUID(), title: "Sample", format: "Post" };
  const other = { id: randomUUID(), title: "Other", format: "Post" };
  await store.insert(subject);
  await store.insert(other);
  const snapshot = (topicId) =>
    fixture.query(
      'INSERT INTO brief_snapshots ("topicId", version, direction, evidence) VALUES ($1, 1, $2, $3)',
      [topicId, "Direction", JSON.stringify([])],
    );

  await snapshot(subject.id);
  await snapshot(other.id);
  // Version 1 is per topic and the database generated each snapshot id.
  const { rows } = await fixture.query(
    'SELECT id::text AS id, "topicId"::text AS topic, version FROM brief_snapshots',
  );
  assert.equal(rows.length, 2);
  assert.equal(new Set(rows.map(({ id }) => id)).size, 2);
  for (const row of rows) {
    assert.match(row.id, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    assert.equal(row.version, 1);
  }
  assert.deepEqual(rows.map(({ topic }) => topic).sort(), [other.id, subject.id].sort());
  await assert.rejects(snapshot(subject.id), { code: "23505" });
});

for (const [acceptance, name, scenario] of sharedBriefCases) {
  databaseCase(`${acceptance} ${name} with PostgreSQL`, async (t) => {
    const { store } = await openFixture(t);
    await scenario(store);
  });
}

databaseCase("AC-14 seeded history is newest first and flags only changed or missing verifications", async (t) => {
  const { fixture, store } = await openFixture(t);
  const subject = { id: randomUUID(), title: "History", format: "Post" };
  await store.insert(subject);
  const citation = { id: randomUUID(), kind: "citation", value: "Lab notes" };
  await store.addSource(subject.id, citation);
  const kept = { id: randomUUID(), sourceId: citation.id, text: "Sample size", status: "open" };
  const lost = { id: randomUUID(), sourceId: citation.id, text: "600 KB conversion", status: "open" };
  await store.addClaim(subject.id, kept);
  await store.addClaim(subject.id, lost);
  await store.setClaimStatus(subject.id, kept.id, "verified");
  await store.setClaimStatus(subject.id, lost.id, "verified");
  // Leaving verified moves the live counter of `lost` to one.
  await store.setClaimStatus(subject.id, lost.id, "open");

  const frozen = (claimId, text, verificationLosses) => ({
    claimId,
    text,
    sourceId: citation.id,
    kind: citation.kind,
    value: citation.value,
    verificationLosses,
  });
  const snapshots = [
    {
      version: 1,
      direction: "First",
      evidence: [frozen(kept.id, kept.text, 0)],
      needsReview: false,
    },
    {
      version: 2,
      direction: "Second",
      evidence: [
        frozen(kept.id, kept.text, 0),
        frozen(lost.id, "Original 600 KB wording", 0),
      ],
      needsReview: true,
    },
    {
      version: 3,
      direction: "Third",
      evidence: [
        frozen(kept.id, kept.text, 0),
        frozen(lost.id, lost.text, 1),
      ],
      needsReview: false,
    },
    {
      version: 4,
      direction: "Fourth",
      evidence: [
        frozen(kept.id, kept.text, 0),
        frozen(randomUUID(), "Replaced claim", 0),
      ],
      needsReview: true,
    },
  ].map((row) => ({ ...row, id: randomUUID() }));
  for (const row of snapshots) {
    await fixture.query(
      'INSERT INTO brief_snapshots (id, "topicId", version, direction, evidence) VALUES ($1,$2,$3,$4,$5)',
      [row.id, subject.id, row.version, row.direction, JSON.stringify(row.evidence)],
    );
  }

  const view = await store.readBrief(subject.id);
  assert.deepEqual(view.verified, [
    {
      claimId: kept.id,
      text: kept.text,
      sourceId: citation.id,
      kind: citation.kind,
      value: citation.value,
    },
  ]);
  assert.equal(view.openCount, 1);
  assert.equal(view.disputedCount, 0);
  assert.deepEqual(view.history.map(({ snapshot }) => snapshot.version), [4, 3, 2, 1]);
  assert.deepEqual(view.history.map(({ snapshot }) => snapshot.id), [
    snapshots[3].id,
    snapshots[2].id,
    snapshots[1].id,
    snapshots[0].id,
  ]);
  assert.deepEqual(view.history.map(({ needsReview }) => needsReview), [true, false, true, false]);
  // Frozen wording is returned verbatim, never rebuilt from the live claim.
  assert.equal(view.history[2].snapshot.evidence[1].text, "Original 600 KB wording");
  for (const { snapshot } of view.history) {
    assert.deepEqual(Object.keys(snapshot).sort(), [
      "direction",
      "evidence",
      "id",
      "topicId",
      "version",
    ]);
    assert.equal(snapshot.topicId, subject.id);
    for (const evidence of snapshot.evidence) {
      assert.deepEqual(Object.keys(evidence).sort(), [
        "claimId",
        "kind",
        "sourceId",
        "text",
        "value",
      ]);
    }
  }
});

databaseCase("AC-15 an outer transaction rollback restores the status and the previous token", async (t) => {
  const fixture = await createTopicFixture();
  t.after(() => fixture.close());
  const app = await NestFactory.createApplicationContext(
    TopicStorageModule.register({ databaseUrl: fixture.url }),
    { logger: false },
  );
  t.after(() => app.close());
  const store = app.get(TOPIC_STORE);
  const subject = { id: randomUUID(), title: "Rollback", format: "Post" };
  await store.insert(subject);
  const citation = { id: randomUUID(), kind: "citation", value: "Lab notes" };
  await store.addSource(subject.id, citation);
  const kept = { id: randomUUID(), sourceId: citation.id, text: "Sample size", status: "open" };
  await store.addClaim(subject.id, kept);
  await store.setClaimStatus(subject.id, kept.id, "verified");
  const before = await store.readBrief(subject.id);

  const marker = new Error("rollback marker");
  await assert.rejects(
    app.get(TRANSACTION_MANAGER).run(async () => {
      await store.setClaimStatus(subject.id, kept.id, "open");
      const during = await store.readBrief(subject.id);
      assert.deepEqual(during.verified, []);
      assert.notEqual(during.previewToken, before.previewToken);
      throw marker;
    }),
    (error) => error === marker,
  );

  const after = await store.readBrief(subject.id);
  assert.equal(after.previewToken, before.previewToken);
  assert.deepEqual(after.verified, before.verified);
  const { rows } = await fixture.query(
    'SELECT status, "verificationLosses" AS losses FROM claims WHERE id = $1',
    [kept.id],
  );
  assert.deepEqual(rows, [{ status: "verified", losses: 0 }]);
});
