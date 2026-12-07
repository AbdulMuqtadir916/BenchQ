import { WORK_AUTH_LABEL } from "@/lib/constants/work-auth";
import type { AutofillAnswer, AutofillEntry } from "@/lib/schemas/resume-autofill";
import type { ResumeSectionKey } from "@/lib/schemas/resume-document";

/**
 * How the Autofill tab lays out a version's answers (docs/04): by topic, in the order the backend asks them, with what
 * the extension writes on a form for each answer, how many are answered, and the filters. Pure, so the rules are tested
 * without rendering the tab. A question of the user's own (CUSTOM) is in "Your questions"; an edit the résumé or the
 * profile replaced (07 Q15) is in "Needs a look", first.
 */

export type AutofillTopicId =
  | "review" | "contact" | "location" | "authorization" | "experience" | "education" | "skills" | "preferences" | "screening"
  | "self-id" | "other" | "custom";

export const AUTOFILL_TOPICS: ReadonlyArray<{ id: AutofillTopicId; title: string }> = [
  { id: "review", title: "Needs a look" },
  { id: "contact", title: "Contact" },
  { id: "location", title: "Location" },
  { id: "authorization", title: "Work authorization" },
  { id: "experience", title: "Experience" },
  { id: "education", title: "Education" },
  { id: "skills", title: "Skills and languages" },
  { id: "preferences", title: "Rate and preferences" },
  { id: "screening", title: "Background and screening" },
  { id: "self-id", title: "Self-identification (voluntary)" },
  { id: "other", title: "Other questions" },
  { id: "custom", title: "Your questions" },
];

/** Each of BenchQ's questions by its key (docs/02 §8.1). A key added later shows under "Other questions". */
const TOPIC_OF_KEY: Record<string, AutofillTopicId> = {
  "relocation-assistance": "preferences",
  "pay-negotiable": "preferences",
  "full-time-available": "preferences",
  "hours-per-week": "preferences",
  "overtime-available": "preferences",
  "weekend-available": "preferences",
  "holiday-available": "preferences",
  "shift-availability": "preferences",
  "driver-license": "screening",
  "other-employment": "screening",
  "reliable-internet": "screening",
  "home-workspace": "screening",
  "clearance-investigation": "screening",
  "prior-termination": "screening",
  "previous-names": "screening",
  "full-name": "contact", email: "contact", phone: "contact", "linkedin-url": "contact", "github-url": "contact",
  "address-city": "location", "address-region": "location", "address-country": "location",
  "work-auth-status": "authorization", "work-auth-expiry": "authorization", "visa-sponsorship": "authorization",
  "visa-transfer": "authorization",
  "professional-title": "experience", "current-title": "experience", "current-company": "experience",
  "years-experience": "experience", "primary-role": "experience", summary: "experience", "work-history": "experience",
  "why-this-role": "experience", "describe-project": "experience",
  "education-degree": "education", "education-field": "education", "education-school": "education",
  "graduation-year": "education", "education-grade": "education", "education-history": "education",
  certifications: "education",
  skills: "skills", languages: "skills", projects: "skills", awards: "skills",
  "pay-rate": "preferences", "start-date": "preferences", "notice-period-days": "preferences",
  "relocation-willing": "preferences", "employment-types": "preferences", "work-settings": "preferences",
  "preferred-locations": "preferences", "preferred-industries": "preferences", "target-roles": "preferences",
  "preferred-name": "contact", "middle-name": "contact", "portfolio-url": "contact",
  "address-line1": "location", "address-line2": "location", "address-postal": "location",
  citizenship: "authorization", nationality: "authorization",
  "current-pay": "preferences", "salary-expectation": "preferences", "floor-rate": "preferences", "onsite-work": "preferences",
  "willing-to-travel": "preferences", commute: "preferences",
  "over-18": "screening", "criminal-history": "screening", "background-check": "screening", "drug-test": "screening",
  "security-clearance": "screening", "non-compete": "screening", "government-work": "screening",
  "relative-at-company": "screening", "former-employee": "screening", accommodations: "screening",
  "essential-functions": "screening",
  gender: "self-id", pronouns: "self-id", race: "self-id", "hispanic-latino": "self-id", "veteran-status": "self-id",
  "disability-status": "self-id", "sexual-orientation": "self-id", transgender: "self-id", lgbtq: "self-id",
  // The profile questions (2026-12-07).
  "address-county": "location", "phone-type": "contact", "salary-currency": "preferences", "salary-range-min": "preferences",
  "salary-range-max": "preferences", "countries-to-work": "authorization",
};

