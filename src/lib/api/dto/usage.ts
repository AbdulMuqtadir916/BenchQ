import { z } from "zod";
import { AiUseCaseSchema, type UsageSummary, type UsageTotals } from "@/lib/schemas/usage";

/** GET /api/admin/usage (backend/usage/summary.py): snake_case here, mapped to docs/02 §3.2 UsageSummary. */
const TotalsDto = z.object({
  calls: z.number().int(),
  failed_calls: z.number().int(),
  input_tokens: z.number().int(),
  output_tokens: z.number().int(),
  cache_read_tokens: z.number().int(),
  cache_write_tokens: z.number().int(),
  cost_micro_usd: z.number().int(),
});

export const UsageSummaryDto = z.object({
  period: z.object({ from: z.string(), to: z.string() }),
  firm_id: z.string().nullable(),
  ai: z.object({
    total: TotalsDto,
    by_use_case: z.array(TotalsDto.extend({ use_case: AiUseCaseSchema })),
    by_firm: z.array(TotalsDto.extend({ firm_id: z.string().nullable(), firm_name: z.string().nullable() })),
    by_model: z.array(TotalsDto.extend({ model_id: z.string() })),
    by_preset: z.array(TotalsDto.extend({ use_case: AiUseCaseSchema, preset_id: z.string(), preset_name: z.string(), version: z.number().int() })),
    by_day: z.array(TotalsDto.extend({ date: z.string() })),
  }),
  tailorings: z.object({ completed: z.number().int(), failed: z.number().int(), cost_per_completed_micro_usd: z.number().int().nullable() }),
  search: z.object({
    searches: z.number().int(),
    failed_searches: z.number().int(),
    captures: z.number().int(),
    found: z.number().int(),
    saved: z.number().int(),
    by_source: z.array(z.object({ source: z.string(), found: z.number().int(), saved: z.number().int(), skipped: z.number().int() })),
    by_firm: z.array(z.object({ firm_id: z.string(), firm_name: z.string(), searches: z.number().int(), found: z.number().int(), saved: z.number().int() })),
    titles_cost_micro_usd: z.number().int(),
  }),
});
type Dto = z.infer<typeof UsageSummaryDto>;

function totals(dto: z.infer<typeof TotalsDto>): UsageTotals {
  return {
    calls: dto.calls,
    failedCalls: dto.failed_calls,
    inputTokens: dto.input_tokens,
    outputTokens: dto.output_tokens,
    cacheReadTokens: dto.cache_read_tokens,
    cacheWriteTokens: dto.cache_write_tokens,
    costMicroUsd: dto.cost_micro_usd,
  };
}

export function toUsageSummary(dto: Dto): UsageSummary {
  return {
    period: dto.period,
    firmId: dto.firm_id,
    ai: {
      total: totals(dto.ai.total),
      byUseCase: dto.ai.by_use_case.map((row) => ({ useCase: row.use_case, ...totals(row) })),
      byFirm: dto.ai.by_firm.map((row) => ({ firmId: row.firm_id, firmName: row.firm_name, ...totals(row) })),
      byModel: dto.ai.by_model.map((row) => ({ modelId: row.model_id, ...totals(row) })),
      byPreset: dto.ai.by_preset.map((row) => ({ useCase: row.use_case, presetId: row.preset_id, presetName: row.preset_name, version: row.version, ...totals(row) })),
      byDay: dto.ai.by_day.map((row) => ({ date: row.date, ...totals(row) })),
    },
    tailorings: {
      completed: dto.tailorings.completed,
      failed: dto.tailorings.failed,
      costPerCompletedMicroUsd: dto.tailorings.cost_per_completed_micro_usd,
    },
    search: {
      searches: dto.search.searches,
      failedSearches: dto.search.failed_searches,
      captures: dto.search.captures,
      found: dto.search.found,
      saved: dto.search.saved,
      bySource: dto.search.by_source,
      byFirm: dto.search.by_firm.map((row) => ({ firmId: row.firm_id, firmName: row.firm_name, searches: row.searches, found: row.found, saved: row.saved })),
      titlesCostMicroUsd: dto.search.titles_cost_micro_usd,
    },
  };
}
