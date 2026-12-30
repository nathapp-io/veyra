// Run explicitly with an empty, migrated disposable database.
import assert from "node:assert/strict";
import { PlannerStorage } from "../dist/modules/social/social.controller.js";
import { changeBoard } from "../dist/modules/social/board.js";
const url = process.env.VEYRA_DATABASE_URL;
assert.ok(url && new URL(url).pathname.endsWith("_test"));
const a = new PlannerStorage(url),
  b = new PlannerStorage(url);
try {
  const base = await a.read();
  assert.equal(base.version, 0);
  const next = changeBoard(base, { op: "brand", name: "Demo" });
  await a.save(next);
  await a.close();
  assert.deepEqual(await b.read(), next);
  await assert.rejects(b.save(next), { status: 409 });
  await b.save(changeBoard(next, { op: "brand", name: "Another" }));
  assert.equal((await b.read()).version, 2);
  console.log(
    "Persisted across connections, rejected stale writer, updated document.",
  );
} finally {
  await b.close();
}
