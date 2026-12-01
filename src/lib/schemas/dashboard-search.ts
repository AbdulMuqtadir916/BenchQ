import { z } from "zod";

/** Dashboard tabs, time window and activity drill-down are shareable URL state. */
export const DashboardSearch = z.object({
  view: z.enum(["finance", "activity"]).catch("finance"),
  period: z.enum(["1d", "7d", "30d", "90d"]).catch("30d"),
  manager: z.string().catch(""),
  bde: z.string().catch(""),
  /** "Needs attention": in one status for this many full days or more; blank is the default, 5 (lib/derive/stuck.ts). */
  stuck: z.string().regex(/^[1-9]\d{0,3}$/).refine((days) => Number(days) <= 3650).catch(""),
});

export type DashboardSearchState = z.infer<typeof DashboardSearch>;
