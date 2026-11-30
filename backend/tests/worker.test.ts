import type { Sender } from "@prisma/client";
import { DelayedError, UnrecoverableError } from "bullmq";
import pino from "pino";
import { describe, expect, it, vi } from "vitest";
import type { EmailForSend, EmailRepository } from "../src/modules/emails/repository";
import type { EmailJobData } from "../src/queue/emailQueue";
import type { RateLimiter, Reservation } from "../src/queue/rateLimiter";
import { createEmailProcessor, type EmailJob, type EmailProcessorDeps } from "../src/queue/worker";

const EMAIL_ID = "11111111-1111-4111-8111-111111111111";
const TOKEN = "lock-token";
const NOW = new Date("2026-12-01T10:00:00.000Z");
const WINDOW = 490_000; // any window number; the limiter is faked here
const WINDOW_MS = 3_600_000;
// "Send right now" reservation (the default answer of the fake limiter).
const NOW_SLOT: Reservation = { sendAtMs: NOW.getTime(), waitMs: 0, window: WINDOW, windowStartMs: WINDOW * WINDOW_MS, capHit: false };
const LIMITS = { maxPerHourPerSender: 200, minGapMs: 2000 };

const sender: Sender = {
  id: "s1",
  email: "s1@ethereal.email",
  name: "Sender 1",
  smtpHost: "smtp.ethereal.email",
  smtpPort: 587,
  smtpSecure: false,
  smtpUser: "s1@ethereal.email",
  smtpPassEnc: "v1:x:y:z",
  createdAt: NOW,
  updatedAt: NOW,
};

function scheduledEmail(overrides: Partial<EmailForSend> = {}): EmailForSend {
  return {
    id: EMAIL_ID,
    userId: "user-1",
    status: "SCHEDULED",
    sequence: 1234,
    toEmail: "lead@example.com",
    subject: "Hi",
    body: "<p>x</p>",
    batchHourlyLimit: 50,
    sender,
    ...overrides,
  };
}

function job(attemptsMade = 0, attempts = 5, data: EmailJobData = { emailId: EMAIL_ID }) {
  const moveToDelayed = vi.fn<EmailJob["moveToDelayed"]>().mockResolvedValue(undefined);
  const updateData = vi.fn<EmailJob["updateData"]>().mockResolvedValue(undefined);
  const value: EmailJob = { id: EMAIL_ID, data, attemptsMade, opts: { attempts }, moveToDelayed, updateData };
  return { job: value, moveToDelayed, updateData };
}

interface SetupOptions {
  email?: EmailForSend | null;
  claimed?: boolean;
  sendError?: unknown;
  markSentError?: unknown;
  reservation?: Reservation;
}

// Fake repository, limiter and mailer whose every call is recorded, so each test can check what happened.
function setup(options: SetupOptions = {}) {
  const repo = {
    findEmailForSend: vi.fn<EmailRepository["findEmailForSend"]>().mockResolvedValue(
      options.email === undefined ? scheduledEmail() : options.email,
    ),
    reschedule: vi.fn<EmailRepository["reschedule"]>().mockResolvedValue(true),
    claimEmail: vi.fn<EmailRepository["claimEmail"]>().mockResolvedValue(options.claimed ?? true),
    markSent: options.markSentError
      ? vi.fn<EmailRepository["markSent"]>().mockRejectedValue(options.markSentError)
      : vi.fn<EmailRepository["markSent"]>().mockResolvedValue(true),
    releaseForRetry: vi.fn<EmailRepository["releaseForRetry"]>().mockResolvedValue(true),
    markFailed: vi.fn<EmailRepository["markFailed"]>().mockResolvedValue(true),
  };
  const rateLimiter = {
    reserve: vi.fn<RateLimiter["reserve"]>().mockResolvedValue(options.reservation ?? NOW_SLOT),
    refund: vi.fn<RateLimiter["refund"]>().mockResolvedValue(undefined),
  };
  const sendMail = options.sendError
    ? vi.fn<EmailProcessorDeps["sendMail"]>().mockRejectedValue(options.sendError)
    : vi.fn<EmailProcessorDeps["sendMail"]>().mockResolvedValue({
        messageId: `<${EMAIL_ID}@reachinbox.local>`,
        previewUrl: "https://ethereal.email/message/abc",
      });
  const indexEmail = vi.fn<EmailProcessorDeps["indexEmail"]>();
  const notifyRateLimited = vi.fn<EmailProcessorDeps["notifyRateLimited"]>();
  const process = createEmailProcessor({
    repo,
    rateLimiter,
    limits: LIMITS,
    sendMail,
    indexEmail,
    notifyRateLimited,
    logger: pino({ level: "silent" }),
    now: () => NOW,
  });
  return { repo, rateLimiter, sendMail, indexEmail, notifyRateLimited, process };
}

// An SMTP error shaped like nodemailer's.
function smtpError(message: string, fields: { responseCode?: number; code?: string }): Error {
  return Object.assign(new Error(message), fields);
}

