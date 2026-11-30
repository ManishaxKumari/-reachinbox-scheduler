// Integration test against the REAL Redis (docker compose up -d). Postgres and SMTP are faked in
// memory: what is under test here is the Redis side (Lua limiter + BullMQ delays) across workers.
import { randomUUID } from "node:crypto";
import type { Sender } from "@prisma/client";
import { Queue, type Worker } from "bullmq";
import { Redis } from "ioredis";
import pino from "pino";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { EmailForSend } from "../../src/modules/emails/repository";
import { EMAIL_JOB_NAME, type EmailJobData } from "../../src/queue/emailQueue";
import { type AcquireResult, counterKeyPrefix, createRateLimiter, gapKey } from "../../src/queue/rateLimiter";
import { createEmailWorker, type EmailJobResult, type EmailProcessorDeps, type WorkerRepository } from "../../src/queue/worker";

const REDIS_URL = "redis://localhost:6379";
const silent = pino({ level: "silent" });

function fakeSender(index: number): Sender {
  const now = new Date();
  return {
    id: randomUUID(),
    email: `sender${index}@test.local`,
    name: null,
    smtpHost: "smtp.test.local",
    smtpPort: 587,
    smtpSecure: false,
    smtpUser: "u",
    smtpPassEnc: "unused",
    createdAt: now,
    updatedAt: now,
  };
}

async function deleteSenderKeys(redis: Redis, senderIds: string[]): Promise<void> {
  for (const id of senderIds) {
    const keys = await redis.keys(`${counterKeyPrefix(id)}*`);
    await redis.del(gapKey(id), ...keys);
  }
}

describe("rate limiter script (direct)", () => {
  const redis = new Redis(REDIS_URL);
  const senderIds: string[] = [];
  const newSender = () => {
    const id = randomUUID();
    senderIds.push(id);
    return id;
  };

  afterAll(async () => {
    await deleteSenderKeys(redis, senderIds);
    await redis.quit();
  });

  it("allows exactly `limit` per window, then reports the next window start", async () => {
    const limiter = createRateLimiter(redis, 60_000);
    const sender = newSender();
    const results = [];
    for (let i = 0; i < 4; i++) results.push(await limiter.tryAcquire(sender, 3, 0));

    expect(results.slice(0, 3).every((r) => r.status === "allowed")).toBe(true);
    const fourth = results[3];
    expect(fourth?.status).toBe("hourlyCapHit");
    if (fourth?.status === "hourlyCapHit") {
      expect(fourth.nextWindowStartMs).toBe((fourth.window + 1) * 60_000);
      expect(fourth.nextWindowStartMs).toBeGreaterThan(Date.now() - 1000);
    }
  });

  it("enforces the minimum gap and returns the remaining wait", async () => {
    const limiter = createRateLimiter(redis, 60_000);
    const sender = newSender();
    expect((await limiter.tryAcquire(sender, 100, 500)).status).toBe("allowed");
    const second = await limiter.tryAcquire(sender, 100, 500);
    expect(second.status).toBe("tooSoon");
    if (second.status === "tooSoon") {
      expect(second.waitMs).toBeGreaterThan(0);
      expect(second.waitMs).toBeLessThanOrEqual(500);
    }
  });

  it("refund gives a slot back and never goes below zero", async () => {
    const limiter = createRateLimiter(redis, 60_000);
    const sender = newSender();
    const first = await limiter.tryAcquire(sender, 1, 0);
    expect(first.status).toBe("allowed");
    expect((await limiter.tryAcquire(sender, 1, 0)).status).toBe("hourlyCapHit");
    if (first.status !== "allowed") throw new Error("unreachable");

    await limiter.refund(sender, first.window);
    expect((await limiter.tryAcquire(sender, 1, 0)).status).toBe("allowed");

    await limiter.refund(sender, 12345); // window that was never used
    await limiter.refund(sender, 12345);
    expect(await redis.get(`${counterKeyPrefix(sender)}12345`)).toBeNull();
  });

  it("is atomic under 60 parallel calls from two connections (limit 10)", async () => {
    const other = new Redis(REDIS_URL);
    const a = createRateLimiter(redis, 60_000);
    const b = createRateLimiter(other, 60_000);
    const sender = newSender();

    const results = await Promise.all(
      Array.from({ length: 60 }, (_, i) => (i % 2 === 0 ? a : b).tryAcquire(sender, 10, 0)),
    );
    await other.quit();

    const allowedPerWindow = new Map<number, number>();
    for (const r of results) {
      if (r.status === "allowed") allowedPerWindow.set(r.window, (allowedPerWindow.get(r.window) ?? 0) + 1);
    }
    for (const count of allowedPerWindow.values()) expect(count).toBeLessThanOrEqual(10);
    if (allowedPerWindow.size === 1) expect([...allowedPerWindow.values()][0]).toBe(10);
  });
});

