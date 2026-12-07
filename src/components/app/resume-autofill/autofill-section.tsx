"use client";

import { useState } from "react";
import { Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/cn";
import { isEditable } from "@/lib/derive/autofill";
import { draftRowOf, statusOf, topicOf, type AutofillSection } from "@/lib/derive/autofill-view";
import type { AutofillEntry } from "@/lib/schemas/resume-autofill";
import type { ResumeSectionKey } from "@/lib/schemas/resume-document";
import { AddQuestion } from "./add-question";
import { AutofillRow, type SaveAutofill } from "./autofill-row";
import { TOPIC_ICONS } from "./topic-icons";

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
 * questions have an answer, then its fields. "Your questions" holds Add a question. */
export function AutofillSectionCard({ section, entries, canEdit, isSaving, onSave, onEditInBuilder, openKey, onOpened, onPickQuestion, reloads = NO_RELOADS }: AutofillSectionCardProps) {
  const [isAdding, setIsAdding] = useState(false);
  const Icon = TOPIC_ICONS[section.id];
  const complete = section.entries.filter((entry) => entry.answer != null).length;
  const isReview = section.id === "review";
  const isCustom = section.id === "custom";
  const titleId = `autofill-${section.id}-title`;

  return (
    <section id={`autofill-${section.id}`} data-autofill-topic={section.id} aria-labelledby={titleId}
      className={cn("scroll-mt-4 overflow-hidden rounded-[var(--radius-lg)] border bg-[var(--color-surface)] shadow-[var(--shadow-xs)] transition-[border-color,box-shadow] duration-200 ease-out motion-reduce:transition-none",
        isReview ? "border-[var(--color-warning-fg)]" : "border-[var(--color-border)] hover:border-[var(--color-border-strong)] hover:shadow-[var(--shadow-sm)]")}>
      <header className={cn("flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-[var(--color-border)] px-4 py-3.5",
        isReview ? "bg-[var(--color-warning-bg)]" : "bg-[var(--color-surface-2)]")}>
        <Icon size={17} aria-hidden className={cn("shrink-0", isReview ? "text-[var(--color-warning-fg)]" : "text-[var(--color-primary)]")} />
        <h3 id={titleId} className="text-h3 text-[var(--color-text)]">{section.title}</h3>
        {section.entries.length > 0 ? (
          <p className="ml-auto whitespace-nowrap text-caption text-[var(--color-text-3)]">
            <span className="text-mono-sm tabular">{complete}/{section.entries.length}</span> complete
          </p>
        ) : null}
        {isCustom && canEdit && !isAdding ? (
          <Button size="sm" variant="secondary" className={section.entries.length > 0 ? undefined : "ml-auto"} onClick={() => setIsAdding(true)}>
            <Plus size={14} aria-hidden />Add a question
          </Button>
        ) : null}
        {HINTS[section.id] ? <p className="w-full text-caption text-[var(--color-text-3)]">{HINTS[section.id]}</p> : null}
      </header>
      {isCustom && isAdding ? (
        <AddQuestion entries={entries} isSaving={isSaving} onSave={onSave} onDone={() => setIsAdding(false)}
          // BenchQ's questions with no answer yet, the personal ones first: picking one opens its own editor.
          available={entries.filter((entry) => entry.key && statusOf(entry) === "missing" && isEditable(entry))
            .sort((left, right) => personalFirst(right) - personalFirst(left))}
          onPickQuestion={(key) => { setIsAdding(false); onPickQuestion(key); }} />
      ) : null}
      {section.entries.length > 0 ? (
        <ul className="grid gap-4.5 px-4 py-5 sm:grid-cols-2">
          {section.entries.map((entry) => (
            <AutofillRow key={entry.key ?? `own:${entry.question}`} entry={entry} entries={entries} canEdit={canEdit} isSaving={isSaving} onSave={onSave} onEditInBuilder={onEditInBuilder}
              isOpened={openKey !== null && openKey === entry.key} onOpened={onOpened} reloads={reloads.get(draftRowOf(entry)) ?? 0} />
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
