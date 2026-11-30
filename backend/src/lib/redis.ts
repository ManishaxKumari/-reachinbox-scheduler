import { Redis } from "ioredis";
import { env } from "../config/env";
import { logger } from "./logger";

// Two kinds of connection:
// - "wait" (default): `maxRetriesPerRequest: null`. Required by BullMQ workers, whose blocking
//   commands must wait for Redis to come back instead of failing after a few retries.
// - "failFast": for the API's queue producer. If Redis is down, `queue.add` should fail within
//   seconds so the HTTP request can answer, instead of hanging until Redis returns.
export function createRedisConnection(mode: "wait" | "failFast" = "wait"): Redis {
  const connection = new Redis(env.REDIS_URL, {
    maxRetriesPerRequest: mode === "wait" ? null : 1,
  });
  // Without an error listener ioredis prints "Unhandled error event" with a stack trace on every
  // failed reconnect. It keeps reconnecting by itself, so a one-line log is enough.
  connection.on("error", (err: Error) => {
    // Log the whole error: on refused connections ioredis raises an AggregateError whose own
    // message is empty; pino's error serializer still records its type and code (e.g. ECONNREFUSED).
    logger.error({ err }, "Redis connection error");
  });
  return connection;
}

// Shared connection for normal commands (health check now, rate limiter later).
export const redis = createRedisConnection();
