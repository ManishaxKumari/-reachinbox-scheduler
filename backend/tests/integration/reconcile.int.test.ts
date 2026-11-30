// Reconcile against the REAL Postgres (test database) and Redis, with an isolated queue name.
import { randomUUID } from "node:crypto";
import { Queue, Worker } from "bullmq";
import { Redis } from "ioredis";
import pino from "pino";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prisma } from "../../src/lib/prisma";
import { OUTCOME_UNKNOWN_REASON, type ReconcileDeps, reconcileEmails } from "../../src/modules/emails/reconcile";
import { emailRepository } from "../../src/modules/emails/repository";
import { enqueueEmails } from "../../src/modules/emails/service";
import { EMAIL_JOB_NAME, type EmailJobData, emailQueue, emailQueueConnection } from "../../src/queue/emailQueue";

const REDIS_URL = "redis://localhost:6379";
const HOUR = 3_600_000;

describe("startup reconcile against Postgres + Redis", () => {
  const queueName = `email-send-test-${randomUUID()}`;
  const connection = new Redis(REDIS_URL, { maxRetriesPerRequest: null });
  const queue = new Queue<EmailJobData>(queueName, { connection });
  const userId = randomUUID();
  const senderId = randomUUID();
  const batchId = randomUUID();
  // e1: SCHEDULED, no job        e2: SCHEDULED, live delayed job     e3: SCHEDULED, old completed job
  // e4: PROCESSING for 10 min    e5: PROCESSING for 1 min (still in flight)
  const ids = { e1: randomUUID(), e2: randomUUID(), e3: randomUUID(), e4: randomUUID(), e5: randomUUID() };
  const inOneHour = new Date(Date.now() + HOUR);

  const deps = (): ReconcileDeps => ({
    repo: emailRepository,
    queue,
    enqueue: (emails) => enqueueEmails(emails, queue),
    indexEmail: () => {}, // search indexing is covered by search.int.test.ts
    logger: pino({ level: "silent" }),
    now: () => new Date(),
    staleAfterMs: 5 * 60_000,
    pageSize: 2, // small pages so pagination is exercised with 5 rows
  });

  beforeAll(async () => {
    await prisma.user.create({ data: { id: userId, googleId: `test-${userId}`, email: "t@test.local", name: "T" } });
    await prisma.sender.create({
      data: { id: senderId, email: `s-${senderId}@test.local`, smtpHost: "h", smtpPort: 587, smtpUser: "u", smtpPassEnc: "x" },
    });
    await prisma.batch.create({
      data: { id: batchId, userId, subject: "s", body: "b", startAt: new Date(), delayMs: 0, hourlyLimit: 10, total: 5 },
    });
    const row = (id: string, sequence: number, status: "SCHEDULED" | "PROCESSING") => ({
      id, batchId, userId, senderId, sequence, status, toEmail: `r${sequence}@example.com`, scheduledAt: inOneHour,
    });
    await prisma.email.createMany({
      data: [row(ids.e1, 0, "SCHEDULED"), row(ids.e2, 1, "SCHEDULED"), row(ids.e3, 2, "SCHEDULED"),
             row(ids.e4, 3, "PROCESSING"), row(ids.e5, 4, "PROCESSING")],
    });
    // @updatedAt is set automatically on writes, so age the rows with raw SQL.
    await prisma.$executeRaw`UPDATE emails SET "updatedAt" = now() - interval '10 minutes' WHERE id = ${ids.e4}::uuid`;
    await prisma.$executeRaw`UPDATE emails SET "updatedAt" = now() - interval '1 minute' WHERE id = ${ids.e5}::uuid`;

    // e3: a job that already ran to completion (a tiny worker completes it), e.g. from an earlier run.
    await queue.add(EMAIL_JOB_NAME, { emailId: ids.e3 }, { jobId: ids.e3 });
    const finisherConnection = new Redis(REDIS_URL, { maxRetriesPerRequest: null });
    const finisher = new Worker<EmailJobData>(queueName, async () => "done", { connection: finisherConnection });
    while ((await queue.getJobState(ids.e3)) !== "completed") await new Promise((r) => setTimeout(r, 50));
    await finisher.close();
    await finisherConnection.quit();

    // e2: a healthy delayed job that must be left exactly as it is.
    await queue.add(EMAIL_JOB_NAME, { emailId: ids.e2 }, { jobId: ids.e2, delay: HOUR });
  });

  afterAll(async () => {
    await prisma.user.delete({ where: { id: userId } }); // cascades to batch + emails
    await prisma.sender.delete({ where: { id: senderId } });
    await queue.obliterate({ force: true });
    await queue.close();
    await connection.quit();
    await emailQueue.close(); // imported via the service module; close so the test process can exit
    await emailQueueConnection.quit();
    await prisma.$disconnect();
  });

  it("repairs missing and finished jobs, fails abandoned sends, and is idempotent", async () => {
    const e2Before = await queue.getJob(ids.e2);

    const first = await reconcileEmails(deps());
    console.log("first run:", JSON.stringify(first));

    // (a) e1 re-added, e3's old completed job replaced; both delayed until their scheduledAt.
    for (const id of [ids.e1, ids.e3]) {
      const job = await queue.getJob(id);
      expect(await queue.getJobState(id)).toBe("delayed");
      const runsAt = (job?.timestamp ?? 0) + (job?.opts.delay ?? 0);
      expect(Math.abs(runsAt - inOneHour.getTime())).toBeLessThan(2000);
    }
    // e2 untouched: same job, same creation time.
    expect((await queue.getJob(ids.e2))?.timestamp).toBe(e2Before?.timestamp);

    // (b) e4 abandoned -> FAILED with the explanation; e5 is recent -> untouched; neither re-queued.
    const e4 = await prisma.email.findUniqueOrThrow({ where: { id: ids.e4 } });
    const e5 = await prisma.email.findUniqueOrThrow({ where: { id: ids.e5 } });
    expect(e4.status).toBe("FAILED");
    expect(e4.lastError).toBe(OUTCOME_UNKNOWN_REASON);
    expect(e5.status).toBe("PROCESSING");
    expect(await queue.getJobState(ids.e4)).toBe("unknown");

    expect(first).toMatchObject({ requeuedMissing: 1, requeuedFinished: 1, staleMarkedFailed: 1, staleStillActive: 0 });

    // Running again changes nothing.
    const second = await reconcileEmails(deps());
    console.log("second run:", JSON.stringify(second));
    expect(second).toMatchObject({ requeuedMissing: 0, requeuedFinished: 0, staleMarkedFailed: 0 });
  });
});
