import { Router } from "express";
import { env } from "../config/env";
import { prisma } from "../lib/prisma";
import { redis } from "../lib/redis";

type CheckStatus = "up" | "down";

// Redis commands wait forever while Redis is down (see lib/redis.ts), so each check gets a time limit.
const CHECK_TIMEOUT_MS = 2000;

async function runCheck(check: () => Promise<unknown>): Promise<CheckStatus> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("timeout")), CHECK_TIMEOUT_MS);
  });
  try {
    await Promise.race([check(), timeout]);
    return "up";
  } catch {
    return "down";
  } finally {
    clearTimeout(timer);
  }
}

// Plain HTTP call for now; the Elasticsearch client library arrives with the search feature.
// A single node is never "green" (replica shards have nowhere to go), so "yellow" counts as up.
async function checkElasticsearch(): Promise<void> {
  const response = await fetch(new URL("/_cluster/health", env.ES_URL), {
    signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const body: unknown = await response.json();
  const status = typeof body === "object" && body !== null && "status" in body ? body.status : undefined;
  if (status !== "green" && status !== "yellow") throw new Error(`cluster status ${String(status)}`);
}

export const healthRouter = Router();

healthRouter.get("/", async (_req, res) => {
  const [postgres, redisStatus, elasticsearch] = await Promise.all([
    runCheck(() => prisma.$queryRaw`SELECT 1`),
    runCheck(() => redis.ping()),
    runCheck(checkElasticsearch),
  ]);
  // Postgres and Redis are required to schedule and send. Search is best-effort: if only
  // Elasticsearch is down the service still works, so we report "degraded" but keep HTTP 200.
  const coreUp = postgres === "up" && redisStatus === "up";
  const allUp = coreUp && elasticsearch === "up";
  res.status(coreUp ? 200 : 503).json({
    status: allUp ? "ok" : "degraded",
    checks: { postgres, redis: redisStatus, elasticsearch },
  });
});
