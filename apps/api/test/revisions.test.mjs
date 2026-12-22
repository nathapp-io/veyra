import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { projectRevisionView } from "../dist/modules/topics/brief-view.js";
import { sharedRevisionCases } from "./revision-cases.mjs";
import { openStorage } from "./storage-context.mjs";

/** One memory store per test, closed when the test finishes. */
const memoryStore = (t) =>
  openStorage(null, { defer: (fn) => t.after(fn) });

for (const [acceptance, name, scenario] of sharedRevisionCases) {
  test(`${acceptance} ${name} in the memory store`, async (t) => {
    await scenario(await memoryStore(t));
  });
}

/**
 * The memory store holds one list of revisions per topic and hands it to the
 * shared projection, so a read must select its own kind from that list. The
 * memory store has no revision write path until US-003, so this seeds the
 * projection the memory store builds with interleaved kinds of both topics.
 */
test("AC-7 interleaved Post and Video revisions stay isolated in the memory projection", () => {
  const topicId = "6f3d3a5c-1f4e-4a6e-9d3d-6b6f9f4c1a03";
  const otherTopicId = "6f3d3a5c-1f4e-4a6e-9d3d-6b6f9f4c1a04";
  const snapshot = (owner, version) => ({
    id: randomUUID(),
    topicId: owner,
    version,
    direction: `Brief ${version}`,
    evidence: [],
  });
  const snapshots = [snapshot(topicId, 1), snapshot(topicId, 2)];
  const revision = (owner, kind, version, snapshotId) => ({
    id: randomUUID(),
    topicId: owner,
    snapshotId,
    kind,
    version,
    text: `${owner === topicId ? "A" : "B"} ${kind} ${version}`,
  });
  const revisions = [
    revision(topicId, "Post", 1, snapshots[0].id),
    revision(topicId, "Video", 1, snapshots[0].id),
    revision(topicId, "Post", 2, snapshots[1].id),
    revision(topicId, "Video", 2, snapshots[1].id),
    revision(topicId, "Post", 3, snapshots[1].id),
  ];
  const project = (kind) =>
    projectRevisionView({
      topicId,
      format: "Both",
      kind,
      snapshots,
      revisions,
      liveLosses: new Map(),
    });

  const post = project("Post");
  assert.deepEqual(
    post.history.map((entry) => [entry.revision.kind, entry.revision.version]),
    [
      ["Post", 3],
      ["Post", 2],
      ["Post", 1],
    ],
  );
  assert.deepEqual(
    post.history.map((entry) => entry.revision.text),
    ["A Post 3", "A Post 2", "A Post 1"],
  );
  // Each entry keeps the brief version of the snapshot it links to.
  assert.deepEqual(
    post.history.map((entry) => entry.briefVersion),
    [2, 2, 1],
  );

  const video = project("Video");
  assert.deepEqual(
    video.history.map((entry) => [entry.revision.kind, entry.revision.version]),
    [
      ["Video", 2],
      ["Video", 1],
    ],
  );
  assert.deepEqual(
    video.history.map((entry) => entry.revision.text),
    ["A Video 2", "A Video 1"],
  );

  // A second topic's history handed to the same projection stays out of both.
  const foreign = projectRevisionView({
    topicId,
    format: "Both",
    kind: "Post",
    snapshots,
    revisions: [...revisions, revision(otherTopicId, "Post", 9, snapshots[0].id)],
    liveLosses: new Map(),
  });
  assert.deepEqual(
    foreign.history.map((entry) => entry.revision.text),
    ["A Post 3", "A Post 2", "A Post 1"],
  );
  for (const view of [post, video, foreign]) {
    for (const { revision: stored } of view.history) assert.equal(stored.topicId, topicId);
    assert.equal(view.kind === "Post" || view.kind === "Video", true);
  }
});

test("a second memory application has its own revision view", async (t) => {
  const first = await memoryStore(t);
  const subject = { id: "6f3d3a5c-1f4e-4a6e-9d3d-6b6f9f4c1a02", title: "A", format: "Both" };
  await first.insert(subject);
  const view = await first.readRevisions(subject.id, "Post");
  assert.deepEqual(view, { topicId: subject.id, kind: "Post", history: [], choices: [] });

  const second = await memoryStore(t);
  assert.equal(await second.readRevisions(subject.id, "Post"), null);
  await second.insert(subject);
  assert.deepEqual(await second.readRevisions(subject.id, "Post"), view);
  assert.deepEqual(await first.readRevisions(subject.id, "Post"), view);
});
