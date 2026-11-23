import { describe, expect, it } from "vitest";
import { formatPostedAge } from "./timezone";

describe("formatPostedAge", () => {
  const now = new Date("2026-11-23T14:30:00Z"); // 8 PM IST

  it("counts whole days and never rounds up", () => {
    // 3.6 days: rounding would say 4.
    expect(formatPostedAge("2026-11-20T00:00:00.000Z", now)).toBe("3 days ago");
  });

  it("says 1 day ago, not 1 days ago", () => {
    expect(formatPostedAge("2026-11-22T00:00:00.000Z", now)).toBe("1 day ago");
  });

  it("says today under a day, and for a date ahead of the clock", () => {
    expect(formatPostedAge("2026-11-23T00:00:00.000Z", now)).toBe("today");
    expect(formatPostedAge("2026-11-24T00:00:00.000Z", now)).toBe("today");
  });
});
