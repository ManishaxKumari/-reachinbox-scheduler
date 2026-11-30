import type { EmailStatus, Sender } from "@prisma/client";
import { prisma } from "../../lib/prisma";

// All the database steps the worker needs, in one place. Every write is conditional on the
// current status, so two processes can never both move the same email forward.

export interface EmailForSend {
  id: string;
  userId: string; // owner: receives the Slack alert when this email's sender hits its limit
  status: EmailStatus;
  sequence: number; // position in the batch, used to keep order when spilling to the next window
  toEmail: string;
  subject: string;
  body: string;
  batchHourlyLimit: number; // the Compose form's hourly limit for this batch
  sender: Sender;
}

export async function findEmailForSend(emailId: string): Promise<EmailForSend | null> {
  const email = await prisma.email.findUnique({
    where: { id: emailId },
    select: {
      id: true,
      userId: true,
      status: true,
      sequence: true,
      toEmail: true,
      sender: true,
      batch: { select: { subject: true, body: true, hourlyLimit: true } },
    },
  });
  if (!email) return null;
  return {
    id: email.id,
    userId: email.userId,
    status: email.status,
    sequence: email.sequence,
    toEmail: email.toEmail,
    subject: email.batch.subject,
    body: email.batch.body,
    batchHourlyLimit: email.batch.hourlyLimit,
    sender: email.sender,
  };
}

// Rate-limit spill: the email stays SCHEDULED but moves to its real next send time,
// so the dashboard's Scheduled tab shows the truth.
export async function reschedule(emailId: string, scheduledAt: Date): Promise<boolean> {
  const result = await prisma.email.updateMany({
    where: { id: emailId, status: "SCHEDULED" },
    data: { scheduledAt },
  });
  return result.count === 1;
}

// Compare-and-set claim. Postgres runs this single UPDATE atomically, so if several workers
// race on the same email exactly one gets count = 1; the rest get 0 and must not send.
export async function claimEmail(emailId: string): Promise<boolean> {
  const result = await prisma.email.updateMany({
    where: { id: emailId, status: "SCHEDULED" },
    data: { status: "PROCESSING", attempts: { increment: 1 } },
  });
  return result.count === 1;
}

export async function markSent(
  emailId: string,
  sent: { messageId: string; previewUrl: string | null; sentAt: Date },
): Promise<boolean> {
  const result = await prisma.email.updateMany({
    where: { id: emailId, status: "PROCESSING" },
    data: { status: "SENT", sentAt: sent.sentAt, messageId: sent.messageId, previewUrl: sent.previewUrl, lastError: null },
  });
  return result.count === 1;
}

// Hand the email back so BullMQ's retry can claim it again.
export async function releaseForRetry(emailId: string, error: string): Promise<boolean> {
  const result = await prisma.email.updateMany({
    where: { id: emailId, status: "PROCESSING" },
    data: { status: "SCHEDULED", lastError: error },
  });
  return result.count === 1;
}

export async function markFailed(emailId: string, error: string): Promise<boolean> {
  const result = await prisma.email.updateMany({
    where: { id: emailId, status: "PROCESSING" },
    data: { status: "FAILED", lastError: error },
  });
  return result.count === 1;
}

// ── Reconcile queries (keyset pagination: "id > last id seen", so pages stay fast and stable) ──

export interface ScheduledRef {
  id: string;
  scheduledAt: Date;
}

export async function findScheduledPage(afterId: string | undefined, take: number): Promise<ScheduledRef[]> {
  return prisma.email.findMany({
    where: { status: "SCHEDULED", ...(afterId ? { id: { gt: afterId } } : {}) },
    orderBy: { id: "asc" },
    take,
    select: { id: true, scheduledAt: true },
  });
}

// PROCESSING rows whose last change is older than `updatedBefore`: a worker claimed them and never finished.
export async function findStaleProcessingPage(
  updatedBefore: Date,
  afterId: string | undefined,
  take: number,
): Promise<{ id: string }[]> {
  return prisma.email.findMany({
    where: { status: "PROCESSING", updatedAt: { lt: updatedBefore }, ...(afterId ? { id: { gt: afterId } } : {}) },
    orderBy: { id: "asc" },
    take,
    select: { id: true },
  });
}

// Same stale condition repeated in the UPDATE, so a row a worker touched a moment ago is left alone.
export async function markStaleFailed(emailId: string, updatedBefore: Date, reason: string): Promise<boolean> {
  const result = await prisma.email.updateMany({
    where: { id: emailId, status: "PROCESSING", updatedAt: { lt: updatedBefore } },
    data: { status: "FAILED", lastError: reason },
  });
  return result.count === 1;
}

// The functions above, as one object the worker receives (so tests can pass fakes instead).
export const emailRepository = {
  findEmailForSend,
  reschedule,
  claimEmail,
  markSent,
  releaseForRetry,
  markFailed,
  findScheduledPage,
  findStaleProcessingPage,
  markStaleFailed,
};
export type EmailRepository = typeof emailRepository;
