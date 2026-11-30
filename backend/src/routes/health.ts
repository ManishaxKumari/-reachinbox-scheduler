import { Router } from "express";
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

export const healthRouter = Router();

healthRouter.get("/", async (_req, res) => {
  const [postgres, redisStatus] = await Promise.all([
    runCheck(() => prisma.$queryRaw`SELECT 1`),
    runCheck(() => redis.ping()),
  ]);
  const ok = postgres === "up" && redisStatus === "up";
  // 503 lets load balancers and Docker health checks see that a dependency is down.
  res.status(ok ? 200 : 503).json({
    status: ok ? "ok" : "degraded",
    checks: { postgres, redis: redisStatus },
  });
});
