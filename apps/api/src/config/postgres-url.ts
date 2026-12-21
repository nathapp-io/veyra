/**
 * Validation and normalization shared by the runtime store, the database test
 * fixtures and the Prisma CLI configuration. One accepted URL must name one
 * destination, so every connection setting node-postgres would read from the
 * query string is either resolved into the URL authority or rejected here.
 */

/** Public startup error for a present but unusable `VEYRA_DATABASE_URL`. */
export const INVALID_TOPIC_DATABASE_URL_MESSAGE = "Invalid topic database URL";

/** The port Prisma migrations use when the URL names none. */
const DEFAULT_POSTGRES_PORT = "5432";

/** PostgreSQL identifiers are at most 63 bytes and cannot contain NUL. */
const MAX_IDENTIFIER_BYTES = 63;

/**
 * Query parameters node-postgres copies over the store's own settings. The
 * first group would let a migration and the running API address different
 * servers or roles; the second would replace the pool's connect and query
 * deadlines with whatever the URL names.
 */
const REJECTED_OVERRIDE_PARAMS = [
  "host",
  "hostaddr",
  "user",
  "password",
  "query_timeout",
  "connectionTimeoutMillis",
];

/**
 * The schema named by the URL's optional `schema` parameter. The decoded value
 * is a PostgreSQL quoted identifier, so surrounding spaces and letter case are
 * significant and kept exactly as written. An absent or empty parameter selects
 * the default schema.
 */
export function topicSchemaFromUrl(url: string): string | undefined {
  const schema = new URL(url).searchParams.get("schema");
  return schema === null || schema === "" ? undefined : schema;
}

/** A name PostgreSQL can hold whole: no NUL, no silent truncation past 63 bytes. */
function isUsableIdentifier(name: string): boolean {
  return (
    !name.includes("\u0000") &&
    Buffer.byteLength(name, "utf8") <= MAX_IDENTIFIER_BYTES
  );
}

/**
 * Accepts a nonblank absolute PostgreSQL URL with a host and a database name
 * and returns it with an explicit authority port, so node-postgres and the
 * Prisma CLI connect to the same destination. Surrounding whitespace is
 * dropped; every other accepted part of the URL is kept as supplied.
 */
export function requirePostgresUrl(raw: string): string {
  const value = raw.trim();
  // URL silently strips literal tabs and line breaks, changing the destination.
  if (/\p{Cc}/u.test(value)) {
    throw invalidDatabaseUrl();
  }
  let parsed: URL;
  let decoded: string;
  let database: string;
  try {
    // URL tolerates malformed escapes that pg later fails to decode. Validate
    // the encoding without changing the credentials or reserved delimiters.
    decoded = decodeURI(value);
    parsed = new URL(value);
    // node-postgres decodes the pathname the same way to name the database.
    database = decodeURI(parsed.pathname.slice(1));
  } catch {
    throw invalidDatabaseUrl();
  }
  if (decoded.includes("\u0000")) {
    throw invalidDatabaseUrl();
  }
  if (parsed.protocol !== "postgres:" && parsed.protocol !== "postgresql:") {
    throw invalidDatabaseUrl();
  }
  if (parsed.hostname === "") {
    throw invalidDatabaseUrl();
  }
  if (database === "" || !isUsableIdentifier(database)) {
    throw invalidDatabaseUrl();
  }
  const schema = topicSchemaFromUrl(value);
  if (schema !== undefined && !isUsableIdentifier(schema)) {
    throw invalidDatabaseUrl();
  }
  for (const name of REJECTED_OVERRIDE_PARAMS) {
    if (parsed.searchParams.has(name)) {
      throw invalidDatabaseUrl();
    }
  }
  // node-postgres lets the last port query parameter win, then falls back to
  // the authority and finally to PGPORT. Pin the one port both consumers use.
  const portOverrides = parsed.searchParams.getAll("port");
  const portOverride =
    portOverrides.length > 0 ? portOverrides[portOverrides.length - 1] : "";
  const port =
    portOverride !== "" ? portOverride : parsed.port || DEFAULT_POSTGRES_PORT;
  if (!/^\d+$/.test(port) || Number(port) < 1 || Number(port) > 65535) {
    throw invalidDatabaseUrl();
  }
  parsed.searchParams.delete("port");
  parsed.port = String(Number(port));
  return parsed.toString();
}

/** Deliberately carries no part of the configured value. */
function invalidDatabaseUrl(): Error {
  return new Error(INVALID_TOPIC_DATABASE_URL_MESSAGE);
}
