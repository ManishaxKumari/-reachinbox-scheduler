import { describe, expect, it } from "vitest";
import { describeError, isPermanentSmtpError } from "../src/modules/senders/smtpErrors";

const withFields = (fields: object) => Object.assign(new Error("x"), fields);

describe("isPermanentSmtpError", () => {
  it.each([550, 535, 554])("treats SMTP %i as permanent", (responseCode) => {
    expect(isPermanentSmtpError(withFields({ responseCode }))).toBe(true);
  });

  it.each([421, 450, 451])("treats SMTP %i as temporary", (responseCode) => {
    expect(isPermanentSmtpError(withFields({ responseCode }))).toBe(false);
  });

  it("treats auth and envelope errors as permanent", () => {
    expect(isPermanentSmtpError(withFields({ code: "EAUTH" }))).toBe(true);
    expect(isPermanentSmtpError(withFields({ code: "EENVELOPE" }))).toBe(true);
  });

  it("treats network errors and unknown values as temporary", () => {
    expect(isPermanentSmtpError(withFields({ code: "ETIMEDOUT" }))).toBe(false);
    expect(isPermanentSmtpError(withFields({ code: "ECONNECTION" }))).toBe(false);
    expect(isPermanentSmtpError(new Error("plain"))).toBe(false);
    expect(isPermanentSmtpError("oops")).toBe(false);
    expect(isPermanentSmtpError(null)).toBe(false);
  });
});

describe("describeError", () => {
  it("uses the message and caps the length", () => {
    expect(describeError(new Error("boom"))).toBe("boom");
    expect(describeError("x".repeat(600))).toHaveLength(501);
  });
});
