import { Redis } from "ioredis";
import { env } from "../config/env";

// BullMQ workers need `maxRetriesPerRequest: null`: they use blocking commands that must wait
// for Redis to come back instead of failing after a few retries. Same options for every connection.
export function createRedisConnection(): Redis {
  const connection = new Redis(env.REDIS_URL, { maxRetriesPerRequest: null });
  // Without an error listener ioredis prints "Unhandled error event" with a stack trace on every
  // failed reconnect. It keeps reconnecting by itself, so a one-line log is enough.
  connection.on("error", (err: Error) => {
    console.error(`Redis connection error: ${err.message}`);
  });
  return connection;
}

// Shared connection for normal commands (health check now, rate limiter later).
export const redis = createRedisConnection();
