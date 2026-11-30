import type { JobState } from "bullmq";
import pino from "pino";
import { describe, expect, it, vi } from "vitest";
import {
  OUTCOME_UNKNOWN_REASON,
  type ReconcileDeps,
  reconcileEmails,
  runStartupReconcile,
} from "../src/modules/emails/reconcile";
import type { ScheduledRef } from "../src/modules/emails/repository";

const NOW = new Date("2026-12-01T10:00:00.000Z");
const STALE_MS = 5 * 60_000;
type State = JobState | "unknown";

// In-memory fakes: rows sorted by id (like the real keyset query) and a map of job states.
function setup(scheduled: { id: string; state: State }[], processing: { id: string; state: State }[], pageSize = 2) {
  const states = new Map<string, State>([...scheduled, ...processing].map((r) => [r.id, r.state]));
  const scheduledRows: ScheduledRef[] = scheduled
    .map((r) => ({ id: r.id, scheduledAt: new Date(NOW.getTime() + 60_000) }))
    .sort((a, b) => a.id.localeCompare(b.id));
  const processingIds = processing.map((r) => r.id).sort();

  const page = <T extends { id: string }>(rows: T[], afterId: string | undefined, take: number): T[] =>
    rows.filter((r) => afterId === undefined || r.id > afterId).slice(0, take);

  const repo = {
    findScheduledPage: vi.fn<ReconcileDeps["repo"]["findScheduledPage"]>(async (afterId, take) => page(scheduledRows, afterId, take)),
    findStaleProcessingPage: vi.fn<ReconcileDeps["repo"]["findStaleProcessingPage"]>(async (_before, afterId, take) =>
      page(processingIds.map((id) => ({ id })), afterId, take),
    ),
    markStaleFailed: vi.fn<ReconcileDeps["repo"]["markStaleFailed"]>().mockResolvedValue(true),
  };
  const queue = {
    getJobState: vi.fn(async (id: string): Promise<State> => states.get(id) ?? "unknown"),
    remove: vi.fn(async (_id: string) => 1),
  };
  const enqueue = vi.fn<ReconcileDeps["enqueue"]>().mockResolvedValue(undefined);
  const indexEmail = vi.fn<ReconcileDeps["indexEmail"]>();
  const deps: ReconcileDeps = {
    repo,
    queue,
    enqueue,
    indexEmail,
    logger: pino({ level: "silent" }),
    now: () => NOW,
    staleAfterMs: STALE_MS,
    pageSize,
  };
  return { deps, repo, queue, enqueue, indexEmail };
}

const enqueuedIds = (enqueue: ReturnType<typeof setup>["enqueue"]) =>
  enqueue.mock.calls.flatMap(([emails]) => emails.map((e) => e.id)).sort();

describe("reconcile (a): SCHEDULED rows must have a live job", () => {
  it("re-adds missing jobs, replaces finished ones, leaves live ones alone, page by page", async () => {
    const { deps, queue, enqueue, repo } = setup(
      [
        { id: "a", state: "unknown" }, // lost
        { id: "b", state: "delayed" }, // fine
        { id: "c", state: "completed" }, // stale finished job blocks re-add
        { id: "d", state: "waiting" }, // fine
        { id: "e", state: "failed" }, // stale finished job blocks re-add
        { id: "f", state: "active" }, // being processed right now
      ],
      [],
    );

    const report = await reconcileEmails(deps);

    expect(enqueuedIds(enqueue)).toEqual(["a", "c", "e"]);
    expect(queue.remove.mock.calls.map(([id]) => id).sort()).toEqual(["c", "e"]);
    expect(report).toMatchObject({ scheduledChecked: 6, requeuedMissing: 1, requeuedFinished: 2 });
    // Pages of 2: cursor undefined, then "b", then "d" (and an empty 4th page is never needed).
    expect(repo.findScheduledPage.mock.calls.map(([afterId]) => afterId)).toEqual([undefined, "b", "d", "f"]);
  });

  it("passes the original scheduledAt so the delay stays max(0, scheduledAt - now)", async () => {
    const { deps, enqueue } = setup([{ id: "a", state: "unknown" }], []);
    await reconcileEmails(deps);
    expect(enqueue).toHaveBeenCalledWith([{ id: "a", scheduledAt: new Date(NOW.getTime() + 60_000) }]);
  });

  it("does nothing when everything already has a job (safe to run repeatedly)", async () => {
    const { deps, enqueue, queue } = setup([{ id: "a", state: "delayed" }], []);
    const report = await reconcileEmails(deps);
    expect(report.requeuedMissing + report.requeuedFinished).toBe(0);
    expect(queue.remove).not.toHaveBeenCalled();
    expect(enqueuedIds(enqueue)).toEqual([]);
  });
});

describe("reconcile (b): abandoned PROCESSING rows", () => {
  it("marks stale rows FAILED 'outcome unknown' (never resent), but skips ones a worker is still running", async () => {
    const { deps, repo, enqueue, indexEmail } = setup([], [
      { id: "p1", state: "unknown" },
      { id: "p2", state: "active" },
      { id: "p3", state: "completed" },
    ]);

    const report = await reconcileEmails(deps);

    const cutoff = new Date(NOW.getTime() - STALE_MS);
    expect(repo.findStaleProcessingPage).toHaveBeenCalledWith(cutoff, undefined, 2);
    expect(repo.markStaleFailed.mock.calls).toEqual([
      ["p1", cutoff, OUTCOME_UNKNOWN_REASON],
      ["p3", cutoff, OUTCOME_UNKNOWN_REASON],
    ]);
    expect(enqueuedIds(enqueue)).toEqual([]); // nothing re-sent
    expect(indexEmail.mock.calls.map(([id]) => id)).toEqual(["p1", "p3"]); // search shows the new FAILED status
    expect(report).toMatchObject({ staleChecked: 3, staleMarkedFailed: 2, staleStillActive: 1 });
  });
});

describe("runStartupReconcile", () => {
  it("logs and swallows errors so the API keeps running", async () => {
    const { deps, repo } = setup([], []);
    repo.findScheduledPage.mockRejectedValue(new Error("db down"));
    await expect(runStartupReconcile(deps)).resolves.toBeUndefined();
  });
});
