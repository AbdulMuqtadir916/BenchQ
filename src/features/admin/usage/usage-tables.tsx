"use client";

import type { ColumnDef } from "@tanstack/react-table";
import { BarChart3, SearchX } from "lucide-react";
import type { ReactNode } from "react";
import { DataTable } from "@/components/app/data-table";
import { EmptyState } from "@/components/app/empty-state";
import { cn } from "@/lib/cn";
import { formatCount, formatShare, formatTokens, formatUsd } from "@/lib/format/money";
import type { AiUseCase, UsageSummary, UsageTotals } from "@/lib/schemas/usage";

export const USE_CASE_LABELS: Record<AiUseCase, string> = {
  RESUME_TAILOR: "Résumé tailoring",
  RESUME_PARSE: "Résumé parsing",
  SEARCH_TITLES: "Search titles",
  EMAIL_CLASSIFY: "Email classification",
  PRESET_TEST: "Preset tests",
  ADMIN_ASSISTANT: "Admin assistant",
  OTHER: "Other",
};
const DAYS_PER_PAGE = 31;
const SOURCE_LABELS: Record<string, string> = { indeed: "Indeed", freehire: "freehire.me", linkedin: "LinkedIn" };

export interface SpendRow { id: string; label: ReactNode; totals: UsageTotals; isTotal?: boolean }

const number = (value: number, isTotal?: boolean) => <span className={cn("tabular", isTotal && "text-body-strong")}>{formatCount(value)}</span>;

/** One way of splitting the period's AI spend, its Total row last: calls, failures, tokens, cost and share. */
export function SpendTable({ label, nameHeader, rows, total, isLoading, page }: {
  label: string; nameHeader: string; rows: SpendRow[]; total: UsageTotals; isLoading: boolean;
  /** A long table pages, its page in the URL (CLAUDE.md); without it, every row shows. */
  page?: { index: number; onChange: (index: number) => void };
}) {
  const columns: ColumnDef<SpendRow, unknown>[] = [
    { id: "name", header: nameHeader, enableSorting: false, cell: ({ row }) => <span className={cn("text-[var(--color-text)]", row.original.isTotal && "text-body-strong")}>{row.original.label}</span> },
    { id: "calls", header: "Calls", enableSorting: false, cell: ({ row }) => number(row.original.totals.calls, row.original.isTotal) },
    { id: "failed", header: "Failed", enableSorting: false, cell: ({ row }) => number(row.original.totals.failedCalls, row.original.isTotal) },
    { id: "in", header: "Tokens in", enableSorting: false, cell: ({ row }) => <span className="tabular">{formatTokens(row.original.totals.inputTokens)}</span> },
    { id: "out", header: "Tokens out", enableSorting: false, cell: ({ row }) => <span className="tabular">{formatTokens(row.original.totals.outputTokens)}</span> },
    { id: "cost", header: "Cost", enableSorting: false, cell: ({ row }) => <span className={cn("tabular", row.original.isTotal && "text-body-strong")}>{formatUsd(row.original.totals.costMicroUsd)}</span> },
    { id: "share", header: "Share", enableSorting: false, cell: ({ row }) => <span className="tabular text-[var(--color-text-2)]">{formatShare(row.original.totals.costMicroUsd, total.costMicroUsd)}</span> },
  ];
  return (
    <DataTable
      columns={columns}
      data={rows.length ? [...rows, { id: "total", label: "Total", totals: total, isTotal: true }] : []}
      getRowId={(row) => row.id}
      isLoading={isLoading}
      isRowSelectable={false}
      hasToolbar={false}
      label={label}
      pagination={page !== undefined}
      pageSize={DAYS_PER_PAGE}
      page={page}
      emptyState={<EmptyState icon={BarChart3} title="No AI calls in this period" description="Pick a longer period or another firm." />}
    />
  );
}

/** The AI spend's five splits, as SpendTable rows. */
export function spendRows(ai: UsageSummary["ai"], firmName: (id: string | null, name: string | null) => string) {
  return {
    useCase: ai.byUseCase.map((r) => ({ id: r.useCase, label: USE_CASE_LABELS[r.useCase], totals: r })),
    firm: ai.byFirm.map((r) => ({ id: r.firmId ?? "platform", label: firmName(r.firmId, r.firmName), totals: r })),
    model: ai.byModel.map((r) => ({ id: r.modelId, label: <span className="font-mono text-caption">{r.modelId}</span>, totals: r })),
    preset: ai.byPreset.map((r) => ({ id: `${r.useCase}:${r.presetId}:${r.version}`, label: `${USE_CASE_LABELS[r.useCase]} · ${r.presetName} v${r.version}`, totals: r })),
    day: ai.byDay.map((r) => ({ id: r.date, label: <span className="tabular">{r.date}</span>, totals: r })),
  };
}

type SourceRow = UsageSummary["search"]["bySource"][number] & { isTotal?: boolean };

/** What each job source found, kept and skipped in the period, its Total row last. */
export function SearchSourceTable({ search, isLoading }: { search: UsageSummary["search"]; isLoading: boolean }) {
  const columns: ColumnDef<SourceRow, unknown>[] = [
    { id: "source", header: "Source", enableSorting: false, cell: ({ row }) => <span className={cn("text-[var(--color-text)]", row.original.isTotal && "text-body-strong")}>{row.original.isTotal ? "Total" : SOURCE_LABELS[row.original.source] ?? row.original.source}</span> },
    { id: "found", header: "Jobs found", enableSorting: false, cell: ({ row }) => <span className="tabular">{formatCount(row.original.found)}</span> },
    { id: "saved", header: "Kept", enableSorting: false, cell: ({ row }) => <span className="tabular">{formatCount(row.original.saved)}</span> },
    { id: "skipped", header: "Left out", enableSorting: false, cell: ({ row }) => <span className="tabular">{formatCount(row.original.skipped)}</span> },
  ];
  const total = search.bySource.reduce((sum, s) => ({ ...sum, found: sum.found + s.found, saved: sum.saved + s.saved, skipped: sum.skipped + s.skipped }),
    { source: "total", found: 0, saved: 0, skipped: 0, isTotal: true } as SourceRow);
  return (
    <DataTable
      columns={columns}
      data={search.bySource.length ? [...search.bySource, total] : []}
      getRowId={(row) => row.source}
      isLoading={isLoading}
      isRowSelectable={false}
      hasToolbar={false}
      label="Job search by source"
      emptyState={<EmptyState icon={SearchX} title="No job searches in this period" description="Searches show here once a BDE runs one." />}
    />
  );
}
