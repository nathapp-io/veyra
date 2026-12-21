import { registerAs } from "@nestjs/config";

/** Public startup error for a present but unusable `VEYRA_DATABASE_URL`. */
export const INVALID_TOPIC_DATABASE_URL_MESSAGE = "Invalid topic database URL";

/** Public error for storage that cannot be reached or has not been migrated. */
export const TOPIC_DATABASE_UNAVAILABLE_MESSAGE = "Topic database unavailable";

/** Configuration namespace shared by the loader and its consumers. */
export const TOPICS_CONFIG = "topics";

/**
 * Raw topic storage configuration. Only an absent `VEYRA_DATABASE_URL` selects
 * memory; a present value is validated when the application starts rather than
 * while this loader is instantiated.
 */
export interface TopicsConfig {
  databaseUrl: string | null;
}

/** The one store an application uses, chosen once from the configuration. */
export type TopicStorageSelection =
  | { readonly mode: "memory" }
  | { readonly mode: "postgres"; readonly url: string };

export default registerAs(TOPICS_CONFIG, (): TopicsConfig => ({
  databaseUrl: process.env.VEYRA_DATABASE_URL ?? null,
}));

/**
 * Turns the configured value into the storage this application must use.
 * Throws the sanitized startup error when a present value cannot be used, so a
 * configured installation never falls back to memory.
 */
export function selectTopicStorage(
  config: TopicsConfig,
): TopicStorageSelection {
  if (config.databaseUrl === null) {
    return { mode: "memory" };
  }
  return { mode: "postgres", url: requirePostgresUrl(config.databaseUrl) };
}

/**
 * Accepts a nonblank absolute PostgreSQL URL with a host and a database name.
 * The value is kept as supplied apart from surrounding whitespace.
 */
export function requirePostgresUrl(raw: string): string {
  const value = raw.trim();
  let parsed: URL;
  try {
    // URL tolerates malformed escapes that pg later fails to decode. Validate
    // the encoding without changing the credentials or reserved delimiters.
    decodeURI(value);
    parsed = new URL(value);
  } catch {
    throw invalidDatabaseUrl();
  }
  if (parsed.protocol !== "postgres:" && parsed.protocol !== "postgresql:") {
    throw invalidDatabaseUrl();
  }
  if (parsed.hostname === "") {
    throw invalidDatabaseUrl();
  }
  if (parsed.pathname.replace(/^\//, "") === "") {
    throw invalidDatabaseUrl();
  }
  return value;
}

/** Deliberately carries no part of the configured value. */
function invalidDatabaseUrl(): Error {
  return new Error(INVALID_TOPIC_DATABASE_URL_MESSAGE);
}
