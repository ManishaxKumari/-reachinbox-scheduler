import type { Request, RequestHandler } from "express";
import rateLimit, { ipKeyGenerator } from "express-rate-limit";
import type { Redis } from "ioredis";
import { RedisStore } from "rate-limit-redis";
import { env } from "../config/env";

// HTTP abuse limits (login attempts, admin password guessing, schedule spam). Counters live in Redis,
// so the limit is shared by every API instance, like the email rate limits.

type RedisData = boolean | number | string;
type RedisReply = RedisData | RedisData[];

const isRedisData = (value: unknown): value is RedisData =>
  typeof value === "boolean" || typeof value === "number" || typeof value === "string";

// ioredis returns `unknown` for raw commands; check the shape instead of casting.
function toRedisReply(value: unknown): RedisReply {
  if (isRedisData(value)) return value;
  if (Array.isArray(value) && value.every(isRedisData)) return value;
  if (value === null) return 0;
  throw new Error(`Unexpected Redis reply for rate limiting: ${JSON.stringify(value)}`);
}

export interface LimiterOptions {
  name: string; // part of the Redis key, e.g. "auth"
  perMinute: number;
  key?: (req: Request) => string; // default: the client IP
  countOnlyFailures?: boolean; // e.g. wrong passwords: successful requests don't count
  redis: Redis;
}

export function createLimiter({ name, perMinute, key, countOnlyFailures = false, redis }: LimiterOptions): RequestHandler {
  return rateLimit({
    windowMs: 60_000,
    limit: perMinute,
    standardHeaders: "draft-8", // RateLimit-* headers tell clients how long to wait
    legacyHeaders: false,
    skipSuccessfulRequests: countOnlyFailures,
    // If Redis is down, let requests through rather than locking everyone out (the rest of the API
    // reports the outage on its own).
    passOnStoreError: true,
    // ipKeyGenerator groups IPv6 addresses by subnet, so one client can't dodge the limit by rotating addresses.
    keyGenerator: key ?? ((req) => ipKeyGenerator(req.ip ?? "unknown")),
    store: new RedisStore({
      prefix: `http-rl:${env.NODE_ENV}:${name}:`,
      sendCommand: async (command: string, ...args: string[]) => toRedisReply(await redis.call(command, ...args)),
    }),
    handler: (_req, res) => {
      res.status(429).json({ error: { code: "RATE_LIMITED", message: "Too many requests. Please wait a minute and try again." } });
    },
  });
}
