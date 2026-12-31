import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { BackupInvalidError } from "../dist/modules/backup/backup-records.js";
import { createBackupValidator } from "../dist/modules/backup/backup-validation.js";
import { exportRecords, isConflict } from "./backup-store-cases.mjs";
import { brandFields, newBrand } from "./brand-store-cases.mjs";

async function* iterate(records) { for (const record of records) yield record; }
const topic = (title, extra = {}) => ({ id: randomUUID(), title, format: "Post", ...extra });
const validated = records => { const check = createBackupValidator(); return records.map(record => check(JSON.parse(JSON.stringify(record)))); };
const brandRow = (name = "Synthetic", extra = {}) => ({ type: "brand", row: { id: randomUUID(), name, revision: 3, ...brandFields(), ...extra } });
const topicRow = (extra = {}) => ({ type: "topic", row: { id: randomUUID(), title: "Synthetic", format: "Post", style: null, archived: false, ...extra } });

/** `open` gives an empty store; `target` the store to restore into. */
export const brandBackupCases = [
  ["R7 brands and topic links survive a restore with ids, revisions and order", async (open, target = open) => {
    const source = await open(), restored = await target();
    const first = await source.createBrand({ ...newBrand("First"), hashtags: ["#tea"] }), second = await source.createBrand(newBrand("Second"));
    await source.saveBrand(first.id, { revision: 1, ...brandFields({ voice: "Second try." }), hashtags: ["#mint"] });
    for (const item of [topic("Branded", { brandId: first.id }), topic("Plain"), topic("Other", { brandId: second.id })]) await source.insert(item);
    const records = await exportRecords(source);
    assert.deepEqual(records.slice(0, 2).map(record => record.type), ["brand", "brand"]);
    const counts = await restored.restoreBackup(iterate(validated(records)));
    assert.equal(counts.brand, 2);
    assert.deepEqual(await restored.listBrands(), await source.listBrands());
    assert.deepEqual(await restored.list(), await source.list());
    assert.deepEqual(await exportRecords(restored), records);
    const next = await restored.saveBrand(first.id, { revision: 2, ...brandFields() });
    assert.equal(next.revision, 3);
    assert.deepEqual((await restored.createBrand(newBrand("third"))).name, "third");
    assert.deepEqual((await restored.listBrands()).map(brand => brand.name), ["First", "Second", "third"]);
    assert.equal(isConflict(await restored.createBrand(newBrand("FIRST"))), true);
  }],
  ["R7 an archive without a brand has the lines it had before", async (open) => {
    const source = await open();
    const plain = topic("Plain");
    await source.insert(plain);
    assert.deepEqual(await exportRecords(source), [{ type: "topic", row: { id: plain.id, title: "Plain", format: "Post", style: null, archived: false } }]);
  }],
  ["R7 an installation that holds only a brand refuses a restore", async (open) => {
    const store = await open();
    const brand = await store.createBrand(newBrand());
    let pulled = false;
    const result = await store.restoreBackup((async function* () { pulled = true; yield topicRow(); })());
    assert.equal(isConflict(result), true);
    assert.equal(pulled, false);
    assert.deepEqual(await store.listBrands(), [brand]);
    assert.deepEqual(await store.list(), []);
  }],
  ["R7 a topic whose brand the archive lacks restores nothing", async (open) => {
    const store = await open();
    await assert.rejects(store.restoreBackup(iterate([brandRow(), topicRow({ brandId: randomUUID() })])), BackupInvalidError);
    assert.deepEqual([await store.listBrands(), await store.list()], [[], []]);
    assert.equal(isConflict(await store.restoreBackup(iterate([topicRow()]))), false, "the store is still empty");
  }],
];

export const brandRecordCases = [
  ["R7 a brand line must be a usable brand and come once", () => {
    const good = brandRow();
    assert.deepEqual(validated([good, topicRow({ brandId: good.row.id })]).length, 2);
    for (const bad of [
      [brandRow("Synthetic", { extra: 1 })], [brandRow("Synthetic", { revision: 0 })], [brandRow("Synthetic", { revision: 2 ** 31 })], [brandRow("")],
      [brandRow("Synthetic", { voice: "x".repeat(601) })], [brandRow("Synthetic", { id: "nope" })],
      [brandRow("Synthetic ")], [brandRow("Synthetic", { examples: ["", "One"] })], [brandRow("Synthetic", { avoidWords: ["a", "A"] })],
      [brandRow("Synthetic", { hashtags: ["tea"] })], [brandRow("Synthetic", { hashtags: "x" })],
      [good, good], [good, brandRow("SYNTHETIC")], [topicRow({ brandId: good.row.id })], [good, topicRow({ brandId: null })],
      [topicRow(), good], Array.from({ length: 51 }, (_, i) => brandRow(`Brand ${i}`)),
    ]) assert.throws(() => validated(bad), BackupInvalidError);
  }],
];
