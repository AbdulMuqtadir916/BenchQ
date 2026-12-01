import { describe, expect, it } from "vitest";
import { formatInZone, zoneLabel } from "./timezone";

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
