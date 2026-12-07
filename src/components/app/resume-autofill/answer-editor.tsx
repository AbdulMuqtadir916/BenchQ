"use client";

import { useId, useState, type KeyboardEvent } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { draftOf, parseDraft } from "@/lib/derive/autofill";
import type { AutofillAnswer, AutofillAnswerType } from "@/lib/schemas/resume-autofill";
import { useUnsavedAnswer } from "./use-unsaved-answers";

/** Questions with set answers, asked as a dropdown of the wordings forms use (plan v4, PR 12): one answer each. Race
 * takes several, so it keeps its suggestions. */
const DROPDOWN_KEYS = new Set(["work-auth-status", "willing-to-travel", "security-clearance", "veteran-status", "disability-status",
  "gender", "pronouns", "hispanic-latino", "sexual-orientation", "transgender", "lgbtq", "phone-type", "salary-currency"]);

/** A Yes or a No, picked as one of two buttons (a radio pair: the arrow keys move between them). */
const YES_NO = "flex h-9 min-w-16 cursor-pointer items-center justify-center rounded-[var(--radius-md)] border border-[var(--color-border)] px-4 text-body text-[var(--color-text-2)] hover:bg-[var(--color-surface-2)] has-[:checked]:border-[var(--color-primary)] has-[:checked]:bg-[var(--color-primary-subtle)] has-[:checked]:text-[var(--color-primary-subtle-fg)] has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-[var(--color-focus-ring)] has-[:disabled]:cursor-not-allowed has-[:disabled]:opacity-50";

type AnswerEditorProps = {
  answerKey?: string | null;
  /** The question, which names the field. */
  question: string;
  type: AutofillAnswerType | null;
  initial: AutofillAnswer | undefined;
  /** A long answer (a summary, a question of the user's own) gets a box; Ctrl/⌘+Enter saves it. */
  isMultiline: boolean;
  /** Wordings forms commonly offer (self-identification), listed under a one-line answer; any answer can be typed. */
  suggestions?: readonly string[];
  isSaving: boolean;
  onSave: (answer: AutofillAnswer) => void | Promise<unknown>;
  onCancel: () => void;
  /** The row the answer is on (`draftRowOf`): a filter or a search keeps it in view while it's being written. */
  draftRow: string;
};