describe("two workers, one Redis: hourly cap with spill-over", () => {
  const WINDOW_MS = 3000; // stands in for one hour
  const LIMIT = 3;
  const SENDER_COUNT = 2;
  const EMAILS_PER_SENDER = 8; // needs 3 windows per sender at limit 3
  const queueName = `email-send-test-${randomUUID()}`;

  const redis = new Redis(REDIS_URL);
  const queue = new Queue<EmailJobData>(queueName, { connection: new Redis(REDIS_URL, { maxRetriesPerRequest: null }) });
  const senders = Array.from({ length: SENDER_COUNT }, (_, i) => fakeSender(i));
  const workers: Worker<EmailJobData, EmailJobResult>[] = [];

  // In-memory "database". JavaScript runs one statement at a time, so this claim is atomic within the test process.
  const rows = new Map<string, EmailForSend>();
  const sends: { emailId: string; senderId: string }[] = [];
  const allowed: { senderId: string; window: number }[] = [];
  const rescheduled: string[] = [];

  const repo: WorkerRepository = {
    findEmailForSend: async (id) => {
      const row = rows.get(id);
      return row ? { ...row } : null;
    },
    reschedule: async (id) => {
      rescheduled.push(id);
      return rows.get(id)?.status === "SCHEDULED";
    },
    claimEmail: async (id) => {
      const row = rows.get(id);
      if (row?.status !== "SCHEDULED") return false;
      row.status = "PROCESSING";
      return true;
    },
    markSent: async (id) => {
      const row = rows.get(id);
      if (row?.status !== "PROCESSING") return false;
      row.status = "SENT";
      return true;
    },
    releaseForRetry: async () => true,
    markFailed: async (id) => {
      const row = rows.get(id);
      if (row) row.status = "FAILED";
      return true;
    },
  };

  // Every connection the workers use, so afterAll can close them all.
  const connections: Redis[] = [];
  function newConnection(): Redis {
    const connection = new Redis(REDIS_URL, { maxRetriesPerRequest: null });
    connections.push(connection);
    return connection;
  }

  // Each worker gets its OWN Redis connections, like two separate processes would.
  function depsForWorker(): EmailProcessorDeps {
    const limiter = createRateLimiter(newConnection(), WINDOW_MS);
    return {
      repo,
      rateLimiter: {
        // Record what the real Lua script answered, to check it afterwards.
        tryAcquire: async (senderId, hourlyLimit, minGapMs): Promise<AcquireResult> => {
          const result = await limiter.tryAcquire(senderId, hourlyLimit, minGapMs);
          if (result.status === "allowed") allowed.push({ senderId, window: result.window });
          return result;
        },
        refund: (senderId, window) => limiter.refund(senderId, window),
      },
      limits: { maxPerHourPerSender: LIMIT, minGapMs: 0 }, // gap 0 = maximum contention on the counter
      sendMail: async (sender, mail) => {
        sends.push({ emailId: mail.messageId, senderId: sender.id });
        return { messageId: mail.messageId, previewUrl: null };
      },
      indexEmail: () => {},
      notifyRateLimited: () => {}, // Slack is covered by slack.int.test.ts
      logger: silent,
      now: () => new Date(),
    };
  }

  beforeAll(async () => {
    let sequence = 0;
    for (const sender of senders) {
      for (let i = 0; i < EMAILS_PER_SENDER; i++) {
        const id = randomUUID();
        rows.set(id, {
          id,
          userId: "test-user",
          status: "SCHEDULED",
          sequence: sequence++,
          toEmail: `lead${sequence}@example.com`,
          subject: "s",
          body: "b",
          batchHourlyLimit: 1000,
          sender,
        });
      }
    }
    // Everything due right now: the worst case for the limiter.
    await queue.addBulk([...rows.keys()].map((id) => ({ name: EMAIL_JOB_NAME, data: { emailId: id }, opts: { jobId: id } })));
    for (let i = 0; i < 2; i++) {
      workers.push(createEmailWorker(depsForWorker(), { connection: newConnection(), queueName, concurrency: 10 }));
    }
  });

  afterAll(async () => {
    await Promise.all(workers.map((w) => w.close()));
    await Promise.all(connections.map((c) => c.quit()));
    await queue.obliterate({ force: true });
    await queue.close();
    await deleteSenderKeys(redis, senders.map((s) => s.id));
    await redis.quit();
  });

  it("sends every email exactly once and never more than LIMIT per sender per window", async () => {
    const total = SENDER_COUNT * EMAILS_PER_SENDER;
    const deadline = Date.now() + 30_000;
    while ([...rows.values()].some((r) => r.status !== "SENT") && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }

    // None dropped, none duplicated, none failed.
    expect([...rows.values()].filter((r) => r.status === "SENT")).toHaveLength(total);
    expect(sends).toHaveLength(total);
    expect(new Set(sends.map((s) => s.emailId)).size).toBe(total);
    const counts = await queue.getJobCounts("completed", "failed", "delayed", "waiting", "active");
    expect(counts).toMatchObject({ completed: total, failed: 0, delayed: 0, waiting: 0, active: 0 });

    // At most LIMIT per sender per window, according to the Lua script's own answers...
    const perWindow = new Map<string, number>();
    for (const a of allowed) perWindow.set(`${a.senderId}:${a.window}`, (perWindow.get(`${a.senderId}:${a.window}`) ?? 0) + 1);
    for (const count of perWindow.values()) expect(count).toBeLessThanOrEqual(LIMIT);

    // Every sender's 8 slots were spread over at least ceil(8 / 3) = 3 windows.
    for (const sender of senders) {
      const mine = allowed.filter((a) => a.senderId === sender.id);
      expect(mine).toHaveLength(EMAILS_PER_SENDER);
      expect(new Set(mine.map((a) => a.window)).size).toBeGreaterThanOrEqual(Math.ceil(EMAILS_PER_SENDER / LIMIT));
    }

    // ...and the counters stored in Redis agree. Only counters still present are checked: each one
    // expires 2 windows (6 s here) after its last use, so on a slow run the oldest may already be gone.
    for (const sender of senders) {
      const keys = await redis.keys(`${counterKeyPrefix(sender.id)}*`);
      const values = (await Promise.all(keys.map((k) => redis.get(k)))).map(Number);
      for (const v of values) expect(v).toBeLessThanOrEqual(LIMIT);
    }

    // The overflow really spilled into later windows instead of failing.
    expect(rescheduled.length).toBeGreaterThan(0);
    console.log(
      `sent=${sends.length} spills=${rescheduled.length} windows used=${perWindow.size} ` +
        `max per sender-window=${Math.max(...perWindow.values())} jobs=${JSON.stringify(counts)}`,
    );
  });
});
