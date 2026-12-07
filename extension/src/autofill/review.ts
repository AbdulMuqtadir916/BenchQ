import { generalAnswer } from "./general-questions";
import { skillAnswer, type SkillFact } from "./skills";
import type { HistoryRecords } from "./resume-answers";
import { bankForType, closestBankEntry, indexBankByType } from "../engine/bank";
import { classifyField } from "../engine/classify";
import { manualOnlyReason, type EngineFieldType } from "../engine/field-types";
import { countryNamed } from "./countries";
import { asksForCode, derivedAnswer, countryIn, isoDate, phoneWays, shaped, withHomeCode } from "./derive";
import { asksForSelfRating, employerMatch, fieldTypeFor, matchBank, sameAsk } from "./match";
import { neverFillReason, staysOutOfSavedForm } from "./never-fill";
import { AGREE_WORDINGS, agreeingOption, formDefaultKind, initialsOf, isBareDate, isSignature,
  optingOutOption, todayFor, type DefaultKind } from "./form-defaults";
import { authorizedIn, sponsorshipIn, sponsorshipWordsIn, statusAnswer, statusOptionFor } from "./authorization";
import { locationOption, numberIn, optionFor, pickOneReason, polarity } from "./options";
import { payUnitClash } from "./pay";
import { similarity } from "../engine/universal-ai-autofill/signals";
import { racePartsFor, withHispanic } from "./race";
import { canonical, normalize, questionOf } from "./text";
import type { BankEntry, FieldKind, FieldOption, FieldWrite, JobSummary, ReviewRow, TabField } from "./types";

const CHECKED = "Checked";
const UNCHECKED = "Not checked";
const PHONE_LIKE = /^\+?[\d\s().-]{7,}$/;
const LIST_SEPARATOR = /\s*(?:[,;/]|\band\b)\s*/;
const NO_OPTION = "This answer doesn't match one option. Pick one yourself.";
const NO_ANSWER = "No answer in the bank.";
const TEXT_KINDS = new Set<FieldKind>(["text", "email", "tel", "url", "textarea"]);
const YES_OR_NO = /^(yes|no)\.?$/i;
/** A question that wants more than a yes or no, which a saved "Yes" can't answer: "How long is your commute?" */
const OPEN_TEXT = /^(how|what|which|where|when|why|who|whom|describe|explain|list|tell us|please (describe|explain|list|specify|provide|share))\b/;
/** Sections about someone else: a reference's, a referrer's or an emergency contact's name isn't the candidate's. */
const SOMEONE_ELSES_SECTION = /\b(emergency contact|next of kin|references?|referee|referred by|referrer|referral (details|information|contact)|(manager|supervisor)s? (name|contact|details|information)|spouse|guardian)\b/;
/** A field whose own label is about someone else, with no section to say so: "Next of kin mobile", "Emergency contact
 * phone", "Reference's email", "Spouse name" (#148's review). */
const SOMEONE_ELSES_LABEL = /\b(emergency|next of kin|kin|references?|referee|referred by|referrer|spouse|guardian|parent|father|mother|(manager|supervisor|recruiter)s?)\b/;
const PERSON_KINDS = new Set<EngineFieldType>([
  "full-name", "first-name", "last-name", "middle-name", "preferred-name", "email", "phone", "phone-country-code",
  "address-line1", "address-line2", "address-city", "address-region", "address-postal", "address-country", "city-state",
  "current-company", "current-title", "linkedin-url", "github-url", "portfolio-url", "website",
]);
/** A question about someone else (a reference's "Company"): never the candidate's answer, never a repeat of the
 * candidate's own question, and no slot among the candidate's schools or jobs (PR #140's review). */
const isSomeoneElses = (field: TabField) => {
  const type = typeOf(field);
  return Boolean(type && PERSON_KINDS.has(type))
    && (SOMEONE_ELSES_SECTION.test(normalize(field.clues.sectionHeading)) || SOMEONE_ELSES_LABEL.test(normalize(questionOf(field.label))));
};
/** A block of work or education history, where a start date is that entry's, not when the candidate can start. */
const HISTORY_SECTION = /\b(experience|education|employment|work history)\b/;
/** Words that mark one entry of a question asked again for another: "Employer 2", "Other phone", "Previous employer". */
const ENTRY_MARKER = /\b(\d+|first|second|third|other|another|alternate|alternative|secondary|additional|previous|former|prior|past|current|present|primary|most recent|latest)\b/g;
const REPEATED = "This asks the same thing again, for another entry, so it's yours to fill.";
const CHOICE_KINDS = new Set<FieldKind>(["select", "radio", "combobox", "checkbox"]);
const MAX_SUGGESTIONS = 3;
/** How alike a saved question's wording must be (bigram likeness, 0 to 1) to be offered: unrelated questions score up
 * to about 0.3, the same question asked another way from about 0.43 ("Are you open to relocation?" and "Willing to
 * relocate?"). */
const MIN_SUGGESTION_SCORE = 0.4;

type Fit = { write: FieldWrite; proposed: string } | { reason: string };
type Base = Pick<ReviewRow, "key" | "field" | "isUnsaved">;
type Job = Pick<JobSummary, "title" | "company">;

const noOption = (answer: string, options: FieldOption[]): Fit => ({ reason: pickOneReason(answer, options) ?? NO_OPTION });