/** One answer being written, in the control its type takes. Enter saves a one-line answer, Esc cancels. */
export function AnswerEditor({ answerKey, question, type, initial, isMultiline, suggestions, isSaving, onSave, onCancel, draftRow }: AnswerEditorProps) {
  const id = useId();
  const [draft, setDraft] = useState(() => draftOf(initial));
  const [error, setError] = useState<string | null>(null);
  const [custom, setCustom] = useState(false);
  const choices = suggestions && answerKey && DROPDOWN_KEYS.has(answerKey) ? suggestions : null;
  const listChoices = type === "texts" ? suggestions : undefined;
  const selected = draft.split("\n").filter(Boolean);
  const isBox = isMultiline || type === "texts";

  const submit = () => {
    if (answerKey === "hours-per-week" && (!Number.isInteger(Number(draft)) || Number(draft) < 1 || Number(draft) > 80)) {
      setError("Enter a whole number of hours from 1 to 80.");
      return;
    }
    const parsed = parseDraft(draft, type);
    if ("error" in parsed) setError(parsed.error);
    else return onSave(parsed.answer);
  };
  // The footer's Save changes and Cancel reach this editor too (2026-12-08).
  useUnsavedAnswer(draft !== draftOf(initial), draftRow, { save: submit, cancel: onCancel });
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onCancel();
    } else if (event.key === "Enter" && !(event.target instanceof HTMLButtonElement) && (!isBox || event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      submit();
    }
  };
  const field = {
    id: `${id}-answer`,
    "aria-label": `Answer to: ${question}`,
    "aria-invalid": error ? true : undefined,
    "aria-describedby": error ? `${id}-error` : type === "texts" ? `${id}-hint` : undefined,
    autoFocus: true,
    value: draft,
    // What's saving stays what was sent: an answer changed meanwhile would close with the editor.
    readOnly: isSaving,
  };

  return (
    <form className="mt-2 space-y-2" onKeyDown={onKeyDown} onSubmit={(event) => { event.preventDefault(); submit(); }}>
      {type === "boolean" ? (
        <div role="radiogroup" aria-label={field["aria-label"]} aria-invalid={field["aria-invalid"]} aria-describedby={field["aria-describedby"]}
          className="flex gap-2">
          {(["yes", "no"] as const).map((value) => (
            <label key={value} className={YES_NO}>
              <input type="radio" name={`${id}-answer`} value={value} checked={draft === value} disabled={isSaving} className="sr-only"
                autoFocus={draft === value || (value === "yes" && draft !== "no")} onChange={() => setDraft(value)} />
              {value === "yes" ? "Yes" : "No"}
            </label>
          ))}
        </div>
      ) : listChoices ? (
        <fieldset disabled={isSaving} aria-describedby={error ? `${id}-error` : undefined}>
          <legend className="sr-only">{question}</legend>
          {[...new Set([...listChoices, ...selected])].map(option => (
            <label key={option} className="flex items-center gap-2 py-1">
              <input type="checkbox" checked={selected.includes(option)} onChange={event =>
                setDraft((event.target.checked ? [...selected, option] : selected.filter(item => item !== option)).join("\n"))} />
              {option}
            </label>
          ))}
        </fieldset>
      ) : choices ? (
        <>
          <select aria-label={field["aria-label"]} className="bq-input w-full sm:max-w-md" disabled={isSaving}
            value={custom ? "__custom" : draft} onChange={event => {
              setCustom(event.target.value === "__custom");
              if (event.target.value !== "__custom") setDraft(event.target.value);
            }}>
            <option value="">Choose…</option>
            {[...new Set([...choices, ...(initial ? [draftOf(initial)] : [])])].map(option => <option key={option}>{option}</option>)}
            <option value="__custom">Other wording…</option>
          </select>
          {custom && <Input {...field} aria-label="Other wording" onChange={event => setDraft(event.target.value)} />}
        </>
      ) : isBox ? (
        <textarea {...field} rows={type === "texts" ? 5 : 4} onChange={(event) => setDraft(event.target.value)} className="bq-input h-auto w-full py-2 text-body" />
      ) : (
        // `step="any"`: a rate of 85.5 or 7.5 years is an answer, which the browser's whole-number step refused on Save
        // (the PR 129 review, finding 4).
        <Input {...field} type={type === "number" ? "number" : type === "date" ? "date" : "text"} min={type === "number" ? 0 : undefined}
          step={type === "number" ? "any" : undefined}
          inputMode={type === "number" ? "decimal" : undefined} onChange={(event) => setDraft(event.target.value)} className="w-full sm:max-w-md"
          list={suggestions?.length ? `${id}-suggestions` : undefined} />
      )}
      {suggestions?.length && !choices && !listChoices ? (
        <>
          <datalist id={`${id}-suggestions`}>{suggestions.map((option) => <option key={option} value={option} />)}</datalist>
          <div className="flex flex-wrap gap-1.5" aria-label="Common answers">
            {suggestions.map((option) => (
              <button key={option} type="button" onClick={() => setDraft(option)} aria-pressed={draft === option}
                className="rounded-[var(--radius-sm)] border border-[var(--color-border)] px-2 py-0.5 text-sm text-[var(--color-text-2)] hover:bg-[var(--color-surface-2)] aria-pressed:border-[var(--color-primary)] aria-pressed:text-[var(--color-text)]">
                {option}
              </button>
            ))}
          </div>
        </>
      ) : null}
      {type === "texts" && !listChoices ? <p id={`${id}-hint`} className="text-sm text-[var(--color-text-3)]">One per line.</p> : null}
      {error ? <p id={`${id}-error`} role="alert" className="text-sm text-[var(--color-danger-fg)]">{error}</p> : null}
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" size="sm" disabled={isSaving}>{isSaving ? "Saving…" : "Save"}</Button>
        <Button type="button" size="sm" variant="ghost" onClick={onCancel}>Cancel</Button>
        {isBox ? <span className="text-sm text-[var(--color-text-3)]">Ctrl+Enter saves</span> : null}
      </div>
    </form>
  );
}
