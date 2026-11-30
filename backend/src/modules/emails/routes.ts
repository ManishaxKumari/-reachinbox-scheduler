import { Router } from "express";
import { env } from "../../config/env";
import { ipKeyGenerator } from "express-rate-limit";
import { createLimiter } from "../../lib/httpRateLimit";
import { redis } from "../../lib/redis";
import { getUserId } from "../auth/requireAuth";
import { type EmailListResponse, listEmails, listEmailsQuerySchema } from "./list";
import { buildScheduleEmailsSchema, idempotencyKeySchema } from "./schema";
import { scheduleBatch } from "./service";

const scheduleEmailsSchema = buildScheduleEmailsSchema(env.MAX_BATCH_SIZE);

// HTTP status per outcome; the body has the same { batchId, total } shape in every case.
const STATUS_BY_OUTCOME = {
  created: 201, // new batch, all jobs queued
  replayed: 200, // same Idempotency-Key as an earlier request: returns that batch
  queueFailed: 202, // saved, some jobs missing: retrying with the same key (or reconcile) adds them
} as const;

export const emailsRouter = Router();

// Per user (this router runs after requireAuth), so one account can't flood the queue.
const scheduleLimiter = createLimiter({
  name: "schedule",
  perMinute: env.SCHEDULE_RATE_LIMIT_PER_MIN,
  key: (req) => req.userId ?? ipKeyGenerator(req.ip ?? "unknown"),
  redis,
});

// GET /api/emails?status=scheduled|sent&page=1&pageSize=20
emailsRouter.get("/", async (req, res) => {
  const query = listEmailsQuerySchema.parse(req.query); // ZodError -> 400
  const body: EmailListResponse = await listEmails(getUserId(req), query);
  res.json(body);
});

emailsRouter.post("/schedule", scheduleLimiter, async (req, res) => {
  // parse() throws a ZodError on bad input; the central error handler turns it into a 400.
  const input = scheduleEmailsSchema.parse(req.body);
  const idempotencyKey = idempotencyKeySchema.parse(req.header("Idempotency-Key"));

  const result = await scheduleBatch(getUserId(req), input, idempotencyKey);
  res.status(STATUS_BY_OUTCOME[result.outcome]).json({ batchId: result.batchId, total: result.total });
});
