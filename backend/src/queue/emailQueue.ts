import { Queue, type JobsOptions } from "bullmq";
import { env } from "../config/env";
import { createRedisConnection } from "../lib/redis";

export const EMAIL_QUEUE_NAME = "email-send";
export const EMAIL_JOB_NAME = "send";

// The job carries only the email id. The worker reads everything else from Postgres,
// so the database stays the single source of truth (e.g. a spilled scheduledAt).
export interface EmailJobData {
  emailId: string;
  // Set by the worker when the rate limiter gave this job a send slot in the future (see worker.ts).
  // `attempt` ties it to one BullMQ attempt, so a retry after a failure must reserve a new slot.
  reservation?: { sendAtMs: number; window: number; attempt: number };
}

export const emailJobOptions: JobsOptions = {
  attempts: env.EMAIL_MAX_ATTEMPTS,
  backoff: { type: "exponential", delay: env.EMAIL_BACKOFF_MS }, // 30s, 60s, 120s, ...
  // Keep finished jobs for a day (max 5000) so Bull Board shows recent history, then let Redis free them.
  removeOnComplete: { age: 24 * 60 * 60, count: 5000 },
  // Keep failed jobs until someone looks at them.
  removeOnFail: false,
};

// BullMQ does not close a connection it was given, so it is exported for the API's shutdown.
export const emailQueueConnection = createRedisConnection("failFast");

export const emailQueue = new Queue<EmailJobData>(EMAIL_QUEUE_NAME, {
  connection: emailQueueConnection,
  defaultJobOptions: emailJobOptions,
});
