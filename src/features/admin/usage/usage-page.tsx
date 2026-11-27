"use client";

import { BarChart3, Coins, FileCheck2, Search, Sparkles } from "lucide-react";
import { z } from "zod";
import { ErrorState } from "@/components/app/error-state";
import { PageHeader } from "@/components/app/page-header";
import { StatCard } from "@/components/app/stat-card";
import { SectionCard } from "@/components/ui/section-card";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/cn";
import { USAGE_RANGES, usagePeriod, type UsageRange } from "@/lib/derive/usage-period";
import { formatCount, formatUsd } from "@/lib/format/money";
import { useNow } from "@/lib/hooks/use-now";
import { usePlatformFirms } from "@/lib/hooks/use-platform";
import { useUsage } from "@/lib/hooks/use-usage";
import { useUrlState } from "@/lib/routes/use-url-state";
import type { UsageSummary } from "@/lib/schemas/usage";
import { UsageFilters, type UsageQuery } from "./usage-filters";
import { SearchSourceTable, SpendTable, spendRows, type SpendRow } from "./usage-tables";

const QUERY = z.object({
  range: z.enum(Object.keys(USAGE_RANGES) as [UsageRange, ...UsageRange[]]).catch("month"),
  from: z.string().catch(""),
  to: z.string().catch(""),
  firm: z.string().catch(""),
  dayPage: z.coerce.number().int().min(1).catch(1),
});
const TILES = 4;

/**
 * /admin/usage (docs/04 §14.9b, docs/02 §3.2): the period's AI spend, split by use case, firm, model, preset version
 * and day, with totals; tailorings and their cost each; and job search activity. Every number is summed by the
 * backend from the call log, the runs and the searches (backend/usage/summary.py), never stored. Every label is read
 * from the numbers' own period and firm, so the numbers kept on screen while another period loads never sit under
 * the new period's name.
 */
export function UsagePage() {
  const now = useNow();
  const [query, setQuery] = useUrlState(QUERY);
  const period = usagePeriod(query.range, now, query);
  const usage = useUsage(period ? { ...period, firmId: query.firm } : null);
  const firms = usePlatformFirms();
  const setFilters = (patch: Partial<UsageQuery>) => setQuery({ ...patch, dayPage: 1 });

  return (
    <div className="bq-page space-y-4">
      <PageHeader title="Usage and costs" subtitle="AI spend and job search activity, from the AI call log. Periods are IST days." />
      <UsageFilters query={query} setQuery={setFilters} firms={firms.data ?? []} isPeriodValid={period !== null} />
      {period === null ? null : usage.isError && !usage.data ? (
        <ErrorState error={usage.error} onRetry={() => void usage.refetch()} />
      ) : !usage.data ? (
        <UsageSkeleton />
      ) : (
        <UsageReport
          data={usage.data}
          isUpdating={usage.isPlaceholderData}
          firmName={(id, name) => (id ? name ?? firms.data?.find((firm) => firm.id === id)?.name ?? "Unknown firm" : "Platform (no firm)")}
          dayPage={{ index: query.dayPage - 1, onChange: (index) => setQuery({ dayPage: index + 1 }) }}
        />
      )}
    </div>
  );
}

function UsageSkeleton() {
  return (
    <div className="space-y-4" aria-busy="true" aria-label="Loading usage">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">{Array.from({ length: TILES }, (_, tile) => <Skeleton key={tile} className="h-24 w-full" />)}</div>
      <Skeleton className="h-48 w-full" />
    </div>
  );
}

function UsageReport({ data, isUpdating, firmName, dayPage }: {
  data: UsageSummary;
  isUpdating: boolean;
  firmName: (id: string | null, name: string | null) => string;
  dayPage: { index: number; onChange: (index: number) => void };
}) {
  const { total } = data.ai;
  const rows = spendRows(data.ai, firmName);
  const window = `${data.period.from} to ${data.period.to} IST`;
  const table = (label: string, nameHeader: string, spend: SpendRow[], page?: typeof dayPage) => (
    <SpendTable label={label} nameHeader={nameHeader} rows={spend} total={total} isLoading={false} page={page} />
  );

  return (
    <div className={cn("space-y-4", isUpdating && "opacity-60")} aria-busy={isUpdating}>
      {isUpdating ? <p role="status" className="text-caption text-[var(--color-text-3)]">Updating… still showing {window}.</p> : null}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatCard label="AI cost" value={formatUsd(total.costMicroUsd)} window={window} icon={Coins} />
        <StatCard label="AI calls" value={formatCount(total.calls)} delta={`${formatCount(total.failedCalls)} failed`} window={window} icon={Sparkles} iconTone={total.failedCalls ? "warning" : "primary"} />
        <StatCard label="Cost per tailoring" value={data.tailorings.costPerCompletedMicroUsd === null ? "—" : formatUsd(data.tailorings.costPerCompletedMicroUsd)} delta={`${formatCount(data.tailorings.completed)} completed, ${formatCount(data.tailorings.failed)} failed`} window={window} icon={FileCheck2} />
        <StatCard label="Job searches" value={formatCount(data.search.searches)} delta={`${formatCount(data.search.found)} jobs found`} window={window} icon={Search} />
      </div>
      <SectionCard icon={BarChart3} title="AI spend by use case">{table("AI spend by use case", "Use case", rows.useCase)}</SectionCard>
      {data.firmId === null ? <SectionCard icon={BarChart3} title="AI spend by firm">{table("AI spend by firm", "Firm", rows.firm)}</SectionCard> : null}
      <div className="grid gap-4 xl:grid-cols-2">
        <SectionCard icon={BarChart3} title="AI spend by model">{table("AI spend by model", "Model", rows.model)}</SectionCard>
        <SectionCard icon={BarChart3} title="AI spend by preset version">{table("AI spend by preset version", "Preset", rows.preset)}</SectionCard>
      </div>
      <SectionCard icon={BarChart3} title="AI spend by day">{table("AI spend by day", "Day (IST)", rows.day, dayPage)}</SectionCard>
      <SectionCard icon={Search} title="Job search">
        <div className="space-y-3">
          <p className="text-sm text-[var(--color-text-2)]">
            {formatCount(data.search.searches)} searches ({formatCount(data.search.failedSearches)} failed) and {formatCount(data.search.captures)} extension captures; {formatCount(data.search.found)} jobs found, {formatCount(data.search.saved)} kept.
            {" "}No search source is paid: search costs only its AI search titles, {formatUsd(data.search.titlesCostMicroUsd)} in this period.
          </p>
          <SearchSourceTable search={data.search} isLoading={false} />
        </div>
      </SectionCard>
    </div>
  );
}
