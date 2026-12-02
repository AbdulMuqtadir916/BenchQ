"use client";

import { useId, useState } from "react";
import { Input } from "@/components/ui/input";
import { parseStuckDays, STUCK_MAX_DAYS } from "@/lib/derive/stuck";

/** How many days in one status counts as stuck, and how to change it (the `?stuck=` in the URL). */
export interface StuckSetting {
  days: number;
  onChange: (days: number) => void;
}

/**
 * The threshold of the "applications in one status" notice, typed by the reader (decided 2026-12-01;
 * lib/derive/stuck.ts): "Stuck after [5] days". A whole number from 1 to 3650 applies as it is typed; anything else
 * waits, and leaving the field puts back the number in use. It always sits beside the notice it controls.
 */
export function StuckDaysField({ days, onChange }: { days: number; onChange: (days: number) => void }) {
  const id = useId();
  const hintId = useId();
  // What is typed while the field is being edited; null shows the number in use.
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <span className="inline-flex items-center gap-2 text-sm text-[var(--color-text-2)]">
      <label htmlFor={id}>Stuck after</label>
      <Input
        id={id}
        type="number"
        inputMode="numeric"
        min={1}
        max={STUCK_MAX_DAYS}
        step={1}
        className="w-16"
        aria-describedby={hintId}
        value={draft ?? String(days)}
        onChange={(event) => {
          setDraft(event.target.value);
          const next = parseStuckDays(event.target.value);
          if (next !== null && next !== days) onChange(next);
        }}
        onBlur={() => setDraft(null)}
      />
      <span id={hintId}>days</span>
    </span>
  );
}
