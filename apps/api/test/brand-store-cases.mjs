import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { brandInput, brandUpdate, BRAND_LIMITS, UnknownBrandError } from "../dist/modules/brands/brand-profile.js";

export const brandFields = (extra = {}) => ({
  voice: "Calm and plain.", readers: "Small shop owners", examples: ["Synthetic example post."],
  avoidWords: ["leverage"], avoidTopics: "Politics", ...extra,
});
export const newBrand = (name = "Synthetic Brand", extra = {}) => brandInput({ name, ...brandFields(extra) });
const conflict = { conflict: true };
const topic = (extra = {}) => ({ id: randomUUID(), title: "Synthetic topic", format: "Post", ...extra });

export const sharedBrandCases = [
  ["R1", "a brand is stored, listed oldest first and read back", async (store, other = store) => {
    assert.deepEqual(await store.listBrands(), []);
    const first = await store.createBrand(newBrand("First"));
    const second = await store.createBrand(newBrand("Second", { voice: "", readers: "", examples: [], avoidWords: [], avoidTopics: "" }));
    assert.deepEqual(first, { id: first.id, name: "First", revision: 1, ...brandFields(), topics: 0 });
    assert.deepEqual(await other.listBrands(), [first, second]);
    const { topics: _, ...profile } = first;
    assert.deepEqual(await other.readBrand(first.id), profile);
    assert.deepEqual(await other.readBrand(first.id.toUpperCase()), profile);
    assert.equal(await store.readBrand(randomUUID()), null);
  }],
  ["R1", "a name is unique whatever its case", async (store, other = store) => {
    await store.createBrand(newBrand("Synthetic Brand"));
    assert.deepEqual(await other.createBrand(newBrand("SYNTHETIC brand")), conflict);
    assert.equal((await store.listBrands()).length, 1);
  }],
  ["R1", "a save names its revision and a stale one changes nothing", async (store, other = store) => {
    const brand = await store.createBrand(newBrand());
    const saved = await store.saveBrand(brand.id, { revision: 1, ...brandFields({ voice: "Bold." }) });
    assert.deepEqual(saved, { ...brand, revision: 2, voice: "Bold." });
    assert.deepEqual(await other.saveBrand(brand.id, { revision: 1, ...brandFields({ voice: "Late." }) }), conflict);
    assert.deepEqual(await other.listBrands(), [saved]);
    assert.equal(await store.saveBrand(randomUUID(), { revision: 1, ...brandFields() }), null);
    const both = await Promise.all([store, other].map(s => s.saveBrand(brand.id, { revision: 2, ...brandFields() })));
    assert.equal(both.filter(result => result.conflict).length, 1, "only one of two savers wins");
  }],
  ["R5", "hashtags are stored, changed and cleared", async (store, other = store) => {
    const brand = await store.createBrand(brandInput({ name: "Tagged", ...brandFields(), hashtags: ["tea"] }));
    assert.deepEqual((await other.listBrands())[0].hashtags, ["#tea"]);
    await store.saveBrand(brand.id, { revision: 1, ...brandFields(), hashtags: ["#mint"] });
    assert.deepEqual((await other.readBrand(brand.id)).hashtags, ["#mint"]);
    await store.saveBrand(brand.id, { revision: 2, ...brandFields() });
    assert.equal(Object.hasOwn(await other.readBrand(brand.id), "hashtags"), false);
  }],
  ["R1", "an installation holds at most 50 brands", async (store, other = store) => {
    for (let i = 0; i < BRAND_LIMITS.brands - 1; i++) assert.ok((await store.createBrand(newBrand(`Brand ${i}`))).id);
    const last = await Promise.all([store, other].map((s, i) => s.createBrand(newBrand(`Last ${i}`))));
    assert.equal(last.filter(result => result.conflict).length, 1);
    assert.equal((await store.listBrands()).length, BRAND_LIMITS.brands);
  }],
  ["R3", "a topic takes, changes and clears a brand without other changes", async (store, other = store) => {
    const [one, two] = [await store.createBrand(newBrand("One")), await store.createBrand(newBrand("Two"))];
    const plain = topic();
    await store.insert(plain);
    assert.deepEqual((await store.list())[0], plain, "no brand leaves no trace");
    const { digest } = await store.readStudioScope(plain.id);
    assert.deepEqual(await other.patchTopic(plain.id, { brandId: one.id }), { ...plain, brandId: one.id });
    assert.deepEqual(await other.patchTopic(plain.id, { brandId: two.id.toUpperCase() }), { ...plain, brandId: two.id });
    assert.deepEqual((await other.listBrands()).map(brand => brand.topics), [0, 1]);
    assert.equal((await store.readStudioScope(plain.id)).digest, digest, "a brand is not evidence");
    assert.deepEqual(await store.patchTopic(plain.id, { title: "Renamed" }), { ...plain, title: "Renamed", brandId: two.id });
    assert.deepEqual(await store.patchTopic(plain.id, { brandId: null }), { ...plain, title: "Renamed" });
    const branded = topic({ brandId: one.id });
    assert.deepEqual(await store.insert(branded), branded);
  }],
  ["R6", "an unknown brand is refused and changes nothing", async (store) => {
    const missing = randomUUID();
    await assert.rejects(store.insert(topic({ brandId: missing })), UnknownBrandError);
    assert.deepEqual(await store.list(), []);
    const plain = topic();
    await store.insert(plain);
    await assert.rejects(store.patchTopic(plain.id, { brandId: missing }), UnknownBrandError);
    assert.deepEqual(await store.list(), [plain]);
    assert.equal(await store.patchTopic(randomUUID(), { brandId: null }), null);
    const brand = await store.createBrand(newBrand());
    assert.equal(await store.patchTopic(randomUUID(), { brandId: brand.id }), null);
  }],
  ["R2", "deleting a brand unlinks its topics, archived ones too", async (store, other = store) => {
    const brand = await store.createBrand(newBrand()), kept = await store.createBrand(newBrand("Kept"));
    const [one, two, three] = [topic({ brandId: brand.id }), topic({ brandId: brand.id }), topic({ brandId: kept.id })];
    for (const item of [one, two, three]) await store.insert(item);
    await store.patchTopic(two.id, { archived: true });
    assert.equal((await other.listBrands())[0].topics, 2);
    assert.equal(await other.deleteBrand(brand.id), true);
    assert.equal(await store.deleteBrand(brand.id), false);
    assert.deepEqual((await store.list()).map(item => item.brandId), [kept.id, undefined]);
    assert.equal(Object.hasOwn((await store.list(true))[0], "brandId"), false);
    assert.ok((await store.createBrand(newBrand())).id, "the name is free again");
  }],
];