/** "Email and Text Message" in a group of checkboxes: the options it names, all of them or none. */
function checkboxOptions(value: string, options: FieldOption[], items?: string[]): string[] {
  if (items) {
    const ids = items.map(item => optionFor(item, options));
    return ids.every((id): id is string => id !== null) ? [...new Set(ids)] : [];
  }
  const named = options.find(({ label }) => label === value);
  // A race list's options carry slashes ("Black / of African … descent"), so its answer splits on commas and "and".
  const parts = racePartsFor(value, options) ?? value.split(LIST_SEPARATOR).filter(Boolean);
  if (named || parts.length < 2) return [named?.id ?? optionFor(parts[0] ?? value, options)].filter((id) => id !== null);
  const ids = parts.map((part) => optionFor(part, options));
  return ids.every(Boolean) ? ids as string[] : [];
}

/** How an answer goes into this kind of control, or why the BDE has to do it. Nothing is cut to fit. */
function fit(field: TabField, answer: string, items?: string[]): Fit {
  const value = answer.trim();
  switch (field.kind) {
    case "select":
    case "radio": {
      const location = isLocationChoice(field) ? locationOption(value, field.options) : null;
      const optionId = location ? location.id : optionFor(value, field.options);
      const option = field.options.find(({ id }) => id === optionId);
      return option ? { write: { type: "option", optionId: option.id }, proposed: option.label }
        : location ? { reason: location.reason } : noOption(value, field.options);
    }
    case "checkbox": {
      if (field.options.length === 0) {
        const sign = polarity(value);
        if (!sign) return { reason: "This answer isn't a yes or no." };
        return { write: { type: "check", checked: sign === "yes" }, proposed: sign === "yes" ? CHECKED : UNCHECKED };
      }
      const optionIds = checkboxOptions(value, field.options, items);
      if (optionIds.length === 0) return noOption(value, field.options);
      const proposed = field.options.filter(({ id }) => optionIds.includes(id)).map(({ label }) => label).join(", ");
      return { write: { type: "check", checked: true, optionIds }, proposed };
    }
    case "number": {
      const number = typeOf(field) === "address-postal" && /^\d+$/.test(value) ? value : numberIn(value);
      return number === null ? { reason: "This form wants a number." } : { write: { type: "text", value: number }, proposed: number };
    }
    case "month": {
      const month = /^\d{4}-(?:0[1-9]|1[0-2])$/.test(value) ? value : isoDate(value)?.slice(0, 7);
      return month ? { write: { type: "text", value: month }, proposed: month } : { reason: "This form wants a month and year." };
    }
    case "date": {
      const date = isoDate(value);
      return date ? { write: { type: "text", value: date }, proposed: date } : { reason: "This form wants a date." };
    }
    case "combobox":
      return { write: { type: "choice", value, ...(items ? { items } : {}) }, proposed: value };
    case "text":
    case "email":
    case "tel":
    case "url":
    case "textarea":
      if (field.maxLength !== null && value.length > field.maxLength) {
        return { reason: `The answer is ${value.length} characters; this field allows ${field.maxLength}.` };
      }
      return { write: { type: "text", value }, proposed: value };
    default:
      return { reason: "BenchQ can't fill this kind of control yet." };
  }
}

/** A form's mask can reformat a number or put a country code in front of it: it's the same number. */
function samePhone(left: string, right: string): boolean {
  const a = left.replace(/\D/g, "");
  const b = right.replace(/\D/g, "");
  return a.length >= 7 && b.length >= 7 && (a.endsWith(b) || b.endsWith(a));
}

/** A dropdown shows its own wording, like "Dallas, Texas, United States" for "Dallas, TX", or "+1" for its country. */
function dropdownHolds(current: string, proposed: string): boolean {
  if (current.startsWith("+")) return proposed.endsWith(current);
  return optionFor(proposed, [{ id: "shown", label: current }]) !== null;
}

/** Whether a field holds a phone number with every digit of `proposed`'s, its calling code too: a field whose label
 * asks for the code isn't done while it holds the number without it (#148's review). */
const holdsWholeNumber = (current: string, proposed: string) => current.replace(/\D/g, "").endsWith(proposed.replace(/\D/g, ""));

/** A box showing only its dial code, as ADP's Mobile Number starts with "+1": no number is on it yet. */
const DIAL_CODE_ONLY = /^\+\d{1,4}$/;

function holdsAnswer(field: TabField, proposed: string): boolean {
  const { current, kind, label } = field;
  if (kind === "combobox" && current && (isLocationChoice(field)
    ? locationOption(proposed, [{ id: "shown", label: current }]).id !== null : dropdownHolds(current, proposed))) return true;
  if (DIAL_CODE_ONLY.test(current.trim()) && proposed.replace(/\D/g, "").length > current.replace(/\D/g, "").length) return false;
  if (current.trim() === proposed.trim() || (proposed === UNCHECKED && current === "")) return true;
  if (!PHONE_LIKE.test(proposed) || !samePhone(current, proposed)) return false;
  // With or without its "+": a digits-only "919876543210" is the code and the number too (#148's review).
  return !asksForCode(label) || holdsWholeNumber(current, proposed);
}

export const isLocationChoice = (field: TabField) => {
  const type = typeOf(field);
  return type === "city-state" || type === "address-city";
};

function rowFor(base: Base, answer: string, source?: BankEntry): ReviewRow {
  const fitted = fit(base.field, answer, source?.answer === answer ? source.items : undefined);
  if ("reason" in fitted) return { ...base, status: "manual", reason: fitted.reason, proposed: answer, source };
  const status = holdsAnswer(base.field, fitted.proposed) ? "same" : "ready";
  return { ...base, status, write: fitted.write, proposed: fitted.proposed, source };
}

/** A label that wants the number with its code, for a number saved without one and no home country to give it. */
const NEEDS_CODE = "This field wants the number with its country code, and the saved number has none.";

