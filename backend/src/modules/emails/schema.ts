import { z } from "zod";

// 998 characters is the longest line SMTP allows (RFC 5322), and a subject is a single header line.
const MAX_SUBJECT_LENGTH = 998;
const MAX_BODY_LENGTH = 100_000;
// The Postgres INTEGER column tops out near 24.8 days in ms; one day is already a generous gap.
const MAX_DELAY_MS = 24 * 60 * 60 * 1000;
const MAX_HOURLY_LIMIT = 1_000_000;

// Built from a function so the max batch size comes from env in the app, and from the test itself in tests.
export function buildScheduleEmailsSchema(maxRecipients: number) {
  return z.object({
    subject: z.string().trim().min(1).max(MAX_SUBJECT_LENGTH),
    body: z.string().trim().min(1).max(MAX_BODY_LENGTH),
    recipients: z
      // Trim + lowercase first, then validate, so " Lead@X.com " and "lead@x.com" become the same address.
      .array(z.string().trim().toLowerCase().pipe(z.email()))
      .min(1)
      .max(maxRecipients)
      // De-duplicate, keeping the first occurrence so the original order is preserved.
      .transform((list) => [...new Set(list)]),
    // Must include a time zone ("Z" or "+05:30"), otherwise "10:00" would be ambiguous.
    startAt: z.iso.datetime({ offset: true }).transform((value) => new Date(value)),
    delayMs: z.number().int().min(0).max(MAX_DELAY_MS),
    hourlyLimit: z.number().int().positive().max(MAX_HOURLY_LIMIT),
  });
}

export type ScheduleEmailsInput = z.output<ReturnType<typeof buildScheduleEmailsSchema>>;

// Optional Idempotency-Key header: same key from the same user = same batch, never a second one.
export const idempotencyKeySchema = z.string().trim().min(1).max(200).optional();
