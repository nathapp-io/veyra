import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";
import {
  freezeBrief,
  seededRevisionCases,
  sharedRevisionCases,
} from "../revision-cases.mjs";
import { openStorage } from "../storage-context.mjs";
import { createTopicFixture, databaseSkipReason } from "./fixtures.mjs";

const databaseCase = (name, fn) => test(name, { skip: databaseSkipReason() }, fn);

const migrationSql = (name) =>
  readFile(
    new URL(`../../prisma/migrations/${name}/migration.sql`, import.meta.url),
    "utf8",
  );

/** A migrated fixture plus a store connected to it, both released afterwards. */
async function openFixture(t) {
  const fixture = await createTopicFixture();
  t.after(() => fixture.close());
  const cleanup = new AsyncDisposableStack();
  t.after(() => cleanup.disposeAsync());
  return { fixture, store: await openStorage(fixture.url, cleanup) };
}

/**
 * Appends one revision row directly, allocating the next version of that topic
 * and kind. The memory entry point replaces this with saveRevision in US-003.
 */
function sqlSeed(fixture) {
  return async (topicId, kind, snapshotId, text) => {
    const { rows } = await fixture.query(
      'SELECT COALESCE(MAX(version), 0) + 1 AS version FROM output_revisions WHERE "topicId" = $1 AND kind = $2',
      [topicId, kind],
    );
    const inserted = await fixture.query(
      'INSERT INTO output_revisions (id, "topicId", "snapshotId", kind, version, text) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id::text AS id, "topicId"::text AS "topicId", "snapshotId"::text AS "snapshotId", kind, version, text',
      [randomUUID(), topicId, snapshotId, kind, rows[0].version, text],
    );
    return inserted.rows[0];
  };
}

for (const [acceptance, name, scenario] of sharedRevisionCases) {
  databaseCase(`${acceptance} ${name} with PostgreSQL`, async (t) => {
    const { store } = await openFixture(t);
    await scenario(store);
  });
}

for (const [acceptance, name, scenario] of seededRevisionCases) {
  databaseCase(`${acceptance} ${name} with PostgreSQL`, async (t) => {
    const { fixture, store } = await openFixture(t);
    await scenario(store, sqlSeed(fixture));
  });
}

/** Fixed ids keep the seeded V04 rows comparable before and after 0005. */
const V04 = {
  topic: {
    id: "11111111-1111-4111-8111-111111111111",
    title: "Legacy",
    format: "Post",
    style: null,
    archived: false,
  },
  source: {
    id: "33333333-3333-4333-8333-333333333333",
    kind: "citation",
    value: "Lab notes",
  },
  kept: {
    id: "44444444-4444-4444-8444-444444444444",
    text: "Sample size",
    status: "verified",
    verificationLosses: 0,
  },
  lost: {
    id: "55555555-5555-4555-8555-555555555555",
    text: "600 KB conversion",
    status: "open",
    verificationLosses: 1,
  },
  brief1: {
    id: "66666666-6666-4666-8666-666666666666",
    version: 1,
    direction: "First",
    evidence: [
      { claimId: "44444444-4444-4444-8444-444444444444", text: "Sample size", sourceId: "33333333-3333-4333-8333-333333333333", kind: "citation", value: "Lab notes", verificationLosses: 0 },
      { claimId: "55555555-5555-4555-8555-555555555555", text: "600 KB conversion", sourceId: "33333333-3333-4333-8333-333333333333", kind: "citation", value: "Lab notes", verificationLosses: 0 },
    ],
  },
  brief2: {
    id: "77777777-7777-4777-8777-777777777777",
    version: 2,
    direction: "Second",
    evidence: [
      { claimId: "44444444-4444-4444-8444-444444444444", text: "Sample size", sourceId: "33333333-3333-4333-8333-333333333333", kind: "citation", value: "Lab notes", verificationLosses: 0 },
    ],
  },
};

/** A fixture stopped at V04 with populated topics, research, claims and briefs. */
async function v04Fixture() {
  return createTopicFixture({
    migrate: async (client, schema) => {
      await client.query(`SET search_path TO "${schema}"`);
      const applied = [];
      for (const name of [
        "0001_topics",
        "0002_topic_archive",
        "0003_research",
        "0004_evidence_brief",
      ]) {
        await client.query(await migrationSql(name));
        applied.push(name);
      }
      await client.query(
        'INSERT INTO topics (id, title, format, style, archived) VALUES ($1,$2,$3,$4,$5)',
        [V04.topic.id, V04.topic.title, V04.topic.format, V04.topic.style, V04.topic.archived],
      );
      await client.query(
        'INSERT INTO research_sources (id, "topicId", kind, value) VALUES ($1,$2,$3,$4)',
        [V04.source.id, V04.topic.id, V04.source.kind, V04.source.value],
      );
      for (const claim of [V04.kept, V04.lost]) {
        await client.query(
          'INSERT INTO claims (id, "topicId", "sourceId", text, status, "verificationLosses") VALUES ($1,$2,$3,$4,$5,$6)',
          [claim.id, V04.topic.id, V04.source.id, claim.text, claim.status, claim.verificationLosses],
        );
      }
      for (const brief of [V04.brief1, V04.brief2]) {
        await client.query(
          'INSERT INTO brief_snapshots (id, "topicId", version, direction, evidence) VALUES ($1,$2,$3,$4,$5)',
          [brief.id, V04.topic.id, brief.version, brief.direction, JSON.stringify(brief.evidence)],
        );
      }
      return applied;
    },
  });
}

