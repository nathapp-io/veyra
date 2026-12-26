import assert from "node:assert/strict";
import test from "node:test";
import { sharedStudioCases, completed } from "../studio-store-cases.mjs";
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
