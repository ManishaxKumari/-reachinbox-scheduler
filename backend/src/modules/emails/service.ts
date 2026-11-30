import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import { AppError } from "../../lib/errors";
import { logger } from "../../lib/logger";
import { prisma } from "../../lib/prisma";
import type { Queue } from "bullmq";
import { EMAIL_JOB_NAME, type EmailJobData, emailJobOptions, emailQueue } from "../../queue/emailQueue";
import { indexBatchInBackground } from "../search/indexer";
import type { ScheduleEmailsInput } from "./schema";
import { chunk, computeBaseTime, computeDelayMs, pickRoundRobin, scheduledAtFor } from "./scheduling";

// Jobs per addBulk call: one Redis round trip each, without building one huge command.
const ENQUEUE_CHUNK_SIZE = 500;

export interface ScheduleResult {
  batchId: string;
  total: number;
  // "created": new batch, all jobs queued. "replayed": same Idempotency-Key seen before, nothing new.
  // "queueFailed": rows saved but enqueue failed; they stay SCHEDULED for the reconcile step to repair.
  outcome: "created" | "replayed" | "queueFailed";
}

interface EmailToEnqueue {
  id: string;
  scheduledAt: Date;
}

// `queue` is a parameter only so tests can use an isolated queue.
export async function enqueueEmails(
  emails: readonly EmailToEnqueue[],
  queue: Queue<EmailJobData> = emailQueue,
): Promise<void> {
  for (const part of chunk(emails, ENQUEUE_CHUNK_SIZE)) {
    const now = Date.now();
    await queue.addBulk(
      part.map((email) => ({
        name: EMAIL_JOB_NAME,
        data: { emailId: email.id },
        // jobId = emailId: adding the same email twice is a no-op in BullMQ (first layer of idempotency).
        opts: { ...emailJobOptions, jobId: email.id, delay: computeDelayMs(email.scheduledAt, now) },
      })),
    );
  }
}

async function findExistingBatch(userId: string, idempotencyKey: string): Promise<ScheduleResult | null> {
  const batch = await prisma.batch.findUnique({
    where: { userId_idempotencyKey: { userId, idempotencyKey } },
    select: { id: true, total: true },
  });
  return batch ? { batchId: batch.id, total: batch.total, outcome: "replayed" } : null;
}

function isUniqueViolation(err: unknown): boolean {
  return err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002";
}

export async function scheduleBatch(
  userId: string,
  input: ScheduleEmailsInput,
  idempotencyKey?: string,
): Promise<ScheduleResult> {
  if (idempotencyKey) {
    const existing = await findExistingBatch(userId, idempotencyKey);
    if (existing) return existing;
  }

  // Stable order so round-robin is predictable: oldest sender first.
  const senders = await prisma.sender.findMany({
    select: { id: true },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
  if (senders.length === 0) {
    throw new AppError(503, "NO_SENDERS", "No senders configured. Run: npm run seed:senders");
  }

  const base = computeBaseTime(input.startAt, new Date());
  // Ids are generated here (not by the database) so we know every email id before inserting,
  // which lets the batch and all emails be written in one round trip and enqueued right after.
  const batchId = randomUUID();
  const emails = input.recipients.map((toEmail, index) => ({
    id: randomUUID(),
    batchId,
    userId,
    senderId: pickRoundRobin(senders, index).id,
    sequence: index,
    toEmail,
    scheduledAt: scheduledAtFor(base, index, input.delayMs),
  }));

  try {
    // One transaction: either the batch and all its emails exist, or none of them do.
    await prisma.$transaction([
      prisma.batch.create({
        data: {
          id: batchId,
          userId,
          idempotencyKey: idempotencyKey ?? null,
          subject: input.subject,
          body: input.body,
          startAt: input.startAt,
          delayMs: input.delayMs,
          hourlyLimit: input.hourlyLimit,
          total: emails.length,
        },
      }),
      prisma.email.createMany({ data: emails }),
    ]);
  } catch (err) {
    // Two requests with the same key at the same moment: the unique index lets only one insert win.
    if (idempotencyKey && isUniqueViolation(err)) {
      const existing = await findExistingBatch(userId, idempotencyKey);
      if (existing) return existing;
    }
    throw err;
  }

  // Search indexing: in the background, never awaited, so Elasticsearch can't slow down or fail this request.
  indexBatchInBackground(batchId);

  // Enqueue only after the commit, so a worker can never pick up a job whose row does not exist yet.
  try {
    await enqueueEmails(emails);
  } catch (err) {
    // The rows are safely stored as SCHEDULED. The reconcile step re-adds missing jobs, and because
    // jobId = emailId, re-adding a job that did get queued is a harmless no-op.
    logger.error({ err, batchId }, "Enqueue failed after commit; emails stay SCHEDULED for reconcile");
    return { batchId, total: emails.length, outcome: "queueFailed" };
  }

  logger.info({ batchId, total: emails.length, senders: senders.length }, "Batch scheduled");
  return { batchId, total: emails.length, outcome: "created" };
}
