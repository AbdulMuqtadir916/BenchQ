import type { UsageSummary } from "@/lib/schemas/usage";
import { toBackendId } from "./dto/demo-ids";
import { UsageSummaryDto, toUsageSummary } from "./dto/usage";
import { http } from "./http";

export interface UsagePeriod {
  /** IST days, YYYY-MM-DD, both included. */
  from: string;
  to: string;
  /** Empty: every client firm; PLATFORM: the platform's own cost; else one firm's frontend id. */
  firmId: string;
}

/** The firm choice that means the platform's own cost (preset tests, the admin assistant), not a firm. */
export const PLATFORM = "platform";

/** /admin/usage: AI spend and search activity (docs/02 §3.2). Always the backend: there is no mock of it. */
export const usageApi = {
  summary: async ({ from, to, firmId }: UsagePeriod): Promise<UsageSummary> => {
    const params = new URLSearchParams({ from, to });
    if (firmId === PLATFORM) params.set("scope", "platform");
    else if (firmId) params.set("firm", toBackendId(firmId));     // the firm list hands out frontend ids (dto/demo-ids)
    return toUsageSummary(await http.get(`/api/admin/usage?${params.toString()}`, UsageSummaryDto));
  },
};
