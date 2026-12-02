import { afterEach, describe, expect, it, vi } from "vitest";
import demoIds from "./dto/demo-ids.json";
import { http } from "./http";
import { PLATFORM, usageApi } from "./usage";

const [fixtureId, backendId] = Object.entries(demoIds as Record<string, string>)[0];
const totals = { calls: 0, failed_calls: 0, input_tokens: 0, output_tokens: 0, cache_read_tokens: 0, cache_write_tokens: 0, cost_micro_usd: 0 };
const reply = {
  period: { from: "2026-11-01", to: "2026-11-27" }, scope: "firm", firm_id: backendId, firm_costs: null,
  ai: { total: totals, by_use_case: [], by_firm: [{ firm_id: backendId, firm_name: "Acme", ...totals }], by_model: [], by_preset: [], by_day: [] },
  tailorings: { completed: 0, failed: 0, cost_per_completed_micro_usd: null },
  search: { searches: 0, failed_searches: 0, captures: 0, found: 0, saved: 0, by_source: [], by_firm: [], titles_cost_micro_usd: 0 },
};

describe("the usage adapter", () => {
  afterEach(() => vi.restoreAllMocks());

  it("sends the backend's id for a firm the admin pages know by its frontend id, and maps it back", async () => {
    // Choosing a firm on /admin/usage sent the frontend id and the backend refused it (422), 2026-11-27.
    const get = vi.spyOn(http, "get").mockImplementation(async (_path, schema) => schema.parse(reply));
    const summary = await usageApi.summary({ from: "2026-11-01", to: "2026-11-27", firmId: fixtureId });
    expect(get.mock.calls[0][0]).toBe(`/api/admin/usage?from=2026-11-01&to=2026-11-27&firm=${backendId}`);
    expect(summary.firmId).toBe(fixtureId);
    expect(summary.ai.byFirm[0].firmId).toBe(fixtureId);
  });

  it("asks for the platform's own cost when the platform is chosen, never as a firm", async () => {
    const get = vi.spyOn(http, "get").mockImplementation(async (_path, schema) => schema.parse({ ...reply, scope: "platform", firm_id: null, tailorings: null, search: null }));
    const summary = await usageApi.summary({ from: "2026-11-01", to: "2026-11-27", firmId: PLATFORM });
    expect(get.mock.calls[0][0]).toBe("/api/admin/usage?from=2026-11-01&to=2026-11-27&scope=platform");
    expect(summary.scope).toBe("platform");
    expect(summary.tailorings).toBeNull();
  });
});
