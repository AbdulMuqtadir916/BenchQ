"use client";

import { useId, useState, type KeyboardEvent, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SearchableSelect } from "@/components/ui/searchable-select";
import { draftOf } from "@/lib/derive/autofill";
import { answerChoices, parseFieldDraft } from "@/lib/derive/autofill-fields";
import type { AutofillAnswer, AutofillAnswerType } from "@/lib/schemas/resume-autofill";
import { useUnsavedAnswer } from "./use-unsaved-answers";

type AnswerEditorProps = {
  answerKey?: string | null;
  /** The question, which names the field. */
  question: string;
  type: AutofillAnswerType | null;
  initial: AutofillAnswer | undefined;
  canClear?: boolean;
  /** A long answer (a summary, a question of the user's own) gets a box. */
  isMultiline: boolean;
  isSaving: boolean;
  onSave: (answer: AutofillAnswer) => void | Promise<unknown>;
  onCancel: () => void;
  /** The row the answer is on (`draftRowOf`): a filter or a search keeps it in view while it's being written. */
  draftRow: string;
  blocked?: boolean;
  conflict?: ReactNode;
  /** In a section open for editing the footer's Cancel and Save changes stand for the field's own, and the section
   * puts the focus where it opened (2026-12-10). */
  inSection?: boolean;
};

/** One answer being written in the control its type takes. Escape discards its draft. */
export function AnswerEditor({ answerKey, question, type, initial, canClear = false, isMultiline, isSaving, onSave, onCancel, draftRow, blocked, conflict, inSection = false }: AnswerEditorProps) {
  const id = useId();
  const [draft, setDraft] = useState(() => draftOf(initial));
  const [error, setError] = useState<string | null>(null);
  const [custom, setCustom] = useState(false);
  const choices = answerChoices(answerKey, type, question);
  const isMultiple = type === "texts" && !!choices;
  const isBox = !choices && (isMultiline || type === "texts");
  const setValue = (value: string) => { setDraft(value); setError(null); };

  const submit = () => {
    if (blocked) { setError("Review the latest saved answer before saving this draft."); return false; }
    if (draft === draftOf(initial)) {
      onCancel();
      return true;
    }
    if (!draft.trim() && !canClear) {
      setError("Enter an answer or cancel this change.");
      return false;
    }
    if (draft.trim() && answerKey === "hours-per-week" && (!Number.isInteger(Number(draft)) || Number(draft) < 1 || Number(draft) > 80)) {
      setError("Enter a whole number of hours from 1 to 80.");
      return false;
    }
    const parsed = draft.trim() ? parseFieldDraft(draft, type, answerKey) : { answer: null };
    if ("error" in parsed) {
      setError(parsed.error);
      return false;
    }
    // A save that didn't go through leaves the editor open, saying so (v5 §6, decided 2026-12-08).
    return Promise.resolve(onSave(parsed.answer)).then((saved) => {
      if (saved === false) setError("This answer didn't save. Try again.");
      return saved;
    });
  };
  // The footer's Save changes and Cancel reach this editor too (2026-12-08).
  useUnsavedAnswer(draft !== draftOf(initial), draftRow, { save: submit, cancel: onCancel });
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Escape" && !isSaving) {
      event.preventDefault();
      event.stopPropagation();
      onCancel();
    }
  };
  const field = {
    id: `${id}-answer`,
    "aria-label": `Answer to: ${question}`,
    "aria-invalid": error ? true : undefined,
    "aria-describedby": error ? `${id}-error` : type === "texts" ? `${id}-hint` : undefined,
    autoFocus: !inSection,
    value: draft,
    // What's saving stays what was sent: an answer changed meanwhile would close with the editor.
    readOnly: isSaving,
  };

  return (
    <form noValidate className="mt-2 space-y-2" onKeyDown={onKeyDown} onSubmit={(event) => event.preventDefault()}>
      {isMultiple && choices ? (
        <ListChoices label={field["aria-label"]} choices={choices} draft={draft} onChange={setValue} isSaving={isSaving} />
      ) : choices ? (
        <ChoiceInput label={field["aria-label"]} choices={choices} draft={draft} onChange={setValue}
          custom={custom} onCustom={setCustom} allowCustom={type !== "boolean"} isSaving={isSaving}
          errorId={error ? `${id}-error` : undefined} isNumber={type === "number"} autoFocus={!inSection} />
      ) : isBox ? (
        <textarea {...field} rows={type === "texts" ? 5 : 4} onChange={(event) => setValue(event.target.value)} className="bq-input h-auto w-full py-2 text-body" />
      ) : (
        <Input {...field} type={type === "number" ? "number" : type === "date" ? "date" : answerKey === "email" ? "email" : "text"}
          min={type === "number" ? 0 : undefined} step={type === "number" ? "any" : undefined}
          inputMode={type === "number" ? "decimal" : answerKey?.endsWith("-url") ? "url" : undefined}
          onChange={(event) => setValue(event.target.value)} className="w-full sm:max-w-md" />
      )}
      {type === "texts" && !choices ? <p id={`${id}-hint`} className="text-sm text-[var(--color-text-3)]">One per line.</p> : null}
      {error ? <p id={`${id}-error`} role="alert" className="text-sm text-[var(--color-danger-fg)]">{error}</p> : null}
      {inSection ? null : (
        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" size="sm" variant="secondary" disabled={isSaving} onClick={onCancel}>Cancel</Button>
        </div>
      )}
      {conflict}
    </form>
  );
}


