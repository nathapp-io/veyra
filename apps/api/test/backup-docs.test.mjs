import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const readme = await readFile(new URL("../../../README.md", import.meta.url), "utf8");
const section = readme.match(/^## Backup and restore\n([\s\S]*?)(?=^## )/m)?.[1];

test("README documents operator backup and restore workflow", () => {
  assert.ok(section, "Backup and restore section exists");
  const runLocally = readme.indexOf("## Run locally");
  const backup = readme.indexOf("## Backup and restore");
  const workspace = readme.indexOf("## Workspace");
  assert.ok(runLocally < backup && backup < workspace, "section is between Run locally and Workspace");
  assert.match(section, /cd apps\/api/);
  assert.match(section, /bun run build/);
  for (const command of ["create", "verify", "restore"]) {
    assert.match(section, new RegExp(`bun run backup ${command}\\b`));
  }
  assert.match(section, /running API/i);
  assert.match(section, /no topic/i);
  assert.match(section, /apply the versioned migrations/i);
  assert.match(section, /not encrypted/i);
  assert.match(section, /every private media byte/i);
  assert.match(section, /running at backup time[\s\S]*?interrupted/i);
});
