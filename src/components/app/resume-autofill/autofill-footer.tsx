"use client";

import { useCallback, useEffect, useState } from "react";
import { Check, CloudCheck, RotateCcw } from "lucide-react";
import { ConfirmDialog } from "@/components/app/confirm-dialog";
import { ErrorReference } from "@/components/app/error-reference";
import { useStudio } from "@/components/app/resume-studio/studio-store";
import { Button } from "@/components/ui/button";
import { closeSections, discardUnsavedAnswers, hasUnsavedAnswers, isSavingAllAnswers, saveUnsavedAnswers, useDraftRows, useIsEditingAnySection, useSavingAutofill } from "./use-unsaved-answers";

/** Reset in the danger tone, quiet, so it never reads as Cancel (2026-12-10). */
const RESET = "text-[var(--color-danger-fg)] hover:bg-[var(--color-danger-bg)] hover:text-[var(--color-danger-fg)]";

type AutofillFooterProps = {
  /** How many BDE answers replace BenchQ's (`resetAllChange`): Reset puts them back. */
  resettable: number;
  isSaving: boolean;
  canEdit: boolean;
  hasDrafts: boolean;
  onReset: () => Promise<boolean>;
};

/**
 * The foot of the Autofill tab (the 2026-12-08 design), for someone who may change the answers. Save changes saves the
 * answer each open field holds, one after another; Cancel drops them; Reset, once confirmed, puts every BDE answer back
 * to BenchQ's from the resume. Every answer saves to this version only.
 */
export function AutofillFooter({ resettable, isSaving, canEdit, hasDrafts, onReset }: AutofillFooterProps) {
  const unsaved = useDraftRows().size;
  const isEditing = useIsEditingAnySection();
  const [isConfirming, setIsConfirming] = useState(false);
  const isSavingAll = useSavingAutofill();
  const notify = useStudio((s) => s.notify);
  const notice = useStudio((s) => s.notice);
  const busy = isSaving || isSavingAll;
  // One notice for the whole save; an answer that didn't save keeps its editor open (v5 §6, decided 2026-12-08).
  const saveAll = useCallback(async () => {
    if (busy || isSavingAllAnswers() || !hasUnsavedAnswers()) return;
    const { saved, failed } = await saveUnsavedAnswers();
    if (failed > 0) {
      notify(`${saved} saved, ${failed} need attention.`, "danger");
      return;
    }
    // Every answer saved: the sections open for editing close (2026-12-10).
    closeSections();
    if (saved > 0) notify(saved === 1 ? "Saved to this version." : `${saved} answers saved to this version.`);
  }, [busy, notify]);
  // ⌘S here is Save changes: the resume's own Save is hidden on this tab (v5 §6, decided 2026-12-08).
  useEffect(() => {
    if (!canEdit) return;
    const onKey = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== "s") return;
      event.preventDefault();
      if (hasUnsavedAnswers() && !isSavingAllAnswers()) void saveAll();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [canEdit, saveAll]);
  if (!canEdit && !notice) return null;
  return (
    <footer className="z-10 flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-2.5 sm:px-6">
      <p className="flex min-w-0 items-center gap-1.5 text-caption text-[var(--color-text-2)]" role="status">
        <CloudCheck size={14} aria-hidden className="shrink-0" />
        <span className="line-clamp-2" title={notice?.text}>{busy ? "Saving changes…" : notice?.text
          ?? (unsaved > 0 ? `${unsaved} unsaved ${unsaved === 1 ? "answer" : "answers"}` : "All changes are saved to this resume version")}</span>
        {!busy && notice?.reference && <ErrorReference reference={notice.reference} />}
      </p>
      {canEdit && <div className="flex w-full gap-2 sm:w-auto [&>*]:flex-1 sm:[&>*]:flex-none">
        {/* Reset is set apart from Cancel: quiet, in the danger tone, first; it asks before it acts (2026-12-10). */}
        <Button variant="ghost" className={RESET} disabled={resettable === 0 || busy} onClick={() => setIsConfirming(true)}>
          <RotateCcw size={14} aria-hidden />Reset
        </Button>
        <Button variant="secondary" disabled={(unsaved === 0 && !isEditing) || busy} onClick={discardUnsavedAnswers}>Cancel</Button>
        <Button variant="primary" disabled={unsaved === 0 || busy} onClick={() => void saveAll()} title="Save changes  ⌘S">
          <Check size={14} aria-hidden />Save changes
        </Button>
      </div>}
      <ConfirmDialog open={isConfirming} title={`Reset ${resettable} ${resettable === 1 ? "answer" : "answers"}?`} confirmLabel="Reset answers" tone="danger"
        cancelLabel="Keep them" isBusy={busy} onCancel={() => setIsConfirming(false)}
        onConfirm={() => { if (!busy && !isSavingAllAnswers()) { setIsConfirming(false); void onReset(); } }}>
        <p>The BDE&apos;s answers on this version go, and BenchQ&apos;s answers from the resume come back. Answers only a BDE adds, like self-identification, stay.</p>
        {hasDrafts && <p className="mt-2">Answers with open drafts are excluded from this reset.</p>}
      </ConfirmDialog>
    </footer>
  );
}
