import { describe, expect, it } from "vitest";
import { parseRecipients } from "./recipients";
import { type ComposeForm, serverErrorsToFields, toLocalInputValue, validateCompose } from "./validateCompose";

describe("parseRecipients", () => {
  it("picks addresses out of a CSV with a header and name columns", () => {
    const csv = 'name,email,company\n"Lovelace, Ada",ada@example.com,Analytical\nAlan Turing,ALAN@turing.example,Bletchley\n';
    expect(parseRecipients(csv)).toEqual({ valid: ["ada@example.com", "alan@turing.example"], invalid: [], duplicates: 0 });
  });

  it("handles one-per-line, semicolons, spaces and 'Name <address>'", () => {
    const text = "a@x.com\nb@x.com; c@x.com d@x.com\nGrace Hopper <grace@navy.example>";
    expect(parseRecipients(text).valid).toEqual(["a@x.com", "b@x.com", "c@x.com", "d@x.com", "grace@navy.example"]);
  });

  it("removes duplicates case-insensitively, keeping the first-seen order", () => {
    expect(parseRecipients("B@x.com\na@x.com\nb@X.com\nA@x.com")).toEqual({ valid: ["b@x.com", "a@x.com"], invalid: [], duplicates: 2 });
  });

  it("reports things that look like addresses but aren't, and ignores plain words", () => {
    const result = parseRecipients("email\nnot-an-email\nmissing@tld\n@nouser.com\nok@fine.io");
    expect(result.valid).toEqual(["ok@fine.io"]);
    expect(result.invalid).toEqual(["missing@tld", "@nouser.com"]);
  });

  it("returns nothing for an empty file", () => {
    expect(parseRecipients("")).toEqual({ valid: [], invalid: [], duplicates: 0 });
  });
});

describe("validateCompose", () => {
  const now = new Date(2026, 11, 1, 10, 0); // local time
  const valid: ComposeForm = {
    subject: "  Hello  ",
    body: "<p>Hi</p>",
    recipients: ["a@x.com", "b@x.com"],
    startAt: "2026-12-01T10:30",
    delaySeconds: "5",
    hourlyLimit: "100",
  };

  it("builds the API request: trimmed subject, UTC start time, delay in ms", () => {
    const { errors, request } = validateCompose(valid, now);
    expect(errors).toEqual({});
    expect(request).toEqual({
      subject: "Hello",
      body: "<p>Hi</p>",
      recipients: ["a@x.com", "b@x.com"],
      startAt: new Date(2026, 11, 1, 10, 30).toISOString(),
      delayMs: 5000,
      hourlyLimit: 100,
    });
  });

  it.each<[keyof ComposeForm, string | string[]]>([
    ["subject", "   "],
    ["body", ""],
    ["recipients", []],
    ["startAt", ""],
    ["startAt", "2026-12-01T09:00"], // an hour ago
    ["delaySeconds", "-1"],
    ["delaySeconds", "1.5"],
    ["delaySeconds", "90000"],
    ["hourlyLimit", "0"],
    ["hourlyLimit", "abc"],
  ])("rejects %s = %j and returns no request", (field, value) => {
    const { errors, request } = validateCompose({ ...valid, [field]: value }, now);
    expect(errors[field]).toBeTruthy();
    expect(request).toBeNull();
  });

  it("accepts a start time up to a minute in the past (typed 'now' a moment ago)", () => {
    expect(validateCompose({ ...valid, startAt: "2026-12-01T09:59" }, now).errors.startAt).toBeUndefined();
  });

  it("caps the batch at 5000 recipients", () => {
    const many = Array.from({ length: 5001 }, (_, i) => `l${i}@x.com`);
    expect(validateCompose({ ...valid, recipients: many }, now).errors.recipients).toMatch(/limit is 5,000/);
  });
});

describe("helpers", () => {
  it("formats a date for datetime-local in local time", () => {
    expect(toLocalInputValue(new Date(2026, 0, 5, 9, 7))).toBe("2026-01-05T09:07");
  });

  it("maps server validation paths to form fields", () => {
    expect(
      serverErrorsToFields([
        { path: "recipients.3", message: "Invalid email address" },
        { path: "delayMs", message: "Too big" },
        { path: "unknown", message: "x" },
      ]),
    ).toEqual({ recipients: "Invalid email address", delaySeconds: "Too big" });
  });
});
