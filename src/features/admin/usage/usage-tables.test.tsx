import { describe, expect, it } from "vitest";
import { toUsageSummary } from "@/lib/api/dto/usage";
import { spendRows } from "./usage-tables";

const totals = { calls: 2, failed_calls: 0, input_tokens: 10, output_tokens: 5, cache_read_tokens: 0, cache_write_tokens: 0, cost_micro_usd: 300 };
const dto = {
  period: { from: "2026-11-01", to: "2026-11-27" },
  firm_id: null,
  ai: {
    total: totals,
    by_use_case: [{ use_case: "RESUME_TAILOR" as const, ...totals }],
    by_firm: [{ firm_id: "f1", firm_name: "Acme", ...totals }, { firm_id: null, firm_name: null, ...totals }],
    by_model: [{ model_id: "openai/gpt-6-luna", ...totals }],
    by_preset: [
      { use_case: "RESUME_TAILOR" as const, preset_id: "p1", preset_name: "Preset 1", version: 12, ...totals },
      { use_case: "PRESET_TEST" as const, preset_id: "p1", preset_name: "Preset 1", version: 12, ...totals },
    ],
    by_day: [{ date: "2026-11-27", ...totals }],
  },
  tailorings: { completed: 1, failed: 0, cost_per_completed_micro_usd: 300 },
  search: { searches: 0, failed_searches: 0, captures: 0, found: 0, saved: 0, by_source: [], by_firm: [], titles_cost_micro_usd: 0 },
};

describe("the usage page's tables", () => {
  it("maps the backend's summary to the contract's shape", () => {
    const summary = toUsageSummary(dto);
    expect(summary.ai.total.costMicroUsd).toBe(300);
    expect(summary.ai.byFirm[1]).toMatchObject({ firmId: null, firmName: null });
    expect(summary.tailorings.costPerCompletedMicroUsd).toBe(300);
  });

  it("gives every row its own id: one preset version used for real and in a test is two rows", () => {
    const rows = spendRows(toUsageSummary(dto).ai, (id, name) => (id ? name ?? "Unknown firm" : "Platform (no firm)"));
    const ids = rows.preset.map((row) => row.id);
    expect(new Set(ids).size).toBe(2);
    expect(rows.preset.map((row) => row.label)).toEqual(["Résumé tailoring · Preset 1 v12", "Preset tests · Preset 1 v12"]);
    expect(rows.firm.map((row) => row.label)).toEqual(["Acme", "Platform (no firm)"]);
  });
});
