import test from "node:test";
import assert from "node:assert/strict";
import { exerciseStore } from "./research-cases.mjs";
import { openStorage } from "./storage-context.mjs";
test("Research stays inside one app and topic", async (t) => {
  const cleanup = { defer: (fn) => t.after(fn) };
  const { a } = await exerciseStore(await openStorage(null, cleanup));
  assert.equal(await (await openStorage(null, cleanup)).research(a.id), null);
});
