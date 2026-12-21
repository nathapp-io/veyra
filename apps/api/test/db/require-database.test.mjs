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

function run(command, args, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: apiRoot,
      env,
      timeout: 15000,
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

function databaseFreeEnv() {
  const env = { ...process.env };
  delete env[TEST_DATABASE_URL_ENV];
  // The child is a fresh runner, not a subtest of the runner that is already
  // executing this file.
  delete env.NODE_TEST_CONTEXT;
  return env;
}

function runNodeTest(file, env) {
  return run(process.execPath, ["--test", file], env);
}

function runDatabaseSuite(env) {
  // If the guard regresses and reaches this file, never launch a grandchild.
  assert.notEqual(env.VEYRA_DB_GUARD_CHILD, "1", "database guard was bypassed");
  return run("bun", ["--no-env-file", "run", "test:db"], {
    ...env,
    VEYRA_DB_GUARD_CHILD: "1",
  });
}

test("database test files skip instead of failing in a database-free run", async () => {
  const { code, output } = await runNodeTest(
    "test/db/fixtures.test.mjs",
    databaseFreeEnv(),
  );

  assert.equal(code, 0, output);
  assert.match(
    output,
    /skipped [1-9]/,
    "a database-free runner must report the case as skipped",
  );
});

test("AC-11 the database suite fails before connecting without a test URL", async () => {
  const { code, output } = await runDatabaseSuite(databaseFreeEnv());

  assert.equal(code, 1, "the guard must exit with an error, not time out");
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
  assert.doesNotMatch(
    output,
    /^# SKIP|skipped [1-9]/m,
    "the database command may not quietly skip every case",
  );
});

test("the guard requires an explicit PostgreSQL destination even with pg defaults", () => {
  const env = { PGHOST: "ambient.invalid", PGDATABASE: "ambient" };
  for (const value of [
    "postgresql:///",
    "postgres:///disposable",
    "postgres://localhost",
    "postgresql://localhost/",
    "postgresql://localhost/%",
    "postgresql://localhost/dispo\nsable",
    "postgresql://local\thost/disposable",
    "postgresql://localhost/dispo\rsable",
    "postgresql://localhost:5432/disposable?port=nope",
    "postgresql://localhost/disposable?port=0",
    "postgresql://localhost/disposable?port=65536",
    "postgresql://localhost/disposable?port=5432&port=1.5",
    "mysql://localhost/disposable",
    "disposable",
  ]) {
    assert.throws(
      () => requireTestDatabaseUrl({ ...env, [TEST_DATABASE_URL_ENV]: value }),
      /VEYRA_TEST_DATABASE_URL/,
      value,
    );
  }
});

test("the guard accepts both PostgreSQL schemes with escaped credentials", () => {
  for (const scheme of ["postgres", "postgresql"]) {
    const url = `${scheme}://user:syn%25thetic@localhost/disposable`;
    assert.equal(
      requireTestDatabaseUrl({ [TEST_DATABASE_URL_ENV]: `\t ${url} \r\n` }),
      `${scheme}://user:syn%25thetic@localhost:5432/disposable`,
    );
  }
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
