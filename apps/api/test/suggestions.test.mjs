import assert from "node:assert/strict";
import test from "node:test";
import { parseSuggestions } from "../dist/modules/ai/suggestions.js";

const parse = (kind, value) => parseSuggestions(kind, value);
const encoded = (items) => JSON.stringify(items);

test("AC-1 preserves order and duplicates while trimming accepted items", () => {
  assert.deepEqual(parse("topic", '[" B ","A","B"]'), { items: ["B", "A", "B"] });
});

test("AC-2 accepts one valid trimmed JSON string for every supported kind", () => {
  for (const kind of ["topic", "source", "claim"]) {
    assert.deepEqual(parse(kind, '["  useful lead  "]'), { items: ["useful lead"] });
  }
});

test("AC-3 rejects non-string, malformed, fenced and trailing completion text", () => {
  for (const value of [null, undefined, 1, {}, '["valid"', '```json\n["valid"]\n```', '["valid"] commentary']) {
    assert.equal(parse("topic", value), null, String(value));
  }
});

test("AC-4 rejects primitive, null and object roots", () => {
  for (const value of ['"valid"', "null", "7", "true", "{}"])
    assert.equal(parse("topic", value), null, value);
});

test("AC-5 rejects arrays outside the one-to-three item range", () => {
  assert.equal(parse("topic", "[]"), null);
  assert.equal(parse("topic", encoded(["a", "b", "c", "d"])), null);
});

test("AC-6 rejects a valid sibling beside every non-string JSON member class", () => {
  for (const invalid of [7, true, null, [], {}])
    assert.equal(parse("topic", encoded(["valid", invalid])), null, JSON.stringify(invalid));
});

test("AC-7 rejects an empty or whitespace-only string beside a valid sibling", () => {
  for (const invalid of ["", " \t "])
    assert.equal(parse("topic", encoded(["valid", invalid])), null);
});

test("AC-8 rejects NUL and unpaired surrogate code units anywhere in a member", () => {
  for (const invalid of ["a\0b", "\ud800", "\udc00", "a\ud800b"])
    assert.equal(parse("topic", encoded(["valid", invalid])), null);
});

test("AC-9 rejects embedded CR or LF remaining after trimming", () => {
  for (const invalid of ["a\rb", "a\nb"])
    assert.equal(parse("topic", encoded([invalid])), null);
  assert.deepEqual(parse("topic", encoded(["\r\na\n"])), { items: ["a"] });
});

test("AC-10 accepts a padded topic containing 160 supplementary code points", () => {
  const item = "😀".repeat(160);
  assert.deepEqual(parse("topic", encoded([` ${item} `])), { items: [item] });
});

test("AC-11 rejects a topic list with a trimmed 161-code-point item", () => {
  assert.equal(parse("topic", encoded(["ok", "x".repeat(161)])), null);
});

test("AC-12 accepts padded source and claim items of 1000 code points", () => {
  for (const kind of ["source", "claim"]) {
    const item = "😀".repeat(1000);
    assert.deepEqual(parse(kind, encoded([` ${item} `])), { items: [item] });
  }
});

test("AC-13 rejects a source or claim list with a trimmed 1001-code-point item", () => {
  for (const kind of ["source", "claim"])
    assert.equal(parse(kind, encoded(["ok", "x".repeat(1001)])), null);
});