export const inputCases = [
  ["trims, drops blanks and keeps a repeated word once", () => {
    assert.deepEqual(brandInput({ name: "  Synthetic  ", ...brandFields({ voice: " Calm.\nPlain. ", examples: [" One ", "", "  "], avoidWords: ["Leverage", " leverage ", ""] }) }),
      { name: "Synthetic", ...brandFields({ voice: "Calm.\nPlain.", examples: ["One"], avoidWords: ["Leverage"] }) });
  }],
  ["normalizes hashtags and leaves them out when there are none", () => {
    const tags = hashtags => brandInput({ name: "Synthetic", ...brandFields(), hashtags });
    assert.deepEqual(tags(["tea", " #Tea ", "", "#teh_tarik2", "茶"]).hashtags, ["#tea", "#teh_tarik2", "#茶"]);
    assert.equal(Object.hasOwn(tags([]), "hashtags"), false);
    assert.equal(Object.hasOwn(brandInput({ name: "Synthetic", ...brandFields() }), "hashtags"), false);
    assert.ok(tags(Array.from({ length: 10 }, (_, i) => `tag${i}`)));
    for (const bad of [["two words"], ["#"], ["#123"], ["a#b"], ["a-b"], ["x".repeat(60)], [1], "tea", Array.from({ length: 11 }, (_, i) => `tag${i}`)])
      assert.equal(tags(bad), null, JSON.stringify(bad));
  }],
  ["accepts each limit in code points and refuses one more", () => {
    const wide = n => "\u{1F600}".repeat(n);
    for (const [key, max] of [["voice", 600], ["readers", 300], ["avoidTopics", 300]]) {
      assert.ok(brandUpdate({ revision: 1, ...brandFields({ [key]: wide(max) }) }), key);
      assert.equal(brandUpdate({ revision: 1, ...brandFields({ [key]: wide(max + 1) }) }), null, key);
    }
    const list = (n, size) => Array.from({ length: n }, (_, i) => String.fromCodePoint(0x4e00 + i) + wide(size - 1));
    for (const [key, count, size] of [["examples", 5, 1000], ["avoidWords", 30, 60]]) {
      assert.ok(brandUpdate({ revision: 1, ...brandFields({ [key]: list(count, size) }) }), key);
      assert.equal(brandUpdate({ revision: 1, ...brandFields({ [key]: list(count + 1, size) }) }), null, key);
      assert.equal(brandUpdate({ revision: 1, ...brandFields({ [key]: list(1, size + 1) }) }), null, key);
    }
    assert.ok(newBrand(wide(80)));
    assert.equal(newBrand(wide(81)), null);
  }],
  ["refuses anything that is not exactly a brand", () => {
    const good = { name: "Synthetic", ...brandFields() };
    const { voice: _, ...missing } = good;
    for (const bad of [null, [], "x", missing, { ...good, extra: 1 }, { ...good, name: " " }, { ...good, name: "a\nb" }, { ...good, name: "a\0" },
      { ...good, voice: 1 }, { ...good, voice: "\ud800" }, { ...good, examples: "x" }, { ...good, examples: [1] }, { ...good, avoidWords: ["a\nb"] }])
      assert.equal(brandInput(bad), null, JSON.stringify(bad));
    for (const revision of [0, 1.5, "1", null]) assert.equal(brandUpdate({ revision, ...brandFields() }), null);
    assert.equal(brandUpdate({ revision: 1, name: "New", ...brandFields() }), null, "a name is fixed");
  }],
];
