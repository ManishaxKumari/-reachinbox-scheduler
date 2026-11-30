import { createBullBoard } from "@bull-board/api";
import { BullMQAdapter } from "@bull-board/api/bullMQAdapter";
import { ExpressAdapter } from "@bull-board/express";
import type { Router } from "express";
import { env } from "../../config/env";
import { basicAuth } from "../../lib/basicAuth";
import { emailQueue } from "../../queue/emailQueue";

export const BULL_BOARD_PATH = "/admin/queues";

// Live dashboard of the email-send queue: delayed, waiting, active, completed, failed counts and job details.
export function createBullBoardRouter(): Router {
  const serverAdapter = new ExpressAdapter();
  serverAdapter.setBasePath(BULL_BOARD_PATH); // the UI builds its links and API calls from this path

  createBullBoard({
    // Read-only on purpose: the UI's "remove", "clean" and "promote" buttons would bypass our rules.
    // For example, removing a delayed job means its email is never sent (until the next reconcile).
    // Watching is all the dashboard is for; changes go through the API.
    queues: [new BullMQAdapter(emailQueue, { readOnlyMode: true })],
    serverAdapter,
  });

  return serverAdapter.getRouter();
}

// Credentials come from env (validated in env.ts: password at least 12 characters).
export const bullBoardAuth = basicAuth({ user: env.BULL_BOARD_USER, pass: env.BULL_BOARD_PASS }, "Bull Board");
