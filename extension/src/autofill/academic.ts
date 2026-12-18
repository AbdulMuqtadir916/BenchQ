import { degreeLevel } from "./options";
import type { TabField } from "./types";
import type { HistoryRecords } from "./resume-answers";

// undefined delegates to the normal matcher. null means this record cannot support an answer.
export function academic(field: TabField, history?: HistoryRecords): string | null | undefined {
  const q = field.label.toLowerCase();
  const grade = /\b(c?gpa|grade point average)\b/.test(q);
  const level = /\b(undergraduate|bachelor'?s?)\b/.test(q) ? "bachelor" :
    /\b(doctorate|doctoral|ph\.?d)\b/.test(q) ? "doctorate" :
    /\b(graduate|master'?s?)\b/.test(q) ? "master" : null;
  if (!grade && (!level || !/\b(university|college|school|major|discipline|field of study)\b/.test(q)
      || /^(are|do|have|did|will|can|why)\b/.test(q))) return;
  const schools = history?.education ?? [];
  if (!schools.length && !level) return;
  const records = level ? schools.filter(r => degreeLevel(String(r.level || r.degree)) === level) : schools;
  if (records.length !== 1) return level || grade ? null : undefined;
  const r = records[0]!;
  if (!grade) {
    const value = /\b(major|discipline|field of study)\b/.test(q) ? r.field : r.school;
    return typeof value === "string" ? value : null;
  }
  const parsed = /^(?:c?gpa\s*:?\s*)?(\d+(?:\.\d+)?)(?:\s*\/\s*(\d+(?:\.\d+)?))?$/i.exec(String(r.grade ?? "").trim());
  if (!parsed || (r.grading && !["GPA","CGPA"].includes(String(r.grading)))) return null;
  const n = Number(parsed[1]);
  const scale = Number(r.scale || parsed[2]);
  const requested = /(?:out of|\/|on a)\s*(\d+(?:\.\d+)?)/.exec(q)?.[1] ?? /(\d+(?:\.\d+)?)[ -]point/.exec(q)?.[1];
  if ((requested && Number(requested) !== scale) || (scale && n > scale)
    || (parsed[2] && Number(parsed[2]) !== scale)) return null;
  const threshold = /\b(at least|minimum of|above|more than|below|less than|at most)\s*(\d+(?:\.\d+)?)/.exec(q);
  if (threshold) {
    const v = Number(threshold[2]);
    if (scale && v > scale) return null;
    const pass = threshold[1] === "at most" ? n <= v : /below|less/.test(threshold[1]!) ? n < v
      : /above|more/.test(threshold[1]!) ? n > v : n >= v;
    return pass ? "Yes" : "No";
  }
  if (/^(do|did|have|is|are)\b/.test(q)) return null;
  if (!field.options.length) return String(n);
  const fits = field.options.filter(({label}) => {
    const range = /^(\d+(?:\.\d+)?)\s*(?:-|–|—|to)\s*(\d+(?:\.\d+)?)$/i.exec(label.trim());
    if (range) return n >= Number(range[1]) && n <= Number(range[2]);
    const lower = /^(\d+(?:\.\d+)?)\+$/.exec(label.trim());
    return lower ? n >= Number(lower[1]) : /^\d+(\.\d+)?$/.test(label.trim()) && Number(label) === n;
  });
  return fits.length === 1 ? fits[0]!.label : null;
}
