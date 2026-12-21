import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const page = await readFile(new URL("../app/page.tsx", import.meta.url), "utf8");
const footer = (page.match(/<footer>(.*?)<\/footer>/s)?.[1] ?? "")
  .replace(/\s+/g, " ")
  .trim();

test("AC-1: footer explains demo topics clear on API restart", () => {
  assert.match(footer, /demo topics clear on API restart/i);
});

test("AC-2: footer says configured PostgreSQL preserves topics", () => {
  assert.match(footer, /configured PostgreSQL storage preserves topics/i);
});

test("AC-3: footer does not expose connection settings", () => {
  assert.doesNotMatch(footer, /(?:postgres(?:ql)?:\/\/|database\s*url|password|credential)/i);
});
