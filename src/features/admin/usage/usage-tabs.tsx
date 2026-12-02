"use client";

import { BarChart3, Building2, CalendarDays, Cpu, Search, type LucideIcon } from "lucide-react";
import { motion, useReducedMotion } from "motion/react";
import { cn } from "@/lib/cn";
import { SPRING_LAYOUT } from "@/lib/motion";
import type { UsageSummary } from "@/lib/schemas/usage";

export const USAGE_TAB_IDS = ["firms", "use-case", "model", "day", "search"] as const;
export type UsageTab = (typeof USAGE_TAB_IDS)[number];

/**
 * The tabs a summary has (docs/04 §14.9b), in order: each firm's cost (All firms), by use case, by model, by day (a
 * period longer than a day) and job search (a firm's, so not the platform's).
 */
export function usageTabs(data: Pick<UsageSummary, "scope" | "period" | "firmCosts" | "search">): { id: UsageTab; label: string; Icon: LucideIcon }[] {
  return [
    ...(data.firmCosts ? [{ id: "firms" as const, label: "AI cost by firm", Icon: Building2 }] : []),
    { id: "use-case" as const, label: "By use case", Icon: BarChart3 },
    { id: "model" as const, label: "By model", Icon: Cpu },
    ...(data.period.from !== data.period.to ? [{ id: "day" as const, label: "By day", Icon: CalendarDays }] : []),
    ...(data.search ? [{ id: "search" as const, label: "Job search", Icon: Search }] : []),
  ];
}

/** The tab to show: the one asked for when this summary has it, else its first (switching to Platform drops Job search). */
export function shownTab(tabs: { id: UsageTab }[], asked: UsageTab | undefined): UsageTab {
  return tabs.find((tab) => tab.id === asked)?.id ?? tabs[0].id;
}

/** The Usage page's tab bar: one table at a time. Arrow keys move between tabs. */
export function UsageTabs({ tabs, value, onChange }: { tabs: { id: UsageTab; label: string; Icon: LucideIcon }[]; value: UsageTab; onChange: (tab: UsageTab) => void }) {
  const reduce = useReducedMotion() ?? false;

  function move(direction: 1 | -1) {
    const at = tabs.findIndex((tab) => tab.id === value);
    const next = tabs[(at + direction + tabs.length) % tabs.length];
    onChange(next.id);
    requestAnimationFrame(() => document.getElementById(`usage-tab-${next.id}`)?.focus());
  }

  return (
    <div className="overflow-x-auto [scrollbar-width:none]">
      <div
        role="tablist"
        aria-label="Usage tables"
        className="inline-flex gap-0.5 rounded-[var(--radius-md)] bg-[var(--color-bg-subtle)] p-0.5"
        onKeyDown={(event) => {
          if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
            event.preventDefault();
            move(event.key === "ArrowRight" ? 1 : -1);
          }
        }}
      >
        {tabs.map(({ id, label, Icon }) => {
          const isActive = value === id;
          return (
            <button
              key={id}
              id={`usage-tab-${id}`}
              type="button"
              role="tab"
              aria-selected={isActive}
              aria-controls="usage-tabpanel"
              tabIndex={isActive ? 0 : -1}
              onClick={() => onChange(id)}
              className={cn("relative inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-[var(--radius-sm)] px-3 text-sm transition-colors", isActive ? "font-[550] text-[var(--color-text)]" : "text-[var(--color-text-2)] hover:text-[var(--color-text)]")}
            >
              {isActive ? (
                <motion.span layoutId="usage-tab-pill" transition={reduce ? { duration: 0 } : SPRING_LAYOUT} aria-hidden className="absolute inset-0 rounded-[var(--radius-sm)] border border-[var(--color-border)] bg-[var(--color-surface)] shadow-[var(--shadow-control)]" />
              ) : null}
              <Icon size={14} aria-hidden className="relative" />
              <span className="relative">{label}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
