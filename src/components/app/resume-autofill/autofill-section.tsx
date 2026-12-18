"use client";

import { useRef, useState } from "react";
import { Pencil, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/cn";
import { isEditable } from "@/lib/derive/autofill";
import { isLocationKey, LOCATION_KEYS, locationEntries } from "@/lib/derive/autofill-location";
import { ADD_ROW, draftRowOf, statusOf, topicOf, type AutofillSection } from "@/lib/derive/autofill-view";
import type { AutofillEntry } from "@/lib/schemas/resume-autofill";
import type { ResumeSectionKey } from "@/lib/schemas/resume-document";
import { AddQuestion } from "./add-question";
import { AutofillRow, type SaveAutofill } from "./autofill-row";
import { TOPIC_ICONS } from "./topic-icons";
import { openSection } from "./use-unsaved-answers";

/** The first field a section opened for editing focuses: an answer's own control, or the location group's. */
const FIELD = "input:not([disabled]), select:not([disabled]), textarea:not([disabled]), button[aria-haspopup]:not([disabled])";

type AutofillSectionCardProps = {
  section: AutofillSection;
  /** Every entry of the version: a new question is checked against them all. */
  entries: readonly AutofillEntry[];
  canEdit: boolean;
  isSaving: boolean;
  onSave: SaveAutofill;
  onEditInBuilder: (section: ResumeSectionKey) => void;
  /** One of BenchQ's questions picked from Add a question: its row opens its editor. */
  openKey: string | null;
  onOpened: () => void;
  onPickQuestion: (key: string) => void;
  /** By row (`draftRowOf`), the Reloads after that row's save was refused: only its open editor re-bases on the answers
   * each brought (Abdul's review of #140). */
  reloads?: ReadonlyMap<string, number>;
  refused?: ReadonlySet<string>;
  /** Open for editing (its Edit section, 2026-12-10), until the footer's Save changes or Cancel. */
  isEditingSection?: boolean;
};

const NO_RELOADS: ReadonlyMap<string, number> = new Map();

/** Self-identification, then screening, then the rest, in the list Add a question offers. */
const PERSONAL_ORDER: Partial<Record<AutofillSection["id"], number>> = { "self-id": 2, screening: 1 };
const personalFirst = (entry: AutofillEntry) => PERSONAL_ORDER[topicOf(entry)] ?? 0;

const HINTS: Partial<Record<AutofillSection["id"], string>> = {
  review: "The resume or the profile changed an answer you had written. Keep yours, or take the new one.",
  custom: "Questions forms ask that BenchQ doesn't, with your answers. The extension fills them wherever a form asks the same.",
};

/** One topic of the Autofill tab, as a form's section (the 2026-12-08 design): its icon, title and how many of its
 * questions have an answer, then its fields. Edit section opens every answer the user may change for editing at once,
 * and the footer saves them (2026-12-10). "Your questions" holds Add a question. */
export function AutofillSectionCard({ section, entries, canEdit, isSaving, onSave, onEditInBuilder, openKey, onOpened, onPickQuestion, reloads = NO_RELOADS, refused, isEditingSection = false }: AutofillSectionCardProps) {
  const [isAdding, setIsAdding] = useState(false);
  const [editingLocation, setEditingLocation] = useState<string | null>(null);
  // The location group saved while its section stays open (another answer there didn't save): it shows as saved.
  const [isLocationSaved, setIsLocationSaved] = useState(false);
  const [wasEditingSection, setWasEditingSection] = useState(isEditingSection);
  if (wasEditingSection !== isEditingSection) {
    setWasEditingSection(isEditingSection);
    setIsLocationSaved(false);
  }
  const sectionRef = useRef<HTMLElement>(null);
  const Icon = TOPIC_ICONS[section.id];
  const complete = section.entries.filter((entry) => entry.answer != null).length;
  const isReview = section.id === "review";
  const isCustom = section.id === "custom";
  const titleId = `autofill-${section.id}-title`;
  const hasLocationGroup = canEdit && section.id === "location" && Boolean(locationEntries(entries));
  const canEditSection = canEdit && section.entries.some((entry) => isEditable(entry) && statusOf(entry) !== "review");
  const sectionLocation = hasLocationGroup && isEditingSection && !isLocationSaved
    ? LOCATION_KEYS.find((key) => section.entries.some((entry) => entry.key === key && isEditable(entry))) ?? null : null;
  const requestedLocation = editingLocation ?? openKey ?? sectionLocation;
  const editSection = (key?: string) => {
    openSection(section.id);
    requestAnimationFrame(() => {
      const root = sectionRef.current;
      const row = key ? root?.querySelector(`[data-autofill-key="${CSS.escape(key)}"]`) : null;
      ((row?.querySelector<HTMLElement>(FIELD)) ?? root?.querySelector<HTMLElement>(FIELD))?.focus();
    });
  };
  const activeLocation = hasLocationGroup && isLocationKey(requestedLocation)
    && section.entries.some(entry => entry.key === requestedLocation && isEditable(entry)) ? requestedLocation : null;
  const locationAt = (entry: AutofillEntry) => isLocationKey(entry.key) ? LOCATION_KEYS.indexOf(entry.key) : LOCATION_KEYS.length;
  const ordered = section.id === "location" ? [...section.entries].sort((a, b) => locationAt(a) - locationAt(b)) : section.entries;

  return (
    <section ref={sectionRef} id={`autofill-${section.id}`} data-autofill-topic={section.id} aria-labelledby={titleId}
      className={cn("scroll-mt-4 rounded-[var(--radius-lg)] border bg-[var(--color-surface)] shadow-[var(--shadow-xs)] transition-[border-color,box-shadow] duration-200 ease-out motion-reduce:transition-none",
        isReview ? "border-[var(--color-warning-fg)]" : "border-[var(--color-border)] hover:border-[var(--color-border-strong)] hover:shadow-[var(--shadow-sm)]")}>
      <header className={cn("flex flex-wrap items-center gap-x-3 gap-y-1 rounded-t-[inherit] border-b border-[var(--color-border)] px-4 py-3.5",
        isReview ? "bg-[var(--color-warning-bg)]" : "bg-[var(--color-surface-2)]")}>
        <Icon size={17} aria-hidden className={cn("shrink-0", isReview ? "text-[var(--color-warning-fg)]" : "text-[var(--color-primary)]")} />
        <h3 id={titleId} className="text-h3 text-[var(--color-text)]">{section.title}</h3>
        {section.entries.length > 0 ? (
          <p className="ml-auto whitespace-nowrap text-caption text-[var(--color-text-3)]">
            <span className="text-mono-sm tabular">{complete}/{section.entries.length}</span> complete
          </p>
        ) : null}
        {canEditSection && !isEditingSection ? (
          <Button size="sm" variant="secondary" disabled={isSaving} onClick={() => editSection()} aria-label={`Edit section: ${section.title}`}>
            <Pencil size={14} aria-hidden />Edit section
          </Button>
        ) : null}
        {isCustom && canEdit && !isAdding ? (
          <Button size="sm" variant="secondary" disabled={isSaving} className={section.entries.length > 0 ? undefined : "ml-auto"} onClick={() => setIsAdding(true)}>
            <Plus size={14} aria-hidden />Add a question
          </Button>
        ) : null}
        {HINTS[section.id] ? <p className="w-full text-caption text-[var(--color-text-3)]">{HINTS[section.id]}</p> : null}
      </header>
      {isCustom && isAdding ? (
        <AddQuestion entries={entries} isSaving={isSaving} onSave={onSave} onDone={() => setIsAdding(false)}
          conflicted={refused?.has(ADD_ROW)} reloads={reloads.get(ADD_ROW)}
          // BenchQ's questions with no answer yet, the personal ones first: picking one opens its own editor.
          available={entries.filter((entry) => entry.key && statusOf(entry) === "missing" && isEditable(entry))
            .sort((left, right) => personalFirst(right) - personalFirst(left))}
          onPickQuestion={(key) => { setIsAdding(false); onPickQuestion(key); }} />
      ) : null}
      {section.entries.length > 0 ? (
        <ul className="grid gap-x-4 gap-y-3 px-3 py-3 @xl:grid-cols-2 @xl:px-4 @xl:py-4">
          {ordered.filter(entry => !activeLocation || !isLocationKey(entry.key) || entry.key === activeLocation).map((entry) => (
            <AutofillRow key={entry.key ?? `own:${entry.question}`} entry={entry} entries={entries} canEdit={canEdit} isSaving={isSaving} onSave={onSave} onEditInBuilder={onEditInBuilder}
              isOpened={(activeLocation !== null && entry.key === activeLocation) || (openKey !== null && openKey === entry.key)}
              onLocationEdit={hasLocationGroup && isLocationKey(entry.key) ? () => setEditingLocation(entry.key!) : undefined}
              isSectionEditing={isEditingSection} onEditSection={canEditSection ? () => editSection(entry.key ?? undefined) : undefined}
              onOpened={() => {
                if (entry.key === activeLocation) {
                  setEditingLocation(null);
                  if (isEditingSection) setIsLocationSaved(true);
                }
                onOpened();
              }} reloads={reloads.get(draftRowOf(entry)) ?? 0} conflicted={refused?.has(draftRowOf(entry))} />
          ))}
        </ul>
      ) : isCustom && !isAdding ? (
        <p className="px-4 py-5 text-sm text-[var(--color-text-3)]">
          No questions of your own yet. Add the ones forms keep asking, like “Why do you want to work here?”
        </p>
      ) : null}
    </section>
  );
}
