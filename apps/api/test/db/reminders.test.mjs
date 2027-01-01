import test from "node:test";
import assert from "node:assert/strict";
import { PlannerStorage } from "../../dist/modules/social/storage.js";
import { MORNING } from "../automation-cases.mjs";
import { planned, sharedReminderCases } from "../reminder-cases.mjs";
import { openStorage } from "../storage-context.mjs";
import { createTopicFixture, databaseSkipReason } from "./fixtures.mjs";

for (const [rule, name, scenario] of sharedReminderCases)
  test(`${rule} ${name} in PostgreSQL across sessions`, { skip: databaseSkipReason() }, async (t) => {
    const fixture = await createTopicFixture({ schema: `remind "${crypto.randomUUID()}"` });
    t.after(() => fixture.close());
    let time = MORNING; const clock = { now: () => new Date(time), advance: (ms) => { time += ms; } }, cleanup = { defer: (fn) => t.after(fn) }, box = {};
    const open = async () => {
      const board = new PlannerStorage(fixture.url); cleanup.defer(() => board.close());
      return Object.assign(planned(await openStorage(fixture.url, cleanup, { now: clock.now }), clock, board, box), { boardSave: (...args) => board.save(...args) });
    };
    const h = await open(); await scenario(h, await open());
  });
test("an approval and a request change never lock each other out", { skip: databaseSkipReason() }, async (t) => {
  const fixture = await createTopicFixture({ schema: `remind "${crypto.randomUUID()}"` }); t.after(() => fixture.close());
  const clock = { now: () => new Date(MORNING), advance() {} }, cleanup = { defer: (fn) => t.after(fn) }, board = new PlannerStorage(fixture.url); cleanup.defer(() => board.close());
  const h = planned(await openStorage(fixture.url, cleanup, { now: clock.now }), clock, board), other = await openStorage(fixture.url, cleanup, { now: clock.now }); await h.ready();
  for (let i = 0; i < 8; i++) { const topic = await h.written(); await Promise.all([h.approve(topic), other.changeTopicPosts(topic, (row) => row ?? undefined), other.changeStanding(h.brandId, (row) => row), h.store.changeTopicPosts(topic, () => undefined)]); assert.equal((await h.record(topic)).state, "waiting"); }
});
