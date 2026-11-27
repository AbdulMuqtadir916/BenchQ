"use client";

import { useState, type KeyboardEvent } from "react";
import { ErrorState } from "@/components/app/error-state";
import { Skeleton } from "@/components/ui/skeleton";
import { Tag } from "@/components/ui/tag";
import { cn } from "@/lib/cn";
import { isSameSetup } from "@/lib/derive/preset-versions";
import { formatLocal } from "@/lib/format/timezone";
import { useAiPresetVersions, useEditAiPreset } from "@/lib/hooks/use-ai-presets";
import type { AiPreset, AiUseCase } from "@/lib/schemas/ai-presets";
import { AdminDialog, errorMessage } from "../admin-dialog";
import { asksToSaveAnyway } from "./save-anyway";
import { VersionChanges } from "./version-changes";

const SKELETON_ROWS = 4;

/**
 * A preset's history: every version, newest first, and what each changed from the one before. Versions are never
 * edited (08 Q5), so going back to one saves its setup as the newest version through the same save an edit uses
 * (its checks, its test for an active preset, its ledger entry); the runs that used each version keep it.
 * J/K or the arrow keys move through the versions.
 */
export function HistoryDialog({ useCase, preset, canEdit, onClose }: { useCase: AiUseCase; preset: AiPreset; canEdit: boolean; onClose: () => void }) {
  const versions = useAiPresetVersions(preset.id);
  const edit = useEditAiPreset(preset.id);
  const [picked, setPicked] = useState<number | null>(null);
  const list = versions.data ?? [];
  const latest = list[0] ?? null;
  const selected = list.find((version) => version.version === picked) ?? latest;
  const index = selected ? list.indexOf(selected) : -1;
  const previous = index >= 0 ? list[index + 1] ?? null : null;
  const next = (latest?.version ?? 0) + 1;
  const isUnreachable = asksToSaveAnyway(edit.error);
  const isLatestSetup = Boolean(selected && latest && isSameSetup(selected, latest));

  function restore() {
    if (!selected) return;
    edit.mutate(
      { name: preset.name, notes: preset.notes, modelId: selected.modelId, effort: selected.effort, prompts: selected.prompts, force: isUnreachable },
      { onSuccess: onClose },
    );
  }

  function move(event: KeyboardEvent<HTMLUListElement>) {
    const step = event.key === "j" || event.key === "ArrowDown" ? 1 : event.key === "k" || event.key === "ArrowUp" ? -1 : 0;
    if (!step || index < 0) return;
    event.preventDefault();
    const target = list[Math.min(list.length - 1, Math.max(0, index + step))];
    setPicked(target.version);
    event.currentTarget.querySelector<HTMLButtonElement>(`[data-version="${target.version}"]`)?.focus();
  }

  return (
    <AdminDialog
      open
      wide
      onClose={onClose}
      title={`History of ${preset.name}`}
      description={<p>Every saved version, newest first. Going back saves the chosen version as v{next}: the versions in between, and the runs that used them, stay as they were.</p>}
      confirmLabel={isUnreachable ? "Restore anyway" : selected ? `Restore v${selected.version} as v${next}` : "Restore"}
      pendingLabel="Restoring…"
      isPending={edit.isPending}
      canConfirm={canEdit && Boolean(selected) && !isLatestSetup}
      error={errorMessage(edit.error)}
      onConfirm={restore}
    >
      {versions.isPending ? (
        <div className="space-y-2" aria-label="Loading the versions">
          {Array.from({ length: SKELETON_ROWS }, (_, row) => <Skeleton key={row} className="h-10 w-full" />)}
        </div>
      ) : versions.isError ? (
        <ErrorState error={versions.error} onRetry={() => void versions.refetch()} />
      ) : !selected ? (
        <p className="text-sm text-[var(--color-text-2)]">No versions saved yet.</p>
      ) : (
        <div className="grid gap-4 sm:grid-cols-[minmax(0,10rem)_minmax(0,1fr)]">
          <ul aria-label="Versions" onKeyDown={move} className="max-h-[60vh] space-y-1 overflow-auto">
            {list.map((version) => (
              <li key={version.version}>
                <button
                  type="button"
                  data-version={version.version}
                  aria-current={version === selected ? "true" : undefined}
                  onClick={() => setPicked(version.version)}
                  className={cn("w-full rounded-[var(--radius-md)] px-2 py-1.5 text-left hover:bg-[var(--color-surface-2)]", version === selected && "bg-[var(--color-surface-2)]")}
                >
                  <span className="flex items-center gap-1.5">
                    <span className="text-body-strong text-[var(--color-text)]">v{version.version}</span>
                    {version === latest ? <Tag tone="green">Current</Tag> : null}
                  </span>
                  <span className="block text-caption text-[var(--color-text-3)]">{formatLocal(version.createdAt)}</span>
                </button>
              </li>
            ))}
          </ul>
          <div className="min-w-0 space-y-3">
            <p className="font-mono text-caption text-[var(--color-text-3)]">
              v{selected.version} · {selected.modelId}{selected.effort ? ` · ${selected.effort}` : ""}
            </p>
            {isLatestSetup && selected !== latest ? <p className="text-sm text-[var(--color-text-2)]">The same setup as the current version.</p> : null}
            <VersionChanges version={selected} previous={previous} specs={useCase.prompts} />
          </div>
        </div>
      )}
    </AdminDialog>
  );
}
