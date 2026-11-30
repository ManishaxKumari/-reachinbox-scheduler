import { createHash, randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import type { Queue } from "bullmq";
import { AppError } from "../../lib/errors";
import { logger } from "../../lib/logger";
import { prisma } from "../../lib/prisma";
import { EMAIL_JOB_NAME, type EmailJobData, emailJobOptions, emailQueue } from "../../queue/emailQueue";
import { indexBatchInBackground } from "../search/indexer";
import type { ScheduleEmailsInput } from "./schema";
import { chunk, computeBaseTime, computeDelayMs, pickRoundRobin, scheduledAtFor } from "./scheduling";

// Jobs per addBulk call: one Redis round trip each, without building one huge command.
const ENQUEUE_CHUNK_SIZE = 500;

export interface ScheduleResult {
  batchId: string;
  total: number;
  // "created": new batch, all jobs queued.
  // "replayed": same Idempotency-Key and same body as before: the existing batch (missing jobs re-added).
  // "queueFailed": rows saved, some jobs may be missing and a worker already started on others, so the
  //   batch can't be undone. A retry with the same key, or the reconcile step, adds the missing jobs.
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

export interface ScheduleDeps {
  enqueue: (emails: readonly EmailToEnqueue[]) => Promise<void>;
}
// Injectable so tests can simulate a Redis failure in the middle of scheduling.
export const defaultScheduleDeps: ScheduleDeps = { enqueue: (emails) => enqueueEmails(emails) };

// Fingerprint of what was asked for. Same Idempotency-Key + different fingerprint = a reused key.
export function requestHash(input: ScheduleEmailsInput): string {
  const canonical = JSON.stringify({
    subject: input.subject,
    body: input.body,
    recipients: input.recipients,
    startAt: input.startAt.toISOString(),
    delayMs: input.delayMs,
    hourlyLimit: input.hourlyLimit,
  });
  return createHash("sha256").update(canonical).digest("hex");
}

const queueUnavailable = () =>
  new AppError(503, "QUEUE_UNAVAILABLE", "The email queue is unavailable right now. Please try again in a moment.");

// Same key seen before. If the body matches, make sure every SCHEDULED email of that batch has a job
// (the earlier request may have saved the rows but failed to queue them) and return the batch.
async function replayExisting(
  userId: string,
  idempotencyKey: string,
  hash: string,
  deps: ScheduleDeps,
): Promise<ScheduleResult | null> {
  const batch = await prisma.batch.findUnique({
    where: { userId_idempotencyKey: { userId, idempotencyKey } },
    select: { id: true, total: true, requestHash: true },
  });
  if (!batch) return null;
  if (batch.requestHash && batch.requestHash !== hash) {
    throw new AppError(
      409,
      "IDEMPOTENCY_KEY_REUSED",
      "These emails were already scheduled with different details. Close the form and check the Scheduled tab.",
    );
  }

  const pending = await prisma.email.findMany({
    where: { batchId: batch.id, status: "SCHEDULED" },
    select: { id: true, scheduledAt: true },
  });
  try {
    await deps.enqueue(pending); // existing jobs are skipped (jobId = emailId); only missing ones are added
  } catch (err) {
    logger.error({ err, batchId: batch.id }, "Re-enqueue on replay failed");
    throw queueUnavailable();
  }
  return { batchId: batch.id, total: batch.total, outcome: "replayed" };
}

function isUniqueViolation(err: unknown): boolean {
  return err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002";
}

// Undo a batch whose jobs could not be queued, but ONLY if no worker has claimed any of its emails.
// FOR UPDATE locks the rows first: a worker's claim (an UPDATE on the same rows) either finished before
// this, so we see a non-SCHEDULED row and keep the batch, or waits and then finds the row gone.
// Without this check, a retry could re-send an email a worker had already sent.
async function deleteBatchIfUntouched(batchId: string): Promise<boolean> {
  return prisma.$transaction(async (tx) => {
    const rows = await tx.$queryRaw<{ status: string }[]>`
      SELECT status::text AS status FROM emails WHERE "batchId" = ${batchId}::uuid FOR UPDATE`;
    if (rows.some((row) => row.status !== "SCHEDULED")) return false;
    await tx.batch.delete({ where: { id: batchId } }); // emails cascade
    return true;
  });
}

export async function scheduleBatch(
  userId: string,
  input: ScheduleEmailsInput,
  idempotencyKey?: string,
  deps: ScheduleDeps = defaultScheduleDeps,
): Promise<ScheduleResult> {
  const hash = requestHash(input);
  if (idempotencyKey) {
    const existing = await replayExisting(userId, idempotencyKey, hash, deps);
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
          requestHash: hash,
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
      const existing = await replayExisting(userId, idempotencyKey, hash, deps);
      if (existing) return existing;
    }
    throw err;
  }

  // Enqueue only after the commit, so a worker can never pick up a job whose row does not exist yet.
  try {
    await deps.enqueue(emails);
  } catch (err) {
    logger.error({ err, batchId }, "Enqueue failed after commit");
    // Prefer a clean failure: undo the batch so the client's retry (same key) starts from scratch.
    const undone = await deleteBatchIfUntouched(batchId).catch((deleteErr: unknown) => {
      logger.error({ err: deleteErr, batchId }, "Could not undo the batch; it stays for retry/reconcile");
      return false;
    });
    if (undone) throw queueUnavailable();
    // A worker already started on part of it: keep everything. Retrying with the same key re-adds the
    // missing jobs (replayExisting), and so does the reconcile step on the next API start.
    return { batchId, total: emails.length, outcome: "queueFailed" };
  }

  // Search indexing: in the background, never awaited, so Elasticsearch can't slow down or fail this request.
  indexBatchInBackground(batchId);
  logger.info({ batchId, total: emails.length, senders: senders.length }, "Batch scheduled");
  return { batchId, total: emails.length, outcome: "created" };
}
