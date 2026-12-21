import { defineConfig } from "prisma/config";

// Prisma is used for generation and explicit, operator-run migrations only.
// Generation and type checking must work without a database URL or a live
// database, so the datasource URL is attached only when it is present.
const databaseUrl = process.env.VEYRA_DATABASE_URL?.trim();

export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: { path: "prisma/migrations" },
  ...(databaseUrl ? { datasource: { url: databaseUrl } } : {}),
});
