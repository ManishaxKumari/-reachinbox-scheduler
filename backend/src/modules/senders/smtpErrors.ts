// Decides whether an SMTP error is worth retrying.
//
// Permanent (retrying cannot help): the server answered with a 5xx code (e.g. 550 mailbox
// unavailable, 535 bad credentials), or nodemailer rejected the message/login before sending.
// Everything else (timeouts, refused connections, 4xx "try again later") is treated as temporary.

const PERMANENT_NODEMAILER_CODES = new Set(["EAUTH", "EENVELOPE", "EMESSAGE"]);

export function isPermanentSmtpError(err: unknown): boolean {
  if (typeof err !== "object" || err === null) return false;

  if ("responseCode" in err && typeof err.responseCode === "number") {
    return err.responseCode >= 500 && err.responseCode < 600;
  }
  if ("code" in err && typeof err.code === "string") {
    return PERMANENT_NODEMAILER_CODES.has(err.code);
  }
  return false;
}

// Short, safe text for the lastError column (no stack traces, bounded length).
export function describeError(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  return message.length > 500 ? `${message.slice(0, 500)}…` : message;
}
