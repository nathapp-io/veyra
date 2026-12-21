import { registerAs } from "@nestjs/config";
import { requirePostgresUrl } from "./postgres-url.js";

export {
  INVALID_TOPIC_DATABASE_URL_MESSAGE,
  requirePostgresUrl,
  topicSchemaFromUrl,
} from "./postgres-url.js";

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
