import { describe, expect, it } from "vitest";
import { formatInZone, formatPostedAge, zoneLabel } from "./timezone";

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

describe("formatInZone (the Activity log's Date and time, decided 2026-12-01)", () => {
  const moment = "2026-11-28T18:12:00.000Z";

  it("writes the full date and time in IST, named IST", () => {
    expect(formatInZone(moment, "Asia/Kolkata")).toBe("28 Nov 2026, 11:42 PM IST");
  });

  it("writes it in another zone with that zone's short name, which follows daylight saving", () => {
    expect(formatInZone(moment, "America/New_York")).toBe("28 Nov 2026, 1:12 PM EST");
    expect(zoneLabel("2026-07-01T12:00:00.000Z", "America/New_York")).toBe("EDT");
  });
});
