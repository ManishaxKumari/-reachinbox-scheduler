import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Redis } from "ioredis";

// The Lua source sits next to this file (the build copies it into dist/queue/).
const RESERVE_SCRIPT = readFileSync(join(__dirname, "rateLimit.lua"), "utf8");

// Refund = give a slot back when we know the email was NOT sent. Never lets the counter go below 0
// (the key may already have expired). Tiny, so it stays inline.
const REFUND_SCRIPT = `
local count = tonumber(redis.call('GET', KEYS[1]) or '0')
if count > 0 then return redis.call('DECR', KEYS[1]) end
return 0`;

export interface Reservation {
  sendAtMs: number; // when this email may go out (Redis clock)
  waitMs: number; // sendAtMs - now; 0 = send right away
  window: number; // the window the slot was counted in (for refunds)
  windowStartMs: number; // start of that window
  capHit: boolean; // a full window was skipped: the email spills to a later window
}

export interface RateLimiter {
  reserve(senderId: string, hourlyLimit: number, minGapMs: number): Promise<Reservation>;
  refund(senderId: string, window: number): Promise<void>;
}

// Curly braces are a Redis "hash tag": in Redis Cluster all keys of a sender land on the same node,
// which a multi-key Lua script requires. On a single Redis they are just part of the name.
export const counterKeyPrefix = (senderId: string): string => `rl:{${senderId}}:`;
export const nextSlotKey = (senderId: string): string => `next:{${senderId}}`;

function parseReply(reply: unknown): [number, number, number, number] {
  if (Array.isArray(reply) && reply.length === 4) {
    const [slot, window, now, capHit] = reply;
    if (typeof slot === "number" && typeof window === "number" && typeof now === "number" && typeof capHit === "number") {
      return [slot, window, now, capHit];
    }
  }
  throw new Error(`Unexpected rate limiter reply: ${JSON.stringify(reply)}`);
}

export function createRateLimiter(redis: Redis, windowMs: number): RateLimiter {
  return {
    async reserve(senderId, hourlyLimit, minGapMs) {
      // EVAL sends the script each time; it is a few hundred bytes, so this stays simple.
      const reply = await redis.eval(RESERVE_SCRIPT, 1, nextSlotKey(senderId), counterKeyPrefix(senderId), hourlyLimit, minGapMs, windowMs);
      const [slot, window, now, capHit] = parseReply(reply);
      return {
        sendAtMs: slot,
        waitMs: Math.max(0, slot - now),
        window,
        windowStartMs: window * windowMs,
        capHit: capHit === 1,
      };
    },

    async refund(senderId, window) {
      await redis.eval(REFUND_SCRIPT, 1, `${counterKeyPrefix(senderId)}${window}`);
    },
  };
}
