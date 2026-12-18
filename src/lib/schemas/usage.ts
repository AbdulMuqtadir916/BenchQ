import { z } from "zod";

/** AI spend and search activity for a period (docs/02 §3.2 AiUsage, UsageSummary). Platform data, Super Admin only. */
export const AiUseCaseSchema = z.enum([
  "RESUME_TAILOR",
  "RESUME_PARSE",
  "SEARCH_TITLES",
  "EMAIL_CLASSIFY",
  "PRESET_TEST",
  "ADMIN_ASSISTANT",
  "AUTOFILL",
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

/** One client firm's AI cost for the period, by step, and its total (micro-dollars). */
export const FirmCostsSchema = z.object({
  firmId: z.string(),
  firmName: z.string(),
  resumeParse: z.number().int().nonnegative(),
  resumeTailor: z.number().int().nonnegative(),
  emailClassify: z.number().int().nonnegative(),
  searchTitles: z.number().int().nonnegative(),
  /** Any other use case charged to the firm (none today). */
  other: z.number().int().nonnegative(),
  total: z.number().int().nonnegative(),
});
export type FirmCosts = z.infer<typeof FirmCostsSchema>;

export const UsageScopeSchema = z.enum(["firms", "firm", "platform"]);
export type UsageScope = z.infer<typeof UsageScopeSchema>;

export const UsageSummarySchema = z.object({
  /** The IST days asked for, both included (S11). */
  period: z.object({ from: z.string(), to: z.string() }),
  /** firms: every client firm (platform cost left out); firm: one firm; platform: the platform's own cost only. */
  scope: UsageScopeSchema,
  /** The firm, for scope "firm"; null otherwise. */
  firmId: z.string().nullable(),
  ai: z.object({
    total: UsageTotalsSchema,
    /** `tested`: what a preset test tested (resume_parse, …); null for every other use case. */
    byUseCase: z.array(UsageTotalsSchema.extend({ useCase: AiUseCaseSchema, tested: z.string().nullable() })),
    /** firmId null: platform cost (preset tests, the assistant). */
    byFirm: z.array(UsageTotalsSchema.extend({ firmId: z.string().nullable(), firmName: z.string().nullable() })),
    byModel: z.array(UsageTotalsSchema.extend({ modelId: z.string() })),
    byPreset: z.array(UsageTotalsSchema.extend({ useCase: AiUseCaseSchema, presetId: z.string(), presetName: z.string(), version: z.number().int() })),
    byDay: z.array(UsageTotalsSchema.extend({ date: z.string() })),
  }),
  /** Every client firm's cost by step, for scope "firms"; null otherwise. */
  firmCosts: z.array(FirmCostsSchema).nullable(),
  /** Tailorings and searches are a firm's: null for scope "platform". */
  tailorings: z.object({
    completed: z.number().int().nonnegative(),
    failed: z.number().int().nonnegative(),
    /** Tailoring spend divided by completed tailorings; null when none completed. */
    costPerCompletedMicroUsd: z.number().int().nonnegative().nullable(),
  }).nullable(),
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
  }).nullable(),
});
export type UsageSummary = z.infer<typeof UsageSummarySchema>;
