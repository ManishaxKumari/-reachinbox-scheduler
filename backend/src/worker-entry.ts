// Entry point of the worker process (separate from the API). Run 1..N copies of it:
// every shared decision is made atomically in Postgres or Redis, so copies never conflict.
import { env } from "./config/env";
import { es } from "./lib/elasticsearch";
import { logger } from "./lib/logger";
import { prisma } from "./lib/prisma";
import { createRedisConnection } from "./lib/redis";
import { ensureSearchIndexOnStartup } from "./modules/search/indexer";
import { createEmailWorker, defaultProcessorDeps } from "./queue/worker";

// Longer than the slowest send (~40 s), so a normal shutdown lets in-flight emails finish.
const SHUTDOWN_TIMEOUT_MS = 50_000;

function main(): void {
  // This process owns its connections, so it can close every one of them on shutdown.
  const workerRedis = createRedisConnection("wait");
  const limiterRedis = createRedisConnection("wait");
  const worker = createEmailWorker(defaultProcessorDeps(limiterRedis), { connection: workerRedis });
  logger.info({ concurrency: env.WORKER_CONCURRENCY, pid: process.pid }, "Email worker started");
  void ensureSearchIndexOnStartup(); // the worker indexes status changes, so it needs the alias too

  let shuttingDown = false;
  const shutdown = async (signal: string, exitCode: number): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ signal }, "Worker shutting down: finishing in-flight jobs");

    setTimeout(() => {
      // Jobs still running are not lost: their lock expires, BullMQ marks them stalled and another
      // worker picks them up (the status check then prevents a double send).
      logger.error("Shutdown timed out, forcing exit");
      process.exit(1);
    }, SHUTDOWN_TIMEOUT_MS).unref();

    // close(): stop taking new jobs and wait for the active ones to complete.
    await worker.close();
    await Promise.allSettled([workerRedis.quit(), limiterRedis.quit(), prisma.$disconnect(), es.close()]);
    logger.info("Worker stopped cleanly");
    process.exit(exitCode);
  };

  process.on("SIGTERM", () => void shutdown("SIGTERM", 0));
  process.on("SIGINT", () => void shutdown("SIGINT", 0));
  // A bug we didn't catch: log it, then shut down cleanly; the process state can't be trusted anymore.
  // Jobs this process held come back via BullMQ's stalled-job check.
  process.on("unhandledRejection", (reason) => {
    logger.fatal({ err: reason }, "Unhandled promise rejection");
    void shutdown("unhandledRejection", 1);
  });
  process.on("uncaughtException", (err) => {
    logger.fatal({ err }, "Uncaught exception");
    void shutdown("uncaughtException", 1);
  });
}

main();
