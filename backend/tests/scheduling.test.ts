import { describe, expect, it } from "vitest";
import {
  chunk,
  computeBaseTime,
  computeDelayMs,
  pickRoundRobin,
  scheduledAtFor,
} from "../src/modules/emails/scheduling";

const NOW = new Date("2026-12-01T10:00:00.000Z");

describe("computeBaseTime", () => {
  it("uses startAt when it is in the future", () => {
    const startAt = new Date("2026-12-01T12:00:00.000Z");
    expect(computeBaseTime(startAt, NOW)).toEqual(startAt);
  });

  it("uses now when startAt is in the past", () => {
    const startAt = new Date("2026-11-30T08:00:00.000Z");
    expect(computeBaseTime(startAt, NOW)).toEqual(NOW);
  });

  it("uses startAt when it equals now", () => {
    expect(computeBaseTime(new Date(NOW), NOW)).toEqual(NOW);
  });
});

describe("scheduledAtFor", () => {
  it("spaces recipients by index * delayMs from the base time", () => {
    const times = [0, 1, 2, 3].map((i) => scheduledAtFor(NOW, i, 2000).toISOString());
    expect(times).toEqual([
      "2026-12-01T10:00:00.000Z",
      "2026-12-01T10:00:02.000Z",
      "2026-12-01T10:00:04.000Z",
      "2026-12-01T10:00:06.000Z",
    ]);
  });

  it("puts every recipient at the base time when delayMs is 0", () => {
    expect(scheduledAtFor(NOW, 999, 0)).toEqual(NOW);
  });

  it("handles large batches without drift (recipient 4999 at 1s spacing)", () => {
    expect(scheduledAtFor(NOW, 4999, 1000).toISOString()).toBe("2026-12-01T11:23:19.000Z");
  });
});

describe("computeDelayMs", () => {
  it("returns the time left until scheduledAt", () => {
    expect(computeDelayMs(new Date(NOW.getTime() + 60_000), NOW.getTime())).toBe(60_000);
  });

  it("returns 0 for an overdue time (never a negative delay)", () => {
    expect(computeDelayMs(new Date(NOW.getTime() - 5_000), NOW.getTime())).toBe(0);
  });
});

describe("pickRoundRobin", () => {
  it("cycles through the list in order", () => {
    const senders = ["s1", "s2", "s3"];
    expect([0, 1, 2, 3, 4, 5, 6].map((i) => pickRoundRobin(senders, i))).toEqual([
      "s1", "s2", "s3", "s1", "s2", "s3", "s1",
    ]);
  });

  it("throws on an empty list", () => {
    expect(() => pickRoundRobin([], 0)).toThrow();
  });
});

describe("chunk", () => {
  it("splits into equal parts with a shorter last part", () => {
    expect(chunk([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
  });

  it("returns no chunks for an empty list", () => {
    expect(chunk([], 500)).toEqual([]);
  });

  it("rejects a size below 1", () => {
    expect(() => chunk([1], 0)).toThrow();
  });
});