/** The personal and screening questions nothing holds (decided 2026-11-11): never built, the BDE adds the candidate's
 * answer for this version. */
const ASKED = new Set([
  "relocation-assistance", "pay-negotiable", "full-time-available", "hours-per-week", "overtime-available", "weekend-available", "holiday-available", "shift-availability", "driver-license", "other-employment", "reliable-internet", "home-workspace", "clearance-investigation", "prior-termination", "previous-names",
  "preferred-name", "middle-name", "portfolio-url", "address-line1", "address-line2", "address-postal", "nationality",
  "current-pay", "salary-expectation", "floor-rate", "onsite-work", "willing-to-travel", "commute", "over-18", "criminal-history",
  "background-check", "drug-test", "security-clearance", "non-compete", "government-work", "relative-at-company",
  "former-employee", "accommodations", "essential-functions",
  "address-county", "phone-type", "salary-currency", "salary-range-min", "salary-range-max", "countries-to-work",
]);

/** Voluntary self-identification (decided 2026-11-11): never in the profile, never built; the BDE adds the candidate's
 * own answer. With the wordings forms commonly offer, as suggestions in the editor: any answer can be typed. */
export const SELF_ID_SUGGESTIONS: Record<string, readonly string[]> = {
  gender: ["Male", "Female", "Non-binary", "Decline to self-identify"],
  pronouns: ["He/him", "She/her", "They/them", "Decline to self-identify"],
  race: ["American Indian or Alaska Native", "Asian", "Black or African American", "Native Hawaiian or Other Pacific Islander",
    "White", "Two or More Races", "Decline to self-identify"],
  "hispanic-latino": ["Yes", "No", "Decline to self-identify"],
  "veteran-status": ["I am not a protected veteran", "I identify as one or more of the classifications of protected veteran",
    "I don't wish to answer"],
  "disability-status": ["No, I don't have a disability", "Yes, I have a disability (or previously had a disability)",
    "I don't wish to answer"],
  "sexual-orientation": ["Heterosexual", "Gay or Lesbian", "Bisexual", "Decline to self-identify"],
  transgender: ["Yes", "No", "Decline to self-identify"],
  lgbtq: ["Yes", "No", "I don't wish to answer"],
};
const isSelfId = (key: string | null) => key !== null && key in SELF_ID_SUGGESTIONS;

/** Common answers the editor offers for a question, self-identification's and a few screening ones'; any answer can be
 * typed. */
export const ANSWER_SUGGESTIONS: Record<string, readonly string[]> = {
  ...SELF_ID_SUGGESTIONS,
  "work-auth-status": Object.values(WORK_AUTH_LABEL),
  "work-settings": ["Remote", "Hybrid", "On-site"],
  "employment-types": ["C2C", "W2", "1099", "Full-time"],
  "shift-availability": ["Day", "Evening", "Night", "Weekend", "Rotating"],
  "security-clearance": ["No", "Public Trust", "Confidential", "Secret", "Top Secret", "TS/SCI"],
  "willing-to-travel": ["No", "Yes, amount not known", "Up to 10%", "Up to 25%", "Up to 50%", "Up to 75%", "Yes, 100%"],
  "phone-type": ["Mobile", "Home", "Work"],
  "salary-currency": ["USD", "CAD", "GBP", "EUR", "AUD", "NZD", "INR"],
  "countries-to-work": ["United States", "Canada", "United Kingdom", "Australia", "Ireland", "New Zealand"],
};

/** The answers BenchQ takes from the candidate's profile (07 Q56); the rest come from the résumé. Years of experience
 * are counted from the work history, and the profile's figure only when the résumé has no dated job. */
const FROM_PROFILE = new Set([
  "citizenship", "work-auth-status", "work-auth-expiry", "visa-sponsorship", "visa-transfer", "primary-role", "target-roles", "pay-rate",
  "start-date", "notice-period-days", "relocation-willing", "employment-types", "work-settings", "preferred-locations",
  "preferred-industries",
]);

