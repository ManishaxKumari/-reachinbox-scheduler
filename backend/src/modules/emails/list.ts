import type { EmailStatus, Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "../../lib/prisma";

// GET /api/emails?status=scheduled|sent&page=&pageSize= : the dashboard's two tabs.
// "scheduled" = still to go (SCHEDULED, or PROCESSING while a worker is sending it), soonest first.
// "sent"      = finished (SENT or FAILED), most recent first.

export const listEmailsQuerySchema = z.object({
  status: z.enum(["scheduled", "sent"]),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});
export type ListEmailsQuery = z.output<typeof listEmailsQuerySchema>;

export interface EmailListItem {
  id: string;
  to: string;
  subject: string;
  status: EmailStatus;
  scheduledAt: string;
  sentAt: string | null;
  previewUrl: string | null;
  lastError: string | null; // why a FAILED email failed (shown on hover in the Sent tab)
}

export interface EmailListResponse {
  items: EmailListItem[];
  total: number;
  page: number;
  pageSize: number;
}

const TAB_STATUSES: Record<ListEmailsQuery["status"], EmailStatus[]> = {
  scheduled: ["SCHEDULED", "PROCESSING"],
  sent: ["SENT", "FAILED"],
};

// Scheduled: next to go first. Sent: newest first (updatedAt = when it became SENT or FAILED).
// `id` breaks ties so paging is stable when many emails share a timestamp.
const TAB_ORDER: Record<ListEmailsQuery["status"], Prisma.EmailOrderByWithRelationInput[]> = {
  scheduled: [{ scheduledAt: "asc" }, { id: "asc" }],
  sent: [{ updatedAt: "desc" }, { id: "asc" }],
};

export async function listEmails(userId: string, query: ListEmailsQuery): Promise<EmailListResponse> {
  const where: Prisma.EmailWhereInput = { userId, status: { in: TAB_STATUSES[query.status] } };

  // Count and page from ONE snapshot, so "total" matches the rows. Postgres' default isolation
  // (read committed) gives each statement its own snapshot; repeatable read shares one for the whole
  // transaction, so a status change between the two queries can't make them disagree.
  // The subject lives on the batch: Prisma loads it with one extra query for the whole page (no N+1).
  const [total, rows] = await prisma.$transaction([
    prisma.email.count({ where }),
    prisma.email.findMany({
      where,
      orderBy: TAB_ORDER[query.status],
      skip: (query.page - 1) * query.pageSize,
      take: query.pageSize,
      select: {
        id: true,
        toEmail: true,
        status: true,
        scheduledAt: true,
        sentAt: true,
        previewUrl: true,
        lastError: true,
        batch: { select: { subject: true } },
      },
    }),
  ], { isolationLevel: "RepeatableRead" });

  return {
    items: rows.map((row) => ({
      id: row.id,
      to: row.toEmail,
      subject: row.batch.subject,
      status: row.status,
      scheduledAt: row.scheduledAt.toISOString(),
      sentAt: row.sentAt?.toISOString() ?? null,
      previewUrl: row.previewUrl,
      lastError: row.lastError,
    })),
    total,
    page: query.page,
    pageSize: query.pageSize,
  };
}
