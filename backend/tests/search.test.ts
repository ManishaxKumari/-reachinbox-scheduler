import { errors } from "@elastic/elasticsearch";
import { describe, expect, it, vi } from "vitest";
import { type EmailForIndex, toSearchDoc, versionOf } from "../src/modules/search/documents";
import { buildSearchRequest, searchQuerySchema } from "../src/modules/search/query";
import { isRetryableEsError, withRetry } from "../src/modules/search/retry";

describe("search query params", () => {
  it("applies defaults and converts strings from the URL to numbers", () => {
    expect(searchQuerySchema.parse({ q: " lead " })).toEqual({ q: "lead", page: 1, pageSize: 20 });
    expect(searchQuerySchema.parse({ q: "x", page: "3", pageSize: "50" })).toEqual({ q: "x", page: 3, pageSize: 50 });
  });

  it("rejects an empty query, bad pages, and paging past Elasticsearch's 10,000 result window", () => {
    expect(searchQuerySchema.safeParse({ q: "  " }).success).toBe(false);
    expect(searchQuerySchema.safeParse({ q: "x", page: "0" }).success).toBe(false);
    expect(searchQuerySchema.safeParse({ q: "x", pageSize: "101" }).success).toBe(false);
    expect(searchQuerySchema.safeParse({ q: "x", page: "101", pageSize: "100" }).success).toBe(false);
    expect(searchQuerySchema.safeParse({ q: "x", page: "100", pageSize: "100" }).success).toBe(true);
  });
});

describe("buildSearchRequest", () => {
  const request = buildSearchRequest("user-1", { q: "quarterly lea", page: 3, pageSize: 10 });

  it("always filters by the user id", () => {
    expect(request.query?.bool?.filter).toEqual([{ term: { userId: "user-1" } }]);
  });

  it("searches subject, recipient and body with prefix matching on the last word", () => {
    expect(request.query?.bool?.must).toEqual([
      { multi_match: { query: "quarterly lea", type: "bool_prefix", fields: ["subject^3", "to^2", "body"] } },
    ]);
  });

  it("turns page/pageSize into from/size", () => {
    expect(request.from).toBe(20);
    expect(request.size).toBe(10);
    expect(request.track_total_hits).toBe(true);
  });
});

describe("toSearchDoc", () => {
  const updatedAt = new Date("2026-12-01T10:00:05.123Z");
  const row: EmailForIndex = {
    id: "e1",
    batchId: "b1",
    userId: "u1",
    toEmail: "lead@example.com",
    status: "SENT",
    scheduledAt: new Date("2026-12-01T10:00:00.000Z"),
    sentAt: new Date("2026-12-01T10:00:04.000Z"),
    createdAt: new Date("2026-12-01T09:00:00.000Z"),
    updatedAt,
    version: 7,
    previewUrl: "https://ethereal.email/message/x",
    sender: { email: "s1@ethereal.email" },
    batch: { subject: "Hi", body: "<p>Body</p>" },
  };

  it("flattens the row (with batch subject/body) into the search document", () => {
    expect(toSearchDoc(row)).toEqual({
      emailId: "e1",
      batchId: "b1",
      userId: "u1",
      senderEmail: "s1@ethereal.email",
      to: "lead@example.com",
      subject: "Hi",
      body: "<p>Body</p>",
      status: "SENT",
      scheduledAt: "2026-12-01T10:00:00.000Z",
      sentAt: "2026-12-01T10:00:04.000Z",
      createdAt: "2026-12-01T09:00:00.000Z",
      previewUrl: "https://ethereal.email/message/x",
    });
  });

  it("uses the row's trigger-maintained version as the external version", () => {
    expect(versionOf(row)).toBe(7);
  });
});

describe("withRetry", () => {
  const noWait = vi.fn(async (_ms: number) => {});

  it("retries retryable errors up to the given delays, then succeeds", async () => {
    let calls = 0;
    const fn = vi.fn(async () => {
      calls++;
      if (calls < 3) throw new errors.ConnectionError("down");
      return "ok";
    });
    await expect(withRetry(fn, { delaysMs: [200, 1000], isRetryable: isRetryableEsError, sleep: noWait })).resolves.toBe("ok");
    expect(fn).toHaveBeenCalledTimes(3);
    expect(noWait.mock.calls.map(([ms]) => ms)).toEqual([200, 1000]);
  });

  it("gives up after the last delay and rethrows", async () => {
    const fn = vi.fn(async () => {
      throw new errors.TimeoutError("slow");
    });
    await expect(withRetry(fn, { delaysMs: [1, 1], isRetryable: isRetryableEsError, sleep: noWait })).rejects.toBeInstanceOf(
      errors.TimeoutError,
    );
    expect(fn).toHaveBeenCalledTimes(3);
  });

  it("does not retry errors that will not go away", async () => {
    const fn = vi.fn(async () => {
      throw new Error("bug");
    });
    await expect(withRetry(fn, { delaysMs: [1, 1], isRetryable: isRetryableEsError, sleep: noWait })).rejects.toThrow("bug");
    expect(fn).toHaveBeenCalledTimes(1);
  });
});
