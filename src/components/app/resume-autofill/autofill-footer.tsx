"use client";

import { useState } from "react";
import { Check, CloudCheck, RotateCcw } from "lucide-react";
import { ConfirmDialog } from "@/components/app/confirm-dialog";
import { Button } from "@/components/ui/button";
import { discardUnsavedAnswers, saveUnsavedAnswers, useDraftRows } from "./use-unsaved-answers";

type AutofillFooterProps = {
  /** How many BDE answers replace BenchQ's (`resetAllChange`): Reset puts them back. */
  resettable: number;
  isSaving: boolean;
  onReset: () => Promise<boolean>;
};

/**
 * The foot of the Autofill tab (the 2026-12-08 design), for someone who may change the answers. Save changes saves the
 * answer each open field holds, one after another; Cancel drops them; Reset, once confirmed, puts every BDE answer back
 * to BenchQ's from the resume. Every answer saves to this version only.
 */
export function AutofillFooter({ resettable, isSaving, onReset }: AutofillFooterProps) {
  const unsaved = useDraftRows().size;
  const [isConfirming, setIsConfirming] = useState(false);
  const [isSavingAll, setIsSavingAll] = useState(false);
  const saveAll = async () => {
    setIsSavingAll(true);
    try {
      await saveUnsavedAnswers();
    } finally {
      setIsSavingAll(false);
    }
  };
  return (
    <footer className="sticky bottom-0 z-10 flex flex-wrap items-center justify-between gap-3 border-t border-[var(--color-border)] bg-[var(--color-surface)] px-4 py-3.5 sm:px-8">
      <p className="hidden items-center gap-1.5 text-caption text-[var(--color-text-2)] md:flex" role="status">
        <CloudCheck size={14} aria-hidden className="shrink-0" />
        {unsaved > 0 ? `${unsaved} ${unsaved === 1 ? "answer isn't" : "answers aren't"} saved yet` : "All changes are saved to this resume version"}
      </p>
      <div className="flex w-full gap-2.5 sm:w-auto [&>*]:flex-1 sm:[&>*]:flex-none">
        <Button variant="ghost" disabled={unsaved === 0 || isSavingAll} onClick={discardUnsavedAnswers}>Cancel</Button>
        <Button variant="secondary" disabled={resettable === 0 || isSaving} onClick={() => setIsConfirming(true)}>
          <RotateCcw size={14} aria-hidden />Reset
        </Button>
        <Button variant="primary" disabled={unsaved === 0 || isSavingAll} onClick={() => void saveAll()}>
          <Check size={14} aria-hidden />Save changes
        </Button>
      </div>
      <ConfirmDialog open={isConfirming} title={`Reset ${resettable} ${resettable === 1 ? "answer" : "answers"}?`} confirmLabel="Reset answers" tone="danger"
        cancelLabel="Keep them" isBusy={isSaving} onCancel={() => setIsConfirming(false)}
        onConfirm={() => { setIsConfirming(false); void onReset(); }}>
        <p>The BDE&apos;s answers on this version go, and BenchQ&apos;s answers from the resume come back. Answers only a BDE adds, like self-identification, stay.</p>
      </ConfirmDialog>
    </footer>
  );
}
