import { PrismaClient } from "@prisma/client";
import { env } from "../config/env";

// Prisma's default pool is (CPU cores x 2 + 1) connections. A worker running WORKER_CONCURRENCY jobs at
// once needs at least that many, or jobs queue for a connection and fail with a pool timeout (P2024),
// burning retry attempts. An explicit connection_limit in DATABASE_URL always wins.
export function withPoolSize(databaseUrl: string, poolSize: number): string {
  const url = new URL(databaseUrl);
  if (!url.searchParams.has("connection_limit")) url.searchParams.set("connection_limit", String(poolSize));
  return url.toString();
}

export const DB_POOL_SIZE = env.DB_POOL_SIZE ?? env.WORKER_CONCURRENCY + 5;

// One client per process: PrismaClient keeps its own connection pool, so it is shared, not recreated per request.
export const prisma = new PrismaClient({ datasourceUrl: withPoolSize(env.DATABASE_URL, DB_POOL_SIZE) });
