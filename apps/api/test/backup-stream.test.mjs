/**
 * The handoff between one transaction and the export that consumes it. A fake
 * transaction manager is enough: these cases are about when the transaction
 * ends, not about what it reads.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { streamTransaction } from "../dist/modules/backup/backup-stream.js";

/** Runs the callback and records how its transaction ended. */
function recordingTransaction() {
  const ended = [];
  return {
    ended,
    async run(work) {
      try {
        const value = await work();
        ended.push("commit");
        return value;
      } catch (error) {
        ended.push("rollback");
        throw error;
      }
    },
  };
}

test("values arrive in order and the transaction commits after the last one", async () => {
  const tx = recordingTransaction();
  const seen = [];
  for await (const value of streamTransaction(tx, {}, async (emit) => {
    for (const each of [1, 2, 3]) await emit(each);
  })) {
    assert.deepEqual(tx.ended, [], "the transaction is open while values are consumed");
    seen.push(value);
  }
  assert.deepEqual(seen, [1, 2, 3]);
  assert.deepEqual(tx.ended, ["commit"]);
});

test("a consumer that stops early rolls the transaction back", async () => {
  const tx = recordingTransaction();
  for await (const value of streamTransaction(tx, {}, async (emit) => {
    for (;;) await emit("value");
  })) {
    assert.equal(value, "value");
    break;
  }
  assert.deepEqual(tx.ended, ["rollback"]);
});

test("a failure of the producer rejects the waiting pull", async () => {
  const tx = recordingTransaction();
  const failure = new Error("read failed");
  const stream = streamTransaction(tx, {}, async (emit) => {
    await emit(1);
    throw failure;
  });
  assert.equal((await stream.next()).value, 1);
  await assert.rejects(stream.next(), (error) => error === failure);
  assert.deepEqual(tx.ended, ["rollback"]);
});

test("a consumer that stops asking ends the transaction, and its next pull fails", async () => {
  const tx = recordingTransaction();
  const stream = streamTransaction(
    tx,
    {},
    async (emit) => {
      for (;;) await emit("value");
    },
    20,
  );
  assert.equal((await stream.next()).value, "value");
  // Nothing pulls again: the transaction must not wait for this consumer.
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.deepEqual(tx.ended, ["rollback"]);
  await assert.rejects(stream.next());
});
