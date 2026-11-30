import type { ScheduleEmailsRequest } from "../../api/types";
import { MAX_RECIPIENTS } from "./recipients";

// Form values as the inputs hold them (strings), plus the parsed recipient list.
export interface ComposeForm {
  subject: string;
  body: string;
  recipients: string[];
  startAt: string; // <input type="datetime-local"> value, local time: "2026-12-01T14:30"
  delaySeconds: string;
  hourlyLimit: string;
}

export type ComposeField = keyof ComposeForm;
export type ComposeErrors = Partial<Record<ComposeField, string>>;

const MAX_DELAY_SECONDS = 24 * 60 * 60; // backend limit: 1 day between emails
const MAX_HOURLY_LIMIT = 1_000_000;
const PAST_TOLERANCE_MS = 60_000; // "now" typed a minute ago is still fine

const wholeNumber = (value: string) => (/^\d+$/.test(value.trim()) ? Number(value) : Number.NaN);

// Pure: returns the field errors, and the API request when there are none.
// Mirrors the backend rules so the Schedule button only enables for a request the API will accept.
export function validateCompose(form: ComposeForm, now: Date = new Date()): { errors: ComposeErrors; request: ScheduleEmailsRequest | null } {
  const errors: ComposeErrors = {};

  const subject = form.subject.trim();
  if (!subject) errors.subject = "Add a subject.";
  else if (subject.length > 998) errors.subject = "Keep the subject under 998 characters.";

  if (!form.body.trim()) errors.body = "Write the email body.";

  if (form.recipients.length === 0) errors.recipients = "Upload or paste at least one email address.";
  else if (form.recipients.length > MAX_RECIPIENTS) errors.recipients = `That's ${form.recipients.length.toLocaleString()} addresses; the limit is ${MAX_RECIPIENTS.toLocaleString()} per batch.`;

  const start = new Date(form.startAt); // datetime-local values are read as local time
  if (!form.startAt || Number.isNaN(start.getTime())) errors.startAt = "Pick a start date and time.";
  else if (start.getTime() < now.getTime() - PAST_TOLERANCE_MS) errors.startAt = "That time has passed. Pick now or later.";

  const delaySeconds = wholeNumber(form.delaySeconds);
  if (Number.isNaN(delaySeconds)) errors.delaySeconds = "Enter whole seconds (0 or more).";
  else if (delaySeconds > MAX_DELAY_SECONDS) errors.delaySeconds = "At most 86,400 seconds (one day).";

  const hourlyLimit = wholeNumber(form.hourlyLimit);
  if (Number.isNaN(hourlyLimit) || hourlyLimit < 1) errors.hourlyLimit = "Enter at least 1 email per hour.";
  else if (hourlyLimit > MAX_HOURLY_LIMIT) errors.hourlyLimit = "That's more than the server allows.";

  if (Object.keys(errors).length > 0) return { errors, request: null };
  return {
    errors,
    request: {
      subject,
      body: form.body,
      recipients: form.recipients,
      startAt: start.toISOString(), // UTC with "Z": unambiguous for the server
      delayMs: delaySeconds * 1000,
      hourlyLimit,
    },
  };
}

// Value for <input type="datetime-local"> in the user's own time zone (toISOString would be UTC).
export function toLocalInputValue(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

// Maps the backend's validation paths ("recipients.3", "delayMs") to our form fields.
const SERVER_FIELD: Record<string, ComposeField> = {
  subject: "subject",
  body: "body",
  recipients: "recipients",
  startAt: "startAt",
  delayMs: "delaySeconds",
  hourlyLimit: "hourlyLimit",
};

export function serverErrorsToFields(details: { path: string; message: string }[]): ComposeErrors {
  const errors: ComposeErrors = {};
  for (const detail of details) {
    const field = SERVER_FIELD[detail.path.split(".")[0] ?? ""];
    if (field && !errors[field]) errors[field] = detail.message;
  }
  return errors;
}