/** A phone number's row: written the way the field wants it (`phoneWays`), with the other ways along, which the page
 * tries in turn when the form refuses the first (#148). The number as saved goes last when `answer` rewrote it (a home
 * code added, its trunk 0 dropped), unless the label wants the code: a form may take only the number it knows. A label
 * that wants the code, for a number that has none, is the BDE's (#148's review). */
function phoneRow(base: Base, entry: BankEntry, answer: string): ReviewRow {
  const ways = phoneWays(answer, base.field);
  if (ways.length === 0) return { ...base, status: "manual", reason: NEEDS_CODE, proposed: entry.answer, source: entry };
  const row = rowFor(base, ways[0]!, entry);
  if (row.write?.type !== "text") return row;
  const written = row.write.value;
  const saved = entry.answer.trim();
  const asSaved = asksForCode(base.field.label) || saved === answer.trim() ? [] : [saved];
  const also = [...new Set([...ways, ...asSaved])].filter((way) => way !== written);
  return also.length > 0 ? { ...row, write: { ...row.write, also } } : row;
}

function fromBank(base: Base, entry: BankEntry, type: EngineFieldType | null, answer = entry.answer): ReviewRow {
  if (type === "phone") return phoneRow(base, entry, answer);
  const row = rowFor(base, shaped(type, answer, base.field), entry);
  // A "location" dropdown can be a list of countries.
  const country = type === "city-state" && row.status === "manual" && base.field.options.length > 0 ? countryIn(entry.answer) : null;
  const retried = country ? rowFor(base, country, entry) : null;
  // Only options that are the country itself, under any of its names ("United States, USA"), from a list or boxes.
  // "Toronto, Canada" is a city, so a saved Ottawa stays for review.
  const write = retried?.write;
  const ids = !write ? [] : "optionIds" in write ? write.optionIds ?? [] : "optionId" in write ? [write.optionId] : [];
  const picked = base.field.options.filter((option) => ids.includes(option.id));
  const isTheCountry = (label: string) => label.split(",").every((part) => countryNamed(part.trim()) === country);
  return retried && retried.status !== "manual" && picked.length > 0 && picked.every((option) => isTheCountry(option.label)) ? retried : row;
}

/** Saved answers that disagree. A dropdown can still settle it: when the answers that fit its options all fit the same
 * one, like "Asian" on a form whose options mix race with Hispanic origin, that's the answer. */
function tied(base: Base, entries: BankEntry[], type: EngineFieldType | null, answerOf = (entry: BankEntry) => entry.answer): ReviewRow {
  const { field } = base;
  if (field.options.length > 0 && field.kind !== "checkbox") {
    const fitting = entries.map((entry) => ({ entry, id: optionFor(shaped(type, answerOf(entry), field), field.options) }))
      .filter(({ id }) => id !== null);
    if (fitting.length > 0 && new Set(fitting.map(({ id }) => id)).size === 1) return fromBank(base, fitting[0]!.entry, type, answerOf(fitting[0]!.entry));
  }
  // Each answer once, by what it says: "Yes" and "yes." are one answer, and one answer is no tie.
  const byMeaning = new Map<string, BankEntry>();
  entries.forEach((entry) => { if (!byMeaning.has(normalize(entry.answer))) byMeaning.set(normalize(entry.answer), entry); });
  const distinct = [...byMeaning.values()];
  if (distinct.length === 1) return fromBank(base, distinct[0]!, type, answerOf(distinct[0]!));
  return { ...base, status: "manual", reason: "More than one saved answer fits.", alternatives: distinct.map(({ answer }) => answer.trim()) };
}

/** The candidate's own screening answers closest in wording to a question nothing answered, for the BDE to use with a
 * click (Q26). Only for a question, a choice or a label that asks, never a plain field like "Middle name", and never for
 * a field of a kind BenchQ knows, whose answer would have matched already. */
function suggestionsFor(field: TabField, label: string, type: EngineFieldType | null, { bank, byType }: Review): BankEntry[] | undefined {
  if (type || !(CHOICE_KINDS.has(field.kind) || /\?\s*$/.test(field.label.trim()))) return undefined;
  const typed = new Set([...byType.values()].flat());
  // Only questions worded near enough to this one: any two long questions share some letters, so the closest of
  // unrelated ones ("Remote" for an ETL question) would turn up otherwise.
  const closest = bank.filter((entry) => !typed.has(entry))
    .map((entry) => ({ entry, score: similarity(label, questionOf(entry.question)) }))
    .filter(({ score }) => score >= MIN_SUGGESTION_SCORE)
    .sort((left, right) => right.score - left.score).slice(0, MAX_SUGGESTIONS).map(({ entry }) => entry);
  return closest.length > 0 ? closest : undefined;
}

/** The row a suggestion the BDE picked makes: ready to fill, or why the answer doesn't fit this field. */
const recordText = (value: unknown) => (typeof value === "string" ? value.trim() : "");

/** Which value of a school or job record a field of a history block takes. */
const FROM_RECORD: Partial<Record<string, [keyof HistoryRecords, (record: Record<string, unknown>) => string]>> = {
  "education-field": ["education", record => recordText(record.field)],
  "job-location": ["work", record => recordText(record.location)],
  "education-school": ["education", (record) => recordText(record.school)],
  "education-degree": ["education", (record) => recordText(record.degree)],
  // The last year of a range ("2013 – 2017"), as the backend's graduation year reads it.
  "graduation-year": ["education", (record) => recordText(record.graduation_date).match(/\b(?:19|20)\d{2}\b/g)?.at(-1) ?? ""],
  "current-company": ["work", (record) => recordText(record.company)],
  "current-title": ["work", (record) => recordText(record.title)],
};

