import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { NestFactory } from "@nestjs/core";
import { TopicStorageModule } from "../../dist/modules/topics/topic-storage.module.js";
import { TOPIC_STORE } from "../../dist/modules/topics/topic-store.js";
import { cleanBrief, pendingLoss } from "../save-revision-cases.mjs";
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

/** A store application that can be closed and reopened over the same database. */
async function openApplication(t, fixture) {
  const app = await NestFactory.createApplicationContext(
    TopicStorageModule.register({ databaseUrl: fixture.url }),
    { logger: false, abortOnError: false },
  );
  t.after(() => app.close());
  return { app, store: app.get(TOPIC_STORE) };
}

/** Fixed ids keep the seeded V05 rows comparable before and after 0006. */
const V05 = {
  topic: {
    id: "11111111-1111-4111-8111-111111111111",
    title: "Legacy",
    format: "Both",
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
  brief: {
    id: "66666666-6666-4666-8666-666666666666",
    version: 1,
    direction: "First",
    evidence: [
      {
        claimId: "44444444-4444-4444-8444-444444444444",
        text: "Sample size",
        sourceId: "33333333-3333-4333-8333-333333333333",
        kind: "citation",
        value: "Lab notes",
        verificationLosses: 0,
      },
    ],
  },
  post1: {
    id: "88888888-8888-4888-8888-888888888888",
    kind: "Post",
    version: 1,
    text: "Legacy one",
  },
  post2: {
    id: "99999999-9999-4999-8999-999999999999",
    kind: "Post",
    version: 2,
    text: "Legacy two",
  },
  video1: {
    id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    kind: "Video",
    version: 1,
    text: "Legacy video",
  },
};

/** A fixture stopped at V05 with a topic, source, claim, brief and revisions. */
async function v05Fixture() {
  return createTopicFixture({
    migrate: async (client, schema) => {
      await client.query(`SET search_path TO "${schema}"`);
      const applied = [];
      for (const name of [
        "0001_topics",
        "0002_topic_archive",
        "0003_research",
        "0004_evidence_brief",
        "0005_output_revisions",
      ]) {
        await client.query(await migrationSql(name));
        applied.push(name);
      }
      await client.query(
        'INSERT INTO topics (id, title, format, style, archived) VALUES ($1,$2,$3,$4,$5)',
        [
          V05.topic.id,
          V05.topic.title,
          V05.topic.format,
          V05.topic.style,
          V05.topic.archived,
        ],
      );
      await client.query(
        'INSERT INTO research_sources (id, "topicId", kind, value) VALUES ($1,$2,$3,$4)',
        [V05.source.id, V05.topic.id, V05.source.kind, V05.source.value],
      );
      await client.query(
        'INSERT INTO claims (id, "topicId", "sourceId", text, status, "verificationLosses") VALUES ($1,$2,$3,$4,$5,$6)',
        [
          V05.kept.id,
          V05.topic.id,
          V05.source.id,
          V05.kept.text,
          V05.kept.status,
          V05.kept.verificationLosses,
        ],
      );
      await client.query(
        'INSERT INTO brief_snapshots (id, "topicId", version, direction, evidence) VALUES ($1,$2,$3,$4,$5)',
        [
          V05.brief.id,
          V05.topic.id,
          V05.brief.version,
          V05.brief.direction,
          JSON.stringify(V05.brief.evidence),
        ],
      );
      for (const revision of [V05.post1, V05.post2, V05.video1]) {
        await client.query(
          'INSERT INTO output_revisions (id, "topicId", "snapshotId", kind, version, text) VALUES ($1,$2,$3,$4,$5,$6)',
          [
            revision.id,
            V05.topic.id,
            V05.brief.id,
            revision.kind,
            revision.version,
            revision.text,
          ],
        );
      }
      return applied;
    },
  });
}

/** The stored revision rows, ordered by kind and version. */
async function storedRevisions(fixture) {
  const { rows } = await fixture.query(
    'SELECT id::text AS id, "topicId"::text AS "topicId", "snapshotId"::text AS "snapshotId", kind, version, text FROM output_revisions ORDER BY kind, version',
  );
  return rows;
}

databaseCase("AC-1 0006 preserves the complete RevisionView of populated 0005 data", async (t) => {
  const fixture = await v05Fixture();
  t.after(() => fixture.close());
  assert.deepEqual(fixture.migrations, [
    "0001_topics",
    "0002_topic_archive",
    "0003_research",
    "0004_evidence_brief",
    "0005_output_revisions",
  ]);

  const cleanup = new AsyncDisposableStack();
  t.after(() => cleanup.disposeAsync());
  const store = await openStorage(fixture.url, cleanup);

  const revisionsBefore = await storedRevisions(fixture);
  assert.equal(revisionsBefore.length, 3);
  await fixture.query(await migrationSql("0006_editorial_decisions"));
  // The additive migration rewrites no stored revision row.
  assert.deepEqual(await storedRevisions(fixture), revisionsBefore);
  const { rows: created } = await fixture.query(
    "SELECT to_regclass('editorial_decisions')::text AS decisions",
  );
  assert.deepEqual(created, [{ decisions: "editorial_decisions" }]);
  const { rows: decisions } = await fixture.query(
    "SELECT count(*)::int AS count FROM editorial_decisions",
  );
  assert.deepEqual(decisions, [{ count: 0 }]);

  const post = await store.readRevisions(V05.topic.id, "Post");
  assert.deepEqual(post, {
    topicId: V05.topic.id,
    kind: "Post",
    history: [
      {
        revision: {
          id: V05.post2.id,
          topicId: V05.topic.id,
          snapshotId: V05.brief.id,
          kind: "Post",
          version: 2,
          text: V05.post2.text,
        },
        briefVersion: 1,
        needsReview: false,
      },
      {
        revision: {
          id: V05.post1.id,
          topicId: V05.topic.id,
          snapshotId: V05.brief.id,
          kind: "Post",
          version: 1,
          text: V05.post1.text,
        },
        briefVersion: 1,
        needsReview: false,
      },
    ],
    choices: [{ snapshotId: V05.brief.id, briefVersion: 1 }],
  });
  for (const entry of post.history) {
    assert.equal("editorial" in entry, false);
    assert.deepEqual(Object.keys(entry).sort(), ["briefVersion", "needsReview", "revision"]);
  }

  const video = await store.readRevisions(V05.topic.id, "Video");
  assert.deepEqual(video, {
    topicId: V05.topic.id,
    kind: "Video",
    history: [
      {
        revision: {
          id: V05.video1.id,
          topicId: V05.topic.id,
          snapshotId: V05.brief.id,
          kind: "Video",
          version: 1,
          text: V05.video1.text,
        },
        briefVersion: 1,
        needsReview: false,
      },
    ],
    choices: [{ snapshotId: V05.brief.id, briefVersion: 1 }],
  });
  for (const entry of video.history) {
    assert.equal("editorial" in entry, false);
    assert.deepEqual(Object.keys(entry).sort(), ["briefVersion", "needsReview", "revision"]);
  }
});

databaseCase("AC-3 PostgreSQL rejects an editorial decision for an unknown revision", async (t) => {
  const { fixture, store } = await openFixture(t);
  const { subject, brief } = await cleanBrief(store, "Post", "Unknown revision");
  const saved = await store.saveRevision(subject.id, "Post", {
    snapshotId: brief.id,
    expectedHeadId: null,
    text: "Reviewed",
  });
  assert.ok(saved.history, "the save must succeed");
  await assert.rejects(
    fixture.query(
      'INSERT INTO editorial_decisions ("revisionId", status, note) VALUES ($1, $2, $3)',
      [randomUUID(), "Approved", null],
    ),
    { code: "23503" },
  );
});

databaseCase("AC-4 PostgreSQL rejects a second editorial decision for one revision", async (t) => {
  const { fixture, store } = await openFixture(t);
  const { subject, brief } = await cleanBrief(store, "Post", "Duplicate decision");
  const saved = await store.saveRevision(subject.id, "Post", {
    snapshotId: brief.id,
    expectedHeadId: null,
    text: "Reviewed",
  });
  assert.ok(saved.history, "the save must succeed");
  const revisionId = saved.history[0].revision.id;
  const insert = () =>
    fixture.query(
      'INSERT INTO editorial_decisions ("revisionId", status, note) VALUES ($1, $2, $3)',
      [revisionId, "Approved", null],
    );
  await insert();
  await assert.rejects(insert(), { code: "23505" });
  // The accepted decision is still the only one.
  const { rows } = await fixture.query(
    'SELECT "revisionId"::text AS "revisionId", status, note FROM editorial_decisions WHERE "revisionId" = $1',
    [revisionId],
  );
  assert.deepEqual(rows, [{ revisionId, status: "Approved", note: null }]);
});

databaseCase(
  "AC-5 after reconnecting seeded In review and Approved decisions map to exactly their status",
  async (t) => {
    const fixture = await createTopicFixture();
    t.after(() => fixture.close());
    const { app, store } = await openApplication(t, fixture);

    const { subject, brief } = await cleanBrief(store, "Post", "Reviewed history");
    const first = await store.saveRevision(subject.id, "Post", {
      snapshotId: brief.id,
      expectedHeadId: null,
      text: "First draft",
    });
    const olderId = first.history[0].revision.id;
    const second = await store.saveRevision(subject.id, "Post", {
      snapshotId: brief.id,
      expectedHeadId: olderId,
      text: "Second draft",
    });
    const newerId = second.history[0].revision.id;
    await fixture.query(
      'INSERT INTO editorial_decisions ("revisionId", status, note) VALUES ($1, $2, $3), ($4, $5, $6)',
      [newerId, "In review", null, olderId, "Approved", null],
    );

    await app.close();
    const reopened = await openStorage(fixture.url, { defer: (fn) => t.after(fn) });
    const view = await reopened.readRevisions(subject.id, "Post");
    assert.deepEqual(
      view.history.map((entry) => [entry.revision.id, entry.editorial]),
      [
        [newerId, { status: "In review" }],
        [olderId, { status: "Approved" }],
      ],
    );
    for (const entry of view.history) {
      assert.deepEqual(Object.keys(entry).sort(), [
        "briefVersion",
        "editorial",
        "needsReview",
        "revision",
      ]);
      assert.deepEqual(Object.keys(entry.editorial), ["status"]);
      assert.equal("note" in entry.editorial, false);
      assert.equal("revisionId" in entry.editorial, false);
    }
  },
);

databaseCase(
  "AC-6 a seeded Changes requested decision reads with its note on that revision alone",
  async (t) => {
    const { fixture, store } = await openFixture(t);
    const { subject, brief } = await cleanBrief(store, "Post", "Changes requested");
    const first = await store.saveRevision(subject.id, "Post", {
      snapshotId: brief.id,
      expectedHeadId: null,
      text: "First draft",
    });
    const second = await store.saveRevision(subject.id, "Post", {
      snapshotId: brief.id,
      expectedHeadId: first.history[0].revision.id,
      text: "Second draft",
    });
    const reviewedId = second.history[0].revision.id;
    await fixture.query(
      'INSERT INTO editorial_decisions ("revisionId", status, note) VALUES ($1, $2, $3)',
      [reviewedId, "Changes requested", "Show the math"],
    );

    const view = await store.readRevisions(subject.id, "Post");
    assert.equal(view.history.length, 2);
    assert.equal(view.history[0].revision.id, reviewedId);
    assert.deepEqual(view.history[0].editorial, {
      status: "Changes requested",
      note: "Show the math",
    });
    assert.deepEqual(Object.keys(view.history[0].editorial), ["status", "note"]);
    assert.equal("editorial" in view.history[1], false);
    assert.deepEqual(Object.keys(view.history[1]).sort(), [
      "briefVersion",
      "needsReview",
      "revision",
    ]);

    // The projected editorial is a detached copy: mutating it changes nothing.
    const expected = structuredClone(view);
    view.history[0].editorial.status = "Approved";
    view.history[0].editorial.note = "Mutated";
    assert.deepEqual(await store.readRevisions(subject.id, "Post"), expected);
  },
);

databaseCase(
  "AC-7 saving a newer Post over a seeded Approved Post keeps the approval on history[1] only",
  async (t) => {
    const { fixture, store } = await openFixture(t);
    const { subject, brief } = await cleanBrief(store, "Post", "Newer post");
    const first = await store.saveRevision(subject.id, "Post", {
      snapshotId: brief.id,
      expectedHeadId: null,
      text: "Approved draft",
    });
    const approvedId = first.history[0].revision.id;
    await fixture.query(
      'INSERT INTO editorial_decisions ("revisionId", status, note) VALUES ($1, $2, $3)',
      [approvedId, "Approved", null],
    );

    const saved = await store.saveRevision(subject.id, "Post", {
      snapshotId: brief.id,
      expectedHeadId: approvedId,
      text: "Second draft",
    });
    assert.ok(saved.history, "the newer save must succeed");
    assert.deepEqual(saved.history.map((entry) => entry.revision.version), [2, 1]);
    assert.equal("editorial" in saved.history[0], false);
    assert.deepEqual(Object.keys(saved.history[0]).sort(), [
      "briefVersion",
      "needsReview",
      "revision",
    ]);
    assert.equal(saved.history[1].revision.id, approvedId);
    assert.deepEqual(saved.history[1].editorial, { status: "Approved" });
    assert.deepEqual(Object.keys(saved.history[1].editorial), ["status"]);
    assert.deepEqual(await store.readRevisions(subject.id, "Post"), saved);
  },
);

databaseCase(
  "AC-8 verification loss flags a seeded Approved entry and keeps its original decision",
  async (t) => {
    const { fixture, store } = await openFixture(t);
    const { subject, added, brief1, brief2 } = await pendingLoss(store);
    const saved = await store.saveRevision(subject.id, "Post", {
      snapshotId: brief2.id,
      expectedHeadId: null,
      text: "On the affected brief",
    });
    assert.ok(saved.history, "the save must succeed");
    const reviewedId = saved.history[0].revision.id;
    await fixture.query(
      'INSERT INTO editorial_decisions ("revisionId", status, note) VALUES ($1, $2, $3)',
      [reviewedId, "Approved", null],
    );
    const before = await store.readRevisions(subject.id, "Post");
    assert.deepEqual(before.history.map((entry) => entry.needsReview), [false]);
    assert.deepEqual(before.history[0].editorial, { status: "Approved" });

    // The claim brief 2 captured loses verification: the entry is flagged for
    // review while its recorded decision stays visible.
    await store.setClaimStatus(subject.id, added.id, "open");
    const after = await store.readRevisions(subject.id, "Post");
    assert.deepEqual(
      after.history.map((entry) => [entry.revision.id, entry.needsReview, entry.editorial]),
      [[reviewedId, true, { status: "Approved" }]],
    );
    assert.deepEqual(Object.keys(after.history[0]).sort(), [
      "briefVersion",
      "editorial",
      "needsReview",
      "revision",
    ]);
    assert.deepEqual(after.choices, [{ snapshotId: brief1.id, briefVersion: 1 }]);
    // The stored revision text is never rewritten by a decision or a flag.
    const { rows } = await fixture.query(
      'SELECT id::text AS id, text FROM output_revisions WHERE "topicId" = $1',
      [subject.id],
    );
    assert.deepEqual(rows, [{ id: reviewedId, text: "On the affected brief" }]);
  },
);