describe("email worker processor: sending and idempotency", () => {
  it("claims, sends with a stable Message-ID, records SENT and indexes", async () => {
    const { repo, sendMail, indexEmail, process } = setup();

    const result = await process(job().job, TOKEN);

    expect(result).toEqual({
      outcome: "sent",
      messageId: `<${EMAIL_ID}@reachinbox.local>`,
      previewUrl: "https://ethereal.email/message/abc",
    });
    expect(repo.claimEmail).toHaveBeenCalledWith(EMAIL_ID);
    expect(sendMail).toHaveBeenCalledWith(sender, {
      to: "lead@example.com",
      subject: "Hi",
      html: "<p>x</p>",
      messageId: `<${EMAIL_ID}@reachinbox.local>`,
    });
    expect(repo.markSent).toHaveBeenCalledWith(EMAIL_ID, {
      messageId: `<${EMAIL_ID}@reachinbox.local>`,
      previewUrl: "https://ethereal.email/message/abc",
      sentAt: NOW,
    });
    expect(indexEmail).toHaveBeenCalledWith(EMAIL_ID);
  });

  it("skips without sending when the row no longer exists", async () => {
    const { repo, sendMail, rateLimiter, process } = setup({ email: null });
    expect(await process(job().job, TOKEN)).toEqual({ outcome: "skipped", reason: "not-found" });
    expect(rateLimiter.reserve).not.toHaveBeenCalled();
    expect(repo.claimEmail).not.toHaveBeenCalled();
    expect(sendMail).not.toHaveBeenCalled();
  });

  it.each(["SENT", "FAILED", "PROCESSING"] as const)("skips an email that is already %s (never resends)", async (status) => {
    const { repo, sendMail, rateLimiter, process } = setup({ email: scheduledEmail({ status }) });
    expect(await process(job().job, TOKEN)).toEqual({ outcome: "skipped", reason: `status-${status}` });
    expect(rateLimiter.reserve).not.toHaveBeenCalled(); // no slot taken for nothing
    expect(repo.claimEmail).not.toHaveBeenCalled();
    expect(sendMail).not.toHaveBeenCalled();
  });

  it("skips and refunds the slot when another worker wins the claim", async () => {
    const { sendMail, repo, rateLimiter, process } = setup({ claimed: false });
    expect(await process(job().job, TOKEN)).toEqual({ outcome: "skipped", reason: "claim-lost" });
    expect(rateLimiter.refund).toHaveBeenCalledWith("s1", WINDOW);
    expect(sendMail).not.toHaveBeenCalled();
    expect(repo.markSent).not.toHaveBeenCalled();
  });

  it("on a temporary error with attempts left: back to SCHEDULED, keep the slot, rethrow for retry", async () => {
    const err = smtpError("Connection timeout", { code: "ETIMEDOUT" });
    const { repo, rateLimiter, process } = setup({ sendError: err });

    await expect(process(job(0, 5).job, TOKEN)).rejects.toBe(err); // same error, so BullMQ applies backoff
    expect(repo.releaseForRetry).toHaveBeenCalledWith(EMAIL_ID, "Connection timeout");
    expect(repo.markFailed).not.toHaveBeenCalled();
    expect(rateLimiter.refund).not.toHaveBeenCalled(); // a timeout may have delivered it: keep counting it
  });

  it("treats a 4xx reply as temporary", async () => {
    const { repo, process } = setup({ sendError: smtpError("451 Try again later", { responseCode: 451 }) });
    await expect(process(job(1, 5).job, TOKEN)).rejects.toThrow("451");
    expect(repo.releaseForRetry).toHaveBeenCalled();
  });

  it("on the final attempt: marks FAILED and stops retrying", async () => {
    const { repo, process } = setup({ sendError: smtpError("Connection timeout", { code: "ETIMEDOUT" }) });

    await expect(process(job(4, 5).job, TOKEN)).rejects.toBeInstanceOf(UnrecoverableError); // 5th of 5
    expect(repo.markFailed).toHaveBeenCalledWith(EMAIL_ID, "Connection timeout");
    expect(repo.releaseForRetry).not.toHaveBeenCalled();
  });

  it.each([
    ["550 mailbox unavailable", { responseCode: 550 }],
    ["Invalid login", { code: "EAUTH" }],
  ])("fails a permanent error (%s) at once, refunds the slot, no retry", async (message, fields) => {
    const { repo, rateLimiter, process } = setup({ sendError: smtpError(message, fields) });
    await expect(process(job(0, 5).job, TOKEN)).rejects.toBeInstanceOf(UnrecoverableError);
    expect(repo.markFailed).toHaveBeenCalledWith(EMAIL_ID, message);
    expect(rateLimiter.refund).toHaveBeenCalledWith("s1", WINDOW);
    expect(repo.releaseForRetry).not.toHaveBeenCalled();
  });

  it("never resends when the send worked but saving SENT failed", async () => {
    const { repo, sendMail, process } = setup({ markSentError: new Error("database down") });

    await expect(process(job().job, TOKEN)).rejects.toBeInstanceOf(UnrecoverableError);
    expect(sendMail).toHaveBeenCalledTimes(1);
    expect(repo.releaseForRetry).not.toHaveBeenCalled(); // must not hand it back for another send
  });
});