const REPEATS_ON_FORM = "This question appears more than once on the form.";

/** A row a school or job record may answer: one the review would fill, or held back only because its question repeats
 * (as a repeated block's questions do). A row held back for any other reason keeps that decision. */
const takesRecord = (row: ReviewRow) => row.status === "ready" || row.status === "same"
  || (row.status === "manual" && (row.reason === REPEATS_ON_FORM || row.reason === REPEATED));

const sameText = (left: string, right: string) => left.trim().toLowerCase() === right.trim().toLowerCase();

const OTHER_ENTRY = "This block's other answers are from another entry on the résumé.";

/** A form that repeats a school or job block (or grew one with "Add another", #132) asks for the next school or job in
 * each. The first block keeps the school or job it was given or already holds; the next blocks take the résumé's other
 * records in order. A block past the résumé's last one is left to the BDE. The first block's answers stay on one record:
 * one the review would fill from another record than the one its block picked is left to the BDE. */
function historyType(field: TabField) {
  const label = canonical(questionOf(field.label));
  if (/^(major|field of study|specialization|discipline)$/.test(label)) return "education-field";
  if (/^(job location|employer location)$/.test(label) || (/^(city|location)$/.test(label)
    && /\b(work history|employment|work experience)\b/.test(canonical(field.clues.sectionHeading)))) return "job-location";
  return typeOf(field);
}

export function withHistory(rows: ReviewRow[], history: HistoryRecords): ReviewRow[] {
  // Each kind's records in the order the blocks take them: the one the first block holds or was given, then the rest.
  const anchors = new Map<keyof HistoryRecords, { type: string; value: string }>();
  for (const row of rows) {
    const type = historyType(row.field);
    const from = type ? FROM_RECORD[type] : undefined;
    const value = row.proposed || row.field.current;
    if (type && from && takesRecord(row) && value && !anchors.has(from[0])) anchors.set(from[0], { type, value });
  }
  // The record the first block's anchor picked, by kind: the block's other answers must be that record's too.
  const picked = new Map<keyof HistoryRecords, { type: string; record: Record<string, unknown> }>();
  const ordered = new Map<keyof HistoryRecords, Record<string, unknown>[]>();
  const recordsOf = (kind: keyof HistoryRecords) => {
    const known = ordered.get(kind);
    if (known) return known;
    const records = history[kind];
    const anchor = anchors.get(kind);
    const at = anchor ? records.findIndex((record) => sameText(FROM_RECORD[anchor.type]![1](record), anchor.value)) : -1;
    if (anchor && at >= 0) picked.set(kind, { type: anchor.type, record: records[at]! });
    const next = at > 0 ? [records[at]!, ...records.filter((_, n) => n !== at)] : records;
    ordered.set(kind, next);
    return next;
  };
  // Each field's place among its kind's records. A form that asks block by block (school, degree, school, degree) starts
  // a block where a question it already asked comes again, so a block that lacks a field never shifts the next one's
  // record. A form that asks question by question (every school, then every degree) counts each question.
  // A reference's "Company" takes no slot: before it, the candidate's own Company got their second employer.
  const asked = rows.map((row) => {
    if (isSomeoneElses(row.field)) return null;
    const type = historyType(row.field);
    const from = type ? FROM_RECORD[type] : undefined;
    return type && from ? { type, from } : null;
  });
  const byQuestion = new Set<keyof HistoryRecords>();
  for (const kind of new Set(asked.flatMap((one) => (one ? [one.from[0]] : [])))) {
    const order = asked.flatMap((one) => (one?.from[0] === kind ? [one.type] : []));
    const runs = order.filter((type, n) => n === 0 || order[n - 1] !== type);
    if (new Set(runs).size === runs.length) byQuestion.add(kind);
  }
  const blocks = new Map<keyof HistoryRecords, { index: number; asked: Set<string> }>();
  const counts = new Map<string, number>();
  return rows.map((row, n) => {
    const one = asked[n];
    if (!one) return row;
    const { type, from } = one;
    let index: number;
    if (byQuestion.has(from[0])) {
      index = counts.get(type) ?? 0;
      counts.set(type, index + 1);
    } else {
      let block = blocks.get(from[0]);
      if (!block || block.asked.has(type)) {
        block = { index: (block?.index ?? -1) + 1, asked: new Set() };
        blocks.set(from[0], block);
      }
      block.asked.add(type);
      index = block.index;
    }
    const recordOnly = type === "education-field" || type === "job-location";
    if (!takesRecord(row) && !(recordOnly && row.status === "manual" && row.reason === NO_ANSWER)) return row;
    const base = { key: row.key, field: row.field, isUnsaved: row.isUnsaved };
    if (index === 0 && !recordOnly && row.status !== "manual") {
      recordsOf(from[0]);
      const pick = picked.get(from[0]);
      const theirs = pick && pick.type !== type && row.status === "ready" ? from[1](pick.record) : "";
      const kept = row.proposed || row.field.current;
      return theirs && kept && !sameText(theirs, kept) ? { ...base, status: "manual", reason: OTHER_ENTRY } : row;
    }
    const record = recordsOf(from[0])[index];
    const value = record ? from[1](record) : "";
    return value ? rowFor(base, value) : { ...base, status: "manual", reason: "The résumé has no entry for this block." };
  });
}

