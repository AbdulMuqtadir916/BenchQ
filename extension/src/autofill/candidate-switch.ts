import type { FieldWrite, ReviewRow, TabField } from "./types";

/** A tab that served another candidate keeps none of that candidate's values (decided 2026-12-07, the review of v4,
 * issues 1 and 3): this candidate's own answer replaces one, and one it has no answer for is cleared. A value no script
 * can empty (a file, a radio choice, a custom dropdown, a list with no empty option) stays for the BDE to check, which
 * holds Mark applied. */
const EMPTIED_AS_TEXT = new Set<TabField["kind"]>(["text", "email", "tel", "url", "number", "month", "date", "textarea"]);
const PLACEHOLDER = /^(select|choose|please select|--)/i;

/** The write that empties this field, or null when a script can't. */
export function clearWrite(field: TabField): FieldWrite | null {
  if (EMPTIED_AS_TEXT.has(field.kind)) return { type: "text", value: "" };
  if (field.kind === "checkbox" && field.options.length === 0) return { type: "check", checked: false };
  if (field.kind !== "select") return null;
  const empty = field.options.find(({ label }) => !label.trim() || PLACEHOLDER.test(label.trim()));
  return empty ? { type: "option", optionId: empty.id } : null;
}

/** The row for another candidate's value: this candidate's own answer, else cleared, else held for the BDE's check. */
export function afterSwitch(row: ReviewRow): ReviewRow {
  if (row.status === "ready" && row.write) return row;
  const write = clearWrite(row.field);
  return write
    ? { ...row, status: "ready", proposed: "", write, reason: undefined, isCleared: true }
    : { ...row, status: "kept", needsOwnershipCheck: true };
}
