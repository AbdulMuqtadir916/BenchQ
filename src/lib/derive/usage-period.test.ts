import { describe, expect, it } from "vitest";
import { formatCount, formatShare, formatTokens, formatUsd } from "@/lib/format/money";
import { usagePeriod } from "./usage-period";

// 2026-11-27 00:30 IST is still the 26th in UTC: every period counts IST days.
const NOW = new Date("2026-11-26T19:00:00Z");

describe("the usage page's periods (IST days, both ends included)", () => {
  it("reads today, the last 7 and 30 days, and the months on the IST calendar", () => {
    expect(usagePeriod("today", NOW)).toEqual({ from: "2026-11-27", to: "2026-11-27" });
    expect(usagePeriod("7d", NOW)).toEqual({ from: "2026-11-21", to: "2026-11-27" });
    expect(usagePeriod("30d", NOW)).toEqual({ from: "2026-10-29", to: "2026-11-27" });
    expect(usagePeriod("month", NOW)).toEqual({ from: "2026-11-01", to: "2026-11-27" });
    expect(usagePeriod("lastMonth", NOW)).toEqual({ from: "2026-10-01", to: "2026-10-31" });
    expect(usagePeriod("lastMonth", new Date("2026-03-10T06:00:00Z"))).toEqual({ from: "2026-02-01", to: "2026-02-28" });
  });

  it("takes a custom range only when both days are given in order", () => {
    expect(usagePeriod("custom", NOW, { from: "2026-11-01", to: "2026-11-15" })).toEqual({ from: "2026-11-01", to: "2026-11-15" });
    expect(usagePeriod("custom", NOW, { from: "2026-11-15", to: "2026-11-01" })).toBeNull();
    expect(usagePeriod("custom", NOW, { from: "2026-11-01", to: "" })).toBeNull();
  });
});

describe("money and counts", () => {
  it("shows AI cost with decimals that fit its size", () => {
    expect(formatUsd(0)).toBe("$0.00");
    expect(formatUsd(40)).toBe("<$0.0001");
    expect(formatUsd(7_800)).toBe("$0.0078");
    expect(formatUsd(51_800)).toBe("$0.052");
    expect(formatUsd(1_229_100)).toBe("$1.23");
  });

  it("formats counts, tokens and shares", () => {
    expect(formatCount(12345)).toBe("12,345");
    expect(formatTokens(1_276_007)).toBe("1.3M");
    expect(formatShare(1, 4)).toBe("25%");
    expect(formatShare(1, 0)).toBe("—");
  });
});
