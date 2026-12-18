"use client";

import { useRef, useState, type KeyboardEvent } from "react";
import { ArrowUpRight, RotateCcw, Trash2 } from "lucide-react";
import { ConfirmDialog } from "@/components/app/confirm-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/cn";
import { editChange, isEditable, isProfileIdentity, keepMineChange, removeChange, resetChange } from "@/lib/derive/autofill";
import { ORIGIN_LABEL, builderSectionOf, displayAnswer, draftRowOf, labelOf, originOf, sourceOf, statusOf } from "@/lib/derive/autofill-view";
import type { AutofillAnswer, AutofillChange, AutofillEntry } from "@/lib/schemas/resume-autofill";
import type { ResumeSectionKey } from "@/lib/schemas/resume-document";
import { answerChoices } from "@/lib/derive/autofill-fields";
import { isLocationKey, locationEntries } from "@/lib/derive/autofill-location";
import { AnswerEditor } from "./answer-editor";
import { LocationEditor } from "./location-editor";
import { AnswerView } from "./answer-view";
import { ConflictReview, useConflictBaseline } from "./conflict-review";

/** Saves a change, given whether it's for this version only; true once saved. `row` is the row it's from (`draftRowOf`):
 * a Reload after it was refused re-bases that row's editor only. */
export type SaveAutofill = (build: (onlyThis: boolean) => AutofillChange, row?: string) => Promise<boolean>;

type AutofillRowProps = {
  entry: AutofillEntry;
  /** The version's whole list, which says where some answers come from. */
  entries: readonly AutofillEntry[];
  canEdit: boolean;
  isSaving: boolean;
  onSave: SaveAutofill;
  onEditInBuilder: (section: ResumeSectionKey) => void;
  /** Picked from Add a question: the row shows its editor until it's saved or cancelled. */
  isOpened?: boolean;
  /** Reloads finished after this row's save was refused: its open editor re-bases on the answer each brought. */
  reloads?: number;
  onOpened?: () => void;
  onLocationEdit?: () => void;
  conflicted?: boolean;
  /** Its section is open for editing (Edit section, 2026-12-10): the answer shows in its editor until the footer's
   * Save changes or Cancel closes the section. */
  isSectionEditing?: boolean;
  /** Opens its section for editing, with the focus on this answer (Enter on the field). */
  onEditSection?: () => void;
};

/** Where a resume answer comes from, on its answer's hover. */
const FROM = { resume: "From the resume", profile: "From the candidate's profile", "work-history": "Counted from the work history", "self-id": "", ask: "" } as const;
/** An empty answer shows no "doesn't say" line (v5 §6.3, decided 2026-12-08); a voluntary self-ID question keeps its
 * guidance. */
const SELF_ID_NOTE = "Voluntary: add it only if the candidate chose to share it.";
/** A neutral prompt for an empty answer, never one that reads as a No (v5 §6, decided 2026-12-08). */
const placeholderOf = ({ key, type }: AutofillEntry) =>
  key?.endsWith("-url") ? "Enter URL" : answerChoices(key, type) ? "Select an option" : "Add answer";
/** An answer only the BDE adds (nothing holds it): its edit is the answer, so Reset removes it. */
const isOwnAnswer = (source: ReturnType<typeof sourceOf>) => source === "self-id" || source === "ask";
/** Questions whose answer is long: a box, as a form's text area. */
const LONG_KEYS = new Set(["summary", "why-this-role", "describe-project"]);
const isLong = (entry: AutofillEntry) => entry.kind === "CUSTOM" || LONG_KEYS.has(entry.key ?? "");

/** The answer's box, as a form's control (the 2026-12-08 design). */
const CONTROL = "flex min-h-9 w-full min-w-0 items-center gap-2 rounded-[var(--radius-md)] border bg-[var(--color-surface)] px-3 py-1.5 text-left text-body text-[var(--color-text)] shadow-[var(--shadow-control)] transition-[border-color,background-color] duration-200 ease-out motion-reduce:transition-none";
const HINT = "mt-1.5 text-caption text-[var(--color-text-3)]";
const IDENTITY_NOTE = "Name and email are managed by the candidate profile.";