export function suggestedRow({ key, field, isUnsaved }: ReviewRow, entry: BankEntry): ReviewRow {
  return rowFor({ key, field, isUnsaved }, entry.answer, entry);
}

/** Whether a saved answer found by kind or by close wording answers this field: a screening question asks the same
 * thing (`sameAsk`), pay comes in the unit the field wants, and a bare yes or no doesn't go into an open question. */
function answersField(type: EngineFieldType | null, field: TabField, question: string, entry: BankEntry, job: Job | null, savedCurrency: string | null = null): boolean {
  if (type && !sameAsk(type, question, entry.question, job?.company ?? null)) return false;
  // The whole label, which says the unit: "Expected salary (USD per year)".
  if (payUnitClash(type, field.label, entry.answer, false, savedCurrency)) return false;
  return !(TEXT_KINDS.has(field.kind) && YES_OR_NO.test(entry.answer.trim()) && OPEN_TEXT.test(canonical(question)));
}

type Review = { history?: HistoryRecords; skills: SkillFact[]; bank: BankEntry[]; byType: Map<EngineFieldType, BankEntry[]>; job: Job | null };
type Saved = (wanted: EngineFieldType) => BankEntry | undefined;

const STATUS_TYPES = new Set<EngineFieldType>(["work-authorization", "visa-sponsorship", "visa-type"]);

/** The self-ID question about protected veterans (VEVRAA): only it takes the saved veteran answer. "Are you a veteran?",
 * military service and veteran preference ask something else, so the BDE answers them (plan v4, PR 2). A short label
 * still counts when its options name protected veterans. */
const PROTECTED_VETERAN = /\b(protected veterans?|veterans? status|veteran classifications?|vevraa)\b/;
const NOT_VETERAN_SELF_ID = /\b(preference|served|military|spouse|dependent)\b/;
/** The saved "ever convicted of a crime" answers conviction questions only: a criminal record, arrests, charges,
 * probation, sealed or expunged records, pleas, deferred adjudication, juvenile and traffic matters go to the BDE
 * (plan v4, PR 2; Appendix C). */
const CONVICTION = /\b(convicted|convictions?|felony|felonies)\b/;
const WIDER_THAN_CONVICTION = /\b(arrest\w*|charged|charges?|pending|probation|parole|sealed|expunged|pleaded|pled|plea|no contest|nolo|deferred|adjudicat\w*|juvenile|traffic|record)\b/;
const isConvictionQuestion = (wording: string) => CONVICTION.test(wording) && !WIDER_THAN_CONVICTION.test(wording);
const isVeteranSelfId = (wording: string, options: readonly FieldOption[]) => !NOT_VETERAN_SELF_ID.test(wording)
  && (PROTECTED_VETERAN.test(wording) || options.some(({ label }) => /\bprotected veteran/i.test(label)));

/** A race answer with the saved Hispanic answer added, when the form can ask both in one list: one that offers a
 * Hispanic option, or a dropdown whose options show only when it opens. */
function raceAnswer(field: TabField, race: string, saved: Saved): string {
  const asksBoth = field.kind === "combobox" || field.options.some(({ label }) => /\b(hispanic|latin[oaxe])\b/.test(canonical(label)));
  return asksBoth ? withHispanic(race, saved("eeo-hispanic")?.answer) : race;
}

/** The status the candidate's saved authorization and sponsorship answers come to, however they're worded. */
function workStatus(saved: Saved): { answer: string; source: BankEntry } | null {
  const auth = saved("work-authorization");
  if (!auth) return null;
  const sponsor = saved("visa-sponsorship");
  const answer = statusAnswer({
    authorized: authorizedIn(auth.answer),
    needsSponsorship: sponsor ? sponsorshipIn(sponsor.answer) : sponsorshipWordsIn(auth.answer),
  });
  return answer ? { answer, source: auth } : null;
}

/** A status list ("I am authorized … but will require sponsorship") the saved answer didn't settle gets the status the
 * candidate's answers come to; a dropdown asking about status tries it when its options show. */
function withStatus(row: ReviewRow, type: EngineFieldType | null, status: ReturnType<typeof workStatus>): ReviewRow {
  if (!status) return row;
  const { field } = row;
  if (field.kind === "combobox" && row.write?.type === "choice" && type && STATUS_TYPES.has(type)) {
    return { ...row, write: { ...row.write, also: [status.answer] } };
  }
  if (row.status !== "manual" || row.alternatives || field.options.length === 0 || !statusOptionFor(status.answer, field.options)) return row;
  const fitted = rowFor({ key: row.key, field, isUnsaved: row.isUnsaved }, status.answer, status.source);
  return fitted.status === "manual" ? row : fitted;
}

/** The bank's exact question first, then entries the engine says ask for the same thing, then what those entries hold
 * inside them, then a close wording. Matching reads the question without its examples and notes; the row keeps the
 * form's whole label. */
