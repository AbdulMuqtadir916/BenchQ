import { pickOption } from "./choice";
import { collapse, isVisible, sectionHeading } from "./labels";

/** What a form's "Add" button for a kind of history entry names, on itself or in the heading of its section. */
const KINDS = {
  education: /\b(education|school|degree|universit(y|ies)|college|qualification)/i,
  work: /\b(experience|employment|work|job|position|employer)/i,
};
const ADD = /^\s*(\+\s*)?add\b|\badd (another|more)\b/i;
const MAX_BUTTON = 60;
const ADD_EDUCATION = /^(?:\+\s*)?add\s+(?:(?:a|an|another|more)\s+)?(?:education(?: history| record| entry)?|school|degree|university|college|qualification)\s*\+?$/i;
const ADD_IN_SECTION = /^(?:\+\s*)?add(?:\s+(?:another|more|entry|record|another entry|another record))?\s*\+?$/i;

/** Clicks the form's "Add another" for a kind of history entry (#132): a button or link that says add, naming the kind
 * itself or sitting under a heading that does. Whether one was found. */
export function addEntry(doc: Document, kind: keyof typeof KINDS): boolean {
  const labelOf = (control: Element) => collapse(`${control.textContent ?? ""} ${control.getAttribute("aria-label") ?? ""}`);
  const adds = Array.from(doc.querySelectorAll<HTMLElement>("button, a, [role='button']"))
    .filter((control) => isVisible(control) && labelOf(control).length <= MAX_BUTTON && ADD.test(labelOf(control)));
  if (kind === "education") {
    const eligible = adds.filter(control => {
      if (control.matches(":disabled, [aria-disabled='true'], [type='submit'], [type='reset']")) return false;
      if (control instanceof HTMLButtonElement && control.form && control.type !== "button") return false;
      const href = control.getAttribute("href");
      return !href || href.startsWith("#");
    });
    const labelMatches = (pattern: RegExp, control: Element) =>
      [control.textContent, control.getAttribute("aria-label")].some(value => value && pattern.test(collapse(value)));
    const target = eligible.find(control => labelMatches(ADD_EDUCATION, control))
      ?? eligible.find(control => labelMatches(ADD_IN_SECTION, control) && KINDS.education.test(sectionHeading(control)));
    if (!target) return false;
    pickOption(target);
    return true;
  }
  const target = adds.find((control) => KINDS[kind].test(labelOf(control)))
    ?? adds.find((control) => KINDS[kind].test(sectionHeading(control)));
  if (!target) return false;
  pickOption(target);
  return true;
}
