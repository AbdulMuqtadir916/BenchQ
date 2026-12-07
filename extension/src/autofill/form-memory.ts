import { holdsSensitiveNumber } from "./never-fill";
import type { AppliedField, AppliedForm, ReviewRow, TabField } from "./types";

// backend/applications/tracking.py refuses more than this.
const MAX_FIELDS = 200;
const MAX_LABEL = 500;
const MAX_VALUE = 4000;

type FormMemory = Map<string, AppliedField>;

/** Each job's form as BenchQ last saw it, across every page of it. The form is often gone after submit, so this keeps
 * what was seen. It lives in this panel alone: a candidate's answers never go into Chrome storage, so closing the panel
 * loses it. */
const forms = new Map<string, FormMemory>();

export function formOf(applicationId: string): FormMemory {
  const found = forms.get(applicationId);
  if (found) return found;
  const fresh: FormMemory = new Map();
  forms.set(applicationId, fresh);
  return fresh;
}

export const forgetForm = (applicationId: string) => forms.delete(applicationId);
export const forgetForms = () => forms.clear();

export const fieldLabel = ({ label }: Pick<TabField, "label">) => label || "Unlabeled field";

/** What a row's field holds, or nothing if it still needs filling. A box that should stay unchecked is already right; a
 * phone box showing only its dial code ("+1") holds no number yet. */
export const filledValue = ({ field, status, proposed }: ReviewRow) =>
  (isDialCodeOnly(field) ? "" : field.current) || (status === "same" ? proposed ?? "" : "");

/** A proposed value or an unchecked required box cannot unlock Mark applied. */
export const needsRequiredAnswer = ({ field }: ReviewRow) => field.required
  && (isDialCodeOnly(field) || !(field.complete ?? field.current.trim()));

export const cannotVerifyForm = (scan: { unreadableFrames: number; unreadableApplicationFrames?: number }, hasReadableFields: boolean) =>
  (scan.unreadableApplicationFrames ?? 0) > 0 || (scan.unreadableFrames > 0 && !hasReadableFields);

/** A full phone-number box showing only its dial code. A box asking for the code itself ("Country code", a code
 * dropdown) holds a real value in "+1", and so does a "+5000" in a salary box. */
const isDialCodeOnly = ({ current, kind, label }: TabField) =>
  /^\+\d{1,4}$/.test(current.trim()) && kind !== "select" && kind !== "combobox" && !/\bcode\b/i.test(label)
  && (kind === "tel" || /\b(phone|mobile|cell)\b/i.test(label));

/** Takes in the fields on the page now. A field on another page keeps what it last held. A Social Security or card
 * number is never kept, whatever its field is called. */
export function rememberRows(form: FormMemory, rows: ReviewRow[], autofilled: ReadonlyMap<string, string>) {
  for (const row of rows) {
    const value = filledValue(row);
    if (!value || row.isUnsaved || holdsSensitiveNumber(value)) form.delete(row.key);
    else if (form.get(row.key)?.value !== value) {
      const { field, key } = row;
      const prior = form.get(key);
      const owned = autofilled.get(key) === field.current;
      form.set(key, {
        label: fieldLabel(field), value, required: field.required,
        source: owned ? "autofill" : "bde",
        ...(prior?.origin ? { origin: prior.origin, key: prior.key, changed: !owned }
          : owned && row.source?.key ? { origin: "saved", key: row.source.key, changed: false } : {}),
      });
    }
  }
}

/** By whole characters, so an emoji is never cut in half. A NUL can't be stored. */
const cut = (text: string, limit: number) => Array.from(text.replaceAll("\0", "")).slice(0, limit).join("");

export const appliedForm = (form: FormMemory): AppliedForm => ({
  fields: Array.from(form.values()).slice(0, MAX_FIELDS).map((field) => ({
    ...field, label: cut(field.label, MAX_LABEL), value: cut(field.value, MAX_VALUE),
  })),
});
