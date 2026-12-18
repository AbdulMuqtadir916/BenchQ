"use client";

import { useId, useState, type KeyboardEvent, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SearchableSelect } from "@/components/ui/searchable-select";
import { draftOf } from "@/lib/derive/autofill";
import { COUNTRIES, answerChoices, parseFieldDraft } from "@/lib/derive/autofill-fields";
import type { AutofillAnswer, AutofillAnswerType } from "@/lib/schemas/resume-autofill";
import { useUnsavedAnswer } from "./use-unsaved-answers";

type AnswerEditorProps = {
  answerKey?: string | null;
  /** The question, which names the field. */
  question: string;
  type: AutofillAnswerType | null;
  initial: AutofillAnswer | undefined;
  original?: AutofillAnswer;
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
export function AnswerEditor(props: AnswerEditorProps) {
  if (props.answerKey === "education-history") return <Schools {...props} />;
  if (props.answerKey === "work-history") return <EmploymentDates {...props} />;
  if (props.answerKey === "country-rights" || props.answerKey === "regional-pay") return <CountryRecords {...props} />;
  return <SimpleEditor {...props} />;
}

function SimpleEditor({ answerKey, question, type, initial, canClear = false, isMultiline, isSaving, onSave, onCancel, draftRow, blocked, conflict, inSection = false }: AnswerEditorProps) {
  const id = useId();
  const [draft, setDraft] = useState(() => draftOf(initial));
  const [error, setError] = useState<string | null>(null);
  const [custom, setCustom] = useState(false);
  const choices = answerKey === "skills" ? [] : answerChoices(answerKey, type, question);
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
      {choices.length > 0 && <SearchableSelect fullWidth placeholder="Add an option" disabled={isSaving} value=""
        options={choices.filter(({ value }) => !selected.includes(value))} onValueChange={add}
        aria-label={label} searchPlaceholder="Search options" />}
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


const RIGHTS = {
  citizen: "Citizen", authorized: "Currently authorized to work", unrestricted: "Unrestricted working rights",
  now: "Needs sponsorship now", future: "Needs sponsorship in future", transfer: "Needs visa transfer",
};
const BASES: Record<string, string[]> = {
  US: ["Green Card", "H-1B", "OPT", "STEM OPT", "CPT", "EAD"], CA: ["Open work permit", "Employer-specific permit"],
  GB: ["Settled status", "Skilled Worker", "Graduate visa"], IN: ["OCI", "Employment visa"],
};

function CountryRecords({ answerKey, initial, isSaving, onSave, onCancel, blocked, conflict, draftRow }: AnswerEditorProps) {
  const id = useId();
  const pay = answerKey === "regional-pay";
  const original = Array.isArray(initial) ? initial.filter((r): r is Record<string, unknown> => typeof r === "object") : [];
  const [rows, setRows] = useState(original);
  const patch = (i: number, changes: Record<string, unknown>) => setRows(rows.map((r, j) => j === i
    ? Object.fromEntries(Object.entries({...r, ...changes}).filter(([,v]) => v !== undefined && v !== "")) : r));
  const invalid = pay && rows.some(r => {
    const span = [r.minimum,r.expected,r.maximum].filter(v => typeof v === "number");
    return !r.currency || !r.period || ![...span,r.current,r.fixed,r.variable].some(v => typeof v === "number")
      || Object.values(r).some(v => typeof v === "number" && (v < 0 || v > 1e12))
      || span.some((n,i) => i > 0 && n < span[i-1]!);
  });
  useUnsavedAnswer(JSON.stringify(original) !== JSON.stringify(rows), draftRow, {
    save: () => blocked || invalid ? false : onSave(pay && !rows.length ? null : rows), cancel: onCancel,
  });
  return <fieldset disabled={isSaving} className="space-y-3">
    <p className="text-caption">{pay ? "Enter amounts in full currency units, not lakhs. Fixed and variable refer to current pay." : "Shared across this candidate’s resumes, including tailored versions. Leave unknown values unanswered."}</p>
    {rows.map((r, i) => {
      const code = String(r.country);
      return <fieldset key={code} className="space-y-3 rounded-lg border border-[var(--color-border)] p-3">
        <legend className="px-1 font-medium">{COUNTRIES.find(c => c.code === code)?.name ?? code}</legend>
        <div className="grid gap-3 @xl:grid-cols-2">
          {pay ? <>
            <label>Currency<select className="bq-input w-full" value={String(r.currency ?? "")} onChange={e=>patch(i,{currency:e.target.value})}>
              <option value="">Select currency</option>{Intl.supportedValuesOf("currency").map(v=><option key={v}>{v}</option>)}
            </select></label>
            <label>Pay period<select className="bq-input w-full" value={String(r.period ?? "")} onChange={e=>patch(i,{period:e.target.value})}>
              <option value="">Select period</option>{["Annual","Monthly","Hourly","Annual CTC"].map(v=><option key={v}>{v}</option>)}
            </select></label>
            {["minimum","expected","maximum","current","fixed","variable"].map(key => <label key={key} className="capitalize">{key}
              <Input type="number" min={0} step="any" value={String(r[key] ?? "")}
                onChange={e=>patch(i,{[key]:e.target.value ? Number(e.target.value) : undefined})}/></label>)}
          </> : <>
          {Object.entries(RIGHTS).map(([key, label]) => <label key={key} className="text-caption">{label}
            <select className="bq-input mt-1 w-full" value={String(r[key] ?? "")}
              onChange={e => patch(i, {[key]: e.target.value ? e.target.value === "true" : undefined})}>
              <option value="">Unanswered</option><option value="true">Yes</option><option value="false">No</option>
            </select></label>)}
          <label className="text-caption">Authorization basis
            <Input list={id+code} maxLength={120} value={String(r.basis ?? "")} onChange={e => patch(i,{basis:e.target.value})} />
            <datalist id={id+code}>{["Citizen","Permanent resident",...(BASES[code] ?? []),"Work permit","Student authorization","Not authorized"].map(v => <option key={v} value={v}/>)}</datalist>
          </label>
          <label className="text-caption">Authorization expiry
            <Input type="date" disabled={!!r.permanent} value={String(r.expiry ?? "")} onChange={e => patch(i,{expiry:e.target.value})}/>
          </label>
          <label><input type="checkbox" checked={!!r.permanent} onChange={e => patch(i,{permanent:e.target.checked || undefined,expiry:undefined})}/> No expiry</label></>}
        </div>
        <Button type="button" variant="secondary" onClick={() => setRows(rows.filter(item => item !== r))}>Remove country</Button>
      </fieldset>;
    })}
    <SearchableSelect fullWidth value="" disabled={isSaving} aria-label={pay ? "Add country for compensation" : "Add country for work authorization"} placeholder="Add country"
      searchPlaceholder="Search countries" options={COUNTRIES.filter(c => !rows.some(r => r.country === c.code)).map(c => ({value:c.code,label:c.name}))}
      onValueChange={country => setRows([...rows,{country}])}/>
    {!pay && !rows.length && original.length > 0 && <p role="alert">Saving will remove all shared country records from this candidate’s resumes.</p>}
    {invalid && <p role="alert">Select a currency, period and amount. Keep minimum, expected and maximum in ascending order.</p>}
    {conflict}
  </fieldset>;
}

const schoolFields = {
  school: "School name", degree: "Degree", level: "Degree level", field: "Major", minor: "Minor",
  start: "Start date", graduation_date: "Graduation date", status: "Study status", grading: "Grading system",
  grade: "GPA or grade", scale: "Grade scale", country: "Country", state: "State or province", city: "City", honors: "Honors",
};

function EmploymentDates({ original, initial, isSaving, onSave, onCancel, blocked, conflict, draftRow }: AnswerEditorProps) {
  const records = (value: AutofillAnswer | undefined) =>
    Array.isArray(value) ? value.filter((row): row is Record<string, unknown> => typeof row === "object") : [];
  const saved = records(initial);
  const built = records(original);
  const [rows, setRows] = useState(saved);
  const [active, setActive] = useState<number | null>(saved.length === 1 ? 0 : null);
  const same = (left: typeof rows, right: typeof rows) => JSON.stringify(left) === JSON.stringify(right);
  const month = (value: unknown) => typeof value === "string" ? /^(\d{4}-(?:0[1-9]|1[0-2]))(?:-\d{2})?$/.exec(value)?.[1] ?? "" : "";
  const invalidDates = rows.some(({start, end}) => month(start) && month(end) && month(end) < month(start));
  const invalidPhone = rows.some(({employer_phone}) => typeof employer_phone === "string"
    && (!/^[+()\d .-]{7,35}$/.test(employer_phone) || !/^\d{7,15}$/.test(employer_phone.replace(/\D/g, ""))));
  useUnsavedAnswer(!same(rows, saved), draftRow, {
    save: () => blocked || invalidDates || invalidPhone ? false : onSave(same(rows, built) ? null : rows), cancel: onCancel,
  });
  const update = (index: number, patch: Record<string, unknown>) => setRows(previous => previous.map((row, i) =>
    i === index ? Object.fromEntries(Object.entries({ ...row, ...patch }).filter(([, value]) => value !== undefined)) : row));
  return <fieldset disabled={isSaving} className="min-w-0 space-y-4">
    <p className="text-caption">These details apply to Autofill for this résumé version. Edit employer names, job titles and responsibilities in Builder.</p>
    {rows.map((row, i) => {
      const name = [row.title, row.company].filter(Boolean).join(" · ") || `Employment ${i + 1}`;
      const editing = active === i;
      return <section key={i} aria-label={name} className="rounded-lg border border-[var(--color-border)]">
        <div className="flex items-start justify-between gap-3 px-4 py-3">
          <div className="min-w-0">
            <h4 className="break-words text-sm font-semibold">{name}</h4>
            <p className="text-caption text-[var(--color-text-2)]">
              {[row.start, row.current ? "Present" : row.end].filter(Boolean).join(" – ") || "Dates missing"}
            </p>
          </div>
          <Button type="button" size="sm" variant="secondary" aria-expanded={editing}
            disabled={active !== null && !editing} onClick={() => setActive(editing ? null : i)}>
            {editing ? "Done editing" : "Edit details"}
          </Button>
        </div>
        {editing && <div className="grid gap-4 border-t border-[var(--color-border)] p-4 sm:grid-cols-2">
          {(["start","end"] as const).map(part => <label key={part} className="grid gap-1.5 text-caption">
            {part === "start" ? "Start month and year" : "End month and year"}
            <Input type="month" value={month(row[part])} disabled={part === "end" && row.current === true}
              onChange={event => update(i, { [part]: event.target.value || undefined })} />
            {Boolean(row[part]) && !month(row[part]) && <span>Saved as {String(row[part])}</span>}
          </label>)}
          <label className="flex items-center gap-2 text-sm sm:col-span-2">
            <input type="checkbox" checked={row.current === true}
              onChange={event => update(i, { current: event.target.checked, ...(event.target.checked ? { end: undefined, reason_for_leaving: undefined } : {}) })} />
            I currently work here
          </label>
          <label className="grid gap-1.5 text-caption">
            Employer phone number
            <Input type="tel" maxLength={35} value={String(row.employer_phone ?? "")}
              onChange={event => update(i, { employer_phone: event.target.value || undefined })} />
          </label>
          {row.current !== true && <label className="grid gap-1.5 text-caption">
            Reason for leaving
            <Input maxLength={500} value={String(row.reason_for_leaving ?? "")}
              onChange={event => update(i, { reason_for_leaving: event.target.value || undefined })} />
          </label>}
        </div>}
      </section>;
    })}
    {rows.length === 0 && <p className="text-caption">Add employment in Builder before editing its dates here.</p>}
    {invalidDates && <p role="alert">The end month must be on or after the start month.</p>}
    {invalidPhone && <p role="alert">Enter a valid employer phone number.</p>}
    {conflict}
  </fieldset>;
}
const schoolOptions: Record<string, string[]> = {
  level: ["Secondary school", "Higher secondary", "Diploma", "Associate", "Bachelor's", "Postgraduate diploma", "Master's", "MBA", "Doctorate", "Professional", "Other"],
  grading: ["GPA", "CGPA", "Percentage", "Letter grade", "Classification", "Other"],
  status: ["Completed", "Studying", "Incomplete", "Discontinued"],
};

function Schools({ original, initial, isSaving, onSave, onCancel, blocked, conflict, draftRow }: AnswerEditorProps) {
  const editorId = useId();
  const records = (value: AutofillAnswer | undefined) =>
    Array.isArray(value) ? value.filter((r): r is Record<string, unknown> => typeof r === "object") : [];
  const locked = records(original);
  const saved = records(initial);
  const [rows, setRows] = useState(saved);
  const [active, setActive] = useState<number | null>(saved.length === 1 ? 0 : null);
  const invalid = rows.some((r,i) => (i >= locked.length && !String(r.school ?? "").trim()) ||
    (r.scale && (!Number(r.scale) || Number(r.scale) < 0 || Number(r.scale) > 100 || Number(r.grade) > Number(r.scale))));
  const same = (a: typeof rows, b: typeof rows) => a.length === b.length && a.every((r,i) =>
    Object.keys(schoolFields).every(k => r[k] === b[i]?.[k]));
  useUnsavedAnswer(!same(rows, saved), draftRow, {
    save: () => blocked || invalid ? false : onSave(same(rows, locked) ? null : rows), cancel: onCancel,
  });
  return <fieldset disabled={isSaving} className="min-w-0 space-y-4">
    <p className="text-caption">Résumé details are read-only. Complete missing details or add schools for Autofill only.</p>
    {rows.map((row, i) => {
      const editing = active === i;
      const name = String(row.school || `Education ${i + 1}`);
      const detail = [row.degree, row.field, row.graduation_date].filter(Boolean).join(" · ");
      return <section key={i} aria-label={`Education ${i + 1}`}
        className="min-w-0 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)]">
        <div className="flex items-start justify-between gap-3 px-4 py-3">
          <div className="min-w-0">
            <h4 className="break-words text-sm font-semibold">{name}</h4>
            {detail && <p className="mt-0.5 break-words text-caption text-[var(--color-text-2)]">{detail}</p>}
          </div>
          <Button type="button" size="sm" variant="secondary" disabled={active !== null && !editing}
            aria-label={editing ? `Done editing ${name}` : `Edit ${name}`}
            aria-expanded={editing} aria-controls={editing ? `${editorId}-fields` : undefined}
            onClick={() => setActive(editing ? null : i)}>{editing ? "Done editing" : "Edit"}</Button>
        </div>
        {editing && <div id={`${editorId}-fields`} className="border-t border-[var(--color-border)] px-4 py-4">
          <div className="grid gap-4 sm:grid-cols-2">
            {Object.entries(schoolFields).map(([key,label]) => {
              const value = String(row[key] ?? "");
              const update = (next: string) => setRows(rows.map((r,j) => {
                if (i !== j) return r;
                const copy = {...r};
                if (next) copy[key] = next;
                else delete copy[key];
                return copy;
              }));
              const choices = schoolOptions[key];
              return <label key={key} className="grid min-w-0 content-start gap-1.5 text-caption">{label}
                {choices && !locked[i]?.[key] ? <select className="bq-input w-full" value={value} onChange={e => update(e.target.value)}>
                  <option value="">Unspecified</option>
                  {value && !choices.includes(value) && <option>{value}</option>}
                  {choices.map(v => <option key={v}>{v}</option>)}
                </select> : <Input readOnly={!!locked[i]?.[key]} maxLength={500} value={value} onChange={e => update(e.target.value)} />}
              </label>;
            })}
          </div>
          {i >= locked.length && <div className="mt-5 border-t border-[var(--color-border)] pt-4">
            <Button type="button" size="sm" variant="secondary" onClick={() => {
              setRows(rows.filter((_, j) => j !== i));
              setActive(null);
            }}>Remove education</Button>
          </div>}
        </div>}
      </section>;
    })}
    <Button type="button" variant="secondary" disabled={rows.length >= 30 || active !== null}
      onClick={() => { setActive(rows.length); setRows([...rows, {}]); }}>Add education</Button>
    {invalid && <p role="alert">Enter a school name for each new record and check that grades fit their scales.</p>}
    {conflict}
  </fieldset>;
}
