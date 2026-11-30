import type { Prisma } from "@prisma/client";
import { prisma } from "../../lib/prisma";

// Shape of one email in Elasticsearch. Built ONLY from Postgres, which stays the source of truth:
// the search index is a copy that can always be rebuilt (npm run reindex).
export interface EmailSearchDoc {
  emailId: string;
  batchId: string;
  userId: string;
  senderEmail: string;
  to: string;
  subject: string;
  body: string;
  status: string;
  scheduledAt: string;
  sentAt: string | null;
  createdAt: string;
  previewUrl: string | null;
}

const emailForIndexSelect = {
  id: true,
  batchId: true,
  userId: true,
  toEmail: true,
  status: true,
  scheduledAt: true,
  sentAt: true,
  createdAt: true,
  updatedAt: true,
  version: true,
  previewUrl: true,
  sender: { select: { email: true } },
  batch: { select: { subject: true, body: true } },
} satisfies Prisma.EmailSelect;

export type EmailForIndex = Prisma.EmailGetPayload<{ select: typeof emailForIndexSelect }>;

export function toSearchDoc(email: EmailForIndex): EmailSearchDoc {
  return {
    emailId: email.id,
    batchId: email.batchId,
    userId: email.userId,
    senderEmail: email.sender.email,
    to: email.toEmail,
    subject: email.batch.subject,
    body: email.batch.body,
    status: email.status,
    scheduledAt: email.scheduledAt.toISOString(),
    sentAt: email.sentAt?.toISOString() ?? null,
    createdAt: email.createdAt.toISOString(),
    previewUrl: email.previewUrl,
  };
}

// Version for Elasticsearch's "external" versioning: emails.version, which a Postgres trigger bumps on
// every UPDATE (see the review_fixes migration). It strictly increases, so ES always keeps the newest
// copy and refuses an older one that arrives late. (updatedAt could repeat within one millisecond.)
export function versionOf(email: EmailForIndex): number {
  return email.version;
}

export async function loadEmailForIndex(emailId: string): Promise<EmailForIndex | null> {
  return prisma.email.findUnique({ where: { id: emailId }, select: emailForIndexSelect });
}

// Emails changed at or after `since`, one page at a time (used by the reindex catch-up step).
export async function loadEmailsUpdatedSince(since: Date, afterId: string | undefined, take: number): Promise<EmailForIndex[]> {
  return prisma.email.findMany({
    where: { updatedAt: { gte: since }, ...(afterId ? { id: { gt: afterId } } : {}) },
    orderBy: { id: "asc" },
    take,
    select: emailForIndexSelect,
  });
}

// Keyset pagination ("id > last id"), optionally limited to one batch.
export async function loadEmailsPage(
  filter: { batchId?: string },
  afterId: string | undefined,
  take: number,
): Promise<EmailForIndex[]> {
  return prisma.email.findMany({
    where: { ...(filter.batchId ? { batchId: filter.batchId } : {}), ...(afterId ? { id: { gt: afterId } } : {}) },
    orderBy: { id: "asc" },
    take,
    select: emailForIndexSelect,
  });
}
