import { DelayedError, type Job, UnrecoverableError, Worker } from "bullmq";
import type { Redis } from "ioredis";
import type { Logger } from "pino";
import { env } from "../config/env";
import { logger } from "../lib/logger";
import { type EmailRepository, emailRepository } from "../modules/emails/repository";
import { indexEmailInBackground } from "../modules/search/indexer";
import { messageIdFor, sendMail } from "../modules/senders/mailer";
import { describeError, isPermanentSmtpError } from "../modules/senders/smtpErrors";
import { defaultSlackNotifier, type RateLimitAlert } from "../modules/slack/notify";
import { EMAIL_QUEUE_NAME, type EmailJobData } from "./emailQueue";
import { createRateLimiter, type RateLimiter } from "./rateLimiter";

// Must be longer than the slowest possible send (~40 s of SMTP timeouts, see mailer.ts).
// While the process is alive BullMQ renews the lock every lockDuration/2; if the process dies,
// the lock expires and the job is treated as "stalled" and handed to another worker.
const LOCK_DURATION_MS = 60_000;

// A reserved slot this close to "now" counts as "send now" (avoids a pointless delay of a few ms).
const SEND_NOW_TOLERANCE_MS = 50;
// Only waits at least this long are written to the email's scheduledAt (so the Scheduled tab shows
// the real time); shorter gap waits would just be extra database writes.
const SHOW_DELAY_IN_UI_MS = 1000;

export type EmailJobResult =
  | { outcome: "sent"; messageId: string; previewUrl: string | null }
  | { outcome: "skipped"; reason: string };

// Only the parts of a BullMQ job the processor uses (lets tests pass a plain object).
export type EmailJob = Pick<Job<EmailJobData>, "id" | "data" | "attemptsMade" | "opts" | "moveToDelayed" | "updateData">;

export interface RateLimits {
  maxPerHourPerSender: number; // env MAX_EMAILS_PER_HOUR_PER_SENDER: hard cap per sending account
  minGapMs: number; // env MIN_DELAY_MS: minimum time between two sends of one sender
}

// Everything the processor talks to, passed in. The processor keeps no state of its own,
// so running many copies in parallel (concurrency) or in many processes is safe.
// The database steps the worker uses (reconcile queries are not its business).
export type WorkerRepository = Pick<
  EmailRepository,
  "findEmailForSend" | "reschedule" | "claimEmail" | "markSent" | "releaseForRetry" | "markFailed"
>;

export interface EmailProcessorDeps {
  repo: WorkerRepository;
  rateLimiter: RateLimiter;
  limits: RateLimits;
  sendMail: typeof sendMail;
  indexEmail: (emailId: string) => void;
  // Fire and forget: never awaited by the job and never throws (see slack/notify.ts).
  notifyRateLimited: (alert: RateLimitAlert) => void;
  logger: Logger;
  now: () => Date;
}

