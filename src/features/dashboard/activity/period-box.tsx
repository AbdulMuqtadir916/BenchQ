"use client";

import type { ReactNode } from "react";
import { cn } from "@/lib/cn";
import { PERIODS, periodLabel, type Period } from "./activity-numbers";

/** The period buttons, shared with the Managers and BDEs pages. */
export function PeriodPicker({ value, onChange }: { value: Period; onChange: (period: Period) => void }) {
  return (
    <div role="group" aria-label="Period" className="inline-flex rounded-[var(--radius-md)] border border-[var(--color-border)] bg-[var(--color-surface-2)] p-1">
      {PERIODS.map((period) => (
        <button key={period} type="button" aria-pressed={value === period} onClick={() => onChange(period)}
          className={cn("rounded-[var(--radius-sm)] px-3 py-1.5 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-focus-ring)]",
            value === period ? "bg-[var(--color-surface)] font-medium text-[var(--color-text)] shadow-sm" : "text-[var(--color-text-3)] hover:text-[var(--color-text)]")}>
          {periodLabel(period)}
        </button>
      ))}
    </div>
  );
}

/**
 * One box for everything the period buttons change (decided 2026-12-02): what moves with them is inside, and what
 * doesn't (the stuck notice just above it, the bench and demand cards below it) is outside. `lead` shares the buttons'
 * line, so the box has no title row of its own.
 */
export function PeriodBox({ period, onChange, lead, children }: { period: Period; onChange: (period: Period) => void; lead?: ReactNode; children: ReactNode }) {
  return (
    <section aria-label="Activity in the period" className="space-y-4 rounded-[var(--radius-lg)] border border-[var(--color-border)] p-3">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <div className="min-w-0 flex-1">{lead}</div>
        <PeriodPicker value={period} onChange={onChange} />
      </div>
      {children}
    </section>
  );
}
