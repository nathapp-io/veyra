import test from "node:test";
import { MORNING, sharedAutomationCases, studio } from "../automation-cases.mjs";
import { openStorage } from "../storage-context.mjs";
import { createTopicFixture, databaseSkipReason } from "./fixtures.mjs";

for (const [rule, name, scenario] of sharedAutomationCases)
  test(`${rule} ${name} in PostgreSQL across sessions`, { skip: databaseSkipReason() }, async (t) => {
    const fixture = await createTopicFixture({ schema: `auto "${crypto.randomUUID()}"` });
    t.after(() => fixture.close());
    let time = MORNING; const clock = { now: () => new Date(time), advance: (ms) => { time += ms; } }, cleanup = { defer: (fn) => t.after(fn) };
    await scenario(studio(await openStorage(fixture.url, cleanup, { now: clock.now }), clock), studio(await openStorage(fixture.url, cleanup, { now: clock.now }), clock));
  });