/**
 * One question as a form's field (docs/04 Autofill tab, the 2026-12-08 design): its label, a "Set by BDE" tag on an
 * answer a BDE set (where a resume answer comes from shows on hover), and the answer in a box. Its section's Edit
 * section opens it for editing (2026-12-10; no pencil on each field), and the footer saves. One the resume or profile
 * replaced (07 Q15) offers Keep mine / Use the new one; a BDE's answer, Reset; a question of the user's own, Delete. A
 * list of records is changed in the Builder (07 Q42). `J` / `K` reach the field; Enter opens its section for editing.
 */
export function AutofillRow({ entry, entries, canEdit, isSaving, onSave, onEditInBuilder, isOpened = false, onOpened, onLocationEdit, reloads = 0, conflicted, isSectionEditing = false, onEditSection }: AutofillRowProps) {
  const [isEditingHere, setIsEditing] = useState(() => isOpened && canEdit && !onLocationEdit && isEditable(entry));
  const [wasOpened, setWasOpened] = useState(isOpened);
  if (wasOpened !== isOpened) {
    setWasOpened(isOpened);
    if (isOpened && !onLocationEdit) setIsEditing(true);
  }
  const [isConfirmingDelete, setIsConfirmingDelete] = useState(false);
  // In a section open for editing: Escape (or Use saved answer) puts the field back to its answer by opening its editor
  // anew, and an answer saved there shows as saved until the section closes.
  const [generation, setGeneration] = useState(0);
  const [isSavedInSection, setIsSavedInSection] = useState(false);
  const [wasSectionEditing, setWasSectionEditing] = useState(isSectionEditing);
  if (wasSectionEditing !== isSectionEditing) {
    setWasSectionEditing(isSectionEditing);
    if (!isSectionEditing) setIsSavedInSection(false);
  }
  const rowRef = useRef<HTMLLIElement>(null);
  const status = statusOf(entry);
  const mayEdit = canEdit && isEditable(entry);
  // A location answer opens with the others of its group, which the section opens as one (`onLocationEdit`).
  const inSection = isSectionEditing && mayEdit && status !== "review" && !isSavedInSection && !onLocationEdit;
  const isEditing = isEditingHere || (isOpened && mayEdit) || inSection;
  const isHeldBySection = isSectionEditing && !isSavedInSection && (inSection || (Boolean(onLocationEdit) && isOpened));
  const section = mayEdit && entry.key === "education-history" ? null : builderSectionOf(entry);
  const source = sourceOf(entry, entries);
  const origin = originOf(entry);
  const label = labelOf(entry);
  // Where a resume answer comes from shows on hover, not as a tag on every question (v5 §6.3, decided 2026-12-08).
  const fromTitle = entry.key === "country-rights" ? "Shared across this candidate’s resumes" : origin === "resume" && source ? FROM[source] || undefined : undefined;
  const canOpen = mayEdit && status !== "review";
  const shown = displayAnswer(entry.key, entry.answer);
  const location = isEditing && isLocationKey(entry.key) ? locationEntries(entries) : null;
  const openEditor = onLocationEdit ?? (() => setIsEditing(true));
  const isList = Array.isArray(entry.answer) && entry.answer.length > 0;
  // A closed editor hands the focus back to its field, so J / K carry on from there. In a section open for editing the
  // field stays open, back at its answer.
  const closeEditor = () => {
    if (isHeldBySection) {
      setGeneration((current) => current + 1);
      return;
    }
    setIsEditing(false);
    onOpened?.();
    requestAnimationFrame(() => rowRef.current?.focus());
  };
  const save = (build: (onlyThis: boolean) => AutofillChange) => onSave(build, draftRowOf(entry)).then((saved) => {
    if (!saved) return saved;
    if (isSectionEditing) {
      setIsSavedInSection(true);
      setIsEditing(false);
      onOpened?.();
    } else closeEditor();
    return saved;
  });
  const onKeyDown = (event: KeyboardEvent<HTMLLIElement>) => {
    if (event.target === event.currentTarget && event.key === "Enter" && canOpen && !isEditing) {
      event.preventDefault();
      if (onEditSection) onEditSection();
      else openEditor();
    }
  };
  const isIdentityInSection = isSectionEditing && isProfileIdentity(entry);
  const hasActions = !isEditing && (section || (mayEdit && (status === "review" || status === "edited" || status === "custom")));

  return (
    <li ref={rowRef} data-autofill-nav="" data-autofill-key={entry.key ?? undefined} tabIndex={-1} onKeyDown={onKeyDown}
      className={cn("bq-focus-target min-w-0 rounded-[var(--radius-md)]", (location || isLong(entry) || entry.type === "texts" || entry.type === "entries") && "@xl:col-span-2")}>
      {!location && <p className="mb-1.5 flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5 text-caption font-medium text-[var(--color-text-2)]">
        <span title={label === entry.question ? undefined : entry.question}>{label}</span>
        {origin === "bde" ? (
          <span title="Set on this version: it replaces BenchQ's answer" className="text-[var(--color-primary)]">
            {ORIGIN_LABEL.bde}
          </span>
        ) : null}
      </p>}
      {location ? (
        <LocationEditor key={generation} entries={location} isSaving={isSaving} row={draftRowOf(entry)} reloads={reloads} conflicted={conflicted}
          focusKey={isLocationKey(entry.key) && !isHeldBySection ? entry.key : undefined} onSave={save} onCancel={closeEditor}
          inSection={isHeldBySection} />
      ) : isEditing ? (
        <RowEditor key={generation} entry={entry} reloads={reloads} conflicted={conflicted} isSaving={isSaving} onSave={save} onCancel={closeEditor}
          inSection={isHeldBySection} />
      ) : isIdentityInSection ? (
        <>
          <Input disabled value={shown ?? ""} aria-label={`${label} (read only)`} aria-describedby={`identity-${entry.key}`} className="w-full sm:max-w-md" />
          <p id={`identity-${entry.key}`} className={HINT}>{IDENTITY_NOTE}</p>
        </>
      ) : canOpen && !isList ? (
        <div title={fromTitle} className={cn(CONTROL, "border-[var(--color-border-strong)]", isLong(entry) && "min-h-19 items-start")}>
          <span className={cn("min-w-0 flex-1 break-words", isLong(entry) ? "line-clamp-3 whitespace-pre-line" : "truncate", !shown && "text-[var(--color-text-3)]")}>
            {shown ?? placeholderOf(entry)}
          </span>
        </div>
      ) : (
        <div title={fromTitle} className={cn(CONTROL, status === "review" ? "border-[var(--color-warning-fg)]" : "border-[var(--color-border-strong)]", isList && "py-2")}>
          <div className="min-w-0 flex-1"><AnswerView answerKey={entry.key} answer={entry.answer} /></div>
        </div>
      )}
      {status === "review" ? (
        <p className="mt-1.5 text-caption text-[var(--color-warning-fg)]">
          Your answer “{displayAnswer(entry.key, entry.replaced) ?? "none"}” was replaced when the {source === "profile" ? "profile" : "resume"} changed it to “{shown ?? "none"}”.
        </p>
      ) : null}
      {status === "missing" && section ? (
        <p className={HINT}>The resume has none yet: they&apos;re added in the Builder.</p>
      ) : status === "missing" && source === "self-id" ? (
        <p className={HINT}>{SELF_ID_NOTE}</p>
      ) : null}
      {entry.also.length > 0 ? <p className={HINT}>Also asked as: {entry.also.join(" · ")}</p> : null}
      {hasActions ? (
        <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
          {section ? (
            <Button size="sm" variant="ghost" onClick={() => onEditInBuilder(section)} title="Lists of jobs, schools, projects and awards are changed in the resume itself">
              {canEdit ? section === "education" ? "Review or add education in Builder" : "Edit in Builder" : "Open in Builder"}<ArrowUpRight size={14} aria-hidden />
            </Button>
          ) : null}
          {mayEdit && status === "review" ? (
            <>
              <Button size="sm" variant="secondary" disabled={isSaving} onClick={() => void save((onlyThis) => keepMineChange(entry, onlyThis))}>Keep mine</Button>
              <Button size="sm" variant="ghost" disabled={isSaving} onClick={() => void save((onlyThis) => resetChange(entry, onlyThis))}>Use the new one</Button>
            </>
          ) : null}
          {mayEdit && status === "edited" ? (
            <Button size="sm" variant="ghost" disabled={isSaving} onClick={() => void save((onlyThis) => resetChange(entry, onlyThis))}
              title={isOwnAnswer(source) ? "Remove this answer" : `Back to the resume's answer: ${displayAnswer(entry.key, entry.built) ?? "none"}`}>
              <RotateCcw size={14} aria-hidden />{isOwnAnswer(source) ? "Remove" : "Reset"}
            </Button>
          ) : null}
          {mayEdit && status === "custom" ? (
            <Button size="sm" variant="ghost" disabled={isSaving} onClick={() => setIsConfirmingDelete(true)} aria-label={`Delete the question: ${entry.question}`}
              className="text-[var(--color-danger-fg)] hover:text-[var(--color-danger-fg)]">
              <Trash2 size={14} aria-hidden />Delete
            </Button>
          ) : null}
        </div>
      ) : null}
      <ConfirmDialog open={isConfirmingDelete} title="Delete this question?" confirmLabel="Delete" tone="danger" cancelLabel="Keep it" isBusy={isSaving}
        onCancel={() => setIsConfirmingDelete(false)}
        onConfirm={() => { setIsConfirmingDelete(false); void save((onlyThis) => removeChange(entry, onlyThis)); }}>
        <p>“{entry.question}” and its answer go, and the extension stops filling it.</p>
      </ConfirmDialog>
    </li>
  );
}

