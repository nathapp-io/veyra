import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { UnknownBrandError } from "../../dist/modules/brands/brand-profile.js";
import { newBrand, sharedBrandCases } from "../brand-store-cases.mjs";
import { openStorage } from "../storage-context.mjs";
import { createTopicFixture, databaseSkipReason } from "./fixtures.mjs";

for (const [rule, name, scenario] of sharedBrandCases)
  test(`${rule} ${name} in PostgreSQL across sessions`, { skip: databaseSkipReason() }, async (t) => {
    const fixture = await createTopicFixture({ schema: `brand "${crypto.randomUUID()}"` });
    t.after(() => fixture.close());
    const cleanup = { defer: fn => t.after(fn) };
    await scenario(await openStorage(fixture.url, cleanup), await openStorage(fixture.url, cleanup));
  });

for (const [name, write] of [
  ["a topic that takes it", (store, topic, brandId) => store.patchTopic(topic.id, { brandId })],
  ["a new topic", (store, topic, brandId) => store.insert({ ...topic, id: randomUUID(), brandId })],
])
  test(`R6 ${name} waits for a brand's deletion and is then refused`, { skip: databaseSkipReason() }, async (t) => {
    const fixture = await createTopicFixture();
    t.after(() => fixture.close());
    const store = await openStorage(fixture.url, { defer: fn => t.after(fn) });
    const brand = await store.createBrand(newBrand());
    const topic = await store.insert({ id: randomUUID(), title: "Synthetic", format: "Post" });
    await fixture.query("BEGIN");
    await fixture.query("DELETE FROM brand_profiles WHERE id = $1", [brand.id]);
    let settled = false;
    const pending = write(store, topic, brand.id).finally(() => { settled = true; });
    const refused = assert.rejects(pending, UnknownBrandError);
    await new Promise(resolve => setTimeout(resolve, 150));
    assert.equal(settled, false);
    await fixture.query("COMMIT");
    await refused;
    assert.deepEqual(await store.list(), [topic]);
  });
