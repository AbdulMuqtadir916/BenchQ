"use client";

import { useRef, useState, type KeyboardEvent } from "react";
import { ArrowUpRight, Pencil, RotateCcw, Trash2 } from "lucide-react";
import { ConfirmDialog } from "@/components/app/confirm-dialog";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/cn";
import { editChange, isEditable, keepMineChange, removeChange, resetChange } from "@/lib/derive/autofill";
import { ANSWER_SUGGESTIONS, ORIGIN_LABEL, builderSectionOf, displayAnswer, draftRowOf, originOf, sourceOf, statusOf } from "@/lib/derive/autofill-view";
import type { AutofillAnswer, AutofillChange, AutofillEntry } from "@/lib/schemas/resume-autofill";
import type { ResumeSectionKey } from "@/lib/schemas/resume-document";
import { AnswerEditor } from "./answer-editor";
import { AnswerView } from "./answer-view";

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
};

/** Where a resume answer comes from, on its tag's hover. */
const FROM = { resume: "From the resume", profile: "From the candidate's profile", "work-history": "Counted from the work history", "self-id": "", ask: "" } as const;
const UNKNOWN = {
  resume: "The resume doesn't say.", profile: "The profile doesn't say.", "work-history": "No dated job to count from.",
  "self-id": "Voluntary: add it only if the candidate chose to share it.", ask: "Ask the candidate.",
} as const;
/** An answer only the BDE adds (nothing holds it): its edit is the answer, so Reset removes it. */
const isOwnAnswer = (source: ReturnType<typeof sourceOf>) => source === "self-id" || source === "ask";
/** Questions whose answer is long: a box, as a form's text area. */
const LONG_KEYS = new Set(["summary", "why-this-role", "describe-project"]);
const isLong = (entry: AutofillEntry) => entry.kind === "CUSTOM" || LONG_KEYS.has(entry.key ?? "");

/** The answer's box, as a form's control (the 2026-12-08 design). */
const CONTROL = "flex min-h-9 w-full min-w-0 items-center gap-2 rounded-[var(--radius-md)] border bg-[var(--color-surface)] px-3 py-1.5 text-left text-body text-[var(--color-text)] shadow-[var(--shadow-control)] transition-[border-color,background-color] duration-200 ease-out motion-reduce:transition-none";
const OPENS = "cursor-pointer border-[var(--color-border-strong)] hover:border-[var(--color-text-3)] hover:bg-[var(--color-surface-2)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-focus-ring)] disabled:cursor-not-allowed disabled:opacity-60";
const HINT = "mt-1.5 text-caption text-[var(--color-text-3)]";

/**
 * One question as a form's field (docs/04 Autofill tab, the 2026-12-08 design): its label, a tag saying whether the
 * answer is from the resume or set by a BDE, and the answer in a box a click opens for editing. One the resume or
 * profile replaced (07 Q15) offers Keep mine / Use the new one; a BDE's answer, Reset; a question of the user's own,
 * Delete. A list of records is changed in the Builder (07 Q42). `J` / `K` reach the field; Enter opens its editor.
 */