function reviewField(scanned: Base, repeated: boolean, review: Review, besideSignature = false): ReviewRow {
  const saved: Saved = (wanted) => {
    const entries = bankForType(review.byType, wanted);
    return entries.length === 1 ? entries[0] : undefined;
  };
  const core = reviewCore(scanned, repeated, review, saved, besideSignature);
  const wording = canonical(questionOf(scanned.field.label));
  const row = core.status === "manual" && core.reason === NO_ANSWER && !core.source
    ? lateDefault(scanned, saved, besideSignature) ?? core : core;
  if (row.status !== "blocked" && /\bsponsorship\b/.test(wording)) {
    const present = /\b(now|currently|current|today|presently|at present)\b/.test(wording);
    const future = /\b(future|later|eventually)\b/.test(wording);
    if (present !== future) {
      const specific = review.bank.find(entry => !entry.key && canonical(entry.question) === wording);
      if (specific) return rowFor(scanned, specific.answer, specific);
      // Only an unconditional No to the combined question settles either time period independently.
      const combined = review.bank.find(entry => entry.key === "visa-sponsorship");
      if (row.source?.key === "visa-sponsorship" && combined && sponsorshipIn(combined.answer) === false) return row;
      return { ...scanned, status: "manual", reason: NO_ANSWER };
    }
  }
  if (row.status !== "blocked" && row.source?.key === "veteran-status" && !isVeteranSelfId(wording, scanned.field.options)) {
    return { ...scanned, status: "manual", reason: NO_ANSWER };
  }
  if (row.status !== "blocked" && row.source?.key === "criminal-history" && !isConvictionQuestion(wording)) {
    return { ...scanned, status: "manual", reason: NO_ANSWER };
  }
  // The résumé outranks a saved No: a candidate who worked for this company says so, and a near name is the BDE's
  // (plan Appendix C; the review of v4, §5).
  if (row.status !== "blocked" && typeOf(scanned.field) === "former-employee") {
    const employers = (review.history?.work ?? []).map(({ company }) => (typeof company === "string" ? company : ""));
    const employer = employerMatch(review.job?.company ?? null, employers);
    if (employer === "same") return rowFor(scanned, "Yes", review.bank.find(({ key }) => key === "work-history"));
    if (employer === "near") return { ...scanned, status: "manual", reason: NO_ANSWER };
  }
  return row.status === "blocked" ? row : withStatus(row, typeOf(scanned.field), workStatus(saved));
}

/** A city list whose options carry the state ("Dallas, TX"): the saved city with the saved state, when that's one of
 * them (the second review's verified bugs, 2026-12-04). Otherwise the city as saved. */
function cityInList(field: TabField, city: string, saved: Saved): string {
  const region = saved("address-region")?.answer.trim();
  if (!region || field.options.length === 0 || optionFor(city, field.options)) return city;
  const both = `${city.trim()}, ${region}`;
  return optionFor(both, field.options) ? both : city;
}

/** What a field asks, as the engine names it: the type its answer is matched by. */
export const typeOf =(field: TabField) => typeIn({ ...field, label: questionOf(field.label) });

/** A short pattern can catch part of a longer label that asks something else: "Certification name" isn't the
 * candidate's name, "Vaccination status statement" only has "nation" inside a word, "Shift availability" isn't a start
 * date, and a family member who's a public official isn't a relative at the company. Such a label gets no type, so the
 * BDE answers it (plan v4, PR 2). */
const NOT_THE_TYPE: Partial<Record<EngineFieldType, RegExp>> = {
  "full-name": /\b(certification|certificate|licen[cs]e|school|university|college|institution|company|employer|organi[sz]ation|business|reference|referr\w*|manager|supervisor|project|course|program|product|team|emergency|spouse|parent|guardian|recruiter|agency|account)\b.*\bname\b|\bname of (?:the |your )?(?!candidate|applicant)\w+/,
  "address-country": /^(?!.*\b(country|countries|nation|nationality|citizenship)\b)/,
  "start-date": /\b(shifts?|schedules?|hours|weekends?|days of the week|time of day|evenings?|nights?)\b/,
  "relative-at-company": /\b(public|government|foreign|political\w*) (officials?|office|figures?)\b|\bpolitically exposed\b/,
  // "Phone type" asks Mobile, Home or Work, and "Currency" a currency: never the number itself (2026-12-07).
  phone: /\b(phone|number|device) type\b|\btype of (phone|number)\b/,
  "salary-expectation": /\bcurrency\b/,
};
function typeIn(asked: TabField): EngineFieldType | null {
  const type = fieldTypeFor(asked) ?? classifyField(asked);
  const notIt = type ? NOT_THE_TYPE[type] : undefined;
  return notIt && notIt.test(canonical(asked.label)) ? null : type;
}

/** A form default (plan v4, PR 10), or null when the field doesn't take one. */
function defaultRow(base: Base, kind: DefaultKind, asked: TabField, saved: Saved): ReviewRow | null {
  const { field } = base;
  const asDefault = (row: ReviewRow): ReviewRow | null => (row.status === "manual" ? null : { ...row, isDefault: true });
  if (kind === "signature" || kind === "initials") {
    if (!TEXT_KINDS.has(field.kind)) return null;
    const full = saved("full-name");
    const name = full ? { answer: full.answer.trim(), source: full } : derivedAnswer("full-name", asked, saved);
    if (!name) return { ...base, status: "manual", reason: NO_ANSWER };
    return asDefault(rowFor(base, kind === "initials" ? initialsOf(name.answer) : name.answer, name.source));
  }
  if (kind === "sign-date") return field.kind === "date" || TEXT_KINDS.has(field.kind) ? asDefault(rowFor(base, todayFor(field))) : null;
  const agrees = kind === "consent";
  if (field.kind === "checkbox" && field.options.length === 0) return asDefault(rowFor(base, agrees ? "Yes" : "No"));
  if (field.kind === "combobox") {
    return agrees ? { ...base, status: "ready", write: { type: "choice", value: AGREE_WORDINGS[0]!, also: AGREE_WORDINGS.slice(1) },
      proposed: AGREE_WORDINGS[0], isDefault: true } : null;
  }
  // An opt-in's boxes stay as the form shows them, unticked.
  if (field.kind === "checkbox" && !agrees) return field.current.trim() ? null : { ...base, status: "same", proposed: UNCHECKED, isDefault: true };
  const option = agrees ? agreeingOption(field.options) : optingOutOption(field.options);
  return option ? asDefault(rowFor(base, option.label)) : null;
}