export function createEmailProcessor(deps: EmailProcessorDeps) {
  return async function processEmailJob(job: EmailJob, token?: string): Promise<EmailJobResult> {
    const { emailId } = job.data;
    const attempt = job.attemptsMade + 1; // attemptsMade = failed attempts so far
    const maxAttempts = job.opts.attempts ?? 1;
    const log = deps.logger.child({ emailId, jobId: job.id, attempt });

    // 1a. Load the email. Cheap early exit if it was already handled.
    const email = await deps.repo.findEmailForSend(emailId);
    if (!email) {
      log.warn("Email row not found; nothing to send");
      return { outcome: "skipped", reason: "not-found" };
    }
    if (email.status !== "SCHEDULED") {
      // SENT/FAILED: already finished. PROCESSING: another run claimed it, or a worker crashed
      // mid-send. We never resend a PROCESSING email; reconcile marks stale ones FAILED ("outcome unknown").
      log.warn({ status: email.status }, "Email is not SCHEDULED; skipping");
      return { outcome: "skipped", reason: `status-${email.status}` };
    }
    const senderId = email.sender.id;

    // 2. Rate limit: get a send slot (atomic in Redis, shared by every worker process).
    // Runs BEFORE the claim: a postponed job must leave the row SCHEDULED, or its next run would
    // find it PROCESSING and skip it forever. DelayedError tells BullMQ this is not a failure,
    // so no retry attempt is used up.
    let window: number; // the rate-limit window this send is counted in (needed for refunds)
    const reserved = job.data.reservation;
    const nowMs = deps.now().getTime();

    if (reserved && reserved.attempt === job.attemptsMade) {
      // Woken up for a slot reserved earlier in this same attempt: it is already counted, so don't
      // ask the limiter again (that is what keeps each job to a single delay).
      if (reserved.sendAtMs - nowMs > SEND_NOW_TOLERANCE_MS) {
        await job.moveToDelayed(reserved.sendAtMs, token); // woke too early: wait for the slot
        throw new DelayedError();
      }
      window = reserved.window;
    } else {
      // The effective cap is the stricter of the sender cap (env) and this batch's hourly limit.
      const hourlyLimit = Math.min(deps.limits.maxPerHourPerSender, email.batchHourlyLimit);
      const slot = await deps.rateLimiter.reserve(senderId, hourlyLimit, deps.limits.minGapMs);
      window = slot.window;

      if (slot.waitMs > SEND_NOW_TOLERANCE_MS) {
        // Remember the reservation on the job, then sleep until exactly that moment.
        await job.updateData({ emailId, reservation: { sendAtMs: slot.sendAtMs, window: slot.window, attempt: job.attemptsMade } });
        if (slot.waitMs >= SHOW_DELAY_IN_UI_MS) {
          await deps.repo.reschedule(emailId, new Date(slot.sendAtMs)); // Scheduled tab shows the real time
          deps.indexEmail(emailId);
        }
        if (slot.capHit) {
          // A full window was skipped: tell the owner on Slack (once per sender per window, see slack/notify.ts).
          deps.notifyRateLimited({
            userId: email.userId,
            senderId,
            senderEmail: email.sender.email,
            hourlyLimit,
            window: slot.window - 1,
            resumesAt: new Date(slot.windowStartMs),
          });
        }
        log.info({ senderId, hourlyLimit, sendAt: new Date(slot.sendAtMs).toISOString(), capHit: slot.capHit }, "Send slot reserved for later");
        await job.moveToDelayed(slot.sendAtMs, token);
        throw new DelayedError();
      }
    }

    // 1b. Claim (compare-and-set). Exactly one worker can win; everyone else stops here.
    const claimed = await deps.repo.claimEmail(emailId);
    if (!claimed) {
      await deps.rateLimiter.refund(senderId, window); // we took a slot but will not send
      log.warn("Claim lost: another worker owns this email");
      return { outcome: "skipped", reason: "claim-lost" };
    }

    // 3. Send. Only the SMTP call is inside this try: a failure here means "maybe retry".
    let sent: Awaited<ReturnType<typeof sendMail>>;
    try {
      sent = await deps.sendMail(email.sender, {
        to: email.toEmail,
        subject: email.subject,
        html: email.body,
        messageId: messageIdFor(emailId),
      });
    } catch (err) {
      const reason = describeError(err);
      const permanent = isPermanentSmtpError(err);
      if (permanent) {
        // The server rejected it outright, so nothing was sent: give the slot back.
        // Temporary errors keep the slot, because a timeout may still have delivered the message;
        // counting it is the safe side of the limit.
        await deps.rateLimiter.refund(senderId, window);
      }
      if (permanent || attempt >= maxAttempts) {
        await deps.repo.markFailed(emailId, reason);
        deps.indexEmail(emailId);
        log.error({ err, senderId }, "Email failed permanently");
        // UnrecoverableError tells BullMQ not to retry (matters for permanent errors before the last attempt).
        throw new UnrecoverableError(reason);
      }
      await deps.repo.releaseForRetry(emailId, reason); // back to SCHEDULED so the retry can claim it
      deps.indexEmail(emailId);
      log.warn({ err, senderId, maxAttempts }, "Send failed; BullMQ will retry with backoff");
      throw err; // BullMQ schedules the next attempt
    }

    // 4. Record success. From here on the SMTP server HAS accepted the email, so we must never
    // retry the send: if recording fails, stop the job instead of letting BullMQ resend.
    try {
      const recorded = await deps.repo.markSent(emailId, { ...sent, sentAt: deps.now() });
      if (!recorded) log.error("Sent, but the row was no longer PROCESSING");
    } catch (err) {
      log.fatal({ err, messageId: sent.messageId, previewUrl: sent.previewUrl }, "Sent but could not record SENT");
      throw new UnrecoverableError("Email was sent but its SENT status could not be saved");
    }
    deps.indexEmail(emailId); // fire and forget: search must never block or break sending

    log.info({ senderId, window, previewUrl: sent.previewUrl }, "Email sent");
    return { outcome: "sent", messageId: sent.messageId, previewUrl: sent.previewUrl };
  };
}

// `limiterRedis` is passed in so the caller owns it and can close it on shutdown.
// It also holds the Slack alert de-duplication keys.
export function defaultProcessorDeps(limiterRedis: Redis): EmailProcessorDeps {
  const notifySlackOnce = defaultSlackNotifier(limiterRedis);
  return {
    notifyRateLimited: (alert) => void notifySlackOnce(alert),
    repo: emailRepository,
    rateLimiter: createRateLimiter(limiterRedis, env.RATE_LIMIT_WINDOW_MS),
    limits: { maxPerHourPerSender: env.MAX_EMAILS_PER_HOUR_PER_SENDER, minGapMs: env.MIN_DELAY_MS },
    sendMail,
    indexEmail: indexEmailInBackground,
    logger,
    now: () => new Date(),
  };
}

export interface WorkerOptions {
  connection: Redis; // must be a "wait" connection (maxRetriesPerRequest: null); the caller closes it
  queueName?: string; // overridable so the integration test can use an isolated queue
  concurrency?: number;
}

export function createEmailWorker(
  deps: EmailProcessorDeps,
  { connection, queueName = EMAIL_QUEUE_NAME, concurrency = env.WORKER_CONCURRENCY }: WorkerOptions,
): Worker<EmailJobData, EmailJobResult> {
  const worker = new Worker<EmailJobData, EmailJobResult>(queueName, createEmailProcessor(deps), {
    connection, // workers must wait out Redis outages, not fail
    concurrency, // jobs processed in parallel by this one process
    lockDuration: LOCK_DURATION_MS,
  });

  // Without an "error" listener, a Redis hiccup becomes an unhandled 'error' event and crashes the process.
  worker.on("error", (err) => logger.error({ err }, "Worker error"));
  return worker;
}
