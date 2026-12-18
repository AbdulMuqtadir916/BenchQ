"use client";

import { useId, useState, type KeyboardEvent } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { addChange, customAnswer, questionError } from "@/lib/derive/autofill";
import type { AutofillEntry } from "@/lib/schemas/resume-autofill";
import type { SaveAutofill } from "./autofill-row";
import { ADD_ROW } from "@/lib/derive/autofill-view";
import { answerChoices } from "@/lib/derive/autofill-fields";
import { useUnsavedAnswer } from "./use-unsaved-answers";
import { ConflictReview, useConflictBaseline } from "./conflict-review";

const OWN = "";

type AddQuestionProps = {
  entries: readonly AutofillEntry[];
  /** BenchQ's questions with no answer yet (self-identification first): picking one opens its own editor, in its row. */
  available: readonly AutofillEntry[];
  isSaving: boolean;
  onSave: SaveAutofill;
  onPickQuestion: (key: string) => void;
  onDone: () => void;
  conflicted?: boolean;
  reloads?: number;
};

/** A question for this version: one of BenchQ's that has no answer yet, picked from the list (its row then takes the
 * answer, in the control its type takes), or one of the user's own with its answer, such as "Why do you want to work
 * here?" (07 Q14). A question already here, in any capitals or punctuation, gets the new answer (Q43). Opened from "Add
 * a question"; Esc or Cancel closes it, and a save closes it. */
export function AddQuestion({ entries, available, isSaving, onSave, onPickQuestion, onDone, conflicted, reloads = 0 }: AddQuestionProps) {
  const id = useId();
  const [picked, setPicked] = useState(OWN);
  const [question, setQuestion] = useState("");
  const [answer, setAnswer] = useState("");
  const [error, setError] = useState<string | null>(null);
  const choices = answerChoices(null, null, question);
  const review = useConflictBaseline(entries, reloads);
  const submit = async () => {
    if (conflicted || review.latest) { setError("Review the latest saved answer before saving this draft."); return false; }
    const problem = questionError(question, entries) ?? (answer.trim() ? null : "Write the answer.");
    setError(problem);
    if (problem) return false;
    // The footer's Save changes counts what saved (v5 §6, decided 2026-12-08).
    const saved = await onSave((onlyThis) => addChange(question, answer, onlyThis, customAnswer(question, review.baseline)), ADD_ROW);
    if (saved) onDone();
    else setError("This question didn't save. Try again.");
    return saved;
  };
  // The footer's Save changes and Cancel reach it too (2026-12-08).
  useUnsavedAnswer(picked === OWN && Boolean(question.trim() || answer.trim()), ADD_ROW, { save: () => submit(), cancel: onDone });
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Escape" && !isSaving) {
      event.preventDefault();
      event.stopPropagation();
      onDone();
    }
  };

  return (
    <form onSubmit={(event) => event.preventDefault()} onKeyDown={onKeyDown} aria-labelledby={`${id}-title`}
      className="space-y-3 border-b border-[var(--color-border)] bg-[var(--color-surface-2)] px-4 py-3">
      <p id={`${id}-title`} className="text-body-strong text-[var(--color-text)]">New question</p>
      {available.length > 0 ? (
        <div className="space-y-1">
          <label htmlFor={`${id}-pick`} className="text-label text-[var(--color-text-2)]">Question</label>
          <select id={`${id}-pick`} value={picked} disabled={isSaving || Boolean(question.trim() || answer.trim())} onChange={(event) => setPicked(event.target.value)} autoFocus
            className="bq-input w-full text-body sm:max-w-md">
            <option value={OWN}>Write my own question</option>
            <optgroup label="BenchQ's questions with no answer yet">
              {available.map((entry) => <option key={entry.key} value={entry.key ?? ""}>{entry.question}</option>)}
            </optgroup>
          </select>
        </div>
      ) : null}
      {picked === OWN ? (
        <>
          <div className="space-y-1">
            <label htmlFor={`${id}-question`} className="text-label text-[var(--color-text-2)]">Question, as forms ask it</label>
            <Input id={`${id}-question`} autoFocus={available.length === 0} placeholder="Why do you want to work here?" value={question} maxLength={300}
              readOnly={isSaving} onChange={(event) => setQuestion(event.target.value)} className="w-full" />
          </div>
          <div className="space-y-1">
            <label htmlFor={`${id}-answer`} className="text-label text-[var(--color-text-2)]">Answer</label>
            {choices ? (
              <>
                <select id={`${id}-answer`} value={answer} disabled={isSaving} onChange={(event) => setAnswer(event.target.value)}
                  className="bq-input w-full text-body sm:max-w-md" aria-invalid={error ? true : undefined}
                  aria-describedby={`${id}-voluntary${error ? ` ${id}-error` : ""}`}>
                  <option value="">Select an option</option>
                  {answer && !choices.some(choice => choice.value === answer) && <option value={answer}>{answer}</option>}
                  {choices.map(choice => <option key={choice.value} value={choice.value}>{choice.label}</option>)}
                </select>
                <p id={`${id}-voluntary`} className="text-caption text-[var(--color-text-3)]">Voluntary. Use the answer the candidate chose to share.</p>
              </>
            ) : <textarea id={`${id}-answer`} rows={3} value={answer} maxLength={4000} readOnly={isSaving} onChange={(event) => setAnswer(event.target.value)}
              aria-invalid={error ? true : undefined} aria-describedby={error ? `${id}-error` : undefined}
              className="bq-input h-auto w-full py-2 text-body" placeholder="The answer the extension fills" />}
          </div>
        </>
      ) : <p className="text-sm text-[var(--color-text-3)]">Its answer goes in its own row, in the control it takes.</p>}
      {error ? <p id={`${id}-error`} role="alert" className="text-sm text-[var(--color-danger-fg)]">{error}</p> : null}
      {review.latest && <ConflictReview disabled={isSaving} onConfirm={() => { review.confirm(); setError(null); }} onUseSaved={onDone}>
        <p className="break-words text-sm">{String(customAnswer(question, review.latest) ?? "Blank")}</p>
      </ConflictReview>}
      <div className="flex flex-wrap items-center gap-2">
        {picked !== OWN && <Button type="button" size="sm" disabled={isSaving} onClick={() => onPickQuestion(picked)}>Answer it</Button>}
        <Button type="button" size="sm" variant="secondary" disabled={isSaving} onClick={onDone}>Cancel</Button>
      </div>
    </form>
  );
}
