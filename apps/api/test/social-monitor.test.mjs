import test from "node:test";
import assert from "node:assert/strict";
import { WorkerWatch, inspectQueue, missedWindow } from "../dist/modules/social/monitor.js";
import { sample } from "./social-fixture.mjs";
test("worker health detects failures, recovery, stalls and prevents overlap", async () => {
  const w = new WorkerWatch(10000);
  assert.equal(w.snapshot(false).state, "disabled");
  assert.equal(w.snapshot(true).state, "starting");
  await w.tick(async () => {
    throw Error("private");
  });
  assert.deepEqual(w.snapshot(true), {
    state: "failed",
    failures: 1,
    lastSuccess: undefined,
  });
  let calls = 0;
  await Promise.all(
    [1, 2].map(() =>
      w.tick(async () => {
        calls++;
      }),
    ),
  );
  assert.equal(calls, 1);
  const pulse = w.snapshot(true);
  assert.equal(pulse.state, "healthy");
  assert.equal(pulse.failures, 0);
  assert.equal(w.snapshot(true, pulse.lastSuccess + 30001).state, "stalled");
});
test("planner reports missed, overdue, held, ambiguous, disabled and stuck deliveries without secrets", () => {
  const b = sample(),
    now = Date.parse(b.posts[0].at);
  const report = (live, delta) =>
    inspectQueue(
      b,
      live,
      () => ({ state: "expired", renewable: false, token: "secret" }),
      now + delta,
    );
  const r = report(true, 900001);
  assert.deepEqual(
    r.issues.map((i) => i.reason),
    ["missed", "stuck", "uncertain"],
  );
  assert.equal(r.connections.length, 5);
  assert.equal(r.connections[0].state, "expired");
  assert.doesNotMatch(JSON.stringify(r), /private-|secret/);
  assert.equal(report(false, 0).issues[0].reason, "disabled");
  delete b.posts[0].dispatch;
  assert.equal(report(false, 1).issues[0].reason, "overdue");
  b.posts[0].state = "paused";
  assert.equal(report(false, 1).issues[0].reason, "held");
  b.posts[0].history.push({action:missedWindow});
  assert.equal(report(false, 1).issues[0].reason, "missed");
});
