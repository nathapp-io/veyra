import { test } from "node:test";
import assert from "node:assert/strict";
import { StudioRunner } from "../dist/modules/topics/studio-runner.js";

test("shutdown drains polling, suppresses late logger access and stops scheduling", async (t) => {
  const pending = Promise.withResolvers();
  let calls = 0,
    logs = 0;
  const runner = new StudioRunner({
    listStudioRuns() {
      calls++;
      return pending.promise;
    },
  });
  t.mock.method(runner.logger, "error", () => {
    logs++;
  });
  t.mock.timers.enable({ apis: ["setInterval"] });
  runner.onModuleInit();
  t.mock.timers.tick(2000);
  assert.equal(calls, 1);
  let closed = false;
  const closing = Promise.resolve(runner.onModuleDestroy()).then(() => {
    closed = true;
  });
  await Promise.resolve();
  assert.equal(closed, false);
  pending.reject(Error("store closed"));
  await closing;
  t.mock.timers.tick(2000);
  await runner.tick();
  assert.equal(calls, 1);
  assert.equal(logs, 0);
});
test("shutdown ignores queued work returned by the last poll", async () => {
  const pending = Promise.withResolvers();
  let reads = 0;
  const runner = new StudioRunner({
    listStudioRuns: () => pending.promise,
    readRunMeta() {
      reads++;
    },
  });
  const tick = runner.tick();
  const closing = runner.onModuleDestroy();
  pending.resolve([{ topicId: "a", runId: "b" }]);
  await Promise.all([tick, closing]);
  assert.equal(reads, 0);
});
