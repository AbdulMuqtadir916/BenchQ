"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { usageApi, type UsagePeriod } from "@/lib/api/usage";
import { queryKeys } from "@/lib/query/keys";

/**
 * /admin/usage: the period's AI spend and search activity. `null` (a custom range not yet complete) reads nothing; a
 * new period keeps the last one on screen until it loads.
 */
export const useUsage = (period: UsagePeriod | null) => useQuery({
  queryKey: queryKeys.platform.usage(period?.from ?? "", period?.to ?? "", period?.firmId ?? ""),
  queryFn: () => usageApi.summary(period as UsagePeriod),
  enabled: period !== null,
  placeholderData: keepPreviousData,
});