/** What the rules left without an answer, when it's a form default's: a consent the candidate saved no answer to ("Do
 * you consent to a background check?"). Self-ID has no default: only the candidate's saved answers fill it, "I don't
 * wish to answer" among them, and a question with none goes to the BDE (decided 2026-12-07). */
function lateDefault(scanned: Base, saved: Saved, besideSignature: boolean): ReviewRow | null {
  const { field } = scanned;
  const asked: TabField = { ...field, label: questionOf(field.label) };
  const kind = formDefaultKind(field, besideSignature, typeIn(asked));
  return kind ? defaultRow(scanned, kind, asked, saved) : null;
}

function reviewCore(scanned: Base, repeated: boolean, { bank, byType, job, skills, history }: Review, saved: Saved, besideSignature = false): ReviewRow {
  const { field } = scanned;
  const asked: TabField = { ...field, label: questionOf(field.label) };
  const type = typeIn(asked);
  const blocked = neverFillReason(field) ?? (type && manualOnlyReason(type));
  if (blocked) return { ...scanned, status: "blocked", reason: blocked, isUnsaved: staysOutOfSavedForm(blocked) };
  // Self-identification (the EEO questions, pronouns) is never kept in the form saved with an application (docs/02 §8.1).
  const base = type?.startsWith("eeo-") || type === "pronouns" ? { ...scanned, isUnsaved: true } : scanned;
  const manual = (reason: string): ReviewRow => ({ ...base, status: "manual", reason });
  const wording = canonical(asked.label);
  // Consents, signatures and the signing date take their defaults before any saved answer, which could only be another
  // question's ("Disclosure and authorization" isn't the work authorization), unless the candidate saved this very
  // question, or it's the background check, a known question.
  const defaultKind = formDefaultKind(field, besideSignature, type);
  if (defaultKind && type !== "background-check" && !bank.some((entry) => canonical(entry.question) === wording)) {
    const row = defaultRow(base, defaultKind, asked, saved);
    if (row) return row;
  }
  const narrative = bank.find(entry => (entry.key === "why-this-role" || entry.key === "describe-project")
    && canonical(entry.question) === wording);
  if (narrative) return { ...manual("Review this saved answer for the current job."), suggestions: [narrative] };
  const scoped = /\b(certification name|vaccination status|public official|compact or multistate|veterans? preference|secondary nationality|export control|shift availability|which shifts|weekends? (and|or) (evenings?|holidays?)|willing to undergo a security clearance investigation|may we contact (your )?(current|present|previous|former) (employer|supervisor|manager))\b/.test(wording)
    || /\?\s*[^?]*\b(only|unless|provided|if|within|except)\b/i.test(asked.label);
  if (/^(are you (?:a )?(?:us |u s )?citizen or (?:a )?(?:lawful |legal )?permanent resident)$/.test(wording)) {
    const source = saved("visa-type");
    const status = canonical(source?.answer ?? "");
    return source && /^(usc|us citizen|green card(?: holder)?|(?:lawful )?permanent resident|gc)$/.test(status)
      ? rowFor(base, "Yes", source) : manual(NO_ANSWER);
  }
  const skill = skillAnswer(asked.label, skills);
  if (skill !== undefined) {
    const exact = bank.find(entry => entry.question.trim().toLowerCase() === asked.label.trim().toLowerCase());
    if (exact) return rowFor(base, exact.answer, exact);
    return skill === null ? manual(NO_ANSWER) : rowFor(base, skill);
  }
  const general = generalAnswer(asked, bank, history, job?.company, skills);
  if (general !== undefined) {
    const exact = bank.find(entry => canonical(entry.question) === wording);
    return exact ? rowFor(base, exact.answer, exact) : general === null ? manual(NO_ANSWER) : rowFor(base, general);
  }
  if (scoped) {
    const exact = bank.filter(entry => canonical(entry.question) === wording);
    return exact.length === 1 ? rowFor(base, exact[0]!.answer, exact[0]) : manual(NO_ANSWER);
  }
  if (asksForSelfRating(asked.label)) return manual("This asks for a self-rating, so it's yours to answer.");
  if (field.kind === "custom") return manual("BenchQ can't fill this kind of control yet.");
  if (!field.label && !type) return manual("This field has no label.");
  // Whose answer it is comes before a repeat: two "Company" fields under References are the references' employers,
  // and a repeat's reason would let `withHistory` give them the candidate's (the PR 129 review, finding 1).
  const section = normalize(field.clues.sectionHeading);
  if (type && PERSON_KINDS.has(type) && SOMEONE_ELSES_SECTION.test(section)) return manual("This section asks about someone else, so it's yours to fill.");
  // The question itself, without its examples: "Job title (e.g. Engineering Manager)" is the candidate's.
  if (type && PERSON_KINDS.has(type) && SOMEONE_ELSES_LABEL.test(normalize(asked.label))) return manual("This asks about someone else, so it's yours to fill.");
  if (type === "start-date" && HISTORY_SECTION.test(section)) return manual("This date belongs to an entry in the candidate's history.");
  // Forms often ask a self-ID question twice, in their own survey and the EEO section. The answer is the same.
  if (repeated && !type?.startsWith("eeo-")) return manual("This question appears more than once on the form.");
  // The job applied for is the linked job, whatever the bank says.
  if (type === "job-applied") return job?.title ? rowFor(base, job.title) : manual(NO_ANSWER);

  // The currency a bare pay number is in: the candidate's saved one (2026-12-07), else US dollars (`payUnitClash`).
  const savedCurrency = bank.find((entry) => entry.key === "salary-currency")?.answer ?? null;
  const answers = (entry: BankEntry) => answersField(type, field, asked.label, entry, job, savedCurrency);
  // A race answer brings the saved Hispanic one along, for forms that ask both in one list. A phone number saved without
  // its code gets the home country's where the field wants the whole number.
  const answerOf = (entry: BankEntry) => (type === "eeo-race" ? raceAnswer(field, entry.answer, saved)
    : type === "phone" ? withHomeCode(entry.answer, field, saved)
    : type === "address-city" ? cityInList(field, entry.answer, saved) : entry.answer);
  const fromSaved = (entry: BankEntry) => fromBank(base, entry, type, answerOf(entry));
  const match = matchBank(asked.label, bank);
  // The same words can still want another kind of answer: "Do you live in the US?" isn't "Where do you live?". Then the
  // other ways get their turn, and the saved answer shows only if none of them has one.
  let fallback: ReviewRow | null = null;
  if (match.status === "match") {
    const clash = payUnitClash(type, field.label, match.entry.answer, true, savedCurrency);
    const row = clash ? { ...manual(clash), proposed: match.entry.answer, source: match.entry } : fromSaved(match.entry);
    if (row.status !== "manual" || !type) return row;
    fallback = row;
  }
  if (match.status === "tie") return tied(base, match.entries, type, answerOf);
  const sameType = type ? bankForType(byType, type, answers) : [];
  if (sameType.length > 1) return tied(base, sameType, type, answerOf);
  if (sameType[0]) return fromSaved(sameType[0]);
  const derived = type ? derivedAnswer(type, asked, saved) : null;
  // A place the bank's other answers make goes as a saved one does: a state's code for a two-letter box, and a
  // "location" list of countries takes the country.
  if (derived?.source && (type === "city-state" || type === "address-region")) return fromBank(base, derived.source, type, derived.answer);
  if (derived) return rowFor(base, type === "middle-name" ? shaped(type, derived.answer, asked) : derived.answer, derived.source);
  if (fallback) return fallback;
  const entry = closestBankEntry(asked.label, bank, answers);
  if (entry && answers(entry)) return fromSaved(entry);
  // Pay saved in another unit: shown, but never converted.
  const otherUnit = type ? (byType.get(type) ?? []).find((saved) => payUnitClash(type, field.label, saved.answer, false, savedCurrency)) : undefined;
  if (otherUnit) return { ...manual(payUnitClash(type, field.label, otherUnit.answer, false, savedCurrency)!), proposed: otherUnit.answer, source: otherUnit };
  const suggestions = suggestionsFor(field, asked.label, type, { bank, byType, job, skills, history });
  return suggestions ? { ...manual(NO_ANSWER), suggestions } : manual(NO_ANSWER);
}

