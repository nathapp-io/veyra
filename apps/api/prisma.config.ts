import { defineConfig } from "prisma/config";
import { requirePostgresUrl } from "./src/config/postgres-url.ts";

// Prisma is used for generation and explicit, operator-run migrations only.
// Generation and type checking must work without a database URL or a live
// database, so the datasource URL is attached only when it is present. The
// value is normalized exactly as the API normalizes it at startup, so a
// migration and the running API always address the same destination.
const databaseUrl = process.env.VEYRA_DATABASE_URL?.trim();
const normalized = databaseUrl ? requirePostgresUrl(databaseUrl) : undefined;

export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: { path: "prisma/migrations" },
  ...(normalized ? { datasource: { url: normalized } } : {}),
});