export function AutofillRow({ entry, entries, canEdit, isSaving, onSave, onEditInBuilder, isOpened = false, onOpened, reloads = 0 }: AutofillRowProps) {
  const [isEditingHere, setIsEditing] = useState(false);
  const [isConfirmingDelete, setIsConfirmingDelete] = useState(false);
  const rowRef = useRef<HTMLLIElement>(null);
  const status = statusOf(entry);
  const mayEdit = canEdit && isEditable(entry);
  const isEditing = isEditingHere || (isOpened && mayEdit);
  const section = builderSectionOf(entry);
  const source = sourceOf(entry, entries);
  const origin = originOf(entry);
  const canOpen = mayEdit && status !== "review";
  const shown = displayAnswer(entry.key, entry.answer);
  const isList = Array.isArray(entry.answer) && entry.answer.length > 0;
  // A closed editor hands the focus back to its field, so J / K carry on from there.
  const closeEditor = () => {
    setIsEditing(false);
    onOpened?.();
    requestAnimationFrame(() => rowRef.current?.focus());
  };
  const save = (build: (onlyThis: boolean) => AutofillChange) => onSave(build, draftRowOf(entry)).then((saved) => {
    if (saved) closeEditor();
    return saved;
  });
  const onKeyDown = (event: KeyboardEvent<HTMLLIElement>) => {
    if (event.target === event.currentTarget && event.key === "Enter" && canOpen && !isEditing) {
      event.preventDefault();
      setIsEditing(true);
    }
  };
  const hasActions = !isEditing && (section || (mayEdit && (status === "review" || status === "edited" || status === "custom")));

  return (
    <li ref={rowRef} data-autofill-nav="" data-autofill-key={entry.key ?? undefined} tabIndex={-1} onKeyDown={onKeyDown}
      className={cn("bq-focus-target min-w-0 rounded-[var(--radius-md)]", (isLong(entry) || entry.type === "texts" || entry.type === "entries") && "sm:col-span-2")}>
      <p className="mb-1.5 flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5 text-caption font-medium text-[var(--color-text-2)]">
        <span>{entry.question}</span>
        {origin ? (
          <span title={origin === "bde" ? "Set on this version: it replaces BenchQ's answer" : (source && FROM[source]) || undefined}
            className={origin === "bde" ? "text-[var(--color-primary)]" : "text-[var(--color-text-3)]"}>
            {ORIGIN_LABEL[origin]}
          </span>
        ) : null}
      </p>
      {isEditing ? (
        <RowEditor entry={entry} reloads={reloads} isSaving={isSaving} onSave={save} onCancel={closeEditor} />
      ) : canOpen && !isList ? (
        <button type="button" disabled={isSaving} onClick={() => setIsEditing(true)}
          aria-label={`${shown ? "Edit the answer to" : "Add an answer to"}: ${entry.question}`}
          className={cn(CONTROL, OPENS, isLong(entry) && "min-h-19 items-start")}>
          <span className={cn("min-w-0 flex-1 break-words", isLong(entry) ? "line-clamp-3 whitespace-pre-line" : "truncate", !shown && "text-[var(--color-text-3)]")}>
            {shown ?? "Add an answer"}
          </span>
          <Pencil size={13} aria-hidden className="shrink-0 text-[var(--color-text-3)]" />
        </button>
      ) : (
        <div className={cn(CONTROL, status === "review" ? "border-[var(--color-warning-fg)]" : "border-[var(--color-border-strong)]", isList && "py-2")}>
          <div className="min-w-0 flex-1"><AnswerView answerKey={entry.key} answer={entry.answer} /></div>
          {canOpen ? (
            <Button size="sm" variant="ghost" disabled={isSaving} onClick={() => setIsEditing(true)} aria-label={`Edit the answer to: ${entry.question}`}>
              <Pencil size={13} aria-hidden />
            </Button>
          ) : null}
        </div>
      )}
      {status === "review" ? (
        <p className="mt-1.5 text-caption text-[var(--color-warning-fg)]">
          Your answer “{displayAnswer(entry.key, entry.replaced) ?? "none"}” was replaced when the {source === "profile" ? "profile" : "resume"} changed it to “{shown ?? "none"}”.
        </p>
      ) : null}
      {status === "missing" && section ? (
        <p className={HINT}>The resume has none yet: they&apos;re added in the Builder.</p>
      ) : status === "missing" && source ? (
        <p className={HINT}>{UNKNOWN[source]}</p>
      ) : null}
      {entry.also.length > 0 ? <p className={HINT}>Also asked as: {entry.also.join(" · ")}</p> : null}
      {hasActions ? (
        <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
          {section ? (
            <Button size="sm" variant="ghost" onClick={() => onEditInBuilder(section)} title="Lists of jobs, schools, projects and awards are changed in the resume itself">
              {canEdit ? "Edit in Builder" : "Open in Builder"}<ArrowUpRight size={14} aria-hidden />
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
  /** Reloads finished after this row's save was refused: each re-bases the editor on the answer it brought. */
  reloads?: number;
  isSaving: boolean;
  onSave: (build: (onlyThis: boolean) => AutofillChange) => Promise<unknown> | void;
  onCancel: () => void;
};

/**
 * A row's editor, which keeps the answer as it stood when it opened: a save sends that as the answer the user was
 * shown, so one changed meanwhile (another tab, the extension) is refused (409), not saved over, even after another
 * row's save read the whole list again (the PR 129 review, finding 3). An explicit Reload after that refusal re-bases it
 * on the answer now saved and shows that answer in place of the draft, so the user sees it before the next save goes
 * through. Only the editor whose save was refused re-bases: another open editor keeps the answer it opened on, and its
 * own save is refused in turn. Background reads never move it (Abdul's reviews of #140). Exported for its test.
 */
export function RowEditor({ entry, reloads = 0, isSaving, onSave, onCancel }: RowEditorProps) {
  const [opened, setOpened] = useState({ reloads, entry });
  if (opened.reloads !== reloads) setOpened({ reloads, entry });
  const shown = opened.reloads === reloads ? opened.entry : entry;
  // A question of the user's own sends the answer it had when the editor opened too, so the route refuses a save over
  // an answer changed meanwhile, as it does for BenchQ's questions (PR #140's review; backend/candidates/autofill.py
  // `unseen`).
  const saveAnswer = (answer: AutofillAnswer) =>
    onSave((onlyThis) => (shown.kind === "CUSTOM"
      ? { edit: {}, built: {}, reset: [], add: { [shown.question]: String(answer) }, remove: [], answered: { [shown.question]: shown.answer ?? null }, onlyThis }
      : editChange(shown, answer, onlyThis)));
  // A Reload that re-based this editor opens it afresh on the answer now saved, so no draft typed before it stays.
  return (
    <AnswerEditor key={opened.reloads} question={shown.question} type={shown.type} initial={shown.answer} isSaving={isSaving} draftRow={draftRowOf(shown)}
      answerKey={shown.key} suggestions={shown.key ? ANSWER_SUGGESTIONS[shown.key] : undefined}
      isMultiline={isLong(shown)} onSave={saveAnswer} onCancel={onCancel} />
  );
}
