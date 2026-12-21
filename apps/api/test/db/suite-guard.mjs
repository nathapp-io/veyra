/**
 * First step of `bun run test:db`: refuses to start the database suite without
 * VEYRA_TEST_DATABASE_URL, before anything can open a connection. The database
 * test files themselves skip in a database-free `node --test` run.
 */
import { requireTestDatabaseUrl } from "./fixtures.mjs";

try {
  requireTestDatabaseUrl();
} catch (error) {
  console.error(error.message);
  process.exit(1);
}
