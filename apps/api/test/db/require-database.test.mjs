import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  TEST_DATABASE_URL_ENV,
  requireTestDatabaseUrl,
} from "./fixtures.mjs";

const apiRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

function runSuite(file, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["--test", file], {
      cwd: apiRoot,
      env,
    });
    let output = "";
    child.stdout.on("data", (chunk) => {
      output += chunk;
    });
    child.stderr.on("data", (chunk) => {
      output += chunk;
    });
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, output }));
  });
}

test("AC-11 the database suite fails before connecting without a test URL", async () => {
  const env = { ...process.env };
  delete env[TEST_DATABASE_URL_ENV];
  // The child is a fresh runner, not a subtest of the runner that is already
  // executing this file.
  delete env.NODE_TEST_CONTEXT;

  const { code, output } = await runSuite("test/db/topic-store.test.mjs", env);

  assert.notEqual(code, 0, "the database suite must not report success");
  assert.match(
    output,
    /VEYRA_TEST_DATABASE_URL is required/,
    "the failure must name the missing test database URL",
  );
  assert.doesNotMatch(
    output,
    /ECONNREFUSED|ENOTFOUND|getaddrinfo|password authentication failed|does not exist/i,
    "no connection attempt may be made before the guard fails",
  );
});

test("the test URL guard rejects a missing or blank value", () => {
  assert.throws(
    () => requireTestDatabaseUrl({}),
    /VEYRA_TEST_DATABASE_URL is required/,
  );
  assert.throws(
    () => requireTestDatabaseUrl({ [TEST_DATABASE_URL_ENV]: "   " }),
    /VEYRA_TEST_DATABASE_URL is required/,
  );
});
