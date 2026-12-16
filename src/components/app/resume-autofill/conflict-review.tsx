"use client";

import { useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";

/** A reload snapshots the latest saved value for review. Later query refreshes cannot change that snapshot. */
export function useConflictBaseline<T>(value: T, reloads: number) {
  const [state, setState] = useState<{ baseline: T; reloads: number; latest?: T }>(() => ({ baseline: value, reloads }));
  if (state.reloads !== reloads) setState({ baseline: state.baseline, latest: value, reloads });
  return {
    baseline: state.baseline,
    latest: state.latest,
    confirm: () => {
      if (state.latest !== undefined) setState({ baseline: state.latest, reloads: state.reloads });
    },
  };
}

export function ConflictReview({ children, disabled, onConfirm, onUseSaved }: {
  children: ReactNode;
  disabled: boolean;
  onConfirm: () => void;
  onUseSaved: () => void;
}) {
  return (
    <div className="space-y-2 rounded-[var(--radius-md)] border border-[var(--color-warning-fg)] px-3 py-2" role="group" aria-label="Review conflicting answer">
      <p className="text-caption font-medium">Latest saved answer</p>
      {children}
      <div className="flex flex-wrap gap-2">
        <Button type="button" size="sm" variant="secondary" disabled={disabled} onClick={onConfirm}>Keep my draft</Button>
        <Button type="button" size="sm" variant="ghost" disabled={disabled} onClick={onUseSaved}>Use saved answer</Button>
      </div>
    </div>
  );
}
