import { Router } from "express";
import { env } from "../../config/env";
import { getUserId, requireUser } from "../auth/currentUser";
import { buildScheduleEmailsSchema, idempotencyKeySchema } from "./schema";
import { scheduleBatch } from "./service";

const scheduleEmailsSchema = buildScheduleEmailsSchema(env.MAX_BATCH_SIZE);

// HTTP status per outcome; the body has the same { batchId, total } shape in every case.
const STATUS_BY_OUTCOME = {
  created: 201, // new batch, all jobs queued
  replayed: 200, // same Idempotency-Key as an earlier request: returns that batch
  queueFailed: 202, // accepted and saved; jobs will be added by reconcile
} as const;

export const emailsRouter = Router();

emailsRouter.post("/schedule", requireUser, async (req, res) => {
  // parse() throws a ZodError on bad input; the central error handler turns it into a 400.
  const input = scheduleEmailsSchema.parse(req.body);
  const idempotencyKey = idempotencyKeySchema.parse(req.header("Idempotency-Key"));

  const result = await scheduleBatch(getUserId(req), input, idempotencyKey);
  res.status(STATUS_BY_OUTCOME[result.outcome]).json({ batchId: result.batchId, total: result.total });
});
