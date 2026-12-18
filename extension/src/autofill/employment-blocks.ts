import { canonical, questionOf } from "./text";
import type { TabField } from "./types";

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
type WorkField = "company" | "title" | "location" | "phone" | "bullets" | "departure" | "current"
  | `${"start" | "end"}-${"full" | "month" | "year"}`;

/** Match only fields inside explicitly numbered employment blocks. Stop at the next section, even in one long form. */
export function numberedEmployment(fields: readonly TabField[]) {
  const groups = new Map<string, { index: number | null; anchor?: TabField; allowNA: boolean }>();
  const slots = new Map<TabField, { index: number; anchor: TabField; part: WorkField; allowNA: boolean }>();
  for (const field of fields) {
    const scope = JSON.stringify([field.frameId, field.formId]);
    const label = canonical(questionOf(field.label));
    const state = groups.get(scope) ?? { index: null, allowNA: false };
    groups.set(scope, state);
    if (/\bemployment history\b/.test(label) && /\b(?:if you have not had|fewer than|less than) \d+ employers?\b/.test(label)
      && /\b(?:write|enter|type|use) n a\b.*\b(?:remainder|remaining|unused)\b/.test(label)) {
      state.allowNA = true;
      state.index = null;
      continue;
    }
    const employer = /^(\d{1,2}) (?:employer|company) name$/.exec(label) ??
      /^(?:employer|company) (\d{1,2})(?: name)?$/.exec(label);
    if (employer && Number(employer[1]) >= 1) {
      state.index = Number(employer[1]) - 1;
      state.anchor = field;
      slots.set(field, { index: state.index, anchor: field, part: "company", allowNA: state.allowNA });
      continue;
    }
    if (state.index === null || !state.anchor) continue;
    const simple: [RegExp, WorkField][] = [
      [/^(?:job|position) title$/, "title"],
      [/^(?:employer|company|job|work) location\b/, "location"],
      [/^(?:employer|company) (?:telephone|phone)(?: number)?$/, "phone"],
      [/^(?:is this your current employer|current role|current employer|i currently work here)$/, "current"],
      [/^(?:summarize the nature of the work performed|(?:job|work) responsibilities|job duties|job description)\b/, "bullets"],
      [/^reason for leaving\b/, "departure"],
    ];
    const date = /^(?:employment |job )?(start|end)(?: date)?(?: (month|year))?(?: mm yyyy| yyyy mm| mm dd yyyy| dd mm yyyy)?$/.exec(label);
    const part = date
      ? `${date[1] as "start" | "end"}-${(date[2] || "full") as "full" | "month" | "year"}` as const
      : simple.find(([pattern]) => pattern.test(label))?.[1];
    if (part) slots.set(field, { index: state.index, anchor: state.anchor, part, allowNA: state.allowNA });
    else {
      state.index = null;
      state.allowNA = false;
    }
  }
  return slots;
}

function dateParts(value: string) {
  const iso = /^(\d{4})(?:-(0[1-9]|1[0-2])(?:-(0[1-9]|[12]\d|3[01]))?)?$/.exec(value);
  if (iso) return { year: iso[1], month: iso[2], day: iso[3] };
  const numeric = /^(0?[1-9]|1[0-2])[/-](\d{4})$/.exec(value);
  if (numeric) return { year: numeric[2], month: numeric[1]!.padStart(2, "0") };
  const named = /^([a-z]+)\s+(\d{4})$/i.exec(value);
  const index = MONTHS.findIndex(month => [month, month.slice(0, 3)].some(name => name.toLowerCase() === named?.[1]?.toLowerCase()));
  return named && index >= 0 ? { year: named[2], month: String(index + 1).padStart(2, "0") } : null;
}

export function historyDateValue(field: TabField, value: string, part: string | undefined): string | undefined {
  const date = dateParts(value);
  if (!date?.year) return;
  if (part === "year") return date.year;
  if (!date.month) return;
  if (part === "month") return MONTHS[Number(date.month) - 1];
  const hint = `${field.label} ${field.clues.placeholder} ${field.hints}`;
  const isoMonth = `${date.year}-${date.month}`;
  if (field.kind === "month" || /\byyyy-mm\b(?!-dd)/i.test(hint)) return isoMonth;
  if (field.kind === "date" || /\b(?:mm[/.-]dd[/.-]yyyy|dd[/.-]mm[/.-]yyyy|yyyy-mm-dd)\b/i.test(hint)) {
    if (!date.day) return;
    if (field.kind === "date" || /yyyy-mm-dd/i.test(hint)) return `${isoMonth}-${date.day}`;
    const format = /(mm|dd)([/.-])(?:mm|dd)\2yyyy/i.exec(hint);
    if (!format) return;
    return (format[1]?.toLowerCase() === "mm" ? [date.month, date.day, date.year] : [date.day, date.month, date.year]).join(format[2]);
  }
  const format = /\b(mm|yyyy)([/.-])(?:mm|yyyy)\b/i.exec(hint);
  if (format?.[1]?.toLowerCase() === "yyyy") return [date.year, date.month].join(format[2]);
  return [date.month, date.year].join(format?.[2] ?? "/");
}

const text = (value: unknown) => typeof value === "string" ? value.trim() : "";

export function employmentValue(field: TabField, part: WorkField, record: Record<string, unknown>): string | undefined {
  if (part === "current") {
    if (record.current === true) return "Yes";
    if (record.current === false && field.kind !== "checkbox") return "No";
    return;
  }
  if (part === "bullets") return Array.isArray(record.bullets) ? record.bullets.map(text).filter(Boolean).join("\n") || undefined : undefined;
  if (part === "phone") return text(record.employer_phone) || undefined;
  if (part === "departure") return record.current === false ? text(record.reason_for_leaving) || undefined : undefined;
  if (part === "company" || part === "title" || part === "location") return text(record[part]) || undefined;
  const [edge, unit] = part.split("-");
  if (edge === "end" && record.current === true) {
    return field.kind === "text" && /\bpresent\b/i.test(`${field.label} ${field.hints}`) ? "Present" : undefined;
  }
  return historyDateValue(field, text(record[edge!]), unit);
}

export function unusedEmploymentValue(field: TabField, part: WorkField): string | undefined {
  const choices = field.options.filter(({label}) => /^(?:n a|not applicable)$/.test(canonical(label)));
  if (["select", "radio", "combobox"].includes(field.kind) && choices.length === 1) return choices[0]!.label;
  if ((field.kind === "text" || field.kind === "textarea")
    && ["company", "title", "location", "bullets", "departure"].includes(part)) return "N/A";
}
