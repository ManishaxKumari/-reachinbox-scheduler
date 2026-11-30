// Integration test against the REAL Redis (docker compose up -d). Postgres and SMTP are faked in
// memory: what is under test here is the Redis side (Lua slot reservation + BullMQ delays) across workers.
import { randomUUID } from "node:crypto";
import type { Sender } from "@prisma/client";
import { Queue, type Worker } from "bullmq";
import { Redis } from "ioredis";
import pino from "pino";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { EmailForSend } from "../../src/modules/emails/repository";
import { EMAIL_JOB_NAME, type EmailJobData } from "../../src/queue/emailQueue";
import { counterKeyPrefix, createRateLimiter, nextSlotKey, type Reservation } from "../../src/queue/rateLimiter";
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
    await redis.del(nextSlotKey(id), ...keys);
  }
}

describe("slot reservation script (direct)", () => {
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

  it("gives `limit` immediate slots in the current window, then the start of the next window", async () => {
    const limiter = createRateLimiter(redis, 60_000);
    const sender = newSender();
    const slots: Reservation[] = [];
    for (let i = 0; i < 4; i++) slots.push(await limiter.reserve(sender, 3, 0));

    const [a, b, c, d] = slots;
    for (const s of [a, b, c]) expect(s).toMatchObject({ waitMs: 0, capHit: false, window: a?.window });
    expect(d?.capHit).toBe(true);
    expect(d?.window).toBe((a?.window ?? 0) + 1);
    expect(d?.sendAtMs).toBe(d?.windowStartMs); // first moment of the next window
  });

  it("spaces a sender's slots by the minimum gap, in request order", async () => {
    const limiter = createRateLimiter(redis, 60_000);
    const sender = newSender();
    const [first, second, third] = [await limiter.reserve(sender, 100, 500), await limiter.reserve(sender, 100, 500), await limiter.reserve(sender, 100, 500)];
    expect(first?.waitMs).toBe(0);
    expect((second?.sendAtMs ?? 0) - (first?.sendAtMs ?? 0)).toBe(500);
    expect((third?.sendAtMs ?? 0) - (second?.sendAtMs ?? 0)).toBe(500);
  });

  it("refund gives a counted slot back and never goes below zero", async () => {
    const limiter = createRateLimiter(redis, 60_000);
    const sender = newSender();
    const slot = await limiter.reserve(sender, 5, 0);
    const key = `${counterKeyPrefix(sender)}${slot.window}`;
    expect(await redis.get(key)).toBe("1");
    await limiter.refund(sender, slot.window);
    expect(await redis.get(key)).toBe("0");
    await limiter.refund(sender, slot.window);
    expect(await redis.get(key)).toBe("0");
    await limiter.refund(sender, 12345); // a window that was never used
    expect(await redis.get(`${counterKeyPrefix(sender)}12345`)).toBeNull();
  });

  it("is atomic under 60 parallel calls from two connections (limit 10): no window ever over 10", async () => {
    const other = new Redis(REDIS_URL);
    const a = createRateLimiter(redis, 60_000);
    const b = createRateLimiter(other, 60_000);
    const sender = newSender();

    const results = await Promise.all(Array.from({ length: 60 }, (_, i) => (i % 2 === 0 ? a : b).reserve(sender, 10, 0)));
    await other.quit();

    const perWindow = new Map<number, number>();
    for (const r of results) perWindow.set(r.window, (perWindow.get(r.window) ?? 0) + 1);
    expect([...perWindow.values()].every((n) => n <= 10)).toBe(true);
    expect([...perWindow.values()].reduce((x, y) => x + y, 0)).toBe(60); // every request got a slot: nothing dropped
  });
});

describe("two workers, one Redis: cap, gap and spill-over with reserved slots", () => {
  const WINDOW_MS = 3000; // stands in for one hour
  const LIMIT = 3;
  const GAP_MS = 100;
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
  const reservations: { emailId: string; senderId: string; slot: Reservation }[] = [];
  const reserveCallsPerEmail = new Map<string, number>();

  const repo: WorkerRepository = {
    findEmailForSend: async (id) => {
      const row = rows.get(id);
      return row ? { ...row } : null;
    },
    reschedule: async (id) => rows.get(id)?.status === "SCHEDULED",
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
    let currentEmail = "";
    return {
      repo: {
        ...repo,
        findEmailForSend: async (id) => {
          currentEmail = id;
          return repo.findEmailForSend(id);
        },
      },
      rateLimiter: {
        // Record what the real Lua script answered, to check it afterwards.
        reserve: async (senderId, hourlyLimit, minGapMs) => {
          const emailId = currentEmail;
          reserveCallsPerEmail.set(emailId, (reserveCallsPerEmail.get(emailId) ?? 0) + 1);
          const slot = await limiter.reserve(senderId, hourlyLimit, minGapMs);
          reservations.push({ emailId, senderId, slot });
          return slot;
        },
        refund: (senderId, window) => limiter.refund(senderId, window),
      },
      limits: { maxPerHourPerSender: LIMIT, minGapMs: GAP_MS },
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
    // concurrency 1 per worker so "the email this worker is processing" is unambiguous for the recorder above
    for (let i = 0; i < 2; i++) {
      workers.push(createEmailWorker(depsForWorker(), { connection: newConnection(), queueName, concurrency: 1 }));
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

  it("sends every email exactly once, never more than LIMIT per sender per window, and delays each job at most once", async () => {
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

    // M2: the limiter was asked exactly once per email: a delayed job wakes up and uses its slot.
    expect(reserveCallsPerEmail.size).toBe(total);
    expect([...reserveCallsPerEmail.values()].every((n) => n === 1)).toBe(true);

    for (const sender of senders) {
      const mine = reservations.filter((r) => r.senderId === sender.id).map((r) => r.slot);
      // At most LIMIT per window, spread over ceil(8/3) = 3+ windows.
      const perWindow = new Map<number, number>();
      for (const s of mine) perWindow.set(s.window, (perWindow.get(s.window) ?? 0) + 1);
      expect([...perWindow.values()].every((n) => n <= LIMIT)).toBe(true);
      expect(perWindow.size).toBeGreaterThanOrEqual(Math.ceil(EMAILS_PER_SENDER / LIMIT));
      // Reserved slots are at least the minimum gap apart.
      const times = mine.map((s) => s.sendAtMs).sort((a, b) => a - b);
      for (let i = 1; i < times.length; i++) expect((times[i] ?? 0) - (times[i - 1] ?? 0)).toBeGreaterThanOrEqual(GAP_MS);
    }

    console.log(`sent=${sends.length} reserve calls=${[...reserveCallsPerEmail.values()].reduce((a, b) => a + b, 0)} jobs=${JSON.stringify(counts)}`);
  });
});
