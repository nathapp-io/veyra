import test from "node:test";
import assert from "node:assert/strict";
import { formatPostExport } from "../app/post-export.ts";

const revision = (text, overrides = {}) => ({
  id: "revision-id",
  topicId: "00000000-0000-4000-8000-000000000001",
  snapshotId: "snapshot-id",
  kind: "Post",
  version: 2,
  text,
  ...overrides,
});
const bytes = async (blob) => Buffer.from(await blob.arrayBuffer());

test("AC-1: markdown filename identifies topic and revision", () => {
  assert.equal(formatPostExport(revision("text"), "md").filename, "topic-00000000-0000-4000-8000-000000000001-post-r2.md");
});
test("AC-2: text filename identifies version 12", () => {
  assert.equal(formatPostExport(revision("text", { version: 12 }), "txt").filename, "topic-00000000-0000-4000-8000-000000000001-post-r12.txt");
});
test("AC-3: markdown MIME type is UTF-8", () => assert.equal(formatPostExport(revision("text"), "md").blob.type, "text/markdown;charset=utf-8"));
test("AC-4: plain-text MIME type is UTF-8", () => assert.equal(formatPostExport(revision("text"), "txt").blob.type, "text/plain;charset=utf-8"));
test("AC-5: Markdown preserves original UTF-8 bytes and CRLF", async () => {
  const source = "# Café\r\nSee [guide](https://example.test/a_b#step).  \r\n";
  assert.deepEqual(await bytes(formatPostExport(revision(source), "md").blob), Buffer.from(source, "utf8"));
});
test("AC-6: text conversion preserves CRLF, Unicode and final newline", async () => {
  assert.deepEqual(await bytes(formatPostExport(revision("# Café\r\n茶\r\n"), "txt").blob), Buffer.from("Café\r\n茶\r\n", "utf8"));
});
test("AC-7: one heading marker is removed", async () => assert.equal(await formatPostExport(revision("###### Title"), "txt").blob.text(), "Title"));
test("AC-8: hash without heading space remains", async () => assert.equal(await formatPostExport(revision("#tag and a_b"), "txt").blob.text(), "#tag and a_b"));
test("AC-9: paired simple emphasis and code markers are removed", async () => assert.equal(await formatPostExport(revision("**bold** *soft* `code`"), "txt").blob.text(), "bold soft code"));
test("AC-10: inline link and emphasis are converted", async () => assert.equal(await formatPostExport(revision("See **this** [guide](https://example.test/a_b#step)."), "txt").blob.text(), "See this guide (https://example.test/a_b#step)."));
test("AC-11: consecutive simple links are converted", async () => assert.equal(await formatPostExport(revision("[A](http://a.test) [B](https://b.test?q=x&n=1)"), "txt").blob.text(), "A (http://a.test) B (https://b.test?q=x&n=1)"));
test("AC-12: bare HTTP URL is opaque", async () => assert.equal(await formatPostExport(revision("https://a.test/x_y#p*z*"), "txt").blob.text(), "https://a.test/x_y#p*z*"));
test("AC-13: malformed link syntax preserves its line", async () => assert.equal(await formatPostExport(revision("[broken](https://a.test"), "txt").blob.text(), "[broken](https://a.test"));
test("AC-14: unsupported local link preserves its line", async () => assert.equal(await formatPostExport(revision("[local](./a)"), "txt").blob.text(), "[local](./a)"));
test("AC-15: unmatched emphasis marker remains", async () => assert.equal(await formatPostExport(revision("A *literal"), "txt").blob.text(), "A *literal"));
