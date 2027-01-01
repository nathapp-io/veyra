import test from "node:test";
import { MORNING } from "../automation-cases.mjs";
import { notified, sharedNoticeCases } from "../notice-cases.mjs";
import { openStorage } from "../storage-context.mjs";
import { createTopicFixture, databaseSkipReason } from "./fixtures.mjs";

for (const [rule, name, scenario] of sharedNoticeCases)
  test(`${rule} ${name} in PostgreSQL across sessions`, { skip: databaseSkipReason() }, async (t) => {
    const fixture = await createTopicFixture({ schema: `notice "${crypto.randomUUID()}"` });
    t.after(() => fixture.close());
    let time = MORNING; const clock = { now: () => new Date(time), advance: (ms) => { time += ms; } }, cleanup = { defer: (fn) => t.after(fn) };
    await scenario(notified(await openStorage(fixture.url, cleanup, { now: clock.now }), clock), notified(await openStorage(fixture.url, cleanup, { now: clock.now }), clock));
  });