type Choice = { value: string; label: string };
type ChoiceProps = { label: string; choices: Choice[]; draft: string; onChange: (value: string) => void; isSaving: boolean };
const CUSTOM = "benchq-custom";

function ChoiceInput({ label, choices, draft, onChange, custom, onCustom, allowCustom, isSaving, errorId, isNumber, autoFocus }:
ChoiceProps & { custom: boolean; onCustom: (value: boolean) => void; allowCustom: boolean; errorId?: string; isNumber: boolean; autoFocus: boolean }) {
  const items = [{ value: "", label: "Select an option" }, ...choices];
  if (draft && !choices.some(({ value }) => value === draft)) items.push({ value: draft, label: draft });
  if (allowCustom) items.push({ value: CUSTOM, label: isNumber ? "Enter a different number" : "Other wording…" });
  const selected = custom ? CUSTOM : draft;
  const pick = (value: string) => {
    onCustom(value === CUSTOM);
    if (value !== CUSTOM) onChange(value);
  };
  return (
    <div className="space-y-2">
      {choices.length > 25 ? (
        <SearchableSelect fullWidth placeholder="Select an option" disabled={isSaving} value={selected}
          options={items} onValueChange={pick} aria-label={label} searchPlaceholder="Search options" />
      ) : (
        <select aria-label={label} aria-invalid={errorId ? true : undefined} aria-describedby={errorId} autoFocus={autoFocus}
          className="bq-input w-full sm:max-w-md" disabled={isSaving} value={selected} onChange={(event) => pick(event.target.value)}>
          {items.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
        </select>
      )}
      {custom && <Input aria-label={isNumber ? "Enter number of days" : "Other wording"} aria-describedby={errorId}
        type={isNumber ? "number" : "text"} min={isNumber ? 0 : undefined} autoFocus value={draft} readOnly={isSaving}
        onChange={event => onChange(event.target.value)} />}
    </div>
  );
}

function ListChoices({ label, choices, draft, onChange, isSaving }: ChoiceProps) {
  const [custom, setCustom] = useState("");
  const selected = draft.split("\n").filter(Boolean);
  const add = (value: string) => {
    const clean = value.trim();
    if (!clean || selected.includes(clean)) return;
    onChange([...selected, clean].join("\n"));
    setCustom("");
  };
  return (
    <div className="space-y-2">
      <SearchableSelect fullWidth placeholder="Add an option" disabled={isSaving} value=""
        options={choices.filter(({ value }) => !selected.includes(value))} onValueChange={add}
        aria-label={label} searchPlaceholder="Search options" />
      {selected.length > 0 && <ul className="flex flex-wrap gap-2" aria-label="Selected answers">
        {selected.map((value, index) => <li key={`${value}:${index}`}>
          <Button type="button" size="sm" variant="secondary" aria-label={`Remove ${value}`} disabled={isSaving}
            onClick={() => onChange(selected.filter((_, at) => at !== index).join("\n"))}>{value}<span aria-hidden>×</span></Button>
        </li>)}
      </ul>}
      <div className="flex flex-wrap gap-2">
        <Input aria-label="Other wording" value={custom} onChange={event => setCustom(event.target.value)} disabled={isSaving}
          className="min-w-0 flex-1" onKeyDown={event => {
            if (event.key === "Enter") { event.preventDefault(); event.stopPropagation(); add(custom); }
          }} />
        <Button type="button" size="sm" variant="secondary" disabled={isSaving || !custom.trim()} onClick={() => add(custom)}>Add</Button>
      </div>
    </div>
  );
}
