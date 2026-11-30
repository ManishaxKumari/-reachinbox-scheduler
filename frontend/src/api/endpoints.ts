import { API_URL, request, requestNoContent } from "./client";
import {
  emailListResponseSchema,
  type EmailTab,
  meSchema,
  type ScheduleEmailsRequest,
  scheduleEmailsResponseSchema,
  type SearchParams,
  searchResponseSchema,
  slackStatusSchema,
} from "./types";

// One typed function per backend endpoint. Components call these, never fetch() directly.
export const api = {
  me: (signal?: AbortSignal) => request("/api/me", meSchema, { signal }),

  logout: () => requestNoContent("/auth/logout", { method: "POST" }),

  // idempotencyKey: one per "Schedule" click, so a double click or a retry can't create two batches.
  scheduleEmails: (body: ScheduleEmailsRequest, idempotencyKey: string) =>
    request("/api/emails/schedule", scheduleEmailsResponseSchema, {
      method: "POST",
      body,
      headers: { "Idempotency-Key": idempotencyKey },
    }),

  listEmails: (params: { status: EmailTab; page: number; pageSize: number }, signal?: AbortSignal) =>
    request("/api/emails", emailListResponseSchema, { query: params, signal }),

  searchEmails:({ q, page, pageSize }: SearchParams, signal?: AbortSignal) =>
    request("/api/emails/search", searchResponseSchema, { query: { q, page, pageSize }, signal }),

  slackStatus: (signal?: AbortSignal) => request("/api/slack", slackStatusSchema, { signal }),

  disconnectSlack: () => requestNoContent("/api/slack", { method: "DELETE" }),
};

// OAuth flows are full-page navigations (the browser must visit Google/Slack), not fetch calls.
export const authUrls = {
  googleLogin: `${API_URL}/auth/google`,
  slackConnect: `${API_URL}/auth/slack`,
};