describe("email worker processor: rate limiting with reserved slots", () => {
  it("uses the stricter of the env sender cap and the batch hourly limit", async () => {
    const low = setup({ email: scheduledEmail({ batchHourlyLimit: 10 }) });
    await low.process(job().job, TOKEN);
    expect(low.rateLimiter.reserve).toHaveBeenCalledWith("s1", 10, LIMITS.minGapMs);

    const high = setup({ email: scheduledEmail({ batchHourlyLimit: 5000 }) });
    await high.process(job().job, TOKEN);
    expect(high.rateLimiter.reserve).toHaveBeenCalledWith("s1", LIMITS.maxPerHourPerSender, LIMITS.minGapMs);
  });

  it("slot in the future: stores the reservation on the job, delays once to exactly that time, no claim", async () => {
    const sendAtMs = NOW.getTime() + 4000;
    const { repo, sendMail, notifyRateLimited, process } = setup({
      reservation: { ...NOW_SLOT, sendAtMs, waitMs: 4000 },
    });
    const { job: j, moveToDelayed, updateData } = job(2);

    await expect(process(j, TOKEN)).rejects.toBeInstanceOf(DelayedError); // not a failure: no attempt used
    expect(updateData).toHaveBeenCalledWith({ emailId: EMAIL_ID, reservation: { sendAtMs, window: WINDOW, attempt: 2 } });
    expect(moveToDelayed).toHaveBeenCalledWith(sendAtMs, TOKEN);
    expect(repo.reschedule).toHaveBeenCalledWith(EMAIL_ID, new Date(sendAtMs)); // >= 1 s: shown in the UI
    expect(repo.claimEmail).not.toHaveBeenCalled(); // row stays SCHEDULED for the next run
    expect(sendMail).not.toHaveBeenCalled();
    expect(notifyRateLimited).not.toHaveBeenCalled(); // just the min gap, not a full window
  });

  it("short gap waits are not written to the database", async () => {
    const { repo, process } = setup({ reservation: { ...NOW_SLOT, sendAtMs: NOW.getTime() + 300, waitMs: 300 } });
    await expect(process(job().job, TOKEN)).rejects.toBeInstanceOf(DelayedError);
    expect(repo.reschedule).not.toHaveBeenCalled();
  });

  it("woken for its own reservation: sends WITHOUT asking the limiter again (one delay per job)", async () => {
    const reservation = { sendAtMs: NOW.getTime() - 10, window: WINDOW + 1, attempt: 0 };
    const { rateLimiter, sendMail, process } = setup();
    const result = await process(job(0, 5, { emailId: EMAIL_ID, reservation }).job, TOKEN);
    expect(result.outcome).toBe("sent");
    expect(rateLimiter.reserve).not.toHaveBeenCalled();
    expect(sendMail).toHaveBeenCalledOnce();
  });

  it("woken too early for its reservation: goes back to sleep until the slot", async () => {
    const reservation = { sendAtMs: NOW.getTime() + 5000, window: WINDOW, attempt: 0 };
    const { rateLimiter, process } = setup();
    const { job: j, moveToDelayed } = job(0, 5, { emailId: EMAIL_ID, reservation });
    await expect(process(j, TOKEN)).rejects.toBeInstanceOf(DelayedError);
    expect(moveToDelayed).toHaveBeenCalledWith(reservation.sendAtMs, TOKEN);
    expect(rateLimiter.reserve).not.toHaveBeenCalled();
  });

  it("a reservation from an earlier attempt is ignored: a retry must get a new slot", async () => {
    const stale = { sendAtMs: NOW.getTime() - 60_000, window: WINDOW - 1, attempt: 0 };
    const { rateLimiter, process } = setup();
    await process(job(1, 5, { emailId: EMAIL_ID, reservation: stale }).job, TOKEN); // attempt 2 now
    expect(rateLimiter.reserve).toHaveBeenCalledOnce();
  });

  it("full window skipped: delayed to the next window, scheduledAt updated, owner alerted on Slack", async () => {
    const windowStartMs = Date.parse("2026-12-01T11:00:00.000Z");
    const { repo, indexEmail, notifyRateLimited, sendMail, process } = setup({
      reservation: { sendAtMs: windowStartMs, waitMs: windowStartMs - NOW.getTime(), window: WINDOW + 1, windowStartMs, capHit: true },
    });
    const { job: j, moveToDelayed } = job();

    await expect(process(j, TOKEN)).rejects.toBeInstanceOf(DelayedError);
    expect(repo.reschedule).toHaveBeenCalledWith(EMAIL_ID, new Date(windowStartMs));
    expect(moveToDelayed).toHaveBeenCalledWith(windowStartMs, TOKEN);
    expect(indexEmail).toHaveBeenCalledWith(EMAIL_ID);
    expect(sendMail).not.toHaveBeenCalled();
    expect(notifyRateLimited).toHaveBeenCalledWith({
      userId: "user-1",
      senderId: "s1",
      senderEmail: "s1@ethereal.email",
      hourlyLimit: 50,
      window: WINDOW, // the window that was full
      resumesAt: new Date(windowStartMs),
    });
  });
});
