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
  const example = section.match(/```sh\n([\s\S]*?)\n```/)?.[1];
  assert.ok(example, "backup commands are in a shell example");
  const commands = ["cd apps/api", "bun run build", "bun run backup create", "bun run backup verify", "bun run backup restore"];
  const positions = commands.map((command) => example.indexOf(command));
  assert.ok(positions.every((position) => position >= 0), "example includes setup and all backup commands");
  assert.ok(positions.every((position, index) => index === 0 || positions[index - 1] < position), "commands follow the build in the apps/api example");
  assert.match(section, /running API/i);
  assert.match(section, /no topic/i);
  assert.match(section, /apply the versioned migrations/i);
  assert.match(section, /not encrypted/i);
  assert.match(section, /every private media byte/i);
  assert.match(section, /running at backup time[\s\S]*?interrupted/i);
});