/** Where a list of records is changed: its section in the Builder (07 Q42). */
const SECTION_OF_LIST: Record<string, ResumeSectionKey> = {
  "work-history": "experience", "education-history": "education", projects: "projects", awards: "awards",
};

/** The details of a record that name it (its first line), then the ones that place it (its second). */
const RECORD_LINES: Record<string, [string[], string[]]> = {
  "work-history": [["title", "company"], ["location", "dates"]],
  "education-history": [["degree", "school"], ["graduation_date", "grade"]],
  projects: [["name"], ["technologies", "dates"]],
  awards: [["name"], ["issuer", "date"]],
};

export type AutofillStatus = "answered" | "missing" | "review" | "edited" | "custom";

export function statusOf(entry: AutofillEntry): AutofillStatus {
  if (entry.kind === "CUSTOM") return "custom";
  if (entry.kind === "EDITED") return "edited";
  if (entry.replaced !== undefined) return "review";
  return entry.answer === null ? "missing" : "answered";
}

export function topicOf(entry: AutofillEntry): AutofillTopicId {
  if (entry.kind === "CUSTOM") return "custom";
  if (statusOf(entry) === "review") return "review";
  return (entry.key && TOPIC_OF_KEY[entry.key]) || "other";
}

/** Where BenchQ's answer comes from, for the line under it. Years are counted from the work history when a job in it
 * has a start date, else they're the profile's (`entries`: the version's whole list). */
export function sourceOf(entry: AutofillEntry, entries: readonly AutofillEntry[] = []): "profile" | "resume" | "work-history" | "self-id" | "ask" | null {
  if (entry.kind === "CUSTOM" || !entry.key) return null;
  if (isSelfId(entry.key)) return "self-id";
  if (ASKED.has(entry.key)) return "ask";
  if (entry.key === "years-experience") {
    const jobs = entries.find(({ key }) => key === "work-history")?.answer;
    const isDated = Array.isArray(jobs) && jobs.some((job) => typeof job === "object" && job !== null && detail(job, "start") !== "");
    return isDated ? "work-history" : "profile";
  }
  return FROM_PROFILE.has(entry.key) ? "profile" : "resume";
}

/** Who an answer is from, as each field's tag says (2026-12-08): BenchQ's, built from the resume and the candidate's
 * profile, or one a BDE set on this version. A question with no answer yet has neither. */
export type AnswerOrigin = "resume" | "bde";
export function originOf(entry: AutofillEntry): AnswerOrigin | null {
  const status = statusOf(entry);
  if (status === "edited" || status === "custom") return "bde";
  return entry.answer == null ? null : "resume";
}
export const ORIGIN_LABEL: Record<AnswerOrigin, string> = { resume: "From resume", bde: "Set by BDE" };

export const builderSectionOf = (entry: AutofillEntry): ResumeSectionKey | null => (entry.key && SECTION_OF_LIST[entry.key]) || null;

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** A single answer as the extension writes it on a form (extension/src/autofill/resume-answers.ts): Yes or No, a date the
 * US way, the hourly rate as "$85/hr", a notice period in days or "Immediately". Null when there is none. */
export function displayAnswer(key: string | null, answer: AutofillAnswer | undefined): string | null {
  if (answer === null || answer === undefined) return null;
  if (typeof answer === "boolean") return answer ? "Yes" : "No";
  if (typeof answer === "number") {
    if (key === "pay-rate") return `$${answer}/hr`;
    if (key === "notice-period-days") return answer === 0 ? "Immediately" : `${answer} day${answer === 1 ? "" : "s"}`;
    return String(answer);
  }
  if (typeof answer === "string") {
    const date = ISO_DATE.exec(answer.trim());
    return date ? `${date[2]}/${date[3]}/${date[1]}` : answer.trim() || null;
  }
  const items = answer.flatMap((item) => (typeof item === "string" ? [item] : recordLines(key, item).slice(0, 1)));
  return items.filter(Boolean).join(key === "preferred-locations" ? "; " : ", ") || null;
}

const detail = (record: Record<string, unknown>, field: string) => {
  const value = record[field];
  return typeof value === "string" ? value.trim() : "";
};

/** A record (a job, a school…) as two lines: what it is, then where and when. A record type the table doesn't know
 * shows its first details. */
