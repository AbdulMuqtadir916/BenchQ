import { describe, expect, it } from "vitest";
import { shownTab, usageTabs } from "./usage-tabs";

const search = { searches: 0, failedSearches: 0, captures: 0, found: 0, saved: 0, bySource: [], byFirm: [], titlesCostMicroUsd: 0 };
const month = { from: "2026-11-01", to: "2026-11-27" };

describe("the Usage page's tabs", () => {
  it("shows each firm's cost first for all firms, and every table a summary has", () => {
    const tabs = usageTabs({ scope: "firms", period: month, firmCosts: [], search });
    expect(tabs.map((tab) => tab.id)).toEqual(["firms", "use-case", "model", "day", "search"]);
  });

  it("leaves out by day for one day, each firm's cost for one firm, and job search for the platform", () => {
    expect(usageTabs({ scope: "firm", period: { from: "2026-11-27", to: "2026-11-27" }, firmCosts: null, search }).map((t) => t.id))
      .toEqual(["use-case", "model", "search"]);
    expect(usageTabs({ scope: "platform", period: month, firmCosts: null, search: null }).map((t) => t.id))
      .toEqual(["use-case", "model", "day"]);
  });

  it("shows the tab asked for, or the first when this summary hasn't it", () => {
    const platform = usageTabs({ scope: "platform", period: month, firmCosts: null, search: null });
    expect(shownTab(platform, "model")).toBe("model");
    expect(shownTab(platform, "search")).toBe("use-case");          // switched to Platform while on Job search
    expect(shownTab(platform, undefined)).toBe("use-case");
  });
});
