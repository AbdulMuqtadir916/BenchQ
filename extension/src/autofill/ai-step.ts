import type { RouteField } from "../api";
import { degreeLevel } from "./options";
import { educationWording } from "./education-question";
import { isoDate } from "./derive";
import { suggestedRow } from "./review";
import { normalize, questionOf } from "./text";
import type { BankEntry, ReviewRow, TabField } from "./types";

/** The AI in the extension (plan v4). The rules go first, and the AI gets only what they left empty: never self-ID (kept
 * out of the saved form), and never a field the form or the BDE already filled.
 * - An Autofill run asks it which saved answer a question wants in other words, and fills that answer.
 * - A long-answer question gets "Draft with AI" on its row; the draft shows in the panel, never on the form. */

const NO_ANSWER = "No answer in the bank.";
const ROUTED_KINDS = new Set<string>(["text", "textarea", "select", "radio", "combobox", "number"]);
/** The backend routes at most 25 questions in one call. */
const MOST_ROUTED = 25;
export const ROUTING_BUDGET_MS = 120_000;
const LONGEST = 180;

/** A long answer BenchQ drafts (v5 §5, decided 2026-12-08): a descriptive professional question, such as a project,
 * the candidate's background, interest in the role, leadership, a challenge, strengths, why hire them, a cover letter
 * or experience with a skill. Never a sensitive, legal, consent or pay question, and never personal motivations the
 * resume can't speak for, such as why they're leaving. The draft is asked in the form's own words. */
const DESCRIPTIVE = new RegExp([
  String.raw`^(please )?((briefly )?(describe|tell (us|me)|explain|share|walk (us|me) through|talk about|give (us |me )?an example|summari[sz]e|introduce yourself)\b`,
  String.raw`|why (are you interested|do you want|would you like|did you apply|should we hire|are you (a )?(good|great|right) fit|(this|our) (role|position|company|team|opportunity))\b`,
  String.raw`|what (interests|excites|attracts|draws) you\b|what (are|is|would be) your (greatest |key |main |top )?(strengths?|accomplishments?|achievements?)\b`,
  String.raw`|how (have|did|would) you (led|lead|handle|handled|approach|solve|solved)\b|cover letter\b)`,
].join(""));
/** Export-control and sanctions questions: what citizenships or residences the candidate holds is theirs to state. */
const EXPORT_CONTROL = /\bexport (?:control|licens\w*|administration)\b|\bitar\b|\bsanction\w*\b|\b(?:additional|dual|second|secondary|other) (?:citizenship|nationality)\b/;
const NOT_DRAFTED = /\b(salary|compensation|pay|rate|sponsor\w*|visa|authori[sz]\w*|citizen\w*|gender|race|ethnic\w*|veteran|disabilit\w*|criminal|convict\w*|felony|background check|drug|medical|health|signature|consent|agree|certify|acknowledge|password|address|phone|email|leaving|left|terminat\w*|fired|resign\w*|gap)\b/;

/** Whether a label asks for a long answer BenchQ drafts. "Why Acme?" does when Acme is the job's company. */
export function isDraftable(label: string, company: string | null = null): boolean {
  const asked = normalize(questionOf(label));
  if (!asked || NOT_DRAFTED.test(asked)) return false;
  return DESCRIPTIVE.test(asked) || Boolean(company && normalize(company) && asked === `why ${normalize(company)}`);
}

/** Left empty by the rules: no saved answer, nothing on the form yet, and not self-ID. */
const isOpen = (row: ReviewRow) => row.status === "manual" && row.reason === NO_ANSWER && !row.isUnsaved && !row.field.current.trim();

