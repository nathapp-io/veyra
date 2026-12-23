/**
 * Shared media import/list scenarios, run against whichever TOPIC_STORE the
 * memory suite or the PostgreSQL suite opened. Synthetic data only.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

export const example = () => ({
  name: "demo.png",
  mime: "image/png",
  base64: "iVBORw0KGgo=",
  approved: true,
  rights: "Original work",
});

const expected = (id) => ({ id, name: "demo.png", mime: "image/png", size: 8, rights: "Original work" });

async function topic(store, title = "Media topic") {
  const subject = { id: randomUUID(), title, format: "Video", style: "Simple" };
  await store.insert(subject);
  return subject;
}

export const sharedMediaCases = [
  ["AC-2", "importMedia resolves to the example asset with a generated UUID", async (store) => {
    const subject = await topic(store);
    const asset = await store.importMedia(subject.id, example());
    assert.match(asset.id, UUID);
    assert.deepEqual(asset, expected(asset.id));
    assert.deepEqual(Object.keys(asset).sort(), ["id", "mime", "name", "rights", "size"]);
  }],
  ["AC-4", "importMedia for a missing topic resolves to null", async (store) => {
    assert.equal(await store.importMedia(randomUUID(), example()), null);
  }],
  ["AC-5", "two concurrent identical imports produce distinct ids", async (store) => {
    const subject = await topic(store);
    const [a, b] = await Promise.all([
      store.importMedia(subject.id, example()),
      store.importMedia(subject.id, example()),
    ]);
    assert.notEqual(a.id, b.id);
    assert.deepEqual((await store.listMedia(subject.id)).map((x) => x.id).sort(), [a.id, b.id].sort());
  }],
  ["AC-6", "listMedia returns only the topic's metadata in insertion order, archived included", async (store) => {
    const subject = await topic(store);
    const other = await topic(store, "Other");
    const first = await store.importMedia(subject.id, example());
    await store.importMedia(other.id, example());
    const second = await store.importMedia(subject.id, { ...example(), name: "b.png", rights: "Licensed" });
    const third = await store.importMedia(subject.id, example());
    await store.patchTopic(subject.id, { archived: true });
    const listed = await store.listMedia(subject.id);
    assert.deepEqual(listed, [first, second, third]);
    assert.equal(listed[1].name, "b.png");
    for (const asset of listed) {
      assert.equal("bytes" in asset, false);
      assert.equal("base64" in asset, false);
    }
  }],
  ["AC-7", "listMedia for an unknown topic resolves to null", async (store) => {
    assert.equal(await store.listMedia(randomUUID()), null);
  }],
  ["AC-8", "mutating a returned asset leaves listMedia unchanged", async (store) => {
    const subject = await topic(store);
    const asset = await store.importMedia(subject.id, example());
    const expectedList = [structuredClone(asset)];
    asset.name = "mutated";
    asset.size = 1;
    const listed = await store.listMedia(subject.id);
    assert.deepEqual(listed, expectedList);
    listed[0].rights = "mutated";
    listed.push({ ...listed[0] });
    assert.deepEqual(await store.listMedia(subject.id), expectedList);
  }],
];
