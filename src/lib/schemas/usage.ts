import { z } from "zod";

/** AI spend and search activity for a period (docs/02 §3.2 AiUsage, UsageSummary). Platform data, Super Admin only. */
export const AiUseCaseSchema = z.enum([
  "RESUME_TAILOR",
  "RESUME_PARSE",
  "SEARCH_TITLES",
  "EMAIL_CLASSIFY",
  "PRESET_TEST",
  "ADMIN_ASSISTANT",
  "OTHER",
]);
export type AiUseCase = z.infer<typeof AiUseCaseSchema>;

export const UsageTotalsSchema = z.object({
  calls: z.number().int().nonnegative(),
  failedCalls: z.number().int().nonnegative(),
  inputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
  cacheReadTokens: z.number().int().nonnegative(),
  cacheWriteTokens: z.number().int().nonnegative(),
  /** Whole micro-US-dollars (1 USD = 1,000,000), so sums never drift (S3). */
  costMicroUsd: z.number().int().nonnegative(),
});
export type UsageTotals = z.infer<typeof UsageTotalsSchema>;

export const UsageSummarySchema = z.object({
  /** The IST days asked for, both included (S11). */
  period: z.object({ from: z.string(), to: z.string() }),
  /** null: every firm and the platform's own cost. */
  firmId: z.string().nullable(),
  ai: z.object({
    total: UsageTotalsSchema,
    byUseCase: z.array(UsageTotalsSchema.extend({ useCase: AiUseCaseSchema })),
    /** firmId null: platform cost (preset tests, the assistant). */
    byFirm: z.array(UsageTotalsSchema.extend({ firmId: z.string().nullable(), firmName: z.string().nullable() })),
    byModel: z.array(UsageTotalsSchema.extend({ modelId: z.string() })),
    byPreset: z.array(UsageTotalsSchema.extend({ useCase: AiUseCaseSchema, presetId: z.string(), presetName: z.string(), version: z.number().int() })),
    byDay: z.array(UsageTotalsSchema.extend({ date: z.string() })),
  }),
  tailorings: z.object({
    completed: z.number().int().nonnegative(),
    failed: z.number().int().nonnegative(),
    /** Tailoring spend divided by completed tailorings; null when none completed. */
    costPerCompletedMicroUsd: z.number().int().nonnegative().nullable(),
  }),
  search: z.object({
    searches: z.number().int().nonnegative(),
    failedSearches: z.number().int().nonnegative(),
    captures: z.number().int().nonnegative(),
    found: z.number().int().nonnegative(),
    saved: z.number().int().nonnegative(),
    bySource: z.array(z.object({ source: z.string(), found: z.number().int(), saved: z.number().int(), skipped: z.number().int() })),
    byFirm: z.array(z.object({ firmId: z.string(), firmName: z.string(), searches: z.number().int(), found: z.number().int(), saved: z.number().int() })),
    /** The AI search titles: search's only cost today (no paid source). */
    titlesCostMicroUsd: z.number().int().nonnegative(),
  }),
});
export type UsageSummary = z.infer<typeof UsageSummarySchema>;