/** "Employer 2" after "Employer 1", "Other phone" after "Phone": the same question again, for another entry, with the
 * same saved answer. The first one takes it; a later one is the BDE's, since the same answer twice is rarely right. A
 * self-ID question asked twice is the exception: its answer is the same, wherever the form asks it. */
function handBackRepeats(rows: ReviewRow[]): ReviewRow[] {
  const answered = new Set<string>();
  return rows.map((row) => {
    if (!row.source || !row.proposed || row.isUnsaved || (row.status !== "ready" && row.status !== "same")) return row;
    const asked = normalize(row.field.label).replace(ENTRY_MARKER, " ").replace(/\s+/g, " ").trim();
    if (!asked) return row;
    const repeat = `${row.field.frameId}:${row.field.formId ?? ""}:${row.source.id}\u0000${normalize(row.proposed)}\u0000${asked}`;
    if (!answered.has(repeat)) {
      answered.add(repeat);
      return row;
    }
    return row.status === "ready" ? { ...row, status: "manual", reason: REPEATED, write: undefined } : row;
  });
}

/** A bare "Date" right before or after a signature, in the same frame: the signing date. */
const besideSignature = (fields: TabField[], position: number) => {
  const field = fields[position]!;
  return isBareDate(field) && [fields[position - 1], fields[position + 1]]
    .some((next) => next !== undefined && next.frameId === field.frameId && isSignature(next));
};

/** One row per scanned field, in the form's order. `key` survives a rescan, so what a tab remembers about a field does.
 * `job` is the linked job, which answers "Position applied for" and names the company a question is about. */
export function buildReview(fields: TabField[], bank: BankEntry[], job: Job | null = null, skills: SkillFact[] = [], history?: HistoryRecords): ReviewRow[] {
  const review: Review = { history, skills, bank, byType: indexBankByType(bank), job };
  // A question about someone else is that person's: it doesn't make the candidate's own "Company" a repeat, whose saved
  // answer would then be held back.
  const questionKey = (field: TabField) => `${field.frameId}:${field.formId ?? ""}:${normalize(field.label)}`;
  const counts = new Map<string, number>();
  for (const field of fields) {
    if (isSomeoneElses(field)) continue;
    const label = questionKey(field);
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  const seen = new Map<string, number>();
  return handBackRepeats(fields.map((field, position) => {
    const label = normalize(field.label);
    const index = seen.get(label) ?? 0;
    seen.set(label, index + 1);
    const key = `${field.frameId}:${field.kind}:${label}:${index}`;
    return reviewField({ key, field }, Boolean(label) && (counts.get(questionKey(field)) ?? 0) > 1, review, besideSignature(fields, position));
  }));
}
