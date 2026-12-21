/**
 * Disposable PostgreSQL fixtures for the database suite.
 *
 * The suite runs against the disposable database named by
 * VEYRA_TEST_DATABASE_URL (never the application's VEYRA_DATABASE_URL). Each
 * fixture creates a fresh schema in that database, applies the versioned
 * migrations to it and hands out a URL scoped to that schema, so independent
 * cases never see each other's rows and the developer database is untouched.
 */
import { randomBytes } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { requirePostgresUrl } from "../../dist/config/topics.js";

export const TEST_DATABASE_URL_ENV = "VEYRA_TEST_DATABASE_URL";

// application_name labels let a session be told apart in pg_stat_activity.
const STORE_APPLICATION_NAME = "veyra-topic-store";
const ADMIN_APPLICATION_NAME = "veyra-test-admin";
const OBSERVER_APPLICATION_NAME = "veyra-test-observer";

const apiRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);
const migrationsRoot = path.join(apiRoot, "prisma", "migrations");

/**
 * Returns the disposable database URL, or throws before anything tries to
 * connect when it is absent, blank or incomplete.
 */
export function requireTestDatabaseUrl(env = process.env) {
  const value = env[TEST_DATABASE_URL_ENV];
  if (typeof value !== "string" || value.trim() === "") {
    throw new Error(
      `${TEST_DATABASE_URL_ENV} is required to run the database suite; point it at a disposable PostgreSQL database.`,
    );
  }
  // Never let pg fill in a missing host or database from ambient PG* defaults.
  try {
    return requirePostgresUrl(value);
  } catch {
    throw new Error(
      `${TEST_DATABASE_URL_ENV} must be a PostgreSQL URL with an explicit host and database name.`,
    );
  }
}

/**
 * Returns `false` when the disposable database is configured, or the reason to
 * skip a database case when it is not. Plain `node --test` runs (a repository
 * wide gate, an editor run) must stay database-free, so they report the case as
 * skipped; the dedicated `bun run test:db` command refuses to start without the
 * URL (see test/db/suite-guard.mjs) and therefore never skips silently.
 */
export function databaseSkipReason(env = process.env) {
  const value = env[TEST_DATABASE_URL_ENV];
  if (typeof value === "string" && value.trim() !== "") {
    return false;
  }
  return `${TEST_DATABASE_URL_ENV} is not set; run bun run test:db against a disposable PostgreSQL database`;
}

/**
 * Creates a fresh schema, applies the versioned migrations to it and returns a
 * handle that exposes the schema-scoped URL plus cleanup. Pass `schema` to
 * exercise a specific identifier, spaces and quotes included.
 */
export async function createTopicFixture({
  migrate = applyMigrations,
  schema = `veyra_test_${randomBytes(6).toString("hex")}`,
} = {}) {
  const disposableDatabaseUrl = requireTestDatabaseUrl();
  const quotedSchema = quoteIdentifier(schema);
  const session = await openAdminSession(disposableDatabaseUrl);
  const admin = session.client;
  let closed = false;
  let createdOid;

  async function close() {
    if (closed) {
      return;
    }
    closed = true;
    if (createdOid === undefined) {
      // Disconnect rolls back an unconfirmed CREATE, even if its reply was lost.
      return admin.end();
    }
    try {
      await session.dropAndClose(schema, createdOid);
    } catch {
      // Retry once against the validated destination, not ambient settings.
      const retry = await openAdminSession(disposableDatabaseUrl);
      await retry.dropAndClose(schema, createdOid);
    }
  }

  try {
    // Record the new namespace's identity before allowing creation to commit.
    await admin.query("BEGIN");
    await admin.query(`CREATE SCHEMA ${quotedSchema}`);
    createdOid = await schemaOid(admin, schema);
    if (createdOid === undefined) {
      throw new Error("Could not identify the new topic fixture schema");
    }
    await admin.query("COMMIT");
    const tableCountBeforeMigration = await countTables(admin, schema);
    const migrations = await migrate(admin, schema);
    // Inspection queries through this handle address the fixture's own schema.
    await admin.query(`SET search_path TO ${quotedSchema}`);

    return {
      schema,
      migrations,
      tableCountBeforeMigration,
      /** URL for the Prisma repository: schema-scoped and clearly labelled. */
      url: scopedUrl(
        disposableDatabaseUrl,
        schema,
        `${STORE_APPLICATION_NAME}-${schema}`,
      ),
      /** Runs a statement on the fixture's admin session (schema scoped). */
      query: (sql, params) => admin.query(sql, params),
      /** A separate PostgreSQL session for observing connections. */
      connectObserver: () =>
        connect(disposableDatabaseUrl, OBSERVER_APPLICATION_NAME),
      close,
    };
  } catch (error) {
    try {
      await close();
    } catch (cleanupError) {
      throw new AggregateError(
        [error, cleanupError],
        `Topic fixture setup and cleanup failed for schema ${quotedSchema}`,
      );
    }
    throw error;
  }
}

