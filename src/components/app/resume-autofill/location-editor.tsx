"use client";

import { useEffect, useId, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SearchableSelect } from "@/components/ui/searchable-select";
import { COUNTRIES } from "@/lib/derive/autofill-fields";
import { LOCATION_KEYS, locationChange, locationDraft, locationNeedsReview, locationOptions, updateLocation, type Geography, type LocationDraft, type LocationEntries, type LocationKey } from "@/lib/derive/autofill-location";
import type { AutofillChange } from "@/lib/schemas/resume-autofill";
import { useUnsavedAnswer } from "./use-unsaved-answers";
import { ConflictReview, useConflictBaseline } from "./conflict-review";

const labels = { "address-country": "Country", "address-region": "State or province", "address-city": "City" };
const countries = COUNTRIES.map(({ name }) => name);
const CUSTOM = "benchq-custom-location";

export function LocationEditor({ entries, isSaving, row, onSave, onCancel, focusKey, reloads = 0, conflicted, inSection = false }: {
  entries: LocationEntries;
  isSaving: boolean;
  row: string;
  onSave: (build: (onlyThis: boolean) => AutofillChange) => Promise<unknown> | void;
  onCancel: () => void;
  focusKey?: LocationKey;
  reloads?: number;
  conflicted?: boolean;
  /** In a section open for editing the footer's Cancel stands for the group's own (2026-12-10). */
  inSection?: boolean;
}) {
  const id = useId();
  const formRef = useRef<HTMLFormElement>(null);
  const review = useConflictBaseline(entries, reloads);
  const original = locationDraft(review.baseline);
  const [draft, setDraft] = useState(() => locationDraft(entries));
  const [beforeConflict, setBeforeConflict] = useState<LocationDraft>();
  const [keepManual, setKeepManual] = useState(false);
  const [manual, setManual] = useState<ReadonlySet<LocationKey>>(() => new Set());
  const [error, setError] = useState<string | null>(null);
  const places = useQuery<Geography>({
    queryKey: ["autofill-location-reference"],
    queryFn: async () => (await import("@/lib/data/autofill-places.json")).default,
    enabled: Boolean(draft["address-country"]),
    staleTime: Infinity,
  });
  const { regions, cities } = locationOptions(places.data ?? {}, draft);
  const choices = { "address-country": countries, "address-region": regions, "address-city": cities };
  const dirty = LOCATION_KEYS.some(key => draft[key].trim() !== original[key]);
  const needsReview = dirty && (
    locationNeedsReview(original, draft, places.data ?? {}) ||
    Boolean(beforeConflict && locationNeedsReview(beforeConflict, draft, places.data ?? {}))
  );
  useEffect(() => {
    if (focusKey) formRef.current?.querySelector<HTMLElement>(`button[aria-label="${labels[focusKey]}"]`)?.focus();
  }, [focusKey]);
  const update = (key: LocationKey, value: string) => {
    setDraft(current => updateLocation(current, key, value, places.data));
    setKeepManual(false);
    setError(null);
  };
  const submit = async () => {
    if (!dirty) { onCancel(); return true; }
    if (conflicted || review.latest) { setError("Review the latest saved location before saving this draft."); return false; }
    if (needsReview && !keepManual) { setError("Choose a listed location or confirm the manual location."); return false; }
    const result = locationChange(review.baseline, draft, true);
    if ("error" in result) { setError(result.error); return false; }
    const saved = await onSave(onlyThis => ({ ...result.change, onlyThis }));
    if (saved === false) setError("The location didn't save. Try again.");
    return saved;
  };
  useUnsavedAnswer(dirty, row, { save: submit, cancel: onCancel });

  return (
    <form ref={formRef} className="mt-2 space-y-3" aria-label="Candidate location" aria-describedby={error ? id : undefined}
      onSubmit={event => event.preventDefault()}
      onKeyDown={event => {
        if (event.key === "Escape" && !isSaving) { event.preventDefault(); event.stopPropagation(); onCancel(); }
      }}>
      <div className="grid gap-3 @xl:grid-cols-2">
        {LOCATION_KEYS.map(key => {
          const label = labels[key];
          const value = draft[key];
          const isDisabled = isSaving;
          const options = [...new Set([...choices[key], value].filter(Boolean))].map(item => ({ value: item, label: item }));
          return <div className="min-w-0" key={key}>
            <p className="mb-1 text-caption text-[var(--color-text-2)]">{label}</p>
            <SearchableSelect fullWidth disabled={isDisabled} value={manual.has(key) ? CUSTOM : value}
              placeholder={`Select ${label.toLowerCase()}`}
              aria-label={label} searchPlaceholder={`Search ${label.toLowerCase()}`}
              options={[{ value: "", label: "Clear selection" }, { value: CUSTOM, label: "Enter manually" }, ...options]}
              onValueChange={choice => {
                setManual(current => {
                  const next = new Set(current);
                  if (choice === CUSTOM) next.add(key); else next.delete(key);
                  return next;
                });
                if (choice !== CUSTOM) update(key, choice);
              }}
              notice={key !== "address-country" && places.isFetching ? "Loading places…" : undefined} />
            {manual.has(key) && <Input aria-label={`Enter ${label.toLowerCase()} manually`} value={value} readOnly={isDisabled}
              className="mt-2 w-full" onChange={event => update(key, event.target.value)} />}
          </div>;
        })}
      </div>
      {places.isError && <p role="status" className="text-caption text-[var(--color-text-3)]">Place suggestions couldn&apos;t load. Enter the location manually.</p>}
      {error && <p id={id} role="alert" className="text-sm text-[var(--color-danger-fg)]">{error}</p>}
      {needsReview && <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={keepManual} disabled={isSaving} onChange={event => {
          setKeepManual(event.target.checked);
          setError(null);
        }} /> Keep this location manually
      </label>}
      {review.latest && <ConflictReview disabled={isSaving} onUseSaved={onCancel} onConfirm={() => {
        if (!review.latest) return;
        const latest = locationDraft(review.latest);
        const rebased = { ...latest };
        for (const key of LOCATION_KEYS) if (draft[key].trim() !== original[key]) rebased[key] = draft[key];
        setDraft(rebased);
        setBeforeConflict(original);
        review.confirm();
        setKeepManual(false);
        setError(null);
      }}>
        <dl className="text-sm">{LOCATION_KEYS.map(key => (
          <div key={key} className="flex gap-2"><dt>{labels[key]}</dt><dd>{String(review.latest?.[key].answer ?? "Blank")}</dd></div>
        ))}</dl>
      </ConflictReview>}
      {inSection ? null : <Button type="button" variant="ghost" size="sm" disabled={isSaving} onClick={onCancel}>Cancel</Button>}
    </form>
  );
}
