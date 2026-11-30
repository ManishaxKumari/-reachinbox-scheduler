import type { Redis } from "ioredis";
import type { Logger } from "pino";
import { env } from "../../config/env";
import { logger } from "../../lib/logger";
import { findActiveWebhook, markWebhookGone } from "./connection";
import { isWebhookGone, postWebhookMessage } from "./slackApi";

// "Rate limit hit" alert to the user's Slack channel.
// Rules: never throws (a Slack problem must not affect the email job), skips silently when the user
// has no active connection, and posts at most ONE message per user, per sender, per rate-limit window,
// even when hundreds of jobs spill at the same moment across several workers.

export interface RateLimitAlert {
  userId: string; // owner of the email that spilled: their Slack gets the alert
  senderId: string;
  senderEmail: string;
  hourlyLimit: number;
  window: number; // rate-limit window number that is full
  resumesAt: Date; // start of the next window
}

// Escape the three characters Slack treats as markup in message text.
const slackEscape = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

// Pure: easy to unit test. `<!date^...>` makes Slack show the time in each reader's own time zone,
// with the ISO time as fallback for clients that can't.
export function buildLimitMessage(alert: RateLimitAlert): { text: string } {
  const unix = Math.floor(alert.resumesAt.getTime() / 1000);
  const resumes = `<!date^${unix}^{time} on {date_short}|${alert.resumesAt.toISOString()}>`;
  return {
    text:
      `:hourglass_flowing_sand: *Hourly sending limit reached* for \`${slackEscape(alert.senderEmail)}\` ` +
      `(${alert.hourlyLimit} emails per hour).\n` +
      `Remaining emails are still queued (nothing is dropped). Sending resumes at ${resumes}.`,
  };
}

export interface SlackNotifierDeps {
  findActiveWebhook: (userId: string) => Promise<{ webhookUrl: string } | null>;
  markWebhookGone: (userId: string) => Promise<void>;
  postWebhookMessage: (webhookUrl: string, message: { text: string }) => Promise<void>;
  // The only two Redis operations the notifier needs (a small interface: easy to fake in tests).
  dedupe: { claim: (key: string, ttlSeconds: number) => Promise<boolean>; release: (key: string) => Promise<void> };
  dedupeTtlSeconds: number;
  logger: Logger;
}

export const alertDedupeKey = (a: Pick<RateLimitAlert, "userId" | "senderId" | "window">) =>
  `slack:alert:${a.userId}:${a.senderId}:${a.window}`;

export function createSlackNotifier(deps: SlackNotifierDeps) {
  return async function notifySlackOnce(alert: RateLimitAlert): Promise<void> {
    const log = deps.logger.child({ userId: alert.userId, senderId: alert.senderId, window: alert.window });
    try {
      // Read the connection on every alert, so connect/disconnect takes effect immediately.
      const connection = await deps.findActiveWebhook(alert.userId);
      if (!connection) return; // not connected or disconnected: skip silently

      // SET NX = "set only if it does not exist": atomic, so exactly one caller wins per window.
      const key = alertDedupeKey(alert);
      if (!(await deps.dedupe.claim(key, deps.dedupeTtlSeconds))) return; // someone already alerted for this sender and window

      try {
        await deps.postWebhookMessage(connection.webhookUrl, buildLimitMessage(alert));
        log.info("Slack rate-limit alert sent");
      } catch (err) {
        await deps.dedupe.release(key); // let the next spill in this window try again
        if (isWebhookGone(err)) {
          await deps.markWebhookGone(alert.userId);
          log.warn({ err }, "Slack webhook is gone; connection marked as revoked");
        } else {
          log.warn({ err }, "Slack alert failed; will retry on the next spill");
        }
      }
    } catch (err) {
      log.warn({ err }, "Slack alert skipped because of an error");
    }
  };
}

export function defaultSlackNotifier(redis: Redis) {
  return createSlackNotifier({
    findActiveWebhook,
    markWebhookGone,
    postWebhookMessage,
    dedupe: {
      // SET key 1 EX ttl NX: "OK" only for the first caller; null when the key already exists.
      claim: async (key, ttlSeconds) => (await redis.set(key, "1", "EX", ttlSeconds, "NX")) === "OK",
      release: async (key) => {
        await redis.del(key);
      },
    },
    dedupeTtlSeconds: Math.ceil(env.RATE_LIMIT_WINDOW_MS / 1000), // = 3600 with the normal 1-hour window
    logger,
  });
}
