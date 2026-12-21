import assert from "node:assert/strict";
import test from "node:test";
import pg from "pg";
import { openStorage } from "../storage-context.mjs";
import {
  createTopicFixture,
  dropOwnedSchema,
  databaseSkipReason,
  requireTestDatabaseUrl,
} from "./fixtures.mjs";

// Cases need the disposable database: a database-free runner reports them as
// skipped, while `bun run test:db` refuses to start without the URL.
const databaseCase = (name, fn) =>
  test(name, { skip: databaseSkipReason() }, fn);

databaseCase("AC-12 independent fixtures use distinct empty schemas", async () => {
  await using cleanup = new AsyncDisposableStack();
  const first = await createTopicFixture();
  cleanup.defer(() => first.close());
  const second = await createTopicFixture();
  cleanup.defer(() => second.close());

  assert.notEqual(first.schema, second.schema);
  assert.equal(first.tableCountBeforeMigration, 0);
  assert.equal(second.tableCountBeforeMigration, 0);

  const store = await openStorage(first.url, cleanup);
  await store.insert({
    id: "7f3d3a5c-1f4e-4a6e-9d3d-6b6f9f4c1a08",
    title: "Only in the first schema",
    format: "Post",
  });

  assert.deepEqual(await store.list(), [
    {
      id: "7f3d3a5c-1f4e-4a6e-9d3d-6b6f9f4c1a08",
      title: "Only in the first schema",
      format: "Post",
    },
  ]);
  const { rows } = await second.query(
    'SELECT count(*)::int AS topics FROM "topics"',
  );
  assert.deepEqual(rows, [{ topics: 0 }]);
});

databaseCase("failed migration drops the new schema and closes its admin session", async (t) => {
  await checkMigrationCleanup(t, false);
});

databaseCase("failed migration drops the schema even after losing the admin session", async (t) => {
  await checkMigrationCleanup(t, true);
});

databaseCase("cleanup rolls back an unfinished migration transaction", async (t) => {
  await checkMigrationCleanup(t, false, true);
});

databaseCase("a schema replaced during cleanup survives the conditional drop", async (t) => {
  const original = await createTopicFixture();
  const observer = await original.connectObserver();
  t.after(() => observer.end());
  let replacement;
  const query = pg.Client.prototype.query;
  t.mock.method(pg.Client.prototype, "query", async function (sql, ...args) {
    if (!replacement && sql.startsWith(`ALTER SCHEMA "${original.schema}"`)) {
      await observer.query(`DROP SCHEMA "${original.schema}" CASCADE`);
      replacement = await createTopicFixture({ schema: original.schema });
      t.after(() => replacement.close());
    }
    return query.call(this, sql, ...args);
  });
  await original.close();
  assert.ok(replacement);
  await replacement.query("SELECT id FROM topics");
});

async function checkMigrationCleanup(t, disconnect, openTransaction = false) {
  await using cleanup = new AsyncDisposableStack();
  const observer = new pg.Client({ connectionString: requireTestDatabaseUrl() });
  await observer.connect();
  cleanup.defer(() => observer.end());

  const failure = new Error("synthetic migration failure");
  let schema;
  let pid;
  async function resources() {
    const { rows } = await observer.query(
      `SELECT EXISTS (SELECT FROM pg_namespace WHERE nspname = $1) AS schema_exists,
              EXISTS (SELECT FROM pg_stat_activity WHERE pid = $2) AS connected`,
      [schema, pid],
    );
    return rows[0];
  }

  async function failMigration(admin, name) {
    schema = name;
    pid = admin.processID;
    // Even a regression in fixture cleanup must not leak test resources.
    const { rows } = await observer.query("SELECT oid FROM pg_namespace WHERE nspname = $1", [schema]);
    cleanup.defer(() => dropOwnedSchema(observer, schema, rows[0].oid));
    if (openTransaction) await admin.query("BEGIN");
    cleanup.defer(() => admin.end());
    assert.deepEqual(await resources(), { schema_exists: true, connected: true });
    if (disconnect) {
      await admin.end();
    }
    throw failure;
  }

  await assert.rejects(
    createTopicFixture({ migrate: failMigration }),
    (error) => error === failure,
  );
  await t.waitFor(async () => {
    assert.deepEqual(await resources(), { schema_exists: false, connected: false });
  });
}

function mockFixtureSessions(t, drop, currentOid = () => 123) {
  t.mock.property(process, "env", {
    ...process.env,
    VEYRA_TEST_DATABASE_URL: "postgres://localhost/disposable",
  });
  t.mock.method(pg.Client.prototype, "connect", async () => {});
  t.mock.method(pg.Client.prototype, "query", async function (sql) {
    if (sql.startsWith("DROP SCHEMA")) {
      return drop(this);
    }
    if (sql.includes("pg_namespace")) {
      return { rows: [{ oid: currentOid() }] };
    }
    return { rows: [{ tables: 0 }] };
  });
  return t.mock.method(pg.Client.prototype, "end", async () => {});
}

