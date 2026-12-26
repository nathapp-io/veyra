import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { sharedStudioCases, completed, started, stepInput } from "../studio-store-cases.mjs";
import { cleanBrief } from "../save-revision-cases.mjs";
import { createClock } from "../render-store-cases.mjs";
import { openStorage } from "../storage-context.mjs";
import { createTopicFixture, databaseSkipReason } from "./fixtures.mjs";

for (const [ac, name, scenario] of sharedStudioCases) {
  test(`${ac} ${name} in PostgreSQL across sessions`, { skip: databaseSkipReason() }, async (t) => {
    const fixture = await createTopicFixture({ schema: `studio "${crypto.randomUUID()}"` });
    t.after(() => fixture.close());
    const clock = createClock();
    const cleanup = { defer: fn => t.after(fn) };
    const store = await openStorage(fixture.url, cleanup, { now: clock.now });
    const second = await openStorage(fixture.url, cleanup, { now: clock.now });
    await scenario(store, clock, second);
  });
}

test("evidence additions wait for the studio topic fence", { skip: databaseSkipReason() }, async (t) => {
  const fixture = await createTopicFixture();
  t.after(() => fixture.close());
  const store = await openStorage(fixture.url, { defer: fn => t.after(fn) });
  const { subject, citation } = await cleanBrief(store, "Post");
  await fixture.query("BEGIN");
  await fixture.query('SELECT "id" FROM topics WHERE "id" = $1 FOR UPDATE', [subject.id]);
  let settled = false;
  const pending = store.addClaim(subject.id, { id: crypto.randomUUID(), sourceId: citation.id, text: "New evidence", status: "verified" })
    .then(value => { settled = true; return value; });
  let waiting = false;
  try {
    for (let attempt = 0; attempt < 200 && !settled; attempt++) {
      const result = await fixture.query(`SELECT count(*)::int AS n FROM pg_stat_activity
        WHERE application_name LIKE $1 AND wait_event_type = 'Lock'`, [`veyra-topic-store-${fixture.schema}`]);
      if (result.rows[0].n > 0) { waiting = true; break; }
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.equal(settled, false, "claim insertion must not bypass the topic lock");
    assert.equal(waiting, true, "observe the store waiting on the held topic lock");
  } finally {
    await fixture.query("COMMIT");
    await pending;
  }
  assert.equal(settled, true);
});

test("AC-10 completed step digests survive reconnect in a second PostgreSQL session", { skip: databaseSkipReason() }, async (t) => {
  const fixture = await createTopicFixture();
  t.after(() => fixture.close());
  const clock = createClock();
  let close;
  const first = await openStorage(fixture.url, { defer: fn => { close = fn; } }, { now: clock.now });
  let data;
  try { data = await completed(first, clock); } finally { await close(); }
  const second = await openStorage(fixture.url, { defer: fn => t.after(fn) }, { now: clock.now });
  const read = await second.readRun(data.run.topicId, data.run.runId);
  assert.deepEqual(read, data.saved);
  assert.equal(read.steps[0].inputDigest, data.claim.inputDigest);
  assert.equal(read.steps[0].outputDigest, data.finish.outputDigest);
  assert.equal(read.steps[0].state, "done");
  const rows = await fixture.query('SELECT "data" FROM studio_runs WHERE "id" = $1', [data.run.runId]);
  assert.equal(rows.rows[0].data.steps[0].outputDigest, data.finish.outputDigest);
});

test("scheduling metadata stays small beside immutable step bodies", { skip: databaseSkipReason() }, async (t) => {
  const fixture = await createTopicFixture();
  t.after(() => fixture.close());
  const clock = createClock();
  const store = await openStorage(fixture.url, { defer: fn => t.after(fn) }, { now: clock.now });
  const { run } = await started(store, clock);
  const media = "A".repeat(4 * 1024 * 1024);
  const claim = await store.claimStep(run.topicId, run.runId, stepInput(run, { stage: "render", scene: null, inputDigest: "render-input", billable: false }));
  await store.finishStep(run.topicId, run.runId, claim.key, { leaseId: claim.leaseId, generation: claim.generation,
    inputDigest: claim.inputDigest, outputDigest: "render-out", result: { mp4: media } });
  const row = await fixture.query('SELECT length("data"::text) AS size, "status" FROM studio_runs WHERE "id" = $1', [run.runId]);
  assert.ok(row.rows[0].size < 64 * 1024, `the scheduling aggregate stays small, got ${row.rows[0].size}`);
  assert.equal(row.rows[0].status, "running");
  const blob = await fixture.query('SELECT length("result") AS size FROM studio_step_blobs WHERE "runId" = $1 AND "stepKey" = $2', [run.runId, claim.key]);
  assert.ok(blob.rows[0].size > 4 * 1024 * 1024, "the media lives in its own row");
  // A lease renewal never rewrites the stored media.
  const before = await fixture.query('SELECT "result" FROM studio_step_blobs WHERE "runId" = $1 AND "stepKey" = $2', [run.runId, claim.key]);
  const later = await store.claimStep(run.topicId, run.runId, stepInput(run, { stage: "evidence", inputDigest: "later", billable: false }));
  assert.equal(await store.renewStep(run.topicId, run.runId, later.key, later.leaseId), true);
  const after = await fixture.query('SELECT "result" FROM studio_step_blobs WHERE "runId" = $1 AND "stepKey" = $2', [run.runId, claim.key]);
  assert.equal(after.rows[0].result, before.rows[0].result);
  assert.deepEqual(await store.listStudioRuns(), [{ topicId: run.topicId, runId: run.runId }], "only schedulable runs are enumerated");
  // The full run still returns its stored bytes.
  assert.equal((await store.readRun(run.topicId, run.runId)).steps.find(step => step.key === claim.key).result.mp4, media);
  // A completed review leaves the polling list without losing its media.
  const current = await store.readRun(run.topicId, run.runId);
  assert.equal((await store.setStudioState(run.topicId, run.runId, current.version, "review", null)).status, "review");
  assert.deepEqual(await store.listStudioRuns(), []);
  assert.equal((await store.readRun(run.topicId, run.runId)).steps.find(step => step.key === claim.key).result.mp4, media);
});

test("an upgrade over a populated pre-0018 run keeps its bodies and its retry digest", { skip: databaseSkipReason() }, async (t) => {
  const fixture = await createTopicFixture();
  t.after(() => fixture.close());
  const clock = createClock();
  const store = await openStorage(fixture.url, { defer: fn => t.after(fn) }, { now: clock.now });
  const { run } = await started(store, clock);
  // One completed step carrying media bytes, and one abandoned retryable claim.
  const render = await store.claimStep(run.topicId, run.runId, stepInput(run, { stage: "render", scene: null, inputDigest: "render-input", billable: false }));
  const media = "B".repeat(64 * 1024);
  await store.finishStep(run.topicId, run.runId, render.key, { leaseId: render.leaseId, generation: render.generation,
    inputDigest: render.inputDigest, outputDigest: "render-out", result: { mp4: media } });
  const retryClaim = stepInput(run, { stage: "evidence", scene: null, inputDigest: "evidence-input", billable: true });
  const retry = await store.claimStep(run.topicId, run.runId, retryClaim);
  assert.ok(retry);
  // A released transient failure leaves the step retryable.
  assert.equal(await store.retryStudioStep(run.topicId, run.runId, retry.key, retry.leaseId), true);
  // Rewrite those rows into the pre-0018 form: bodies inline in the aggregate,
  // no inputsDigest, and no blob or job index rows.
  const blobs = await fixture.query('SELECT "stepKey", "inputs", "result" FROM studio_step_blobs WHERE "runId" = $1', [run.runId]);
  const stored = new Map(blobs.rows.map(row => [row.stepKey, row]));
  const row = await fixture.query('SELECT "data" FROM studio_runs WHERE "id" = $1', [run.runId]);
  const legacy = row.rows[0].data;
  legacy.steps = legacy.steps.map(step => {
    const body = stored.get(step.key);
    const { inputsDigest: _digest, consentDigest: _consent, ...rest } = step;
    return { ...rest, inputs: body ? JSON.parse(body.inputs) : null, result: body && body.result !== null ? JSON.parse(body.result) : null };
  });
  await fixture.query('DELETE FROM studio_step_blobs WHERE "runId" = $1', [run.runId]);
  await fixture.query('DELETE FROM studio_jobs WHERE "runId" = $1', [run.runId]);
  await fixture.query('UPDATE studio_runs SET "data" = $2::jsonb WHERE "id" = $1', [run.runId, JSON.stringify(legacy)]);
  // The upgrade runs against that populated data: bodies move out before the
  // aggregate is stripped, and the job index is rebuilt.
  const upgrade = await readFile(new URL("../../prisma/migrations/0019_studio_body_backfill_and_jobs/migration.sql", import.meta.url), "utf8");
  await fixture.query('DROP TABLE "studio_jobs"');
  await fixture.query(upgrade);
  const body = await fixture.query('SELECT "inputs", "result" FROM studio_step_blobs WHERE "runId" = $1 AND "stepKey" = $2', [run.runId, render.key]);
  assert.ok(body.rows[0]?.result.length > 64 * 1024, "the completed media moved into its own row");
  const stripped = await fixture.query('SELECT "data" FROM studio_runs WHERE "id" = $1', [run.runId]);
  assert.deepEqual(stripped.rows[0].data.steps.map(step => [step.inputs, step.result]), legacy.steps.map(() => [null, null]));
  const jobs = await fixture.query('SELECT count(*)::int AS n FROM studio_jobs WHERE "runId" = $1', [run.runId]);
  assert.equal(jobs.rows[0].n, 2, "every dispatched job is indexed again");
  // The store lifts the run atomically: retry digests are derived and the
  // metadata is rewritten without losing anything it already completed.
  const read = await store.readRun(run.topicId, run.runId);
  assert.equal(read.steps.find(step => step.key === render.key).result.mp4, media);
  assert.match(read.steps.find(step => step.key === retry.key).inputsDigest, /^[a-f0-9]{64}$/);
  const lifted = await fixture.query('SELECT "data" FROM studio_runs WHERE "id" = $1', [run.runId]);
  assert.deepEqual(lifted.rows[0].data.steps.map(step => [step.inputs, step.result]), legacy.steps.map(() => [null, null]));
  assert.match(lifted.rows[0].data.steps.find(step => step.key === retry.key).inputsDigest, /^[a-f0-9]{64}$/);
  // The pre-0018 retry step still recognises the same frozen inputs.
  const next = await store.claimStep(run.topicId, run.runId, retryClaim);
  assert.equal(next?.key, retry.key);
  // A later metadata write keeps the completed bytes.
  const current = await store.readRun(run.topicId, run.runId);
  assert.equal((await store.setStudioState(run.topicId, run.runId, current.version, "review", null)).status, "review");
  assert.equal((await store.readRun(run.topicId, run.runId)).steps.find(step => step.key === render.key).result.mp4, media);
});
