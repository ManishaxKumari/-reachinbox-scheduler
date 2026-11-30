import type { JobState } from "bullmq";
import type { Logger } from "pino";
import { env } from "../../config/env";
import { logger } from "../../lib/logger";
import { emailQueue } from "../../queue/emailQueue";
import { type EmailRepository, emailRepository, type ScheduledRef } from "./repository";
import { indexEmailInBackground } from "../search/indexer";
import { enqueueEmails } from "./service";

// Startup repair: makes Redis (jobs) agree with Postgres (the source of truth) after a crash,
// a Redis data loss, or an enqueue that failed after the batch was saved. Safe to run any number
// of times, from any number of API processes at once:
// - re-adding uses jobId = emailId, so adding a job that already exists is a no-op;
// - every database change is a conditional UPDATE.

export const OUTCOME_UNKNOWN_REASON =
  "Outcome unknown: the worker stopped while sending. Not retried, to avoid sending the email twice.";

export interface ReconcileDeps {
  repo: Pick<EmailRepository, "findScheduledPage" | "findStaleProcessingPage" | "markStaleFailed">;
  queue: {
    getJobState(jobId: string): Promise<JobState | "unknown">;
    remove(jobId: string): Promise<unknown>;
  };
  enqueue: (emails: readonly ScheduledRef[]) => Promise<void>;
  indexEmail: (emailId: string) => void; // keep search in sync when a row's status changes here
  logger: Logger;
  now: () => Date;
  staleAfterMs: number;
  pageSize: number;
}

export interface ReconcileReport {
  scheduledChecked: number;
  requeuedMissing: number; // SCHEDULED rows with no job at all
  requeuedFinished: number; // SCHEDULED rows whose old job was already completed/failed
  staleChecked: number;
  staleMarkedFailed: number;
  staleStillActive: number; // claimed long ago but a worker is still running the job: leave it
}

export async function reconcileEmails(deps: ReconcileDeps): Promise<ReconcileReport> {
  const report: ReconcileReport = {
    scheduledChecked: 0,
    requeuedMissing: 0,
    requeuedFinished: 0,
    staleChecked: 0,
    staleMarkedFailed: 0,
    staleStillActive: 0,
  };

  // (a) Every SCHEDULED email must have a live job (waiting, delayed, active...).
  let afterId: string | undefined;
  for (;;) {
    const page = await deps.repo.findScheduledPage(afterId, deps.pageSize);
    if (page.length === 0) break;

    const toEnqueue: ScheduledRef[] = [];
    for (const email of page) {
      const state = await deps.queue.getJobState(email.id);
      if (state === "unknown") {
        toEnqueue.push(email); // job lost (Redis flushed) or never added (crash after commit)
        report.requeuedMissing++;
      } else if (state === "completed" || state === "failed") {
        // An old finished job with this id would make the re-add a silent no-op, so remove it first.
        await deps.queue.remove(email.id);
        toEnqueue.push(email);
        report.requeuedFinished++;
      }
    }
    // Same jobId and delay = max(0, scheduledAt - now) as the original enqueue (see service.ts).
    await deps.enqueue(toEnqueue);

    report.scheduledChecked += page.length;
    afterId = page[page.length - 1]?.id;
    if (page.length < deps.pageSize) break;
  }

  // (b) PROCESSING for too long = a worker claimed it and then died. The SMTP server may or may not
  // have accepted the email, and we cannot tell. Sending again could deliver it twice, which breaks
  // the "never send twice" rule, so we mark it FAILED with an explanation instead of retrying.
  const updatedBefore = new Date(deps.now().getTime() - deps.staleAfterMs);
  afterId = undefined;
  for (;;) {
    const page = await deps.repo.findStaleProcessingPage(updatedBefore, afterId, deps.pageSize);
    if (page.length === 0) break;

    for (const { id } of page) {
      if ((await deps.queue.getJobState(id)) === "active") {
        report.staleStillActive++; // a live worker holds the lock: not abandoned
        continue;
      }
      if (await deps.repo.markStaleFailed(id, updatedBefore, OUTCOME_UNKNOWN_REASON)) {
        report.staleMarkedFailed++;
        deps.indexEmail(id);
      }
    }

    report.staleChecked += page.length;
    afterId = page[page.length - 1]?.id;
    if (page.length < deps.pageSize) break;
  }

  return report;
}

const PAGE_SIZE = 500;

export function defaultReconcileDeps(): ReconcileDeps {
  return {
    repo: emailRepository,
    queue: emailQueue,
    enqueue: enqueueEmails,
    indexEmail: indexEmailInBackground,
    logger,
    now: () => new Date(),
    staleAfterMs: env.RECONCILE_STALE_PROCESSING_MS,
    pageSize: PAGE_SIZE,
  };
}

// Called once when the API starts. Never throws: a failed repair is logged, and the next start retries it.
export async function runStartupReconcile(deps: ReconcileDeps = defaultReconcileDeps()): Promise<void> {
  const startedAt = Date.now();
  try {
    const report = await reconcileEmails(deps);
    deps.logger.info({ ...report, ms: Date.now() - startedAt }, "Startup reconcile finished");
  } catch (err) {
    deps.logger.error({ err }, "Startup reconcile failed; it will run again on the next start");
  }
}