export function recordLines(key: string | null, record: Record<string, unknown>): string[] {
  const lines = key ? RECORD_LINES[key] : undefined;
  if (!lines) {
    const values = Object.values(record).filter((value): value is string => typeof value === "string" && value.trim() !== "");
    return [values.slice(0, 2).join(" · "), values.slice(2, 4).join(" · ")].filter(Boolean);
  }
  const [first, second] = lines.map((fields) => fields.map((field) => detail(record, field)).filter(Boolean).join(" · "));
  // A current job with no printed dates still says it's current.
  const current = key === "work-history" && record.current === true && !detail(record, "dates") ? "Current" : "";
  return [first ?? "", [second, current].filter(Boolean).join(" · ")].filter(Boolean);
}

export type AutofillShow = "all" | "missing" | "review" | "yours";

const SHOWN: Record<AutofillShow, (entry: AutofillEntry) => boolean> = {
  all: () => true,
  // Missing by the answer there is now, whatever else needs a look (an edit that stopped applying, 07 Q15).
  missing: (entry) => entry.answer == null,
  review: (entry) => statusOf(entry) === "review",
  yours: (entry) => statusOf(entry) === "edited" || statusOf(entry) === "custom",
};

export type AutofillSummary = { total: number; answered: number; missing: number; review: number; yours: number };

/** Counted from the entries, never stored. "Answered" is any question the extension has an answer to. */
export function summarize(entries: readonly AutofillEntry[]): AutofillSummary {
  const count = (show: AutofillShow) => entries.filter(SHOWN[show]).length;
  return { total: entries.length, answered: entries.length - count("missing"), missing: count("missing"), review: count("review"), yours: count("yours") };
}

const words = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, " ").split(/\s+/).filter(Boolean);

/** A question matches a search when every word searched for starts a word of its question, its other wordings or its
 * answer: "spons" finds "Will you now or in the future require visa sponsorship?". */
export function matchesSearch(entry: AutofillEntry, query: string): boolean {
  const wanted = words(query);
  if (wanted.length === 0) return true;
  const haystack = words([entry.question, ...entry.also, displayAnswer(entry.key, entry.answer) ?? ""].join(" "));
  return wanted.every((word) => haystack.some((found) => found.startsWith(word)));
}

export type AutofillSection = { id: AutofillTopicId; title: string; entries: AutofillEntry[] };

/** The row an answer being written is on: the question's key, or the user's own question's words. */
export const draftRowOf = (entry: AutofillEntry) => entry.key ?? `own:${entry.question}`;
/** A Reload after a refused save counts once more for each row whose save was refused (`draftRowOf`), and for no other:
 * only those rows' open editors re-base on the answers now saved; any other keeps the answer it opened on (Abdul's
 * review of #140). */
export function reloadRows(reloads: ReadonlyMap<string, number>, refused: ReadonlySet<string>): ReadonlyMap<string, number> {
  const next = new Map(reloads);
  refused.forEach((row) => next.set(row, (next.get(row) ?? 0) + 1));
  return next;
}
/** The row of a question being added (Add a question). */
export const ADD_ROW = "add";
const NO_DRAFTS: ReadonlySet<string> = new Set();

/** The sections shown for a filter and a search, in the topics' order; a section with nothing to show is left out,
 * except "Your questions" on the unfiltered list, which holds "Add a question". A row holding an answer being written
 * (`drafts`) stays whatever the filter or search, "Your questions" too while a question is being added, so changing
 * either never closes an editor and drops what it holds. */
export function autofillSections(entries: readonly AutofillEntry[], show: AutofillShow, query: string,
  drafts: ReadonlySet<string> = NO_DRAFTS): AutofillSection[] {
  const shown = entries.filter((entry) => drafts.has(draftRowOf(entry)) || (SHOWN[show](entry) && matchesSearch(entry, query)));
  const isOpenList = (show === "all" && words(query).length === 0) || drafts.has(ADD_ROW);
  return AUTOFILL_TOPICS
    .map(({ id, title }) => ({ id, title, entries: shown.filter((entry) => topicOf(entry) === id) }))
    .filter(({ id, entries: inTopic }) => inTopic.length > 0 || (id === "custom" && isOpenList));
}
