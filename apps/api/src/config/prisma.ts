import "./prisma-diagnostics";
import type { PrismaModuleOptions } from "@nathapp/nestjs-prisma";
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";
import { PrismaClient } from "../generated/prisma/client.js";
import { requirePostgresUrl, topicSchemaFromUrl } from "./postgres-url.js";

// PrismaPg logs the entire rejected error before passing it to the client.
// Keep only the SQLSTATE needed for duplicate topic IDs, never driver details.
function publicDriverError(error: unknown) {
  if (error instanceof Error && "code" in error && error.code === "23505") {
    const conflict = new pg.DatabaseError("Duplicate record", 0, "error");
    conflict.code = "23505";
    conflict.severity = "ERROR";
    return conflict;
  }
  return new Error("Database operation failed");
}

// Preserve pg's overloaded callback API. PrismaPg awaits queries and checkouts.
function protectPromises<
  T extends pg.Pool["query"] | pg.Pool["connect"] | pg.PoolClient["query"],
>(operation: T): T {
  return new Proxy(operation, {
    apply(query, target, args) {
      try {
        const result = Reflect.apply(query, target, args);
        if (result instanceof Promise) {
          return result.catch((error) => {
            throw publicDriverError(error);
          });
        }
        return result;
      } catch (error) {
        throw publicDriverError(error);
      }
    },
  });
}

function protectDriver(client: pg.Pool | pg.PoolClient) {
  client.query = protectPromises(client.query);
  // The adapter also logs errors from idle and transactional connections.
  client.emit = new Proxy(client.emit, {
    apply(emit, target, args) {
      if (args[0] === "error") args[1] = publicDriverError(args[1]);
      return Reflect.apply(emit, target, args);
    },
  });
}

export function prismaOptions(input: string): PrismaModuleOptions {
  const url = requirePostgresUrl(input);
  const pool = new pg.Pool({
    connectionString: url,
    connectionTimeoutMillis: 3000,
    query_timeout: 5000,
  });
  protectDriver(pool);
  pool.connect = protectPromises(pool.connect);
  pool.on("connect", protectDriver);
  const adapter = new PrismaPg(pool, {
    schema: topicSchemaFromUrl(url)?.replaceAll('"', '""'),
    disposeExternalPool: true,
  });
  return {
    client: PrismaClient,
    transaction: true,
    // Prisma serializes adapter options in debug mode. Keep the pool private.
    clientOptions: {
      adapter: {
        provider: adapter.provider,
        adapterName: adapter.adapterName,
        connect: () => adapter.connect(),
      },
    },
  };
}
