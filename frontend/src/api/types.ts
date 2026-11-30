import { z } from "zod";

// Every backend response, described once as a zod schema. The TypeScript types are derived from the
// schemas, and api/client.ts validates each response against its schema, so the types are a checked
// fact at runtime, not a hope (no `as` casts on JSON).
// Source of truth: backend/src/modules/*/routes.ts.

// ── shared ──
export const emailStatusSchema = z.enum(["SCHEDULED", "PROCESSING", "SENT", "FAILED"]);
export type EmailStatus = z.infer<typeof emailStatusSchema>;

// Central error handler (backend/src/lib/errors.ts): { error: { code, message, details? } }
export const apiErrorBodySchema = z.object({
  error: z.object({
    code: z.string(),
    message: z.string(),
    details: z.array(z.object({ path: z.string(), message: z.string() })).optional(),
  }),
});
export type ApiErrorDetail = { path: string; message: string };

// ── GET /api/me ──
export const meSchema = z.object({
  id: z.string(),
  name: z.string(),
  email: z.string(),
  avatarUrl: z.string().nullable(),
});
export type Me = z.infer<typeof meSchema>;

// ── POST /api/emails/schedule ──
// Request body (validated again by the backend with zod; dates as ISO strings with a time zone).
export interface ScheduleEmailsRequest {
  subject: string;
  body: string;
  recipients: string[];
  startAt: string; // e.g. new Date().toISOString()
  delayMs: number;
  hourlyLimit: number;
}
// 201 created, 200 same Idempotency-Key replayed, 202 saved but queued later: same body in all three.
export const scheduleEmailsResponseSchema = z.object({
  batchId: z.string(),
  total: z.number().int(),
});
export type ScheduleEmailsResponse = z.infer<typeof scheduleEmailsResponseSchema>;

// ── GET /api/emails?status=scheduled|sent&page=&pageSize= (dashboard tabs) ──
export type EmailTab = "scheduled" | "sent";

export const emailListItemSchema = z.object({
  id: z.string(),
  to: z.string(),
  subject: z.string(),
  status: emailStatusSchema,
  scheduledAt: z.string(),
  sentAt: z.string().nullable(),
  previewUrl: z.string().nullable(),
  lastError: z.string().nullable(),
});
export type EmailListItem = z.infer<typeof emailListItemSchema>;

export const emailListResponseSchema = z.object({
  items: z.array(emailListItemSchema),
  total: z.number().int(),
  page: z.number().int(),
  pageSize: z.number().int(),
});
export type EmailListResponse = z.infer<typeof emailListResponseSchema>;

// ── GET /api/emails/search?q=&page=&pageSize= ──
export const searchResultItemSchema = z.object({
  id: z.string(),
  to: z.string(),
  subject: z.string(),
  status: emailStatusSchema,
  scheduledAt: z.string(),
  sentAt: z.string().nullable(),
  previewUrl: z.string().nullable(),
});
export type SearchResultItem = z.infer<typeof searchResultItemSchema>;

export const searchResponseSchema = z.object({
  items: z.array(searchResultItemSchema),
  total: z.number().int(),
  page: z.number().int(),
  pageSize: z.number().int(),
});
export type SearchResponse = z.infer<typeof searchResponseSchema>;

export interface SearchParams {
  q: string;
  page?: number;
  pageSize?: number;
}

// ── GET /api/slack ──
export const slackStatusSchema = z.object({
  connected: z.boolean(),
  teamName: z.string().nullable(),
  channelName: z.string().nullable(),
  connectedAt: z.string().nullable(),
});
export type SlackStatus = z.infer<typeof slackStatusSchema>;
