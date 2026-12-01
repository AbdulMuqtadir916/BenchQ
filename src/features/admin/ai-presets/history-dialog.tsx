"use client";

import { useState, type KeyboardEvent } from "react";
import { ErrorState } from "@/components/app/error-state";
import { Skeleton } from "@/components/ui/skeleton";
import { Tag } from "@/components/ui/tag";
import { cn } from "@/lib/cn";
import { isSameSetup } from "@/lib/derive/preset-versions";
import { formatLocal } from "@/lib/format/timezone";
import { Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useAiPresetVersions, useChooseAiPresetVersion, useDeleteAiPresetVersion } from "@/lib/hooks/use-ai-presets";
import type { AiPreset, AiUseCase } from "@/lib/schemas/ai-presets";
import { AdminDialog, errorMessage } from "../admin-dialog";
import { asksToSaveAnyway } from "./save-anyway";
import { VersionChanges } from "./version-changes";

const SKELETON_ROWS = 4;

/**
 * A preset's history: every version, newest first, and what each changed from the one before. Choosing one makes it
 * the version in use: no new version is saved, and runs record the version they ran (Zuhair 2026-11-27). The backend
 * checks it as it checks an edit (its model, its prompts, a test for an active preset) and logs the switch. Any version
 * but the one in use can be deleted: the versions after it move down a number, with their runs' records.
 * J/K or the arrow keys move through the versions.
 */
export function HistoryDialog({ useCase, preset, canEdit, onClose }: { useCase: AiUseCase; preset: AiPreset; canEdit: boolean; onClose: () => void }) {
  const versions = useAiPresetVersions(preset.id);
  const choose = useChooseAiPresetVersion(preset.id);
  const remove = useDeleteAiPresetVersion(preset.id);
  const [picked, setPicked] = useState<number | null>(null);
  const [isConfirmingDelete, setIsConfirmingDelete] = useState(false);
  const list = versions.data ?? [];
  const inUse = list.find((version) => version.version === preset.current.version) ?? list[0] ?? null;
  const selected = list.find((version) => version.version === picked) ?? inUse;
  const index = selected ? list.indexOf(selected) : -1;
  const previous = index >= 0 ? list[index + 1] ?? null : null;
  const isUnreachable = asksToSaveAnyway(choose.error);
  const isInUse = Boolean(selected && inUse && selected.version === inUse.version);
  const isSameAsInUse = Boolean(selected && inUse && !isInUse && isSameSetup(selected, inUse));

  function use() {
    if (!selected) return;
    choose.mutate({ version: selected.version, force: isUnreachable }, { onSuccess: onClose });
  }

  function deleteSelected() {
    if (!selected) return;
    remove.mutate(selected.version, { onSuccess: () => { setIsConfirmingDelete(false); setPicked(null); } });
  }

  const newest = list[0]?.version ?? 0;
  const deleteNote = [
    selected?.isUsed ? `Runs used v${selected.version}: their cost stays in Usage, without a version number.` : "",
    selected && selected.version < newest
      ? `v${selected.version + 1}${selected.version + 1 < newest ? ` to v${newest}` : ""} will move down a number, and so will the records of the runs that used them.`
      : "",
  ].filter(Boolean).join(" ");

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
      onClose={isConfirmingDelete ? () => { setIsConfirmingDelete(false); remove.reset(); } : onClose}
      title={isConfirmingDelete && selected ? `Delete v${selected.version} of ${preset.name}?` : `History of ${preset.name}`}
      description={isConfirmingDelete
        ? <p>This can&apos;t be undone. {deleteNote}</p>
        : <p>Every saved version, newest first. Choosing one makes it the version in use: no new version is saved, and each run records the version it ran.</p>}
      tone={isConfirmingDelete ? "danger" : "primary"}
      confirmLabel={isConfirmingDelete && selected ? `Delete v${selected.version}` : isUnreachable ? "Use anyway" : selected ? `Use v${selected.version}` : "Use"}
      pendingLabel={isConfirmingDelete ? "Deleting…" : "Switching…"}
      isPending={isConfirmingDelete ? remove.isPending : choose.isPending}
      canConfirm={isConfirmingDelete || (canEdit && Boolean(selected) && !isInUse)}
      error={errorMessage(isConfirmingDelete ? remove.error : choose.error)}
      onConfirm={isConfirmingDelete ? deleteSelected : use}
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
                    {version === inUse ? <Tag tone="green">In use</Tag> : null}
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
            {isInUse ? <p className="text-sm text-[var(--color-text-2)]">This is the version in use.</p> : null}
            {isSameAsInUse && inUse ? <p className="text-sm text-[var(--color-text-2)]">The same setup as v{inUse.version}, the version in use.</p> : null}
            {canEdit && !isConfirmingDelete ? (
              isInUse ? null : (
                <Button type="button" variant="ghost" size="sm" onClick={() => setIsConfirmingDelete(true)} className="text-[var(--color-danger-fg)]">
                  <Trash2 size={13} aria-hidden /> Delete v{selected.version}
                </Button>
              )
            ) : null}
            {isConfirmingDelete ? null : <VersionChanges version={selected} previous={previous} specs={useCase.prompts} />}
          </div>
        </div>
      )}
    </AdminDialog>
  );
}