async function schemaOid(client, schema) {
  const { rows } = await client.query(
    "SELECT oid FROM pg_catalog.pg_namespace WHERE nspname = $1",
    [schema],
  );
  return rows[0]?.oid;
}

/** PostgreSQL quoted identifier: doubling embedded quotes keeps the name exact. */
function quoteIdentifier(name) {
  return `"${String(name).replaceAll('"', '""')}"`;
}

// A transactional rename locks the namespace before the final OID check.
// If the name was reused concurrently, rollback restores the replacement.
export async function dropOwnedSchema(client, schema, createdOid) {
  if (createdOid === undefined || await schemaOid(client, schema) !== createdOid) return;
  const locked = "veyra_cleanup_" + randomBytes(12).toString("hex");
  await client.query("BEGIN");
  try {
    await client.query(`ALTER SCHEMA ${quoteIdentifier(schema)} RENAME TO ${quoteIdentifier(locked)}`);
    if (await schemaOid(client, locked) !== createdOid) {
      await client.query("ROLLBACK");
      return;
    }
    await client.query(`DROP SCHEMA ${quoteIdentifier(locked)} CASCADE`);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  }
}

async function openAdminSession(url) {
  const client = await connect(url, ADMIN_APPLICATION_NAME);
  // pg can also signal a lost connection between queries via an error event.
  let connectionError;
  client.on("error", (error) => {
    connectionError = error;
  });
  return {
    client,
    async dropAndClose(schema, createdOid) {
      try {
        if (connectionError) {
          throw connectionError;
        }
        await client.query("ROLLBACK");
        await dropOwnedSchema(client, schema, createdOid);
      } finally {
        await client.end();
      }
    },
  };
}

async function connect(url, applicationName) {
  const client = new pg.Client({
    connectionString: url,
    application_name: applicationName,
  });
  await client.connect();
  return client;
}

function scopedUrl(baseUrl, schema, applicationName) {
  const url = new URL(baseUrl);
  if (schema === undefined) {
    url.searchParams.delete("schema");
  } else {
    url.searchParams.set("schema", schema);
  }
  url.searchParams.set("application_name", applicationName);
  return url.toString();
}

async function countTables(client, schema) {
  const { rows } = await client.query(
    "SELECT count(*)::int AS tables FROM information_schema.tables WHERE table_schema = $1",
    [schema],
  );
  return rows[0].tables;
}

async function applyMigrations(client, schema) {
  const entries = await readdir(migrationsRoot, { withFileTypes: true });
  const applied = [];
  for (const directory of entries
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort()) {
    const sql = await readFile(
      path.join(migrationsRoot, directory, "migration.sql"),
      "utf8",
    );
    await client.query(`SET search_path TO ${quoteIdentifier(schema)}`);
    await client.query(sql);
    applied.push(directory);
  }
  return applied;
}
