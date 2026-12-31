/**
 * Shared editorial backup scenarios, run against whichever TOPIC_STORE the
 * memory suite or the PostgreSQL suite opened.
 *
 * Each case receives `open`, a factory that resolves to a fresh empty store of
 * the suite's own kind (a new application for memory, a new disposable schema
 * for PostgreSQL), so a case can seed one store, export it and restore into
 * another without the two ever sharing storage. Fixtures are built through the
 * public store API only, so both suites seed the same rows.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { BACKUP_RECORD_TYPES } from "../dist/modules/backup/backup-records.js";
import { encodeBackup, summarizeBackup } from "../dist/modules/backup/backup-archive.js";
import { createBackupValidator } from "../dist/modules/backup/backup-validation.js";
import { previewSeed } from "./preview-store-cases.mjs";
import { cleanBrief } from "./save-revision-cases.mjs";
import { freezeBrief } from "./revision-cases.mjs";

/** The fixed export time every archive written by a case carries. */
const CREATED_AT = new Date("2026-12-25T08:00:00.000Z");

/** Yields the given records in order, as an archive or restore consumes them. */
async function* iterate(records) {
  for (const record of records) yield record;
}

/** Collects every record of one store's export into an array. */
export async function exportRecords(store) {
  const records = [];
  for await (const record of store.exportBackup()) records.push(record);
  return records;
}

/** Whether one restore result is the domain conflict, not a count map. */
export function isConflict(result) {
  return result !== null && typeof result === "object" && result.conflict === true;
}

/** The all-zero count map one restore result of no records reports. */
export function zeroCounts() {
  const counts = {};
  for (const type of BACKUP_RECORD_TYPES) counts[type] = 0;
  return counts;
}

/**
 * Seeds one installation's editorial work: four topics in a known insertion
 * order (the last one archived), research on three of them, a Post history of
 * two revisions with a Changes requested note and an Approval, a separate
 * Video revision beside it, and two frozen briefs where the first is flagged
 * for review after a captured claim lost verification.
 */
export async function editorialSeed(store) {
  // Topic one: Both with research, decisions and both output histories.
  const first = { id: randomUUID(), title: "Image conversion", format: "Both", style: "Color" };
  await store.insert(first);
  const citationA = { id: randomUUID(), kind: "url", value: "https://example.test/a" };
  const citationB = { id: randomUUID(), kind: "citation", value: "Lab notes" };
  await store.addSource(first.id, citationA);
  await store.addSource(first.id, citationB);
  const kept = { id: randomUUID(), sourceId: citationA.id, text: "Saved 400 KB", status: "open" };
  const lost = {
    id: randomUUID(),
    sourceId: citationB.id,
    text: "600 KB conversion",
    status: "open",
  };
  const open = { id: randomUUID(), sourceId: citationA.id, text: "Sample size", status: "open" };
  await store.addClaim(first.id, kept);
  await store.addClaim(first.id, lost);
  await store.addClaim(first.id, open);
  await store.setClaimStatus(first.id, kept.id, "verified");
  await store.setClaimStatus(first.id, lost.id, "verified");
  await store.setClaimStatus(first.id, open.id, "disputed");
  const brief1 = await freezeBrief(store, first.id, "First direction");

  const post1 = await store.saveRevision(first.id, "Post", {
    snapshotId: brief1.id,
    expectedHeadId: null,
    text: "First post draft",
  });
  assert.ok(post1.history, "seeding the first post revision must succeed");
  const postHead1 = post1.history[0].revision;
  await store.recordDecision(first.id, "Post", {
    revisionId: postHead1.id,
    status: "In review",
  });
  const requested = await store.recordDecision(first.id, "Post", {
    revisionId: postHead1.id,
    status: "Changes requested",
    note: "Explain the sample size",
  });
  assert.ok(requested.history, "seeding the changes-requested decision must succeed");

  const post2 = await store.saveRevision(first.id, "Post", {
    snapshotId: brief1.id,
    expectedHeadId: postHead1.id,
    text: "Second post draft",
  });
  assert.ok(post2.history, "seeding the second post revision must succeed");
  const postHead2 = post2.history[0].revision;
  await store.recordDecision(first.id, "Post", {
    revisionId: postHead2.id,
    status: "In review",
  });
  const approved = await store.recordDecision(first.id, "Post", {
    revisionId: postHead2.id,
    status: "Approved",
  });
  assert.ok(approved.history, "seeding the approval must succeed");

  const video1 = await store.saveRevision(first.id, "Video", {
    snapshotId: brief1.id,
    expectedHeadId: null,
    text: "First video draft",
  });
  assert.ok(video1.history, "seeding the video revision must succeed");

  // The captured claim loses verification, flagging the first brief, and the
  // second brief freezes after the loss so it is clean.
  await store.setClaimStatus(first.id, lost.id, "disputed");
  const brief2 = await freezeBrief(store, first.id, "Second direction");

  // Topic two: a Post-only topic with one source, one claim and a brief.
  const second = { id: randomUUID(), title: "Audio cleanup", format: "Post" };
  await store.insert(second);
  const secondSource = { id: randomUUID(), kind: "url", value: "https://example.test/b" };
  await store.addSource(second.id, secondSource);
  await store.addClaim(second.id, {
    id: randomUUID(),
    sourceId: secondSource.id,
    text: "Noise floor fell",
    status: "open",
  });

  // Topic three: a Video topic with no research at all.
  const third = { id: randomUUID(), title: "Clip assembly", format: "Video", style: "Simple" };
  await store.insert(third);

  // Topic four: archived before the backup.
  const archived = { id: randomUUID(), title: "Retired topic", format: "Post" };
  await store.insert(archived);
  await store.patchTopic(archived.id, { archived: true });

  return { first, second, third, archived, kept, lost, open, brief1, brief2 };
}

