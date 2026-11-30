import { env } from "./config/env";
import { createApp } from "./app";
import { es } from "./lib/elasticsearch";
import { logger } from "./lib/logger";
import { prisma } from "./lib/prisma";
import { redis } from "./lib/redis";
import { sessionRedis } from "./modules/auth/session";
import { runStartupReconcile } from "./modules/emails/reconcile";
import { ensureSearchIndexOnStartup } from "./modules/search/indexer";
import { emailQueue, emailQueueConnection } from "./queue/emailQueue";

const server = createApp().listen(env.PORT, () => {
  logger.info({ port: env.PORT }, `API listening on http://localhost:${env.PORT}`);
  // Repair Redis from Postgres once per start (missing jobs, abandoned sends). Runs in the
  // background so the API answers immediately; it never throws.
  void runStartupReconcile();
  void ensureSearchIndexOnStartup(); // never throws; search is optional for sending
});

// If connections refuse to close, exit anyway so the process manager can restart us.
const SHUTDOWN_TIMEOUT_MS = 10_000;

// Graceful shutdown, in dependency order: stop taking requests, let in-flight ones finish,
// then close the queue, Redis and Postgres connections.
let shuttingDown = false;
async function shutdown(signal: string, exitCode = 0): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info({ signal }, "Shutting down");

  setTimeout(() => {
    logger.error("Shutdown timed out, forcing exit");
    process.exit(1);
  }, SHUTDOWN_TIMEOUT_MS).unref(); // unref: this timer alone must not keep the process alive

  await new Promise<void>((resolve) => server.close(() => resolve()));
  await emailQueue.close();
  await Promise.allSettled([
    emailQueueConnection.quit(),
    sessionRedis.quit(),
    redis.quit(),
    prisma.$disconnect(),
    es.close(),
  ]);
  logger.info("Shutdown complete");
  process.exit(exitCode);
}

process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));

// A bug we didn't catch: log it, then shut down cleanly; the process state can't be trusted anymore.
process.on("unhandledRejection", (reason) => {
  logger.fatal({ err: reason }, "Unhandled promise rejection");
  void shutdown("unhandledRejection", 1);
});
process.on("uncaughtException", (err) => {
  logger.fatal({ err }, "Uncaught exception");
  void shutdown("uncaughtException", 1);
});
