"use client";

import { useCallback, useEffect, useSyncExternalStore } from "react";
import { Select } from "@/components/ui/select";
import { IST_ZONE, zoneLabel } from "@/lib/format/timezone";
import type { ActivityParams } from "./use-activity-params";

/**
 * The log's time zone (decided 2026-12-01): IST, the default, or the firm's own. It sets the times shown and where each
 * day starts and ends for the date filter, the calendar's dots and "Today". A link's `?tz=` wins for that visit;
 * otherwise the reader's last choice in this browser applies, until they change it.
 */
export type ZoneChoice = "ist" | "firm";

const STORAGE_KEY = "benchq.activity.timeZone";
/** Said in this tab when the choice changes; another tab says it through the browser's own `storage` event. */
const CHANGED = "benchq:activity-time-zone";

function readRemembered(): ZoneChoice | null {
  try {
    const value = window.localStorage.getItem(STORAGE_KEY);
    return value === "ist" || value === "firm" ? value : null;
  } catch {
    return null;
  }
}

function remember(choice: ZoneChoice): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, choice);
  } catch {
    // Storage blocked or full: the choice still holds for this visit, through the URL.
  }
  window.dispatchEvent(new Event(CHANGED));
}

function onRememberedChange(callback: () => void): () => void {
  window.addEventListener(CHANGED, callback);
  window.addEventListener("storage", callback);
  return () => {
    window.removeEventListener(CHANGED, callback);
    window.removeEventListener("storage", callback);
  };
}

/**
 * `firmZone`: the firm on show's time zone, or null when no single firm is (the Super Admin's whole platform), where
 * the log is IST and offers no choice.
 */
export function useActivityZone(params: ActivityParams, update: (changes: Partial<ActivityParams>) => void, firmZone: string | null) {
  // The server has no browser storage, so its HTML (and the browser's first render) reads as no choice.
  const remembered = useSyncExternalStore(onRememberedChange, readRemembered, () => null);

  // A remembered choice the link doesn't override goes into the URL, so every read uses it and a copied link keeps it.
  useEffect(() => {
    if (firmZone !== null && params.tz === undefined && remembered === "firm") update({ tz: "firm", page: params.page });
  }, [firmZone, params.tz, params.page, remembered, update]);

  const choice: ZoneChoice = firmZone === null ? "ist" : (params.tz ?? remembered ?? "ist");
  const choose = useCallback((next: ZoneChoice) => {
    remember(next);
    update({ tz: next });
  }, [update]);
  return { choice, zone: choice === "firm" && firmZone ? firmZone : IST_ZONE, isOffered: firmZone !== null, choose };
}

export function TimeZoneSelect({ choice, firmZone, onChoose }: { choice: ZoneChoice; firmZone: string; onChoose: (choice: ZoneChoice) => void }) {
  const firmLabel = `Firm time (${zoneLabel(new Date().toISOString(), firmZone)})`;
  return (
    <Select
      className="w-40"
      aria-label="Time zone"
      value={choice}
      options={[{ value: "ist", label: "IST" }, { value: "firm", label: firmLabel }]}
      onValueChange={(value) => onChoose(value === "firm" ? "firm" : "ist")}
    />
  );
}