type RowEditorProps = {
  entry: AutofillEntry;
  /** In a section open for editing: no Cancel of its own, and no focus taken (2026-12-10). */
  inSection?: boolean;
  /** Reloads finished after this row's save was refused: each re-bases the editor on the answer it brought. */
  reloads?: number;
  conflicted?: boolean;
  isSaving: boolean;
  onSave: (build: (onlyThis: boolean) => AutofillChange) => Promise<unknown> | void;
  onCancel: () => void;
};

/**
 * A row's editor, which keeps the answer as it stood when it opened: a save sends that as the answer the user was
 * shown, so one changed meanwhile (another tab, the extension) is refused (409), not saved over, even after another
 * row's save read the whole list again (the PR 129 review, finding 3). An explicit Reload after that refusal re-bases it
 * on the answer now saved once the user reviews it beside the draft and explicitly keeps the draft.
 * Only the editor whose save was refused re-bases: another open editor keeps the answer it opened on, and its
 * own save is refused in turn. Background reads never move it (Abdul's reviews of #140). Exported for its test.
 */
export function RowEditor({ entry, reloads = 0, conflicted, isSaving, onSave, onCancel, inSection = false }: RowEditorProps) {
  const review = useConflictBaseline(entry, reloads);
  const shown = review.baseline;
  // A question of the user's own sends the answer it had when the editor opened too, so the route refuses a save over
  // an answer changed meanwhile, as it does for BenchQ's questions (PR #140's review; backend/candidates/autofill.py
  // `unseen`).
  const saveAnswer = (answer: AutofillAnswer) => {
    if (answer === null) {
      return onSave(onlyThis => resetChange(shown, onlyThis));
    }
    return onSave((onlyThis) => (shown.kind === "CUSTOM"
      ? { edit: {}, built: {}, reset: [], add: { [shown.question]: String(answer) }, remove: [], answered: { [shown.question]: shown.answer ?? null }, onlyThis }
      : editChange(shown, answer, shown.key === "education-history" || shown.key === "work-history" || onlyThis)));
  };
  return (
    <AnswerEditor question={shown.question} type={shown.type} initial={shown.answer} original={shown.kind === "EDITED" ? shown.built : shown.answer} isSaving={isSaving} draftRow={draftRowOf(shown)}
      blocked={conflicted || Boolean(review.latest)} conflict={review.latest &&
        <ConflictReview disabled={isSaving} onConfirm={review.confirm} onUseSaved={onCancel}>
          <AnswerView answerKey={review.latest.key} answer={review.latest.answer} />
        </ConflictReview>}
      canClear={shown.kind === "EDITED" && shown.built == null}
      answerKey={shown.key} inSection={inSection}
      isMultiline={isLong(shown)} onSave={saveAnswer} onCancel={onCancel} />
  );
}
