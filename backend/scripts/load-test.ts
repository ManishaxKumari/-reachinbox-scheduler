// Load run for watching the queue live (Bull Board at /admin/queues).
//
//   npm run load-test -- schedule [count=1200]   schedule `count` emails, all due right now
//   npm run load-test -- watch [seconds=120]     print queue counts every 2 s (same numbers as Bull Board)
//
// To see the rate limit spill within minutes instead of hours, start the worker(s) with a short
// window and a low cap, e.g. RATE_LIMIT_WINDOW_MS=60000 MAX_EMAILS_PER_HOUR_PER_SENDER=20 MIN_DELAY_MS=100
// (see docs/bull-board.md).
import { prisma } from "../src/lib/prisma";
import { redis } from "../src/lib/redis";
import { scheduleBatch } from "../src/modules/emails/service";
import { emailQueue, emailQueueConnection } from "../src/queue/emailQueue";

const LOAD_USER = { googleId: "load-test-user", email: "load-test@localhost", name: "Load Test" };
const WATCH_INTERVAL_MS = 2000;

function positiveInt(value: string | undefined, fallback: number, name: string): number {
  if (value === undefined) return fallback;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1) throw new Error(`${name} must be a positive integer, got "${value}"`);
  return n;
}

async function schedule(countArg: string | undefined): Promise<void> {
  const count = positiveInt(countArg, 1200, "count");
  const user = await prisma.user.upsert({ where: { googleId: LOAD_USER.googleId }, update: {}, create: LOAD_USER, select: { id: true } });
  const startedAt = Date.now();
  const result = await scheduleBatch(user.id, {
    subject: `Load test ${new Date().toISOString()}`,
    body: "<p>Load test email.</p>",
    recipients: Array.from({ length: count }, (_, i) => `load${i + 1}@example.com`),
    startAt: new Date(), // everything due at once: the worst case for the workers and the limiter
    delayMs: 0,
    hourlyLimit: 1_000_000, // only the env per-sender cap applies
  });
  console.log(`scheduled ${result.total} emails in ${Date.now() - startedAt} ms (batch ${result.batchId}, ${result.outcome})`);
}

async function watch(secondsArg: string | undefined): Promise<void> {
  const seconds = positiveInt(secondsArg, 120, "seconds");
  const until = Date.now() + seconds * 1000;
  console.log("time      delayed  waiting  active  completed  failed");
  while (Date.now() < until) {
    const c = await emailQueue.getJobCounts("delayed", "waiting", "active", "completed", "failed");
    const row = [c.delayed, c.waiting, c.active, c.completed, c.failed].map((n, i) => String(n ?? 0).padStart([7, 8, 7, 10, 7][i] ?? 7));
    console.log(`${new Date().toLocaleTimeString().padEnd(9)}${row.join(" ")}`);
    if (c.delayed === 0 && c.waiting === 0 && c.active === 0) break; // queue drained
    await new Promise((resolve) => setTimeout(resolve, WATCH_INTERVAL_MS));
  }
}

async function main(): Promise<void> {
  const [command, arg] = process.argv.slice(2);
  if (command === "schedule") await schedule(arg);
  else if (command === "watch") await watch(arg);
  else throw new Error("Usage: npm run load-test -- schedule [count] | watch [seconds]");
}

main()
  .catch((err: unknown) => {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await emailQueue.close();
    await Promise.allSettled([emailQueueConnection.quit(), redis.quit(), prisma.$disconnect()]);
  });
