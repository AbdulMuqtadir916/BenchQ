import { describe, expect, it } from "vitest";
import { toUsageSummary } from "@/lib/api/dto/usage";
import { spendRows } from "./usage-tables";

const totals = { calls: 2, failed_calls: 0, input_tokens: 10, output_tokens: 5, cache_read_tokens: 0, cache_write_tokens: 0, cost_micro_usd: 300 };
const dto = {
  period: { from: "2026-11-01", to: "2026-11-27" },
  scope: "firms" as const,
  firm_id: null,
  ai: {
    total: totals,
    by_use_case: [{ use_case: "RESUME_TAILOR" as const, tested: null, ...totals }, { use_case: "PRESET_TEST" as const, tested: "resume_parse", ...totals }],
    by_firm: [{ firm_id: "f1", firm_name: "Acme", ...totals }, { firm_id: null, firm_name: null, ...totals }],
    by_model: [{ model_id: "openai/gpt-6-luna", ...totals }],
    by_preset: [
      { use_case: "RESUME_TAILOR" as const, preset_id: "p1", preset_name: "Preset 1", version: 12, ...totals },
      { use_case: "PRESET_TEST" as const, preset_id: "p1", preset_name: "Preset 1", version: 12, ...totals },
    ],
    by_day: [{ date: "2026-11-27", ...totals }],
  },
  firm_costs: [{ firm_id: "f1", firm_name: "Acme", resume_parse: 100, resume_tailor: 200, email_classify: 0, search_titles: 0, other: 0, total: 300 }],
  tailorings: { completed: 1, failed: 0, cost_per_completed_micro_usd: 300 },
  search: { searches: 0, failed_searches: 0, captures: 0, found: 0, saved: 0, by_source: [], by_firm: [], titles_cost_micro_usd: 0 },
};

describe("the usage page's tables", () => {
  it("maps the backend's summary to the contract's shape", () => {
    const summary = toUsageSummary(dto);
    expect(summary.ai.total.costMicroUsd).toBe(300);
    expect(summary.ai.byFirm[1]).toMatchObject({ firmId: null, firmName: null });
    expect(summary.tailorings?.costPerCompletedMicroUsd).toBe(300);
    expect(summary.firmCosts).toEqual([{ firmId: "f1", firmName: "Acme", resumeParse: 100, resumeTailor: 200, emailClassify: 0, searchTitles: 0, other: 0, total: 300 }]);
  });

  it("names each firm, and the cost charged to no firm as the platform's", () => {
    const rows = spendRows(toUsageSummary(dto).ai, (id, name) => (id ? name ?? "Unknown firm" : "Platform (no firm)"));
    expect(rows.firm.map((row) => row.label)).toEqual(["Acme", "Platform (no firm)"]);
    expect(new Set(rows.firm.map((row) => row.id)).size).toBe(2);
    expect(Object.keys(rows)).toEqual(["useCase", "firm", "model", "day"]);   // no preset table on the page
    expect(rows.useCase.map((row) => row.label)).toEqual(["Résumé tailoring", "Preset tests: Résumé parsing"]);
  });
});