/** The exact editorial tallies of an export: every type has its own key. */
function tally(records) {
  const counts = zeroCounts();
  for (const record of records) counts[record.type] += 1;
  return counts;
}

/** Seeds, exports and restores into a second store, returning both sides. */
async function roundTrip(open) {
  const source = await open();
  const seed = await editorialSeed(source);
  const records = await exportRecords(source);
  const target = await open();
  const result = await target.restoreBackup(iterate(records));
  assert.equal(isConflict(result), false, "restoring into an empty store must not conflict");
  return { source, target, seed, records };
}

export const sharedBackupCases = [
  [
    "Library",
    "only decoded storyboards report preview readiness without disclosing text",
    async (open) => {
      const store = await open();
      await previewSeed(store);
      const [row] = await store.progress();
      assert.deepEqual(row.Video, {
        version: 1, status: "Draft", needsReview: false, storyboard: true, previewReady: false,
      });
      assert.equal("openClaims" in row, false, "verified claims do not wait");
      const [source] = (await store.research(row.id)).sources;
      const ids = [randomUUID(), randomUUID()];
      for (const id of ids) await store.addClaim(row.id, { id, sourceId: source.id, text: "Private claim", status: "open" });
      assert.equal((await store.progress())[0].openClaims, 2);
      await store.setClaimStatus(row.id, ids[0], "disputed");
      const after = await store.progress();
      assert.equal(after[0].openClaims, 1);
      assert.doesNotMatch(JSON.stringify(after), /Private claim/);
      assert.equal("videoText" in row, false);
    },
  ],
  [
    "Library",
    "restored evidence matches UUID case and isolates legacy counters beyond int32",
    async (open) => {
      const source = await open();
      const { subject, brief } = await cleanBrief(source, "Post");
      const other = await cleanBrief(source, "Post", "Other");
      await source.saveRevision(subject.id, "Post", {
        snapshotId: brief.id, expectedHeadId: null, text: "Private draft",
      });
      const records = await exportRecords(source);
      const entry = records.find(r => r.type === "brief" && r.row.id === brief.id).row.evidence[0];
      entry.claimId = entry.claimId.toUpperCase();
      const revision = records.find(r => r.type === "revision").row;
      revision.snapshotId = revision.snapshotId.toUpperCase();
      revision.topicId = revision.topicId.toUpperCase();
      const validate = () => records.map(createBackupValidator());
      const target = await open();
      await target.restoreBackup(iterate(validate()));
      const history = await target.readRevisions(subject.id, "Post");
      assert.equal(history.history[0].needsReview, false);
      assert.equal((await target.progress()).find(row => row.id === subject.id).Post.needsReview, false);
      entry.verificationLosses = 2147483647;
      assert.doesNotThrow(validate);
      entry.verificationLosses = 2147483648;
      assert.throws(validate);
      // Simulate a database restored before validation enforced the range.
      const legacy = await open();
      await legacy.restoreBackup(iterate(records));
      const rows = await legacy.progress();
      assert.equal(rows.find(row => row.id === subject.id).Post.needsReview, true);
      assert.equal(rows.find(row => row.id === other.subject.id).brief, 1);
    },
  ],
  [
    "Library",
    "restored progress selects the highest versions even when archive rows are reordered",
    async (open) => {
      const source = await open();
      const { first } = await editorialSeed(source);
      await freezeBrief(source, first.id, "Third direction");
      const records = await exportRecords(source);
      for (const type of ["brief", "revision"]) {
        const rows = records.filter(record => record.type === type)
          .sort((a, b) => b.row.version - a.row.version);
        records.splice(records.findIndex(record => record.type === type), rows.length, ...rows);
      }
      const target = await open();
      await target.restoreBackup(iterate(records));
      const row = (await target.progress()).find(item => item.id === first.id);
      assert.equal(row.Post.version, 2);
      assert.equal(row.brief, 3);
      assert.deepEqual(await target.progress(), await source.progress());
    },
  ],
  [
    "AC-1",
    "restored list returns the unarchived topics in the source order",
    async (open) => {
      const { source, target, seed } = await roundTrip(open);
      const listed = await target.list();
      assert.deepEqual(listed, await source.list());
      assert.deepEqual(
        listed.map((topic) => topic.id),
        [seed.third.id, seed.second.id, seed.first.id],
        "restored topics must keep the newest-first order of the source store",
      );
    },
  ],
  [
    "AC-2",
    "restored list with the archived filter returns the archived topics",
    async (open) => {
      const { source, target, seed } = await roundTrip(open);
      const archived = await target.list(true);
      assert.deepEqual(archived, await source.list(true));
      assert.deepEqual(
        archived.map((topic) => topic.id),
        [seed.archived.id],
      );
    },
  ],
  [
    "AC-3",
    "restored research equals the source research for every topic",
    async (open) => {
      const { source, target, seed } = await roundTrip(open);
      const topics = [...(await source.list()), ...(await source.list(true))];
      for (const topic of topics) {
        assert.deepEqual(await target.research(topic.id), await source.research(topic.id));
      }
      const seeded = await target.research(seed.first.id);
      assert.deepEqual(
        seeded.sources.map((entry) => entry.value),
        ["https://example.test/a", "Lab notes"],
        "sources must come back in insertion order",
      );
      assert.deepEqual(
        seeded.claims.map((claim) => [claim.text, claim.status]),
        [
          ["Saved 400 KB", "verified"],
          ["600 KB conversion", "disputed"],
          ["Sample size", "disputed"],
        ],
      );
    },
  ],
  [
    "AC-4",
    "restored readBrief equals the source view of a flagged topic",
    async (open) => {
      const { source, target, seed } = await roundTrip(open);
      const expected = await source.readBrief(seed.first.id);
      assert.equal(
        expected.history.some((entry) => entry.needsReview),
        true,
        "the seed must flag one brief for review",
      );
      assert.deepEqual(await target.readBrief(seed.first.id), expected);
    },
  ],
  [
    "AC-5",
    "restored Post history keeps versions and editorial decisions with notes",
    async (open) => {
      const { source, target, seed } = await roundTrip(open);
      const view = await target.readRevisions(seed.first.id, "Post");
      assert.deepEqual(view, await source.readRevisions(seed.first.id, "Post"));
      assert.deepEqual(
        view.history.map((entry) => entry.revision.version),
        [2, 1],
      );
      assert.deepEqual(
        view.history.map((entry) => entry.editorial),
        [{ status: "Approved" }, { status: "Changes requested", note: "Explain the sample size" }],
      );
    },
  ],
  [
    "AC-6",
    "restored Video history equals the source while Post stays unchanged",
    async (open) => {
      const { source, target, seed } = await roundTrip(open);
      const sourceVideo = await source.readRevisions(seed.first.id, "Video");
      const sourcePost = await source.readRevisions(seed.first.id, "Post");
      assert.deepEqual(await target.readRevisions(seed.first.id, "Video"), sourceVideo);
      assert.deepEqual(await target.readRevisions(seed.first.id, "Post"), sourcePost);
      assert.deepEqual(
        sourceVideo.history.map((entry) => entry.revision.text),
        ["First video draft"],
      );
      assert.equal(sourcePost.history.length, 2);
    },
  ],
  [
    "AC-7",
    "saveRevision against the restored Post head appends the next version",
    async (open) => {
      const { target, seed, source } = await roundTrip(open);
      const head = (await target.readRevisions(seed.first.id, "Post")).history[0].revision;
      const saved = await target.saveRevision(seed.first.id, "Post", {
        snapshotId: seed.brief2.id,
        expectedHeadId: head.id,
        text: "Third post draft",
      });
      assert.ok(saved.history, "saving against the restored head must succeed");
      assert.equal(saved.history[0].revision.version, 3);
      assert.equal(saved.history[0].revision.text, "Third post draft");
      assert.equal(saved.history.length, 3);
      // The source store never saw the restored save.
      assert.equal((await source.readRevisions(seed.first.id, "Post")).history.length, 2);
    },
  ],
  [
    "AC-8",
    "exported records encode into an archive summarizeBackup accepts",
    async (open) => {
      const source = await open();
      await editorialSeed(source);
      const records = await exportRecords(source);
      const summary = await summarizeBackup(encodeBackup(iterate(records), CREATED_AT));
      assert.equal(summary.format, "VeyraBackup/1");
      assert.equal(summary.createdAt, CREATED_AT.toISOString());
      assert.equal(summary.records, records.length);
      assert.deepEqual(summary.counts, tally(records));
      assert.equal(summary.counts.topic, 4);
      assert.equal(summary.counts.decision, 2);
      assert.deepEqual(Object.keys(summary.counts), [...BACKUP_RECORD_TYPES]);
    },
  ],
  [
    "AC-9",
    "a topic inserted after the first record is pulled is absent from the export",
    async (open) => {
      const source = await open();
      await editorialSeed(source);
      const iterator = source.exportBackup()[Symbol.asyncIterator]();
      const first = await iterator.next();
      assert.equal(first.done, false);
      assert.equal(first.value.type, "topic");
      const late = { id: randomUUID(), title: "Late arrival", format: "Post" };
      await source.insert(late);
      const rest = [];
      for (;;) {
        const next = await iterator.next();
        if (next.done) break;
        rest.push(next.value);
      }
      const records = [first.value, ...rest];
      assert.equal(
        records.some((record) => record.type === "topic" && record.row.id === late.id),
        false,
        "a topic inserted after iteration started must not appear in the export",
      );
      assert.equal(records.filter((record) => record.type === "topic").length, 4);
    },
  ],
  [
    "AC-10",
    "restoreBackup on a store holding an archived topic conflicts without pulling",
    async (open) => {
      const store = await open();
      const archived = { id: randomUUID(), title: "Archived", format: "Post" };
      await store.insert(archived);
      await store.patchTopic(archived.id, { archived: true });
      let iterated = 0;
      let pulled = 0;
      const records = {
        [Symbol.asyncIterator]() {
          iterated += 1;
          return {
            async next() {
              pulled += 1;
              return { done: true, value: undefined };
            },
          };
        },
      };
      assert.deepEqual(await store.restoreBackup(records), { conflict: true });
      assert.equal(iterated, 0, "a conflicting restore must not open the iterable");
      assert.equal(pulled, 0, "a conflicting restore must not pull a record");
    },
  ],
  [
    "AC-11",
    "an iterable that throws leaves the store holding no topic",
    async (open) => {
      const source = await open();
      await editorialSeed(source);
      const records = await exportRecords(source);
      const target = await open();
      const failure = new Error("archive read failed");
      async function* failing() {
        for (const record of records.slice(0, 6)) yield record;
        throw failure;
      }
      let caught = null;
      try {
        await target.restoreBackup(failing());
      } catch (error) {
        caught = error;
      }
      assert.equal(caught, failure, "restoreBackup must reject with the iterable's own error");
      assert.deepEqual(await target.list(), []);
      assert.deepEqual(await target.list(true), []);
    },
  ],
  [
    "AC-12",
    "restoreBackup counts every record type it consumed",
    async (open) => {
      const source = await open();
      await editorialSeed(source);
      const records = await exportRecords(source);
      const target = await open();
      const counts = await target.restoreBackup(iterate(records));
      assert.equal(isConflict(counts), false);
      assert.deepEqual(counts, tally(records));
      assert.deepEqual(Object.keys(counts), [...BACKUP_RECORD_TYPES]);
      assert.ok(counts.topic > 0 && counts.source > 0 && counts.claim > 0);
      assert.ok(counts.brief > 0 && counts.revision > 0 && counts.decision > 0);
      assert.equal(counts.media, 0);
    },
  ],
  [
    "AC-13",
    "two overlapping restores end with one count map and one conflict",
    async (open) => {
      const source = await open();
      await editorialSeed(source);
      const records = await exportRecords(source);
      const target = await open();
      const slow = () => ({
        async *[Symbol.asyncIterator]() {
          for (const record of records) {
            await new Promise((resolve) => setTimeout(resolve, 1));
            yield record;
          }
        },
      });
      const [first, second] = await Promise.all([
        target.restoreBackup(slow()),
        target.restoreBackup(slow()),
      ]);
      const outcomes = [first, second];
      const conflicts = outcomes.filter(isConflict);
      const counted = outcomes.filter((result) => !isConflict(result));
      assert.equal(conflicts.length, 1);
      assert.equal(counted.length, 1);
      assert.deepEqual(counted[0], tally(records));
      assert.deepEqual(await target.list(), await source.list());
    },
  ],
  [
    "AC-14",
    "a topic inserted after restore is listed ahead of every restored topic",
    async (open) => {
      const { source, target } = await roundTrip(open);
      const fresh = { id: randomUUID(), title: "Inserted after restore", format: "Post" };
      await target.insert(fresh);
      const listed = await target.list();
      assert.equal(listed[0].id, fresh.id);
      assert.deepEqual(listed.slice(1), await source.list());
    },
  ],
];
