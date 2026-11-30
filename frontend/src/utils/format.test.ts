import { describe, expect, it } from "vitest";
import { formatWhen, plural } from "./format";

describe("formatWhen", () => {
  const now = new Date(2026, 11, 3, 12, 0); // Thu 3 Dec 2026, local time
  const at = (d: number, h: number, m: number, y = 2026, mo = 11) => new Date(y, mo, d, h, m).toISOString();

  it("says Today / Tomorrow / Yesterday with the time", () => {
    expect(formatWhen(at(3, 14, 30), now, "en-GB")).toBe("Today, 14:30");
    expect(formatWhen(at(4, 9, 5), now, "en-GB")).toBe("Tomorrow, 09:05");
    expect(formatWhen(at(2, 18, 40), now, "en-GB")).toBe("Yesterday, 18:40");
  });

  it("uses a short date further away, and the year only when it differs", () => {
    expect(formatWhen(at(10, 8, 0), now, "en-GB")).toBe("Thu 10 Dec, 08:00");
    expect(formatWhen(at(5, 8, 0, 2027, 0), now, "en-GB")).toBe("Tue, 5 Jan 2027, 08:00"); // Intl adds the comma when a year is shown
  });

  it("shows a dash for an invalid date", () => {
    expect(formatWhen("not a date", now)).toBe("—");
  });
});

describe("plural", () => {
  it("picks singular or plural", () => {
    expect(plural(1, "email")).toBe("1 email");
    expect(plural(1200, "email")).toBe("1,200 emails");
    expect(plural(2, "email address", "email addresses")).toBe("2 email addresses");
  });
});
