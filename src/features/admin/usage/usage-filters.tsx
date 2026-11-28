"use client";

import { Input } from "@/components/ui/input";
import { PLATFORM } from "@/lib/api/usage";
import { USAGE_RANGES, type UsageRange } from "@/lib/derive/usage-period";

export interface UsageQuery { range: UsageRange; from: string; to: string; firm: string }

/** The period and firm, both in the URL (CLAUDE.md). A custom range asks for both days. */
export function UsageFilters({ query, setQuery, firms, isPeriodValid }: {
  query: UsageQuery;
  setQuery: (patch: Partial<UsageQuery>) => void;
  firms: { id: string; name: string }[];
  isPeriodValid: boolean;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <label className="text-sm text-[var(--color-text-2)]">
        <span className="sr-only">Firm</span>
        <select value={query.firm} onChange={(event) => setQuery({ firm: event.target.value })} className="bq-input h-8 w-auto">
          <option value="">All firms</option>
          <option value={PLATFORM}>Platform (preset tests, assistant)</option>
          {firms.map((firm) => <option key={firm.id} value={firm.id}>{firm.name}</option>)}
        </select>
      </label>
      <label className="text-sm text-[var(--color-text-2)]">
        <span className="sr-only">Period</span>
        <select value={query.range} onChange={(event) => setQuery({ range: event.target.value as UsageRange })} className="bq-input h-8 w-auto">
          {Object.entries(USAGE_RANGES).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
      </label>
      {query.range === "custom" ? (
        <>
          <label className="flex items-center gap-1.5 text-sm text-[var(--color-text-2)]">
            From <Input type="date" value={query.from} onChange={(event) => setQuery({ from: event.target.value })} className="h-8 w-auto" />
          </label>
          <label className="flex items-center gap-1.5 text-sm text-[var(--color-text-2)]">
            To <Input type="date" value={query.to} onChange={(event) => setQuery({ to: event.target.value })} className="h-8 w-auto" />
          </label>
          {!isPeriodValid ? <p role="status" className="text-caption text-[var(--color-warning-fg)]">Pick a start and an end date, the end on or after the start.</p> : null}
        </>
      ) : null}
    </div>
  );
}