databaseCase("AC-1 0005 preserves the complete readBrief result of a populated V04 database", async (t) => {
  const fixture = await v04Fixture();
  t.after(() => fixture.close());
  assert.deepEqual(fixture.migrations, [
    "0001_topics",
    "0002_topic_archive",
    "0003_research",
    "0004_evidence_brief",
  ]);

  const cleanup = new AsyncDisposableStack();
  t.after(() => cleanup.disposeAsync());
  const store = await openStorage(fixture.url, cleanup);
  const before = await store.readBrief(V04.topic.id);
  assert.deepEqual(before.history.map((entry) => entry.needsReview), [false, true]);
  assert.deepEqual(before.verified.map((evidence) => evidence.claimId), [V04.kept.id]);

  await fixture.query(await migrationSql("0005_output_revisions"));
  const upgraded = await fixture.query(
    "SELECT to_regclass('output_revisions')::text AS revisions, to_regclass('brief_snapshots')::text AS snapshots",
  );
  assert.deepEqual(upgraded.rows, [
    { revisions: "output_revisions", snapshots: "brief_snapshots" },
  ]);

  // A joined revision read selects the optional decision relation, so 0006
  // applies before the first read; the 0005 tables asserted above remain.
  await fixture.query(await migrationSql("0006_editorial_decisions"));
  // Every field of the legacy brief read survives the additive migrations.
  assert.deepEqual(await store.readBrief(V04.topic.id), before);
  // The new read needs no revision rows and answers from the same brief state.
  const revisions = await store.readRevisions(V04.topic.id, "Post");
  assert.deepEqual(revisions, {
    topicId: V04.topic.id,
    kind: "Post",
    history: [],
    choices: [{ snapshotId: V04.brief2.id, briefVersion: 2 }],
  });
  // The upgraded schema accepts a revision against a legacy snapshot.
  await fixture.query(
    'INSERT INTO output_revisions (id, "topicId", "snapshotId", kind, version, text) VALUES ($1,$2,$3,$4,1,$5)',
    [randomUUID(), V04.topic.id, V04.brief2.id, "Post", "First draft"],
  );
  assert.equal((await store.readRevisions(V04.topic.id, "Post")).history.length, 1);
});

databaseCase("AC-2 PostgreSQL rejects a duplicate topic kind and version even with different ids", async (t) => {
  const { fixture, store } = await openFixture(t);
  const subject = { id: randomUUID(), title: "Unique", format: "Both" };
  await store.insert(subject);
  const citation = { id: randomUUID(), kind: "citation", value: "Lab notes" };
  await store.addSource(subject.id, citation);
  const kept = { id: randomUUID(), sourceId: citation.id, text: "Sample size", status: "open" };
  await store.addClaim(subject.id, kept);
  await store.setClaimStatus(subject.id, kept.id, "verified");
  const brief = await freezeBrief(store, subject.id, "First");

  const insert = (kind, version) =>
    fixture.query(
      'INSERT INTO output_revisions (id, "topicId", "snapshotId", kind, version, text) VALUES ($1,$2,$3,$4,$5,$6)',
      [randomUUID(), subject.id, brief.id, kind, version, "Draft"],
    );
  await insert("Post", 1);
  // Another kind and another version of the same kind stay available.
  await insert("Video", 1);
  await insert("Post", 2);
  await assert.rejects(insert("Post", 1), { code: "23505" });
  const { rows } = await fixture.query(
    'SELECT kind, version FROM output_revisions WHERE "topicId" = $1 ORDER BY kind, version',
    [subject.id],
  );
  assert.deepEqual(rows, [
    { kind: "Post", version: 1 },
    { kind: "Post", version: 2 },
    { kind: "Video", version: 1 },
  ]);
});

databaseCase("AC-3 PostgreSQL rejects a revision linking a topic to another topic's snapshot", async (t) => {
  const { fixture, store } = await openFixture(t);
  const first = { id: randomUUID(), title: "First", format: "Post" };
  const second = { id: randomUUID(), title: "Second", format: "Post" };
  await store.insert(first);
  await store.insert(second);
  const citation = { id: randomUUID(), kind: "citation", value: "Lab notes" };
  await store.addSource(second.id, citation);
  const kept = { id: randomUUID(), sourceId: citation.id, text: "Sample size", status: "open" };
  await store.addClaim(second.id, kept);
  await store.setClaimStatus(second.id, kept.id, "verified");
  const snapshot = await freezeBrief(store, second.id, "Second topic");

  const insert = (topicId) =>
    fixture.query(
      'INSERT INTO output_revisions (id, "topicId", "snapshotId", kind, version, text) VALUES ($1,$2,$3,$4,1,$5)',
      [randomUUID(), topicId, snapshot.id, "Post", "Draft"],
    );
  // Topic A with topic B's snapshot breaks the composite reference.
  await assert.rejects(insert(first.id), { code: "23503" });
  await insert(second.id);
  assert.deepEqual(await store.readRevisions(first.id, "Post"), {
    topicId: first.id,
    kind: "Post",
    history: [],
    choices: [],
  });
  assert.equal((await store.readRevisions(second.id, "Post")).history.length, 1);
});
