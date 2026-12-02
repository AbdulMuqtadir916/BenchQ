"use client";

import type { ReactNode } from "react";
import type { ColumnDef } from "@tanstack/react-table";
import { DualTimestamp } from "@/components/app/dual-timestamp";
import { ActionTag, ActorTag } from "@/components/app/ledger-tags";
import type { LedgerEntry } from "@/lib/schemas/analytics";
import { actorDisplay } from "./actor";
import { candidateLabel } from "./candidate-label";

interface ActivityColumnOptions {
  /** The Super Admin's log reads every firm, so each row names its own. */
  hasFirm?: boolean;
  /** A view whose rows are about no candidate gives the room to the summary. */
  hasNoCandidate?: boolean;
  /** Something to sit at the right of a row's summary. */
  summaryAction?: (entry: LedgerEntry) => ReactNode;
}

/**
 * "Date and time" first, in the reader's time zone (time-zone.tsx), and "When", how long ago, last (decided
 * 2026-12-01). Sorting by either is sorting by time; the column that sorts is "Date and time".
 */
export function activityColumns(timeZone: string, { hasFirm, hasNoCandidate, summaryAction }: ActivityColumnOptions = {}): ColumnDef<LedgerEntry, unknown>[] {
  return [
    {
      id: "when",
      accessorFn: (entry) => entry.createdAt,
      header: "Date and time",
      cell: ({ row }) => <DualTimestamp iso={row.original.createdAt} format="zoned" timeZone={timeZone} className="whitespace-nowrap text-[var(--color-text-2)]" />,
    },
    {
      id: "actor",
      accessorFn: (entry) => entry.actorName,
      header: "Actor",
      cell: ({ row }) => {
        const actor = actorDisplay(row.original);
        return (
          <div className="flex items-start gap-2 whitespace-nowrap">
            {actor.hasTag ? <ActorTag type={row.original.actorType} /> : null}
            <div>
              <span className="block text-[var(--color-text-2)]">{actor.name}</span>
              {actor.role ? <span className="block text-caption text-[var(--color-text-3)]">({actor.role})</span> : null}
            </div>
          </div>
        );
      },
    },
    {
      id: "action",
      accessorFn: (entry) => entry.action,
      header: "Action",
      cell: ({ row }) => <ActionTag action={row.original.action} />,
    },
    ...(hasFirm ? [{
      id: "firm",
      accessorFn: (entry: LedgerEntry) => entry.firmName ?? "",
      header: "Firm",
      enableSorting: false,
      cell: ({ row }: { row: { original: LedgerEntry } }) => <span className="whitespace-nowrap text-[var(--color-text-2)]">{row.original.firmName ?? "—"}</span>,
    }] : []),
    ...(hasNoCandidate ? [] : [{
      id: "candidate",
      accessorFn: (entry: LedgerEntry) => candidateLabel(entry),
      header: "Candidate",
      enableSorting: false,
      cell: ({ row }: { row: { original: LedgerEntry } }) => <span className="whitespace-nowrap text-[var(--color-text-2)]">{candidateLabel(row.original)}</span>,
    }]),
    {
      id: "summary",
      accessorFn: (entry) => entry.summary,
      header: "Summary",
      enableSorting: false,
      cell: ({ row }) => (
        <div className="flex min-w-0 items-start justify-between gap-2">
          <div className="min-w-0">
            <span className="block truncate text-[var(--color-text-2)]">{row.original.summary}</span>
          {row.original.modelId ? <span className="text-caption text-[var(--color-text-3)]">{[row.original.modelId, row.original.promptVersion].filter(Boolean).join(" · ")}</span> : null}
          </div>
          {summaryAction?.(row.original)}
        </div>
      ),
    },
    {
      id: "ago",
      accessorFn: (entry) => entry.createdAt,
      header: "When",
      enableSorting: false,
      cell: ({ row }) => <DualTimestamp iso={row.original.createdAt} format="relative" className="whitespace-nowrap text-[var(--color-text-3)]" />,
    },
  ];
}
