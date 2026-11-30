// scheduleBatch's failure and idempotency paths against the real Postgres test database.
// The queue is faked (deps.enqueue) so a Redis failure can be simulated at an exact moment.
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AppError } from "../../src/lib/errors";
import { prisma } from "../../src/lib/prisma";
import type { ScheduleEmailsInput } from "../../src/modules/emails/schema";
import { scheduleBatch, type ScheduleDeps } from "../../src/modules/emails/service";
import { emailQueue, emailQueueConnection } from "../../src/queue/emailQueue";
import { redis } from "../../src/lib/redis";
import { es } from "../../src/lib/elasticsearch";

const userId = randomUUID();
const senderId = randomUUID();
// Fixed start time: a retry resends exactly the same values, so the request fingerprint must match.
const START = new Date(Date.now() + 3_600_000);
const input = (subject = "Hello"): ScheduleEmailsInput => ({
  subject,
  body: "<p>x</p>",
  recipients: ["a@x.com", "b@x.com", "c@x.com"],
  startAt: START,
  delayMs: 1000,
  hourlyLimit: 10,
});

// A fake queue: records what it is given, and can be told to fail.
function fakeQueue(behaviour: (call: number, ids: string[]) => Promise<void> = async () => {}) {
  const calls: string[][] = [];
  const deps: ScheduleDeps = {
    enqueue: async (emails) => {
      const ids = emails.map((e) => e.id);
      calls.push(ids);
      await behaviour(calls.length, ids);
    },
  };
  return { deps, calls };
}

const batchesOf = (key: string) => prisma.batch.count({ where: { userId, idempotencyKey: key } });

describe("scheduleBatch: enqueue failures and idempotency", () => {
  beforeAll(async () => {
    await prisma.user.create({ data: { id: userId, googleId: `sched-${userId}`, email: "s@t.local", name: "S" } });
    await prisma.sender.create({ data: { id: senderId, email: `s-${senderId}@t.local`, smtpHost: "h", smtpPort: 587, smtpUser: "u", smtpPassEnc: "x" } });
  });

  afterAll(async () => {
    await prisma.user.delete({ where: { id: userId } });
    await prisma.sender.delete({ where: { id: senderId } });
    await emailQueue.close();
    await Promise.allSettled([emailQueueConnection.quit(), redis.quit(), prisma.$disconnect(), es.close()]);
  });

  it("queue down before anything was claimed: batch undone, 503, and a retry with the same key starts clean", async () => {
    const failing = fakeQueue(async () => {
      throw new Error("Redis down");
    });
    const error = await scheduleBatch(userId, input(), "k-undo", failing.deps).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AppError);
    expect(error).toMatchObject({ statusCode: 503, code: "QUEUE_UNAVAILABLE" });
    expect(await batchesOf("k-undo")).toBe(0); // nothing left that no job would ever send

    const ok = fakeQueue();
    const retry = await scheduleBatch(userId, input(), "k-undo", ok.deps);
    expect(retry.outcome).toBe("created");
    expect(ok.calls[0]).toHaveLength(3);
  });

  it("queue fails after a worker already claimed one email: batch kept (never re-sent), then a retry re-adds the jobs", async () => {
    const midway = fakeQueue(async (_call, ids) => {
      // Simulate: the first chunk got queued and a worker claimed one email, then Redis failed.
      await prisma.email.update({ where: { id: ids[0] }, data: { status: "PROCESSING" } });
      throw new Error("Redis failed halfway");
    });
    const first = await scheduleBatch(userId, input("Midway"), "k-keep", midway.deps);
    expect(first.outcome).toBe("queueFailed");
    expect(await batchesOf("k-keep")).toBe(1);

    const retryQueue = fakeQueue();
    const retry = await scheduleBatch(userId, input("Midway"), "k-keep", retryQueue.deps);
    expect(retry).toMatchObject({ batchId: first.batchId, outcome: "replayed" });
    expect(retryQueue.calls[0]).toHaveLength(2); // only the still-SCHEDULED emails; the claimed one is left alone
  });

  it("same key, same body: returns the same batch and makes sure its jobs exist", async () => {
    const q = fakeQueue();
    const first = await scheduleBatch(userId, input("Same"), "k-same", q.deps);
    const again = await scheduleBatch(userId, input("Same"), "k-same", q.deps);
    expect(again).toEqual({ batchId: first.batchId, total: 3, outcome: "replayed" });
    expect(q.calls).toHaveLength(2); // the replay re-checked the jobs (a no-op for jobs that exist)
    expect(await batchesOf("k-same")).toBe(1);
  });

  it("same key, different body: 409 instead of silently returning the old batch", async () => {
    await scheduleBatch(userId, input("Original"), "k-reuse", fakeQueue().deps);
    const error = await scheduleBatch(userId, input("Changed subject"), "k-reuse", fakeQueue().deps).catch((e: unknown) => e);
    expect(error).toMatchObject({ statusCode: 409, code: "IDEMPOTENCY_KEY_REUSED" });
  });

  it("two simultaneous requests with the same key create exactly one batch", async () => {
    const q = fakeQueue();
    const results = await Promise.all([1, 2, 3].map(() => scheduleBatch(userId, input("Race"), "k-race", q.deps)));
    expect(new Set(results.map((r) => r.batchId)).size).toBe(1);
    expect(await batchesOf("k-race")).toBe(1);
  });
});
