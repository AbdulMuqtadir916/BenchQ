import type { UsageSummary } from "@/lib/schemas/usage";
import { UsageSummaryDto, toUsageSummary } from "./dto/usage";
import { http } from "./http";

export interface UsagePeriod {
  /** IST days, YYYY-MM-DD, both included. */
  from: string;
  to: string;
  /** Empty: every firm and the platform's own cost. */
  firmId: string;
}

/** /admin/usage: AI spend and search activity (docs/02 §3.2). Always the backend: there is no mock of it. */
export const usageApi = {
  summary: async ({ from, to, firmId }: UsagePeriod): Promise<UsageSummary> => {
    const params = new URLSearchParams({ from, to });
    if (firmId) params.set("firm", firmId);
    return toUsageSummary(await http.get(`/api/admin/usage?${params.toString()}`, UsageSummaryDto));
  },
};
