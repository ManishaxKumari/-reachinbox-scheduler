import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Redis } from "ioredis";

// The Lua source sits next to this file (the build copies it into dist/queue/).
const ACQUIRE_SCRIPT = readFileSync(join(__dirname, "rateLimit.lua"), "utf8");

// Refund = give a slot back when we know the email was NOT sent. Never lets the counter go below 0
// (the key may already have expired). Tiny, so it stays inline.
const REFUND_SCRIPT = `
local count = tonumber(redis.call('GET', KEYS[1]) or '0')
if count > 0 then return redis.call('DECR', KEYS[1]) end
return 0`;

export type AcquireResult =
  | { status: "allowed"; window: number } // code 0: slot taken in this window
  | { status: "tooSoon"; waitMs: number } // code 1: inside the minimum gap
  | { status: "hourlyCapHit"; window: number; nextWindowStartMs: number }; // code 2: window full

export interface RateLimiter {
  tryAcquire(senderId: string, hourlyLimit: number, minGapMs: number): Promise<AcquireResult>;
  refund(senderId: string, window: number): Promise<void>;
}

// Curly braces are a Redis "hash tag": in Redis Cluster both keys of a sender land on the same
// node, which a multi-key Lua script requires. On a single Redis they are just part of the name.
export const counterKeyPrefix = (senderId: string): string => `rl:{${senderId}}:`;
export const gapKey = (senderId: string): string => `gap:{${senderId}}`;

function parseAcquireReply(reply: unknown): [number, number, number] {
  if (Array.isArray(reply) && reply.length === 3) {
    const [code, waitMs, window] = reply;
    if (typeof code === "number" && typeof waitMs === "number" && typeof window === "number") {
      return [code, waitMs, window];
    }
  }
  throw new Error(`Unexpected rate limiter reply: ${JSON.stringify(reply)}`);
}

export function createRateLimiter(redis: Redis, windowMs: number): RateLimiter {
  return {
    async tryAcquire(senderId, hourlyLimit, minGapMs) {
      // EVAL sends the script each time; it is a few hundred bytes, so this stays simple.
      const reply = await redis.eval(
        ACQUIRE_SCRIPT,
        1,
        gapKey(senderId),
        counterKeyPrefix(senderId),
        hourlyLimit,
        minGapMs,
        windowMs,
      );
      const [code, waitMs, window] = parseAcquireReply(reply);
      switch (code) {
        case 0:
          return { status: "allowed", window };
        case 1:
          return { status: "tooSoon", waitMs };
        case 2:
          return { status: "hourlyCapHit", window, nextWindowStartMs: (window + 1) * windowMs };
        default:
          throw new Error(`Unknown rate limiter code ${code}`);
      }
    },

    async refund(senderId, window) {
      await redis.eval(REFUND_SCRIPT, 1, `${counterKeyPrefix(senderId)}${window}`);
    },
  };
}