test("cleanup does not drop a replacement schema after a lost DROP response", async (t) => {
  let drops = 0;
  mockFixtureSessions(
    t,
    () => {
      drops++;
      throw new Error("lost DROP response");
    },
    () => (drops === 0 ? 123 : 456),
  );
  const fixture = await createTopicFixture({ migrate: async () => [] });
  await fixture.close();
  assert.equal(drops, 1);
});

test("an idle pg error during migration triggers cleanup on a new session", async (t) => {
  const setup = new Error("migration failed");
  let original;
  let droppedBy;
  const end = mockFixtureSessions(t, (client) => { droppedBy = client; });
  async function migrate(admin) {
    original = admin;
    admin.emit("error", new Error("connection terminated"));
    throw setup;
  }
  await assert.rejects(createTopicFixture({ migrate }), (error) => error === setup);
  assert.ok(droppedBy);
  assert.notEqual(droppedBy, original);
  assert.equal(end.mock.callCount(), 2);
});

test("fixture reports both setup and cleanup errors if a fresh session also fails", async (t) => {
  const setup = new Error("migration failed");
  const cleanup = new Error("cannot drop schema");
  const attempts = [];
  const end = mockFixtureSessions(t, (client) => {
    attempts.push(client);
    throw cleanup;
  });
  async function migrate() {
    throw setup;
  }
  await assert.rejects(createTopicFixture({ migrate }), (error) => {
    assert.ok(error instanceof AggregateError);
    assert.deepEqual(error.errors, [setup, cleanup]);
    return true;
  });
  assert.equal(attempts.length, 2);
  assert.notEqual(attempts[0], attempts[1]);
  assert.equal(end.mock.callCount(), 2);
});

for (const code of ["ECONNRESET", "EPIPE"]) {
  test(`${code} during CREATE ends the transaction without dropping an existing schema`, async (t) => {
    t.mock.property(process, "env", {
      ...process.env,
      VEYRA_TEST_DATABASE_URL: "postgres://localhost/disposable",
    });
    t.mock.method(pg.Client.prototype, "connect", async () => {});
    const end = t.mock.method(pg.Client.prototype, "end", async () => {});
    const statements = [];
    t.mock.method(pg.Client.prototype, "query", async (sql) => {
      statements.push(sql);
      if (sql.startsWith("CREATE SCHEMA")) {
        throw Object.assign(new Error("connection lost"), { code });
      }
    });
    await assert.rejects(createTopicFixture({ schema: "veyra_existing" }), { code });
    assert.deepEqual(statements, ["BEGIN", 'CREATE SCHEMA "veyra_existing"']);
    assert.equal(end.mock.callCount(), 1);
  });
}

databaseCase("lost CREATE responses preserve existing schemas and roll back new ones", async (t) => {
  await using cleanup = new AsyncDisposableStack();
  const existing = await createTopicFixture();
  cleanup.defer(() => existing.close());
  const fresh = `${existing.schema}_new`;
  const query = pg.Client.prototype.query;
  t.mock.method(pg.Client.prototype, "query", async function (sql, ...args) {
    if (!sql.startsWith("CREATE SCHEMA")) {
      return query.call(this, sql, ...args);
    }
    // Discard both a duplicate-schema rejection and a successful response.
    if (sql === `CREATE SCHEMA "${existing.schema}"`) {
      await assert.rejects(query.call(this, sql, ...args), { code: "42P06" });
    } else {
      await query.call(this, sql, ...args);
      // Only an accidentally auto-committed CREATE would need manual cleanup.
      if (this.getTransactionStatus() === "I") {
        const { rows } = await existing.query("SELECT oid FROM pg_namespace WHERE nspname = $1", [fresh]);
        cleanup.defer(() => dropOwnedSchema(existing, fresh, rows[0].oid));
      }
    }
    await this.end();
    throw new Error("lost CREATE response");
  });
  for (const schema of [existing.schema, fresh]) {
    await assert.rejects(createTopicFixture({ schema }), /lost CREATE response/);
  }
  const { rows } = await existing.query(
    "SELECT nspname FROM pg_namespace WHERE nspname IN ($1, $2)",
    [existing.schema, fresh],
  );
  assert.deepEqual(rows, [{ nspname: existing.schema }]);
});

test("a server-rejected CREATE SCHEMA never touches an existing schema", async (t) => {
  const dropped = [];
  t.mock.property(process, "env", {
    ...process.env,
    VEYRA_TEST_DATABASE_URL: "postgres://localhost/disposable",
  });
  t.mock.method(pg.Client.prototype, "connect", async () => {});
  t.mock.method(pg.Client.prototype, "end", async () => {});
  t.mock.method(pg.Client.prototype, "query", async function (sql) {
    if (sql.startsWith("CREATE SCHEMA")) {
      const denied = new Error("permission denied for database disposable");
      denied.code = "42501";
      throw denied;
    }
    if (sql.startsWith("DROP SCHEMA")) {
      dropped.push(sql);
      return { rowCount: 0, rows: [] };
    }
    return { rows: [{ tables: 0 }] };
  });
  await assert.rejects(
    createTopicFixture({ schema: "veyra_existing" }),
    /permission denied/,
  );
  assert.deepEqual(dropped, []);
});