const MONTH_YEAR = /^(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?,? ((?:19|20)\d{2})$/i;
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/** Whether a school record's graduation date is over: a full date up to today, a month and year ("August 2024",
 * "08/2024", "2024-08") whose month has ended, or an earlier year. A range is read by its end ("Aug 2020 – May 2024"). */
function hasGraduated(written: string, today: Date): boolean {
  const end = written.split(/\s+(?:-|to)\s+|\s*[–—]\s*/).at(-1)!.trim();
  const full = isoDate(end);
  if (full) {
    const date = new Date(full);
    return Number.isFinite(+date) && date.toISOString().slice(0, 10) === full
      && +date <= Date.UTC(today.getFullYear(), today.getMonth(), today.getDate());
  }
  const named = MONTH_YEAR.exec(end);
  const monthFirst = /^(0?[1-9]|1[0-2])[/.-]((?:19|20)\d{2})$/.exec(end);
  const yearFirst = /^((?:19|20)\d{2})[/.-](0?[1-9]|1[0-2])$/.exec(end);
  const [year, month] = named ? [Number(named[2]), MONTHS.indexOf(named[1]!.slice(0, 3).toLowerCase())]
    : monthFirst ? [Number(monthFirst[2]), Number(monthFirst[1]) - 1]
      : yearFirst ? [Number(yearFirst[1]), Number(yearFirst[2]) - 1]
        : [/^(?:19|20)\d{2}$/.test(end) ? Number(end) : NaN, 11];
  return year < today.getFullYear() || (year === today.getFullYear() && month < today.getMonth());
}

/** Read a named degree and discipline from the same completed résumé record. An incomplete résumé cannot prove that
 * the candidate lacks a qualification. */
function educationEvidence(row: ReviewRow, records: readonly Record<string, unknown>[]) {
  const requirement = educationWording(row.field.label);
  if (!isOpen(row) || !requirement) return null;
  const [label, wording, requestedDegree, requestedSubject] = requirement;
  if (!requestedDegree || !requestedSubject || /\b(?:and|except|such as|with)\b/.test(requestedSubject)) return null;
  const subjects = requestedSubject.split(/\s+or\s+/).map(subject => subject.replace(/^(?:a|an) /, ""));
  const exactSubjects = subjects.filter(subject => !/\b(?:related|equivalent|educational field|quantitative field)\b/.test(subject));
  const level = degreeLevel(requestedDegree);
  if (!level) return null;
  const today = new Date();
  const education = records.map(record => {
    const { degree, field, graduation_date: graduation } = record;
    if (typeof degree !== "string" || typeof field !== "string" || typeof graduation !== "string"
      || /\b(?:expected|current|pursuing|candidate|ongoing|present|in progress|incomplete)\b/i.test(`${degree} ${graduation}`)) return null;
    if (record.status && record.status !== "Completed") return null;
    const attained = degreeLevel(String(record.level || degree));
    const subject = normalize(field);
    return hasGraduated(graduation, today) && attained && subject ? { attained, subject } : null;
  });
  const matches = education.some(record => record?.attained === level && exactSubjects.includes(record.subject));
  if (!matches && (wording !== "does your resume list" || exactSubjects.length !== subjects.length
    || !education.length || education.some(record => !record))) return null;
  return { id: `education-history:${label}`, question: row.field.label, answer: matches ? "Yes" : "No", category: "EDUCATION" };
}

export const needsEducationOptions = (row: ReviewRow, records: readonly Record<string, unknown>[]) =>
  row.field.kind === "combobox" && row.field.options.length === 0 && Boolean(educationEvidence(row, records));

function hasYesNoChoices(field: TabField) {
  const choices = field.options.map(option => normalize(option.label));
  return choices.length === 2 && choices.includes("yes") && choices.includes("no");
}

export function educationFill(row: ReviewRow, records: readonly Record<string, unknown>[]): ReviewRow | null {
  if (!hasYesNoChoices(row.field)) return null;
  const evidence = educationEvidence(row, records);
  return evidence ? aiFill([row], row, evidence) : null;
}

/** Whether a row offers "Draft with AI": a long-answer question left empty, of a kind the backend drafts. */
export const canDraft = (row: ReviewRow, company: string | null = null) =>
  isOpen(row) && (row.field.kind === "textarea" || row.field.kind === "text" && (row.field.maxLength === null || row.field.maxLength >= 120))
    && !NOT_DRAFTED.test(normalize(row.field.label))
    && (row.canDraftWithAi === true || isDraftable(row.field.label, company));

/** The most options a question goes to the router with, each no longer than `LONGEST`. */
const MOST_OPTIONS = 30;
const withinOptionLimit = (options: readonly string[]) => options.length <= MOST_OPTIONS
  && options.every(label => label.length > 0 && label.length <= LONGEST);
export function routingEligibility(row: ReviewRow) {
  const { field } = row;
  if (row.isUnsaved) return "private_field";
  if (field.current.trim()) return "existing_answer";
  if (!isOpen(row)) return "not_unanswered";
  if (!field.label.length) return "missing_label";
  if (field.label.length > LONGEST) return "label_too_long";
  if (!ROUTED_KINDS.has(field.kind)) return "unsupported_control";
  if (field.kind !== "combobox" && !withinOptionLimit(field.options.map(option => option.label))) return "option_limit";
  // V2 can point to a degree key but cannot evaluate a recognized qualification predicate.
  if (educationWording(field.label)) return "local_qualification_unresolved";
  // Export-control questions are the BDE's (the rules leave them too): the AI once said Yes to an additional citizenship
  // nothing showed (2026-12-14).
  if (EXPORT_CONTROL.test(normalize(field.label))) return "export_control";
  return canDraft(row) ? "draft_only" : "eligible";
}

/** The questions an Autofill run asks the AI to match to a saved answer: what the rules left empty, but not the
 * long-answer questions, which the BDE drafts from their rows. */
export const routedQuestions = (rows: readonly ReviewRow[]) =>
  rows.filter((row) => routingEligibility(row) === "eligible").slice(0, MOST_ROUTED);

/** What stays in BenchQ (decided 2026-12-10), as the backend's `autofill_context.stays_local`: identity and contact
 * details, self-identification and the medical questions beside it, criminal history, signatures, and text that tries
 * to instruct the model. Every other question the rules left empty goes to the AI. */
const STAYS_LOCAL = /\b(full name|first name|last name|middle name|preferred name|legal name|maiden name|previous names?|other names?|e ?mail|phone|mobile number|telephone|linkedin|github|portfolio|website|address|street|postal|zip|county|ssn|social security|passport|date of birth|birth ?date|dob|licen[cs]e number|government id|employee id|password|api key|private key|gender|sex|sexual\w*|transgender|lgbt\w*|pronouns?|race|racial|ethnic\w*|hispanic|latin[aox]|veteran|military|disabilit\w*|disabled|accommodations?|essential functions|medical|health condition|religio\w*|criminal|convict\w*|felon\w*|arrest\w*|misdemeanou?r|signature|sign here|initials|system prompt)\b/;
export const staysLocal = (label: string) => STAYS_LOCAL.test(normalize(label));

/** The questions one Autofill press sends to the AI: what the rules left empty, but nothing that stays local. */
export const contextualQuestions = (rows: readonly ReviewRow[], drafts: boolean) => rows.filter(row => {
  const { field } = row;
  return row.status === "manual" && row.resolution === "missing_answer" && !row.isUnsaved && !field.requiresOnPage
    && !field.current.trim() && field.label.length > 0 && field.label.length <= 300 && (ROUTED_KINDS.has(field.kind) || field.kind === "checkbox")
    && !staysLocal(field.label) && (drafts || !canDraft(row));
});

/** A question as the backend's router takes it: its words, kind, options and section, never an answer. */
export function routeFieldOf({ field }: ReviewRow, contextual = false): RouteField {
  const options = field.options.map(({ label }) => label);
  return {
    label: field.label, kind: field.kind,
    options: (contextual || field.kind !== "combobox" || field.choiceMode === "load-on-open") && withinOptionLimit(options) ? options : [],
    section: /education/i.test(field.clues.sectionHeading) ? "education" : /employment|work history/i.test(field.clues.sectionHeading) ? "employment" : "general",
  };
}

/** A dropdown that shows its options only once opened (a combobox) has none on the form as read: BenchQ opens it to
 * read them before asking the router (2026-12-08). */
export const hidesOptions = ({ field }: ReviewRow) => field.kind === "combobox" && field.options.length === 0;

/** The question with the options the opened dropdown showed, within the limits of a form's own; past them, or none
 * shown, it goes as it was. */
export const withShownOptions = (asked: RouteField, shown: readonly string[] | null | undefined): RouteField =>
  shown && shown.length > 0 && withinOptionLimit(shown)
    ? { ...asked, options: [...shown] } : asked;

/** The saved answer the AI matched, as a fill for the row the panel shows now (the form may have been looked at again
 * while the AI answered): only while that row is still open, and only when the answer fits the field. */
export function aiFill(rows: readonly ReviewRow[], asked: ReviewRow, entry: BankEntry): ReviewRow | null {
  const row = rows.find(({ key }) => key === asked.key);
  if (!row || !isOpen(row)) return null;
  const picked = suggestedRow(row, entry);
  return picked.status === "ready" && picked.write ? picked : null;
}
