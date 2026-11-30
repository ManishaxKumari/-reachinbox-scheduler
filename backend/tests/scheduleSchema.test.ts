import { describe, expect, it } from "vitest";
import { buildScheduleEmailsSchema } from "../src/modules/emails/schema";

const MAX = 5000;
const schema = buildScheduleEmailsSchema(MAX);

const valid = {
  subject: "Hello",
  body: "<p>Hi there</p>",
  recipients: ["a@example.com", "b@example.com"],
  startAt: "2026-12-01T10:00:00Z",
  delayMs: 2000,
  hourlyLimit: 100,
};

// Returns the dotted paths of every validation error, e.g. ["recipients.1"].
function errorPaths(input: unknown): string[] {
  const result = schema.safeParse(input);
  if (result.success) return [];
  return result.error.issues.map((issue) => issue.path.join("."));
}

describe("schedule emails schema", () => {
  it("accepts a valid request and turns startAt into a Date", () => {
    const parsed = schema.parse(valid);
    expect(parsed.startAt).toBeInstanceOf(Date);
    expect(parsed.startAt.toISOString()).toBe("2026-12-01T10:00:00.000Z");
  });

  it("converts a time zone offset to the right instant", () => {
    const parsed = schema.parse({ ...valid, startAt: "2026-12-01T10:00:00+05:30" });
    expect(parsed.startAt.toISOString()).toBe("2026-12-01T04:30:00.000Z");
  });

  it("trims, lowercases and de-duplicates recipients, keeping first-seen order", () => {
    const parsed = schema.parse({
      ...valid,
      recipients: ["  B@Example.com ", "a@example.com", "b@example.com", "A@EXAMPLE.COM"],
    });
    expect(parsed.recipients).toEqual(["b@example.com", "a@example.com"]);
  });

  it("rejects an invalid address and points at its index", () => {
    expect(errorPaths({ ...valid, recipients: ["ok@example.com", "not-an-email"] })).toEqual(["recipients.1"]);
  });

  it("rejects an empty recipient list", () => {
    expect(errorPaths({ ...valid, recipients: [] })).toEqual(["recipients"]);
  });

  it(`accepts exactly ${MAX} recipients and rejects ${MAX + 1}`, () => {
    const many = (n: number) => Array.from({ length: n }, (_, i) => `lead${i}@example.com`);
    expect(schema.safeParse({ ...valid, recipients: many(MAX) }).success).toBe(true);
    expect(errorPaths({ ...valid, recipients: many(MAX + 1) })).toEqual(["recipients"]);
  });

  it("rejects startAt without a time zone, and non-dates", () => {
    expect(errorPaths({ ...valid, startAt: "2026-12-01T10:00:00" })).toEqual(["startAt"]);
    expect(errorPaths({ ...valid, startAt: "tomorrow" })).toEqual(["startAt"]);
  });

  it("accepts a startAt in the past (the service starts it now instead)", () => {
    expect(schema.safeParse({ ...valid, startAt: "2020-01-01T00:00:00Z" }).success).toBe(true);
  });

  it("requires delayMs to be an integer >= 0", () => {
    expect(schema.safeParse({ ...valid, delayMs: 0 }).success).toBe(true);
    expect(errorPaths({ ...valid, delayMs: -1 })).toEqual(["delayMs"]);
    expect(errorPaths({ ...valid, delayMs: 1.5 })).toEqual(["delayMs"]);
    expect(errorPaths({ ...valid, delayMs: "2000" })).toEqual(["delayMs"]);
  });

  it("requires hourlyLimit to be an integer > 0", () => {
    expect(errorPaths({ ...valid, hourlyLimit: 0 })).toEqual(["hourlyLimit"]);
    expect(errorPaths({ ...valid, hourlyLimit: -5 })).toEqual(["hourlyLimit"]);
  });

  it("rejects a blank subject or body", () => {
    expect(errorPaths({ ...valid, subject: "   ", body: "" })).toEqual(["subject", "body"]);
  });

  it("reports every missing field at once", () => {
    expect(errorPaths({}).sort()).toEqual(
      ["body", "delayMs", "hourlyLimit", "recipients", "startAt", "subject"],
    );
  });
});
