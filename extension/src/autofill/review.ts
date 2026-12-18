import { academic } from "./academic";
import { employmentValue, historyDateValue, numberedEmployment, unusedEmploymentValue } from "./employment-blocks";
import { CITY_COUNTRY, generalAnswer, namedHybridSchedule, namedRelocationAlternative } from "./general-questions";
import { backendLanguages, skillAnswer, type SkillFact } from "./skills";
import type { HistoryRecords } from "./resume-answers";
import { bankForType, closestBankEntry, indexBankByType } from "../engine/bank";
import { classifyField } from "../engine/classify";
import { manualOnlyReason, type EngineFieldType } from "../engine/field-types";
import { countryNamed } from "./countries";
import {
  asksForCode,
  derivedAnswer,
  countryIn,
  isoDate,
  noticeDays,
  phoneWays,
  shaped,
  shortOfYears,
  startAfterPassed,
  withHomeCode,
} from "./derive";
import {
  asksForSelfRating,
  employerMatch,
  fieldTypeFor,
  matchBank,
  REMOTE_RESIDENCE,
  sameAsk,
} from "./match";
import { neverFillReason, staysOutOfSavedForm } from "./never-fill";
import {
  AGREE_WORDINGS,
  agreeingOption,
  asksForToday,
  consentKeyOf,
  formDefaultKind,
  isBareDate,
  isConsentStatement,
  isSignature,
  isSignedOnPage,
  optingOutOption,
  todayFor,
} from "./form-defaults";
import { scopedExperienceAnswer } from "./scoped-experience";
import { numericRequirement } from "./route-operation";
import { educationWording } from "./education-question";
import {
  ambiguousVeteranLabel,
  asksMilitaryService,
  declinesMilitaryService,
  isCampaignBadgeVeteran,
  isDeclineLabel,
  isProtectedOption,
  militaryWordings,
  protectedSign,
  servedSign,
  yesNoOptions,
} from "./military";
import {
  authorizedIn,
  sponsorshipIn,
  sponsorshipWordsIn,
  statusAnswer,
  statusOptionFor,
  workStatementOption,
} from "./authorization";
import {
  locationOption,
  noticeOptionFor,
  numberIn,
  optionFor,
  otherSchoolOption,
  pickOneReason,
  polarity,
  schoolOption,
  usLocationRegion,
  usStateCode,
} from "./options";
import { payUnitClash } from "./pay";
import { similarity } from "../engine/universal-ai-autofill/signals";
import { racePartsFor, withHispanic } from "./race";
import { canonical, normalize, questionOf } from "./text";
import type {
  BankEntry,
  FieldKind,
  FieldOption,
  FieldWrite,
  JobSummary,
  ReviewRow,
  TabField,
} from "./types";

const CHECKED = "Checked";
const UNCHECKED = "Not checked";
const PHONE_LIKE = /^\+?[\d\s().-]{7,}$/;
const LIST_SEPARATOR = /\s*(?:[,;/]|\band\b)\s*/;
const NO_OPTION = "This answer doesn't match one option. Pick one yourself.";
const NO_ANSWER = "No answer in the bank.";
const TEXT_KINDS = new Set<FieldKind>([
  "text",
  "email",
  "tel",
  "url",
  "textarea",
]);
const YES_OR_NO = /^(yes|no)\.?$/i;
/** A question that wants more than a yes or no, which a saved "Yes" can't answer: "How long is your commute?" */
const OPEN_TEXT =
  /^(how|what|which|where|when|why|who|whom|describe|explain|list|tell us|please (describe|explain|list|specify|provide|share))\b/;
/** Sections about someone else: a reference's, a referrer's or an emergency contact's name isn't the candidate's. */
const SOMEONE_ELSES_SECTION =
  /\b(emergency contact|next of kin|references?|referee|referred by|referrer|referral (details|information|contact)|(manager|supervisor)s? (name|contact|details|information)|spouse|guardian)\b/;
/** A field whose own label is about someone else, with no section to say so: "Next of kin mobile", "Emergency contact
 * phone", "Reference's email", "Spouse name" (#148's review). */
const SOMEONE_ELSES_LABEL =
  /\b(emergency|next of kin|kin|references?|referee|referred by|referrer|spouse|guardian|parent|father|mother|(manager|supervisor|recruiter)s?)\b/;
const PERSON_KINDS = new Set<EngineFieldType>([
  "full-name",
  "first-name",
  "last-name",
  "middle-name",
  "preferred-name",
  "email",
  "phone",
  "phone-country-code",
  "address-line1",
  "address-line2",
  "address-city",
  "address-region",
  "address-postal",
  "address-country",
  "city-state",
  "current-company",
  "current-title",
  "linkedin-url",
  "github-url",
  "portfolio-url",
  "website",
]);
/** A question about someone else (a reference's "Company"): never the candidate's answer, never a repeat of the
 * candidate's own question, and no slot among the candidate's schools or jobs (PR #140's review). */
const isSomeoneElses = (field: TabField) => {
  const type = typeOf(field);
  return (
    Boolean(type && PERSON_KINDS.has(type)) &&
    (SOMEONE_ELSES_SECTION.test(normalize(field.clues.sectionHeading)) ||
      SOMEONE_ELSES_LABEL.test(normalize(questionOf(field.label))))
  );
};
/** A block of work or education history, where a start date is that entry's, not when the candidate can start. */
const HISTORY_SECTION = /\b(experience|education|employment|work history)\b/;
/** Words that mark one entry of a question asked again for another: "Employer 2", "Other phone", "Previous employer". */
const ENTRY_MARKER =
  /\b(\d+|first|second|third|other|another|alternate|alternative|secondary|additional|previous|former|prior|past|current|present|primary|most recent|latest)\b/g;
const REPEATED =
  "This asks the same thing again, for another entry, so it's yours to fill.";
const CHOICE_KINDS = new Set<FieldKind>([
  "select",
  "radio",
  "combobox",
  "checkbox",
]);
const MAX_SUGGESTIONS = 3;
/** How alike a saved question's wording must be (bigram likeness, 0 to 1) to be offered: unrelated questions score up
 * to about 0.3, the same question asked another way from about 0.43 ("Are you open to relocation?" and "Willing to
 * relocate?"). */
const MIN_SUGGESTION_SCORE = 0.4;

type Fit = { write: FieldWrite; proposed: string } | { reason: string };
type Base = Pick<ReviewRow, "key" | "field" | "isUnsaved">;
type Job = Pick<JobSummary, "title" | "company" | "location">;

/** Whether the job is outside the US: none of the places its location lists is in the US, and its location or title
 * names another country or region. */
function isOutsideUs(job: Job | null | undefined): boolean {
  const places = (job?.location ?? "").split(/[;|/]| or /).map((place) => place.trim()).filter(Boolean);
  if (places.some((place) => countryIn(place) === "United States" || /\b(usa?|united states)\b/i.test(place))) return false;
  if (places.some((place) => countryIn(place))) return true;
  // A city alone or a place with a company after it ("Amsterdam", "London, United Kingdom - Deliveroo"), 2026-12-13.
  const country = job?.location ? placeCountry(job.location) : null;
  if (country) return canonical(country) !== "united states";
  return /\b(emea|apac|latam|europe|united kingdom|uk|germany|india|canada|singapore|australia)\b/i.test(`${job?.title ?? ""} ${job?.location ?? ""}`);
}

const asksHourly = (label: string) => /\b(hourly|per hour)\b/.test(canonical(label))
  && !/\b(annual|annually|yearly|per year|per annum)\b/.test(canonical(label));

/** Whether a question names the United States itself: "US" in capitals, as "work for us" doesn't. */
const namesTheUs = (label: string) => /\bUSA?\b|\bU\.S\./.test(label) || /\bunited states\b/i.test(label);

const noOption = (answer: string, options: FieldOption[]): Fit => ({
  reason: pickOneReason(answer, options) ?? NO_OPTION,
});

/** "Email and Text Message" in a group of checkboxes: the options it names, all of them or none. */
function checkboxOptions(
  value: string,
  options: FieldOption[],
  items?: string[],
): string[] {
  if (items) {
    const ids = items.map((item) => optionFor(item, options));
    return ids.every((id): id is string => id !== null)
      ? [...new Set(ids)]
      : [];
  }
  const named = options.find(({ label }) => label === value);
  // A race list's options carry slashes ("Black / of African … descent"), so its answer splits on commas and "and".
  const parts =
    racePartsFor(value, options) ?? value.split(LIST_SEPARATOR).filter(Boolean);
  if (named || parts.length < 2)
    return [named?.id ?? optionFor(parts[0] ?? value, options)].filter(
      (id) => id !== null,
    );
  const ids = parts.map((part) => optionFor(part, options));
  return ids.every(Boolean) ? (ids as string[]) : [];
}

/** How an answer goes into this kind of control, or why the BDE has to do it. Nothing is cut to fit. */
function fit(field: TabField, answer: string, items?: string[]): Fit {
  const value = answer.trim();
  switch (field.kind) {
    case "select":
    case "radio": {
      const location = isLocationChoice(field)
        ? locationOption(value, field.options)
        : null;
      const optionId = location ? location.id : typeOf(field) === "education-school"
        ? schoolOption(value, field.options)
        : optionFor(value, field.options);
      const option = field.options.find(({ id }) => id === optionId);
      // A list of countries for "Where do you live?": the saved place's country (2026-12-13).
      const country = !option && location ? countryIn(value) : null;
      const byCountry = country ? field.options.find(({ id, label }) => id === optionFor(country, field.options) && !label.includes(",")) : undefined;
      const picked = option ?? byCountry;
      return picked
        ? {
            write: { type: "option", optionId: picked.id },
            proposed: picked.label,
          }
        : location
          ? { reason: location.reason }
          : noOption(value, field.options);
    }
    case "checkbox": {
      if (field.options.length === 0) {
        const sign = polarity(value);
        if (!sign) return { reason: "This answer isn't a yes or no." };
        return {
          write: { type: "check", checked: sign === "yes" },
          proposed: sign === "yes" ? CHECKED : UNCHECKED,
        };
      }
      const optionIds = checkboxOptions(value, field.options, items);
      if (optionIds.length === 0) return noOption(value, field.options);
      const proposed = field.options
        .filter(({ id }) => optionIds.includes(id))
        .map(({ label }) => label)
        .join(", ");
      return { write: { type: "check", checked: true, optionIds }, proposed };
    }
    case "number": {
      const number =
        typeOf(field) === "address-postal" && /^\d+$/.test(value)
          ? value
          : numberIn(value);
      return number === null
        ? { reason: "This form wants a number." }
        : { write: { type: "text", value: number }, proposed: number };
    }
    case "month": {
      const month = /^\d{4}-(?:0[1-9]|1[0-2])$/.test(value)
        ? value
        : isoDate(value)?.slice(0, 7);
      return month
        ? { write: { type: "text", value: month }, proposed: month }
        : { reason: "This form wants a month and year." };
    }
    case "date": {
      const date = isoDate(value);
      return date
        ? { write: { type: "text", value: date }, proposed: date }
        : { reason: "This form wants a date." };
    }
    case "combobox":
      return {
        write: { type: "choice", value, ...(items ? { items } : {}) },
        proposed: value,
      };
    case "text":
    case "email":
    case "tel":
    case "url":
    case "textarea":
      if (field.maxLength !== null && value.length > field.maxLength) {
        return {
          reason: `The answer is ${value.length} characters; this field allows ${field.maxLength}.`,
        };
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
const holdsWholeNumber = (current: string, proposed: string) =>
  current.replace(/\D/g, "").endsWith(proposed.replace(/\D/g, ""));

/** A box showing only its dial code, as ADP's Mobile Number starts with "+1": no number is on it yet. */
const DIAL_CODE_ONLY = /^\+\d{1,4}$/;

function holdsAnswer(field: TabField, proposed: string): boolean {
  const { current, kind, label } = field;
  if (
    kind === "combobox" &&
    current &&
    (isLocationChoice(field)
      ? locationOption(proposed, [{ id: "shown", label: current }]).id !== null
        || (REMOTE_RESIDENCE.test(canonical(field.label)) && Boolean(usLocationRegion(proposed))
          && usStateCode(canonical(current)) === usStateCode(usLocationRegion(proposed)!))
      : dropdownHolds(current, proposed))
  )
    return true;
  if (
    DIAL_CODE_ONLY.test(current.trim()) &&
    proposed.replace(/\D/g, "").length > current.replace(/\D/g, "").length
  )
    return false;
  if (
    current.trim() === proposed.trim() ||
    (proposed === UNCHECKED && current === "")
  )
    return true;
  if (!PHONE_LIKE.test(proposed) || !samePhone(current, proposed)) return false;
  // With or without its "+": a digits-only "919876543210" is the code and the number too (#148's review).
  return !asksForCode(label) || holdsWholeNumber(current, proposed);
}

export const isLocationChoice = (field: TabField) => {
  const type = typeOf(field);
  return type === "city-state" || type === "address-city";
};

function rowFor(base: Base, answer: string, source?: BankEntry): ReviewRow {
  const fitted = fit(
    base.field,
    answer,
    source?.answer === answer ? source.items : undefined,
  );
  if ("reason" in fitted)
    return {
      ...base,
      status: "manual",
      reason: fitted.reason,
      proposed: answer,
      source,
    };
  const status = holdsAnswer(base.field, fitted.proposed) ? "same" : "ready";
  return {
    ...base,
    status,
    write: fitted.write,
    proposed: fitted.proposed,
    source,
  };
}

/** A label that wants the number with its code, for a number saved without one and no home country to give it. */
const NEEDS_CODE =
  "This field wants the number with its country code, and the saved number has none.";

/** A phone number's row: written the way the field wants it (`phoneWays`), with the other ways along, which the page
 * tries in turn when the form refuses the first (#148). The number as saved goes last when `answer` rewrote it (a home
 * code added, its trunk 0 dropped), unless the label wants the code: a form may take only the number it knows. A label
 * that wants the code, for a number that has none, is the BDE's (#148's review). */
function phoneRow(base: Base, entry: BankEntry, answer: string): ReviewRow {
  const ways = phoneWays(answer, base.field);
  if (ways.length === 0)
    return {
      ...base,
      status: "manual",
      reason: NEEDS_CODE,
      proposed: entry.answer,
      source: entry,
    };
  const row = rowFor(base, ways[0]!, entry);
  if (row.write?.type !== "text") return row;
  const written = row.write.value;
  const saved = entry.answer.trim();
  const asSaved =
    asksForCode(base.field.label) || saved === answer.trim() ? [] : [saved];
  const also = [...new Set([...ways, ...asSaved])].filter(
    (way) => way !== written,
  );
  return also.length > 0 ? { ...row, write: { ...row.write, also } } : row;
}

function fromBank(
  base: Base,
  entry: BankEntry,
  type: EngineFieldType | null,
  answer = entry.answer,
): ReviewRow {
  if (type === "phone") return phoneRow(base, entry, answer);
  const row = rowFor(base, shaped(type, answer, base.field), entry);
  // A "location" dropdown can be a list of countries.
  const country =
    type === "city-state" &&
    row.status === "manual" &&
    base.field.options.length > 0
      ? countryIn(entry.answer)
      : null;
  const retried = country ? rowFor(base, country, entry) : null;
  // Only options that are the country itself, under any of its names ("United States, USA"), from a list or boxes.
  // "Toronto, Canada" is a city, so a saved Ottawa stays for review.
  const write = retried?.write;
  const ids = !write
    ? []
    : "optionIds" in write
      ? (write.optionIds ?? [])
      : "optionId" in write
        ? [write.optionId]
        : [];
  const picked = base.field.options.filter((option) => ids.includes(option.id));
  const isTheCountry = (label: string) =>
    label.split(",").every((part) => countryNamed(part.trim()) === country);
  return retried &&
    retried.status !== "manual" &&
    picked.length > 0 &&
    picked.every((option) => isTheCountry(option.label))
    ? retried
    : row;
}

/** Saved answers that disagree. A dropdown can still settle it: when the answers that fit its options all fit the same
 * one, like "Asian" on a form whose options mix race with Hispanic origin, that's the answer. */
function tied(
  base: Base,
  entries: BankEntry[],
  type: EngineFieldType | null,
  answerOf = (entry: BankEntry) => entry.answer,
): ReviewRow {
  const { field } = base;
  if (field.options.length > 0 && field.kind !== "checkbox") {
    const fitting = entries
      .map((entry) => ({
        entry,
        id: optionFor(shaped(type, answerOf(entry), field), field.options),
      }))
      .filter(({ id }) => id !== null);
    if (fitting.length > 0 && new Set(fitting.map(({ id }) => id)).size === 1)
      return fromBank(
        base,
        fitting[0]!.entry,
        type,
        answerOf(fitting[0]!.entry),
      );
  }
  // Each answer once, by what it says: "Yes" and "yes." are one answer, and one answer is no tie.
  const byMeaning = new Map<string, BankEntry>();
  entries.forEach((entry) => {
    if (!byMeaning.has(normalize(entry.answer)))
      byMeaning.set(normalize(entry.answer), entry);
  });
  const distinct = [...byMeaning.values()];
  if (distinct.length === 1)
    return fromBank(base, distinct[0]!, type, answerOf(distinct[0]!));
  return {
    ...base,
    status: "manual",
    reason: "More than one saved answer fits.",
    alternatives: distinct.map(({ answer }) => answer.trim()),
  };
}

/** The candidate's own screening answers closest in wording to a question nothing answered, for the BDE to use with a
 * click (Q26). Only for a question, a choice or a label that asks, never a plain field like "Middle name", and never for
 * a field of a kind BenchQ knows, whose answer would have matched already. */
function suggestionsFor(
  field: TabField,
  label: string,
  type: EngineFieldType | null,
  { bank, byType }: Review,
): BankEntry[] | undefined {
  if (
    type ||
    !(CHOICE_KINDS.has(field.kind) || /\?\s*$/.test(field.label.trim()))
  )
    return undefined;
  const typed = new Set([...byType.values()].flat());
  // Only questions worded near enough to this one: any two long questions share some letters, so the closest of
  // unrelated ones ("Remote" for an ETL question) would turn up otherwise.
  const closest = bank
    .filter((entry) => !typed.has(entry))
    .map((entry) => ({
      entry,
      score: similarity(label, questionOf(entry.question)),
    }))
    .filter(({ score }) => score >= MIN_SUGGESTION_SCORE)
    .sort((left, right) => right.score - left.score)
    .slice(0, MAX_SUGGESTIONS)
    .map(({ entry }) => entry);
  return closest.length > 0 ? closest : undefined;
}

/** The row a suggestion the BDE picked makes: ready to fill, or why the answer doesn't fit this field. */
const recordText = (value: unknown) =>
  typeof value === "string" ? value.trim() : "";

type EmploymentControl = `${"start" | "end"}-${"year" | "month" | "full"}` | "current";
const WORK_DATE = /^(?:(?:employment|job|attendance) )?(start|end)(?: date)?(?: (month|year))?(?: mm yyyy| yyyy mm| mm dd yyyy| dd mm yyyy)?$/;
const CURRENT_ROLE = /^(?:current role|current job|i (?:currently work|still work|work) (?:here|there)|currently employed here)(?: \d+)?$/;
const WORK_RECORD_NOTE = "Check this employment record and its dates.";
const EMPLOYER_PHONE = /^(?:(?:current|previous|former) )?(?:employer|company) (?:phone|telephone)(?: number)?$/;

type HistoryControl = { kind: "work" | "education"; part: EmploymentControl };
function datedHistoryControls(fields: readonly TabField[]): Map<TabField, HistoryControl> {
  const identity = (field: TabField) => (field.clues.id || field.clues.name || "").match(/(?:[-_[.])(\d+)\]?(?:$)/)?.[1];
  const controls = new Map<TabField, HistoryControl>();
  const anchors: { field: TabField; kind: HistoryControl["kind"] }[] = [];
  for (const [index, field] of fields.entries()) {
    const type = typeOf(field);
    if (!isSomeoneElses(field) && (type === "current-company" || type === "education-school"))
      anchors.push({ field, kind: type === "current-company" ? "work" : "education" });
    const label = canonical(questionOf(field.label));
    const date = WORK_DATE.exec(label);
    if (!date && !CURRENT_ROLE.test(label)) continue;
    if (!date && field.kind !== "checkbox" && field.kind !== "radio" && field.kind !== "select" && field.kind !== "combobox") continue;
    const group = identity(field);
    const section = normalize(field.clues.sectionHeading);
    const linked = anchors.slice().reverse().find(({ field: anchor, kind }) =>
      anchor.frameId === field.frameId && anchor.formId === field.formId && (date || kind === "work") &&
      (group !== undefined && identity(anchor) === group ||
       /\b(?:employment|work history|work experience|education)\b/.test(section) && normalize(anchor.clues.sectionHeading) === section));
    const previous = fields[index - 1];
    const afterWorkDate = !date && previous?.frameId === field.frameId && previous.formId === field.formId
      && controls.get(previous)?.kind === "work";
    const kind = linked?.kind ?? (afterWorkDate ? "work" : null);
    if (kind) controls.set(field, { kind, part: date ? `${date[1] as "start" | "end"}-${(date[2] || "full") as "year" | "month" | "full"}` : "current" });
  }
  return controls;
}

/** Which value of a school or job record a field of a history block takes. */
const FROM_RECORD: Partial<
  Record<
    string,
    [keyof HistoryRecords, (record: Record<string, unknown>) => string]
  >
> = {
  "education-field": ["education", (record) => recordText(record.field)],
  "education-location": ["education", () => ""],
  "employment-kind": ["work", (record) => recordText(record.employment_type)],
  "job-location": ["work", (record) => recordText(record.location)],
  "employer-phone": ["work", (record) => recordText(record.employer_phone)],
  "job-departure": ["work", (record) => record.current === false ? recordText(record.reason_for_leaving) : ""],
  "education-school": ["education", (record) => recordText(record.school)],
  "education-degree": ["education", (record) => recordText(record.degree)],
  "education-block-grade": ["education", (record) => recordText(record.grade)],
  // The last year of a range ("2013 – 2017"), as the backend's graduation year reads it.
  "graduation-year": [
    "education",
    (record) =>
      recordText(record.graduation_date)
        .match(/\b(?:19|20)\d{2}\b/g)
        ?.at(-1) ?? "",
  ],
  "current-company": ["work", (record) => recordText(record.company)],
  "current-title": ["work", (record) => recordText(record.title)],
};

const REPEATS_ON_FORM = "This question appears more than once on the form.";

/** A row a school or job record may answer: one the review would fill, or held back only because its question repeats
 * (as a repeated block's questions do). A row held back for any other reason keeps that decision. */
const takesRecord = (row: ReviewRow) =>
  row.status === "ready" ||
  row.status === "same" ||
  (row.status === "manual" &&
    (row.reason === REPEATS_ON_FORM || row.reason === REPEATED));

const sameText = (left: string, right: string) =>
  left.trim().toLowerCase() === right.trim().toLowerCase();

const OTHER_ENTRY =
  "This block's other answers are from another entry on the résumé.";

/** A form that repeats a school or job block (or grew one with "Add another", #132) asks for the next school or job in
 * each. The first block keeps the school or job it was given or already holds; the next blocks take the résumé's other
 * records in order. A block past the résumé's last one is left to the BDE. The first block's answers stay on one record:
 * one the review would fill from another record than the one its block picked is left to the BDE. */
function historyType(field: TabField) {
  const label = canonical(questionOf(field.label));
  if (/\b(?:work history|employment|work experience)\b/.test(canonical(field.clues.sectionHeading))) {
    if (EMPLOYER_PHONE.test(label)) return "employer-phone";
    if (label === "reason for leaving") return "job-departure";
  }
  if (/^(?:(?:overall|cumulative) )?(?:gpa|cgpa|grade point average)$/.test(label)) return "education-block-grade";
  if (/^(job|employment|position) type$/.test(label) && /\b(work history|employment history|experience)\b/.test(canonical(field.clues.sectionHeading))) return "employment-kind";
  if (/^(major|field of study|specialization|discipline)$/.test(label))
    return "education-field";
  if (/^(?:(?:school|university|college|institution) location|location of (?:the )?(?:school|university|college|institution))\b/.test(label))
    return "education-location";
  if (
    /^(job location|employer location)$/.test(label) ||
    (/^(city|location)$/.test(label) &&
      /\b(work history|employment|work experience)\b/.test(
        canonical(field.clues.sectionHeading),
      ))
  )
    return "job-location";
  return typeOf(field);
}

export function isEducationRecordField(field: TabField): boolean {
  const type = historyType(field);
  return Boolean(type && FROM_RECORD[type]?.[0] === "education");
}

export function withHistory(
  rows: ReviewRow[],
  history: HistoryRecords,
): ReviewRow[] {
  const fields = rows.map(row => row.field);
  const dateControls = datedHistoryControls(fields);
  const numbered = numberedEmployment(fields);
  const gradeFields = rows.filter(row => historyType(row.field) === "education-block-grade").length;
  const schoolFields = rows.filter(row => historyType(row.field) === "education-school").length;
  // A standalone GPA on a multi-school résumé has no school anchor.
  const repeatedGrades = gradeFields > 1 && gradeFields === schoolFields;
  // Each kind's records in the order the blocks take them: the one the first block holds or was given, then the rest.
  const anchors = new Map<
    keyof HistoryRecords,
    { type: string; value: string }
  >();
  for (const row of rows) {
    if (numbered.has(row.field)) continue;
    const type = historyType(row.field);
    if (type === "education-block-grade") continue;
    const from = type ? FROM_RECORD[type] : undefined;
    const value = row.proposed || row.field.current;
    if (type && from && takesRecord(row) && value && !anchors.has(from[0]))
      anchors.set(from[0], { type, value });
  }
  // The record the first block's anchor picked, by kind: the block's other answers must be that record's too.
  const picked = new Map<
    keyof HistoryRecords,
    { type: string; record: Record<string, unknown> }
  >();
  const ordered = new Map<keyof HistoryRecords, Record<string, unknown>[]>();
  const recordsOf = (kind: keyof HistoryRecords) => {
    const known = ordered.get(kind);
    if (known) return known;
    const records = history[kind] ?? [];
    const anchor = anchors.get(kind);
    const at = anchor
      ? records.findIndex((record) =>
          sameText(FROM_RECORD[anchor.type]![1](record), anchor.value),
        )
      : -1;
    if (anchor && at >= 0)
      picked.set(kind, { type: anchor.type, record: records[at]! });
    const next =
      at > 0 ? [records[at]!, ...records.filter((_, n) => n !== at)] : records;
    ordered.set(kind, next);
    return next;
  };
  // Each field's place among its kind's records. A form that asks block by block (school, degree, school, degree) starts
  // a block where a question it already asked comes again, so a block that lacks a field never shifts the next one's
  // record. A form that asks question by question (every school, then every degree) counts each question.
  // A reference's "Company" takes no slot: before it, the candidate's own Company got their second employer.
  const asked = rows.map((row) => {
    if (numbered.has(row.field) || isSomeoneElses(row.field)) return null;
    const control = dateControls.get(row.field);
    if (control) return { type: `history-control-${control.kind}-${control.part}`, from: [control.kind, recordText] as const, control };
    const type = historyType(row.field);
    if (type === "education-block-grade" && !repeatedGrades) return null;
    const from = type ? FROM_RECORD[type] : undefined;
    return type && from ? { type, from, control: undefined } : null;
  });
  const byQuestion = new Set<keyof HistoryRecords>();
  for (const kind of new Set(
    asked.flatMap((one) => (one ? [one.from[0]] : [])),
  )) {
    const order = asked.flatMap((one) =>
      one?.from[0] === kind ? [one.type] : [],
    );
    const runs = order.filter((type, n) => n === 0 || order[n - 1] !== type);
    if (new Set(runs).size === runs.length) byQuestion.add(kind);
  }
  const blocks = new Map<
    keyof HistoryRecords,
    { index: number; asked: Set<string> }
  >();
  const counts = new Map<string, number>();
  return rows.map((row, n) => {
    const slot = numbered.get(row.field);
    if (slot) {
      if (row.field.current.trim() || row.status === "blocked" || row.field.requiresOnPage || isSomeoneElses(row.field))
        return row;
      const record = history.work[slot.index];
      const employer = slot.anchor.current.trim();
      if (employer && (record ? canonical(employer) !== canonical(recordText(record.company)) : canonical(employer) !== "n a"))
        return { ...row, reason: OTHER_ENTRY };
      const value = record ? employmentValue(row.field, slot.part, record)
        : slot.allowNA && history.work.length > 0 ? unusedEmploymentValue(row.field, slot.part) : undefined;
      if (value && slot.part === "current" && value === "Yes" && row.field.kind === "checkbox" && row.field.options.length === 1) {
        const option = row.field.options[0]!;
        return { ...row, reason: undefined, status: "ready", proposed: option.label,
          write: { type: "check", checked: true, optionIds: [option.id] } };
      }
      if (value) return rowFor({ key: row.key, field: row.field, isUnsaved: !record }, value);
      return { ...row, reason: !record ? "The résumé has no employer for this block."
        : slot.part.startsWith("end-") && record.current === true ? "This is a current role with no end date."
        : "No saved answer for this employer field." };
    }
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
    const blockGrade = type === "education-block-grade";
    if (one.control) {
      if (row.status === "blocked" || row.field.requiresOnPage) return row;
      const record = recordsOf(one.control.kind)[index];
      if (!record) return row;
      const base = { key: row.key, field: row.field };
      // Populated history fields are kept unless the saved record confirms the value is already correct.
      const check = (value: string) => {
        const compared = rowFor(base, value);
        return !row.field.current.trim() || compared.status === "same" ? compared : row;
      };
      if (one.control.part === "current") {
        if (record.current !== true) return row;
        if (row.field.kind === "checkbox" && row.field.current === CHECKED)
          return { ...base, status: "same", proposed: CHECKED };
        if (row.field.kind === "checkbox" && row.field.options.length === 1) {
          if (row.field.current.trim()) return row;
          const option = row.field.options[0]!;
          return { ...base, status: "ready", proposed: option.label,
            write: { type: "check", checked: true, optionIds: [option.id] } };
        }
        return check("Yes");
      }
      const [edge, part] = one.control.part.split("-");
      if (edge === "end" && record.current === true) return row;
      const value = historyDateValue(row.field,
        recordText(record[edge === "end" && one.control.kind === "education" ? "graduation_date" : edge!]), part);
      return value ? check(value) : row;
    }
    const recordOnly = type === "employment-kind" || type === "education-field" || type === "education-location"
      || type === "job-location" || type === "employer-phone" || type === "job-departure" || blockGrade;
    if ((type === "employer-phone" || type === "job-departure") && row.field.current.trim()) return row;
    if (blockGrade && row.field.current.trim()) return row;
    if (
      !takesRecord(row) &&
      !(recordOnly && row.status === "manual" && (row.reason === NO_ANSWER ||
        (blockGrade && row.reason === "Check the education record and grading scale.")))
    )
      return row;
    const base = { key: row.key, field: row.field, isUnsaved: row.isUnsaved };
    if (index === 0 && !recordOnly && row.status !== "manual") {
      recordsOf(from[0]);
      const pick = picked.get(from[0]);
      const theirs =
        pick && pick.type !== type && row.status === "ready"
          ? from[1](pick.record)
          : "";
      const kept = row.proposed || row.field.current;
      return theirs && kept && !sameText(theirs, kept)
        ? { ...base, status: "manual", reason: OTHER_ENTRY }
        : row;
    }
    const record = recordsOf(from[0])[index];
    if (type === "education-location") {
      if (!record || row.field.current.trim()) return row;
      const label = canonical(row.field.label);
      const requested = [
        ["city", /\bcity\b/], ["state", /\b(?:state|province)\b/], ["country", /\bcountry\b/],
      ] as const;
      const parts = requested.filter(([, pattern]) => pattern.test(label));
      const values = (parts.length ? parts : requested).map(([part]) => recordText(record[part]));
      if (!values.every(Boolean)) return { ...row, reason: "The education record lacks part of the requested location." };
      return rowFor(base, values.join(", "));
    }
    if (blockGrade) {
      const grade = record && academic(row.field, { education: [record], work: [] });
      return grade ? rowFor(base, grade)
        : { ...base, status: "manual", isUnsaved: true, reason: "Check the education record and grading scale." };
    }
    const value = record ? from[1](record) : "";
    return value
      ? rowFor(base, value)
      : {
          ...base,
          status: "manual",
          reason: "The résumé has no entry for this block.",
        };
  });
}

export function suggestedRow(
  { key, field, isUnsaved }: ReviewRow,
  entry: BankEntry,
): ReviewRow {
  return rowFor({ key, field, isUnsaved }, entry.answer, entry);
}

/** Whether a saved answer found by kind or by close wording answers this field: a screening question asks the same
 * thing (`sameAsk`), pay comes in the unit the field wants, and a bare yes or no doesn't go into an open question. */
function answersField(
  type: EngineFieldType | null,
  field: TabField,
  question: string,
  entry: BankEntry,
  job: Job | null,
  savedCurrency: string | null = null,
): boolean {
  if (type && !sameAsk(type, question, entry.question, job?.company ?? null))
    return false;
  // The whole label, which says the unit: "Expected salary (USD per year)".
  if (payUnitClash(type, field.label, entry.answer, false, savedCurrency))
    return false;
  return !(
    TEXT_KINDS.has(field.kind) &&
    YES_OR_NO.test(entry.answer.trim()) &&
    OPEN_TEXT.test(canonical(question))
  );
}

type Review = {
  fields?: TabField[];
  history?: HistoryRecords;
  skills: SkillFact[];
  bank: BankEntry[];
  byType: Map<EngineFieldType, BankEntry[]>;
  job: Job | null;
};
type Saved = (wanted: EngineFieldType) => BankEntry | undefined;

const STATUS_TYPES = new Set<EngineFieldType>([
  "work-authorization",
  "visa-sponsorship",
  "visa-type",
]);

/** The self-ID question about protected veterans (VEVRAA): only it takes the saved veteran answer. "Are you a veteran?",
 * military service and veteran preference ask something else, so the BDE answers them (plan v4, PR 2). A short label
 * still counts when its options name protected veterans. */
const PROTECTED_VETERAN =
  /\b(protected veterans?|veteran classifications?|vevraa)\b/;
const NOT_VETERAN_SELF_ID = /\b(preference|spouse|dependent)\b/;
/** The saved "ever convicted of a crime" answers conviction questions only: a criminal record, arrests, charges,
 * probation, sealed or expunged records, pleas, deferred adjudication, juvenile and traffic matters go to the BDE
 * (plan v4, PR 2; Appendix C). */
const CONVICTION = /\b(convicted|convictions?|felony|felonies)\b/;
const WIDER_THAN_CONVICTION =
  /\b(arrest\w*|charged|charges?|pending|probation|parole|sealed|expunged|pleaded|pled|plea|no contest|nolo|deferred|adjudicat\w*|juvenile|traffic|record)\b/;
const isConvictionQuestion = (wording: string) =>
  CONVICTION.test(wording) && !WIDER_THAN_CONVICTION.test(wording);
const isVeteranSelfId = (wording: string, options: readonly FieldOption[]) =>
  !NOT_VETERAN_SELF_ID.test(wording) &&
  (PROTECTED_VETERAN.test(wording) ||
    (ambiguousVeteranLabel(wording) && options.some(({ label }) => /\bprotected veteran/i.test(label))));

/** "Are you a veteran?" asks whether service has ended; other military questions ("Have you served?", "Military service
 * status") whether there was any. */
const BARE_VETERAN = /^are you (?:a )?veteran$/;

/** A military status saved as the veteran answer counts as the military one; the campaign-badge class is both. */
const isServiceStatus = (answer: string) => militaryWordings(answer) !== undefined && !isCampaignBadgeVeteran(answer);
/** A saved Military service answer: BenchQ's own question since 2026-12-10, or the one a BDE added in its words before. */
const isMilitaryEntry = (entry: BankEntry) =>
  entry.key === "military-service" || (!entry.key && asksMilitaryService(entry.question));
/** Saved military service with no saved protected-veteran status (2026-12-10): never served is "not a protected
 * veteran"; any other service doesn't say whether the candidate is one, so the BDE answers it. */
const SERVICE_ONLY = "The saved military service doesn't say whether the candidate is a protected veteran. Choose here, or save Veteran status in BenchQ.";
function notProtectedOption(options: readonly FieldOption[]): FieldOption | undefined {
  const no = options.filter(({ label }) => isProtectedOption(label) && protectedSign(label) === "no");
  return no.length === 1 ? no[0] : undefined;
}

/** A short "Veteran status" can ask either thing (2026-12-10). The protected-veteran answer and the military-service
 * answer are each tried on the form's options, and the one that names an option fills it; two that name different
 * options stay with the BDE. A Yes/No list is filled only when both readings of the question give the same answer:
 * Yes for a protected veteran, No for someone who never served. */
function eitherVeteranRow(
  base: Base,
  { bank, byType }: Review,
  type: EngineFieldType | null,
): ReviewRow {
  const { field } = base;
  const manual = (reason = NO_ANSWER): ReviewRow => ({ ...base, status: "manual", reason });
  if (!field.options.length || !CHOICE_KINDS.has(field.kind)) return manual();
  const wording = canonical(questionOf(field.label));
  const exact = bank.find((entry) => !entry.key && canonical(entry.question) === wording);
  if (exact) return fromBank(base, exact, type);
  const typed = (byType.get("eeo-veteran") ?? []).filter((entry) => entry.key || !asksMilitaryService(entry.question));
  const protectedEntry = typed.length === 1 && !isServiceStatus(typed[0]!.answer) ? typed[0] : undefined;
  const services = [
    ...bank.filter(isMilitaryEntry),
    ...typed.filter((entry) => entry.key && isServiceStatus(entry.answer)),
  ].filter((entry) => militaryWordings(entry.answer) || declinesMilitaryService(entry.answer));
  if (new Set(services.map((entry) => militaryWordings(entry.answer)?.[0] ?? "decline")).size > 1)
    return manual("The saved military service answers disagree. Choose one here.");
  const serviceEntry = services[0];
  const pick = (entry: BankEntry | undefined, fits: (label: string) => boolean) => {
    const id = entry ? optionFor(entry.answer, field.options) : null;
    const option = field.options.find((item) => item.id === id);
    return option && fits(option.label) ? option : undefined;
  };
  // Each answer may only name an option about its own thing: "I am not a protected veteran" isn't "No military service".
  const fromProtected = pick(protectedEntry, (label) => isProtectedOption(label) || isDeclineLabel(label));
  const fromService = pick(serviceEntry, (label) => militaryWordings(label) !== undefined || isDeclineLabel(label));
  if (fromProtected && fromService && fromProtected !== fromService)
    return manual("The saved protected-veteran and military answers point to different options. Choose one here.");
  if (fromProtected) return rowFor(base, fromProtected.label, protectedEntry);
  if (fromService) return rowFor(base, fromService.label, serviceEntry);
  if (!protectedEntry && serviceEntry && field.options.some(({ label }) => isProtectedOption(label))) {
    const option = servedSign(serviceEntry.answer, false) === "no" ? notProtectedOption(field.options) : undefined;
    return option ? rowFor(base, option.label, serviceEntry) : manual(SERVICE_ONLY);
  }
  const yesNo = yesNoOptions(field.options);
  if (!yesNo) return manual();
  const isProtected = protectedEntry ? protectedSign(protectedEntry.answer) : null;
  const served = serviceEntry ? servedSign(serviceEntry.answer, true) : null;
  const asProtected = isProtected ?? (served === "no" ? "no" : null);
  const asService = served ?? (isProtected === "yes" ? "yes" : null);
  if (!asProtected || asProtected !== asService) return manual();
  return rowFor(base, (asProtected === "yes" ? yesNo.yes : yesNo.no).label, serviceEntry ?? protectedEntry);
}

/** A race answer with the saved Hispanic answer added, when the form can ask both in one list: one that offers a
 * Hispanic option, or a dropdown whose options show only when it opens. */
function raceAnswer(field: TabField, race: string, saved: Saved): string {
  const asksBoth =
    field.kind === "combobox" ||
    field.options.some(({ label }) =>
      /\b(hispanic|latin[oaxe])\b/.test(canonical(label)),
    );
  return asksBoth ? withHispanic(race, saved("eeo-hispanic")?.answer) : race;
}

/** The status the candidate's saved authorization and sponsorship answers come to, however they're worded. */
function workStatus(
  saved: Saved,
): { answer: string; source: BankEntry } | null {
  const auth = saved("work-authorization");
  if (!auth) return null;
  const sponsor = saved("visa-sponsorship");
  const answer = statusAnswer({
    authorized: authorizedIn(auth.answer),
    needsSponsorship: sponsor
      ? sponsorshipIn(sponsor.answer)
      : sponsorshipWordsIn(auth.answer),
  });
  return answer ? { answer, source: auth } : null;
}

/** A status list ("I am authorized … but will require sponsorship") the saved answer didn't settle gets the status the
 * candidate's answers come to; a dropdown asking about status tries it when its options show. */
function withStatus(
  row: ReviewRow,
  type: EngineFieldType | null,
  status: ReturnType<typeof workStatus>,
): ReviewRow {
  if (!status) return row;
  const { field } = row;
  if (
    field.kind === "combobox" &&
    row.write?.type === "choice" &&
    type &&
    STATUS_TYPES.has(type)
  ) {
    return { ...row, write: { ...row.write, also: [status.answer] } };
  }
  if (
    row.status !== "manual" ||
    row.alternatives ||
    field.options.length === 0 ||
    !statusOptionFor(status.answer, field.options)
  )
    return row;
  const fitted = rowFor(
    { key: row.key, field, isUnsaved: row.isUnsaved },
    status.answer,
    status.source,
  );
  return fitted.status === "manual" ? row : fitted;
}

/** An H-1B holder's sponsorship Yes holds now as well: a new employer must file a transfer petition. Any other status's
 * Yes (OPT, CPT, H4 EAD, TN) may be future only, so it stays with the BDE (v5 §3, decided 2026-12-08). */
const isH1bHolder = (bank: readonly BankEntry[]) =>
  /^h ?1 ?b\b/.test(
    canonical(
      bank.find((entry) => entry.key === "work-auth-status")?.answer ?? "",
    ),
  );

/** The saved sponsorship answer a question the AI routed may take, by the scope it read (v5 §2–3, decided 2026-12-08):
 * about now or in the future, the saved answer; about now, a saved No, or an H-1B holder's saved Yes; anything else
 * (another status's Yes, an unclear scope) is left for the BDE. The AI never sees the status or the answer. */
export function sponsorshipFor(
  bank: readonly BankEntry[],
  scope: string | undefined,
): BankEntry | undefined {
  const combined = bank.find((entry) => entry.key === "visa-sponsorship");
  if (!combined || (scope !== "now" && scope !== "now_or_future"))
    return undefined;
  if (scope === "now_or_future") return combined;
  const needs = sponsorshipIn(combined.answer);
  return needs === false || (needs === true && isH1bHolder(bank))
    ? combined
    : undefined;
}

/** The bank's exact question first, then entries the engine says ask for the same thing, then what those entries hold
 * inside them, then a close wording. Matching reads the question without its examples and notes; the row keeps the
 * form's whole label. */
function reviewField(
  scanned: Base,
  repeated: boolean,
  review: Review,
): ReviewRow {
  const saved: Saved = (wanted) => {
    const entries = bankForType(review.byType, wanted);
    return entries.length === 1 ? entries[0] : undefined;
  };
  const core = reviewCore(scanned, repeated, review, saved);
  if (core.status !== "blocked") {
    const label = canonical(scanned.field.label);
    const fact = (key:string) => review.bank.find(e => e.key === key)?.answer;
    if (/^if (?:you )?(?:selected |chose |answered )?(?:other|others)\b/.test(label))
      return {...scanned, status:"manual", isUnsaved:true, reason:"Only complete if Other was selected."};
    const language = fact("strongest-language");
    const backend = backendLanguages(scanned.field.label, review.history, review.skills);
    if (backend !== undefined && ["text", "textarea"].includes(scanned.field.kind)) {
      const matching = review.bank.filter(entry => !entry.key && canonical(entry.question) === label);
      if (matching.length === 1) return rowFor(scanned, matching[0]!.answer, matching[0]);
      const plural = /\blanguages\b/.test(label);
      const preferred = backend.find(item => item.toLowerCase() === language?.toLowerCase());
      const answer = plural ? backend.join(", ") : backend.length === 1 ? backend[0] : preferred;
      return answer && matching.length === 0
        ? rowFor(scanned, /\bif yes\b/.test(label) ? `Yes — ${answer}` : answer)
        : { ...scanned, status: "manual", isUnsaved: true, reason: "Confirm which languages the candidate used for backend work." };
    }
    if (language && /\b(strongest|most proficient|most comfortable|best)\b/.test(label) && /\b(programming|coding) language\b/.test(label)
        && !/^(do|are|have|can)\b/.test(label)) return rowFor(scanned,language);
    const score = /^(?:what (?:is|was) your )?(sat|act|gre|gmat|toefl|ielts) (?:total )?score$/.exec(label);
    if (score && fact(score[1]+"-score")) return rowFor(scanned,fact(score[1]+"-score")!);
    const days = fact("office-days");
    if (days && /\b(office|on ?site|in person)\b/.test(label)) {
      const required = /\b([1-7]|one|two|three|four|five|six|seven) days?\b/.exec(label)?.[1];
      if (required && /^(are|can|would|will|could|do) you\b/.test(label) && !/\b(not|less|fewer|or|maximum)\b/.test(label)) {
        const needed = Number(required) || ["","one","two","three","four","five","six","seven"].indexOf(required);
        if (needed > Number(days)) return rowFor(scanned,"No");
      }
      if (/^how many days\b/.test(label) && /\b(can|willing|able|available)\b/.test(label)) return rowFor(scanned,days);
    }
    const remote = fact("remote-location");
    if (remote && REMOTE_RESIDENCE.test(label)) {
      const home = derivedAnswer("city-state", scanned.field, saved)?.answer;
      if (home && locationOption(home, [{ id: "remote", label: remote }]).id) return rowFor(scanned, home);
      return { ...scanned, status: "manual", isUnsaved: true, reason: "Check that the saved residence and remote work location agree." };
    }
    if (remote && /^where (will|would|do|are) you\b.*\b(remotely|remote work)\b/.test(label)) return rowFor(scanned,remote);
    if (isWorkLocationList(scanned.field) && !scanned.field.current) {
      const preferred = review.bank.find(entry => entry.key === "preferred-locations");
      if (preferred) {
        const destinations = preferred.items ?? preferred.answer.split(";");
        const items = scanned.field.options.filter(option => destinations.some(place =>
          canonical(place) === canonical(option.label) || locationOption(place, scanned.field.options).id === option.id))
          .map(option => option.label);
        const answer = items.join(", ");
        if (items.length) return rowFor(scanned, answer, { ...preferred, answer, items });
      }
    }
    const pay = compensation(scanned,review);
    if (pay) return pay;
    const study = academic(scanned.field, review.history);
    if (study !== undefined) return study === null
      ? {...scanned, status:"manual", isUnsaved:true, reason:"Check the education record and grading scale."}
      : rowFor(scanned, study);
    const rights = countryRights(scanned, review);
    if (rights) return rights;
  }
  const row = core.status === "manual" && core.reason === NO_ANSWER && !core.source ? lateConsent(scanned) ?? core : core;
  const wording = canonical(questionOf(scanned.field.label));
  if (row.status !== "blocked" && /\bsponsorship\b/.test(wording)) {
    // "Do you require sponsorship, or will you require it in the future?" asks about now as well (2026-12-11).
    const present =
      /\b(now|currently|current|today|presently|at present|at this time)\b/.test(
        wording,
      ) || /\b(?:do|are) you\b.*\bor\b.*\b(?:will|would) you\b/.test(wording);
    const future = /\b(future|later|eventually)\b/.test(wording);
    if (present !== future) {
      const specific = review.bank.find(
        (entry) => !entry.key && canonical(entry.question) === wording,
      );
      if (specific) return rowFor(scanned, specific.answer, specific);
      // Only an unconditional No to the combined question settles either time period independently.
      const combined = review.bank.find(
        (entry) => entry.key === "visa-sponsorship",
      );
      const needs = combined ? sponsorshipIn(combined.answer) : null;
      // An H-1B holder needs sponsorship now and for every later extension or transfer, so the saved Yes holds for a
      // question about the future alone too (approved by the user, 2026-12-13). Other statuses' Yes stays with the BDE.
      const holdsNow = needs === true && isH1bHolder(review.bank);
      if (
        row.source?.key === "visa-sponsorship" &&
        (needs === false || holdsNow)
      )
        return row;
      return { ...scanned, status: "manual", reason: NO_ANSWER };
    }
  }
  // A military question and a short "Veteran status" were settled in the core, from both saved answers (2026-12-10).
  if (
    row.status !== "blocked" &&
    row.source?.key === "veteran-status" &&
    !asksMilitaryService(wording) &&
    !ambiguousVeteranLabel(wording) &&
    !isVeteranSelfId(wording, scanned.field.options)
  ) {
    return {
      ...scanned,
      status: "manual",
      isUnsaved: true,
      reason: NO_ANSWER,
    };
  }
  if (
    row.source?.key === "veteran-status" &&
    /\brecently separated veteran\b/.test(canonical(row.source.answer))
  ) {
    return {
      ...scanned,
      status: "manual",
      isUnsaved: true,
      reason:
        "Confirm the current veteran classification on the employer’s form.",
    };
  }
  if (
    row.status !== "blocked" &&
    row.source?.key === "criminal-history" &&
    !isConvictionQuestion(wording)
  ) {
    return { ...scanned, status: "manual", reason: NO_ANSWER };
  }
  // The résumé outranks a saved No: a candidate who worked for this company says so, and a near name is the BDE's
  // (plan Appendix C; the review of v4, §5).
  if (row.status !== "blocked" && typeOf(scanned.field) === "former-employee") {
    const employers = (review.history?.work ?? []).map(({ company }) =>
      typeof company === "string" ? company : "",
    );
    const employer = employerMatch(review.job?.company ?? null, employers);
    if (employer === "same")
      return rowFor(
        scanned,
        "Yes",
        review.bank.find(({ key }) => key === "work-history"),
      );
    if (employer === "near")
      return { ...scanned, status: "manual", reason: NO_ANSWER };
  }
  return row.status === "blocked"
    ? row
    : withStatus(row, typeOf(scanned.field), workStatus(saved));
}

/** A city list whose options carry the state ("Dallas, TX"): the saved city with the saved state, when that's one of
 * them (the second review's verified bugs, 2026-12-04), or when the box hasn't shown any yet. Otherwise the city as
 * saved. */
function cityInList(field: TabField, city: string, saved: Saved): string {
  const region = saved("address-region")?.answer.trim();
  if (!region) return city;
  const both = `${city.trim()}, ${region}`;
  // A type-to-search box shows no options until it's typed in: the state picks among its cities (2026-12-11).
  if (field.options.length === 0)
    return field.kind === "combobox" && !city.includes(",") ? both : city;
  if (optionFor(city, field.options)) return city;
  return optionFor(both, field.options) ? both : city;
}

/** "How did you hear" on a list that doesn't offer the job's board: its "Other" (2026-12-13). */
function referralAnswer(field: TabField, answer: string): string {
  if (field.options.length === 0 || optionFor(answer, field.options)) return answer;
  const other = field.options.filter(({ label }) => /^others?\b/.test(canonical(label)));
  return other.length === 1 ? other[0]!.label : answer;
}

const ABROAD_ASK = /\b(?:authori[sz]ed|eligible|permitted|entitled) to work\b|\bright to work\b|\bwork permit\b|\bsponsorship\b|\bvisa\b/;
const COUNTRY_WORDS: [RegExp, string][] = [
  [/\b(?:uk|united kingdom|great britain|britain|england)\b/, "united kingdom"], [/\b(?:netherlands|holland)\b/, "netherlands"],
  [/\bgermany\b/, "germany"], [/\bfrance\b/, "france"], [/\bireland\b/, "ireland"], [/\bspain\b/, "spain"], [/\bcanada\b/, "canada"],
  [/\bindia\b/, "india"], [/\b(?:uae|united arab emirates)\b/, "united arab emirates"], [/\b(?:saudi arabia|ksa)\b/, "saudi arabia"],
  [/\bqatar\b/, "qatar"], [/\bsingapore\b/, "singapore"], [/\baustralia\b/, "australia"], [/\bpoland\b/, "poland"],
  [/\bportugal\b/, "portugal"], [/\bsweden\b/, "sweden"], [/\bswitzerland\b/, "switzerland"],
  // More countries a question names (2026-12-14).
  [/\b(?:south korea|(?<!north )korea)\b/, "south korea"], [/\bjapan\b/, "japan"], [/\bchina\b/, "china"], [/\bhong kong\b/, "hong kong"],
  [/\bisrael\b/, "israel"], [/\bitaly\b/, "italy"], [/\bbelgium\b/, "belgium"], [/\baustria\b/, "austria"], [/\bdenmark\b/, "denmark"],
  [/\bnorway\b/, "norway"], [/\bfinland\b/, "finland"], [/\b(?:czechia|czech republic)\b/, "czechia"], [/\bestonia\b/, "estonia"],
  [/\bromania\b/, "romania"], [/\bgreece\b/, "greece"], [/\bluxembourg\b/, "luxembourg"], [/\bbrazil\b/, "brazil"], [/\bmexico\b/, "mexico"],
  [/\bnew zealand\b/, "new zealand"], [/\bsouth africa\b/, "south africa"], [/\bphilippines\b/, "philippines"], [/\bmalaysia\b/, "malaysia"],
  [/\bindonesia\b/, "indonesia"], [/\bvietnam\b/, "vietnam"], [/\bkuwait\b/, "kuwait"], [/\bbahrain\b/, "bahrain"], [/\boman\b/, "oman"],
];

const REGION_NAMES = new Intl.DisplayNames(["en"], { type: "region" });
/** A two-letter country code's English name ("NL" is "Netherlands"), or "" for none. */
function regionName(code: string): string {
  try {
    return REGION_NAMES.of(code.toUpperCase()) ?? "";
  } catch {
    return "";
  }
}

/** The country of a job's place: as `countryIn` reads it, else after a company suffix is cut ("London, United Kingdom -
 * Deliveroo"), else from a city alone ("Amsterdam"), else a country named anywhere ("Remote (UK)") (2026-12-13). */
function placeCountry(location: string): string | null {
  const places = location.split(/[;|/]| or /).map((place) => place.trim()).filter(Boolean);
  for (const place of places) {
    // "Amsterdam, NL": a known city with its own country's two-letter code is that country, never Newfoundland and
    // Labrador (2026-12-14).
    const [city, code, ...more] = place.replace(/\s+-\s+.*$/, "").split(",").map((part) => part.trim());
    const cityCountry = CITY_COUNTRY[canonical(city ?? "")];
    if (cityCountry && code && !more.length && /^[A-Za-z]{2}$/.test(code) && canonical(regionName(code)) === canonical(cityCountry)) return cityCountry;
  }
  for (const place of places) {
    const direct = countryIn(place) ?? countryIn(place.replace(/\s+-\s+.*$/, ""));
    if (direct) return direct;
  }
  for (const place of places) {
    const city = canonical(place.replace(/\s+-\s+.*$/, "").split(",")[0] ?? "");
    if (CITY_COUNTRY[city]) return CITY_COUNTRY[city]!;
  }
  const words = canonical(location);
  return COUNTRY_WORDS.find(([pattern]) => pattern.test(words))?.[1] ?? null;
}

function regionalPay(history: HistoryRecords | undefined, job: Job | null | undefined) {
  if (!history?.pay?.length || !job?.location) return;
  const places = job.location.split(/[;|/]| or /i).map(placeCountry);
  if (!places[0] || places.some(p => !p || canonical(p) !== canonical(places[0]!))) return;
  return history.pay.find(r => canonical(regionName(String(r.country))) === canonical(places[0]!));
}

function compensation(base: Base, review: Review): ReviewRow | null {
  const pay = regionalPay(review.history, review.job);
  const q = canonical(base.field.label);
  if (!pay || !/\b(ctc|salary|compensation|hourly rate|pay rate)\b/.test(q)) return null;
  const period = /\b(ctc|lpa|lakhs?)\b/.test(q) ? "Annual CTC" : /\b(hourly|per hour)\b/.test(q) ? "Hourly" :
    /\b(monthly|per month)\b/.test(q) ? "Monthly" : "Annual";
  const manual = (): ReviewRow => ({...base,status:"manual",isUnsaved:true,reason:"Check the pay period, amount and currency."});
  const unit = /\b(usd|inr|eur|gbp|cad|aud|sgd|aed|sar|jpy|chf)\b/i.exec(q)?.[1]?.toUpperCase();
  const lakh = /\b(lpa|lakhs?)\b/.test(q);
  if (pay.period !== period || (unit && pay.currency !== unit) || (lakh && pay.currency !== "INR")
    || /^(are|do|will|would|can|is)\b/.test(q)) return manual();
  const current = /\b(current|present|last drawn)\b/.test(q);
  const expected = /\b(expected|expectations?|desired|target|expecting)\b/.test(q);
  if (current === expected) return manual();
  const amount = (n: number) => String(lakh ? n / 100000 : n);
  if (expected && /\brange\b/.test(q) && !/\b(?:bonus|equity|stocks?|variable|fixed|negotiable)\b/.test(q)) {
    if (["text", "textarea"].includes(base.field.kind) && typeof pay.minimum === "number"
      && typeof pay.maximum === "number" && pay.minimum <= pay.maximum && typeof pay.currency === "string") {
      return rowFor(base, `${pay.currency} ${amount(pay.minimum)}–${amount(pay.maximum)}${lakh ? " LPA" : ""}`);
    }
    return manual();
  }
  if (current && /\b(breakdown|break up|breakup|split|fixed and variable)\b/.test(q)) {
    if (typeof pay.fixed !== "number" || typeof pay.variable !== "number" || !["text","textarea"].includes(base.field.kind)) return manual();
    if (/\b(bonus|equity|stocks?|shares?|rsus?)\b/.test(q)) return manual();
    return rowFor(base, [pay.currency,amount(pay.fixed),"fixed +",amount(pay.variable),"variable",lakh ? "(LPA)" : ""].join(" ").trim());
  }
  if (/\b(range|bonus|equity|stock|variable|fixed|negotiable)\b/.test(q)) return manual();
  const key = current ? "current" : /\bminimum\b/.test(q) ? "minimum" : /\bmaximum\b/.test(q) ? "maximum" : "expected";
  const value = pay[key];
  return typeof value === "number" ? rowFor(base,amount(value)) : manual();
}

function isWorkLocationList(field: TabField): boolean {
  return field.kind === "checkbox" && field.options.length > 1
    && /^(?:which|what) location(?:s| s)? are you (?:open to|willing to consider) working (?:from|in)$/.test(canonical(field.label));
}

/** Never use nationality as evidence of a work permit. */
function countryRights(base: Base, review: Review): ReviewRow | null {
  const {field} = base;
  const words = canonical(field.label);
  if (!ABROAD_ASK.test(words) && !/\b(?:citizen|citizenship|work authorization|working rights)\b/.test(words)) return null;
  const records = review.history?.rights ?? [];
  function countries(label: string) {
    const text = canonical(label);
    const names = new Set(COUNTRY_WORDS.filter(([pattern]) => pattern.test(text)).map(([, name]) => name));
    if (namesTheUs(label)) names.add("us");
    for (const record of records) {
      const name = canonical(regionName(String(record.country)));
      if (name && name !== "us" && (" " + text + " ").includes(" " + name + " ")) names.add(name);
    }
    return [...names];
  }
  const manual = (): ReviewRow => ({...base, status:"manual", isUnsaved:true, reason:"Check work rights for this country."});
  // A selection on the form can differ from the job location, or still be blank.
  if (/\b(?:locations?|countries|country) (?:you (?:have )?)?(?:selected|chose|picked)\b|\bselected (?:locations?|countries|country)\b/.test(words)) {
    const position = review.fields?.indexOf(field) ?? -1;
    const preceding = review.fields?.[position - 1];
    if (!/^do you (?:currently )?have (?:the )?(?:legal )?right to work in any of the locations you selected$/.test(words)
      || !preceding || preceding.frameId !== field.frameId || !preceding.formId || preceding.formId !== field.formId
      || preceding.clues.sectionHeading !== field.clues.sectionHeading || !isWorkLocationList(preceding)) return manual();
    const labels = preceding.current.trim().split(", ");
    const selected = labels.map(label => preceding.options.find(option => canonical(option.label) === canonical(label)));
    if (selected.some(option => !option)) return manual();
    const flags = selected.map(option => {
      const names = countries(option!.label);
      const name = names.length === 1 ? names[0] : names.length === 0 ? placeCountry(option!.label) : null;
      const record = records.find(item => name && canonical(name) === canonical(regionName(String(item.country))));
      return record && !(typeof record.expiry === "string" && record.expiry < new Date().toISOString().slice(0, 10))
        ? record.authorized : undefined;
    });
    const answer = flags.includes(true) ? "Yes" : flags.every(flag => flag === false) ? "No" : null;
    if (!answer) return manual();
    const row = rowFor({ ...base, isUnsaved: true }, answer);
    return row.write?.type === "choice" ? { ...row, write: { ...row.write, binaryOnly: true } } : row;
  }
  const location = review.job?.location ?? "";
  let named = countries(field.label);
  if (!named.length) named = countries(field.clues.sectionHeading);
  if (!named.length && words === "citizenship status") {
    named = [...new Set(field.options.flatMap(option => countries(option.label)))];
  }
  if (!named.length) {
    named = countries(location);
    const places = location.split(/[;|/]| or /i).map(placeCountry).filter(Boolean);
    if (new Set(places.map(p => canonical(p!))).size > 1) return manual();
  }
  if (named.length > 1) return manual();
  const where = canonical(named[0] ?? placeCountry(location) ?? "");
  const record = records.find(r => canonical(regionName(String(r.country))) === where);
  if (/^(?:(?:current |legal )?work authori[sz]ation|working rights)(?: status)?$/.test(words) && CHOICE_KINDS.has(field.kind)) {
    if (!field.options.length && record) return manual();
    const statement = workStatementOption(field.options, record ?? {});
    if (statement !== undefined) {
      if (!statement || !record || countries(statement.label).some(country => country !== where)
        || (typeof record.expiry === "string" && record.expiry < new Date().toISOString().slice(0, 10))) return manual();
      const row = rowFor({ ...base, isUnsaved: true }, statement.label);
      return row.write?.type === "choice" ? { ...row, write: { ...row.write, binaryOnly: true } } : row;
    }
  }
  if (!record) {
    if (isOutsideUs(review.job) && !records.length && !namesTheUs(field.label))
      return {...manual(), reason:"This job isn't in the US, and the saved answer is about US work."};
    if (where === "us" || (!where && !isOutsideUs(review.job))) return null;
    return manual();
  }
  // This asks about two facts. A plain authorization Yes does not establish work rights without sponsorship.
  const withoutSponsorship = /^are you\b.*\b(?:authori[sz]ed|eligible|permitted) to work\b.*\bwithout (?:any )?(?:employer |visa )?sponsorship\b/.test(words)
    && !/\b(?:except|unless|not|spouse|dependents?|partner)\b/.test(words);
  if (withoutSponsorship) {
    if (typeof record.expiry === "string" && record.expiry < new Date().toISOString().slice(0,10)) return manual();
    if (record.now === false && record.transfer === true) return manual();
    const future = /\b(?:future|later|eventually)\b/.test(words);
    const requires = record.now === true || record.transfer === true || (future && record.future === true);
    const sponsorshipKnown = record.now === false && (!future || record.future === false);
    const value = record.authorized === false || (record.authorized === true && requires) ? "No"
      : record.authorized === true && sponsorshipKnown ? "Yes" : null;
    if (!value) return manual();
    if (field.options.length && !field.options.some(option => canonical(option.label) === value.toLowerCase())) return manual();
    const row = rowFor({ ...base, isUnsaved: true }, value);
    return row.write?.type === "choice" ? { ...row, write: { ...row.write, binaryOnly: true } } : row;
  }
  if (/\b(spouse|dependents?|partner|except|without|not|previously|permanent resident|security clearance)\b/.test(words)) return manual();
  const sponsor = /\bsponsor(?:ship|ed)?\b/.test(words) ||
    (/\b(require|need)\b/.test(words) && /\b(work permit|visa|right to work)\b.*\b(support|assistance)\b/.test(words));
  const citizen = /\bcitizen(ship)?\b/.test(words);
  const auth = /\b(authori[sz]ed|eligible|permitted|entitled|right to work(?! (?:support|assistance)\b)|working rights)\b/.test(words);
  if (/\bever\b/.test(words) && (!sponsor || !/^will you\b/.test(words) || !/\bfuture\b/.test(words))) return manual();
  if (+sponsor + +citizen + +auth > 1) return manual();
  let value: unknown;
  if (words === "citizenship status") {
    const category = typeof record.citizen !== "boolean" ? "" : record.citizen ? "citizen" : "non citizen";
    const exact = field.options.filter(option => category && canonical(option.label) === category);
    const visa = where === "us" && record.citizen === false && isH1bHolder(review.bank)
      && !(typeof record.expiry === "string" && record.expiry < new Date().toISOString().slice(0, 10));
    const other = visa && field.options.some(option => /\bus citizen or national\b/.test(canonical(option.label)))
      ? field.options.filter(option => OTHER_EXPLAIN.test(canonical(option.label))) : [];
    const selected = exact.length === 1 ? exact[0] : other.length === 1 ? other[0] : undefined;
    if (!selected) return manual();
    const row = rowFor({ ...base, isUnsaved: true }, selected.label);
    return row.write?.type === "choice" ? { ...row, write: { ...row.write, binaryOnly: true } } : row;
  }
  if (citizen && !/\b(or|and|which|what)\b/.test(words)) value = record.citizen;
  else if (/\b(expiry|expire|expiration)\b/.test(words)) value = record.expiry;
  else if (typeof record.expiry === "string" && record.expiry < new Date().toISOString().slice(0,10)) return manual();
  else if (/\btransfer\b/.test(words)) value = record.transfer;
  else if (sponsor) {
    const now = /\b(now|currently|today|presently|at present)\b/.test(words);
    const later = /\b(future|later|eventually)\b/.test(words);
    value = now !== later ? (now ? record.now : record.future)
      : record.now === true || record.future === true ? true
      : record.now === false && record.future === false ? false : undefined;
  } else if (/\b(unrestricted|unlimited)\b/.test(words)) value = record.unrestricted;
  else if (auth) {
    if (/\band (?:the )?location requirements?\b/.test(words)) return manual();
    // Some forms encode an extra work-rights claim inside each Yes option.
    if (record.authorized === true && field.options.some(option => /\bsponsor\w*\b/.test(canonical(option.label)))) {
      const choices = field.options.filter(option => {
        const label = canonical(option.label);
        if (!/^yes\b/.test(label) || countries(label).some(country => country !== where)) return false;
        if (sponsorshipWordsIn(label) === false) return record.now === false && record.future === false && record.transfer !== true;
        if (/\b(?:current|currently)\b.*\b(?:employer sponsored|employer specific)\b/.test(label))
          return record.now === true && record.transfer === true && /^(?:h 1b|h1b|employer specific (?:work )?permit)$/.test(canonical(String(record.basis ?? "")));
        return /\bfuture\b/.test(label) && sponsorshipWordsIn(label) === true
          && record.now === false && record.future === true && record.transfer !== true;
      });
      return choices.length === 1 ? rowFor({ ...base, isUnsaved: true }, choices[0]!.label) : manual();
    }
    value = record.authorized;
  } else if (/\b(work authorization|working rights|status|basis|type|category)\b/.test(words)) {
    value = record.basis;
    if (field.options.length && !field.options.some(option => canonical(option.label) === canonical(String(value ?? "")))) return manual();
  }
  if (typeof value === "boolean" && /^(what|which|please describe)\b/.test(words)) return manual();
  if (typeof value !== "boolean" && typeof value !== "string") return manual();
  const row = rowFor({...base,isUnsaved:true}, typeof value === "boolean" ? value ? "Yes" : "No" : value);
  if (auth && typeof value === "boolean" && row.write?.type === "choice") {
    if (!field.options.length && field.choiceMode !== "search") return manual();
    return { ...row, write: { ...row.write, binaryOnly: true } };
  }
  return row;
}

/** What a field asks, as the engine names it: the type its answer is matched by. */
export const typeOf = (field: TabField) =>
  typeIn({ ...field, label: questionOf(field.label) });

/** A short pattern can catch part of a longer label that asks something else: "Certification name" isn't the
 * candidate's name, "Vaccination status statement" only has "nation" inside a word, "Shift availability" isn't a start
 * date, and a family member who's a public official isn't a relative at the company. Such a label gets no type, so the
 * BDE answers it (plan v4, PR 2). */
const NOT_THE_TYPE: Partial<Record<EngineFieldType, RegExp>> = {
  "full-name":
    /\b(certification|certificate|licen[cs]e|school|university|college|institution|company|employer|organi[sz]ation|business|reference|referr\w*|manager|supervisor|project|course|program|product|team|emergency|spouse|parent|guardian|recruiter|agency|account)\b.*\bname\b|\bname of (?:the |your )?(?!candidate|applicant)\w+/,
  "address-country":
    /^(?!.*\b(country|countries|nation|nationality|citizenship)\b)/,
  "start-date":
    /\b(shifts?|schedules?|hours|weekends?|days of the week|time of day|evenings?|nights?)\b/,
  "relative-at-company":
    /\b(public|government|foreign|political\w*) (officials?|office|figures?)\b|\bpolitically exposed\b/,
  // The saved answer is the candidate's own government work: a question about their family is the BDE's (2026-12-11).
  "government-work": /\b(family|relatives?|household|spouse|parents?|siblings?|children)\b/,
  // "Phone type" asks Mobile, Home or Work, and "Currency" a currency: never the number itself (2026-12-07).
  phone: /\b(phone|number|device) type\b|\btype of (phone|number)\b/,
  // A month, or a currency or unit named ("in INR (Lakhs per annum)"), isn't the saved yearly amount (2026-12-14).
  // "CTC" is India's word for pay, in rupees, unless the label says dollars (2026-12-14).
  "salary-expectation": /\bcurrency\b|\bmonthly\b|\bper month\b|\b(?:inr|rs|rupees?|lakhs?|lacs?|lpa|crores?|eur|euros?|gbp|aed|sar|sgd|cad|aud|chf)\b|\bctc\b(?!.*\b(?:usd|us dollars?)\b)/,
  "current-pay": /\bcurrency\b|\bmonthly\b|\bper month\b|\b(?:inr|rs|rupees?|lakhs?|lacs?|lpa|crores?|eur|euros?|gbp|aed|sar|sgd|cad|aud|chf)\b|\bctc\b(?!.*\b(?:usd|us dollars?)\b)/,
};
function typeIn(asked: TabField): EngineFieldType | null {
  const type = fieldTypeFor(asked) ?? classifyField(asked);
  const notIt = type ? NOT_THE_TYPE[type] : undefined;
  return notIt && notIt.test(canonical(asked.label)) ? null : type;
}

/** A consent agreed to, or an opt-in left as the form shows it (unticked, or its "No"), or null when the field takes
 * neither (decided 2026-12-10, as plan v4's PR 10 had it). */
function consentRow(base: Base, kind: "consent" | "opt-in"): ReviewRow | null {
  const { field } = base;
  const asDefault = (row: ReviewRow): ReviewRow | null => (row.status === "manual" ? null : { ...row, isDefault: true });
  const agrees = kind === "consent";
  if (field.kind === "checkbox" && field.options.length === 0) return asDefault(rowFor(base, agrees ? "Yes" : "No"));
  if (field.kind === "combobox") {
    return agrees ? { ...base, status: "ready", write: { type: "choice", value: AGREE_WORDINGS[0]!, also: AGREE_WORDINGS.slice(1), agree: true },
      proposed: AGREE_WORDINGS[0], isDefault: true } : null;
  }
  // An opt-in's boxes stay as the form shows them, unticked.
  if (field.kind === "checkbox" && !agrees) return field.current.trim() ? null : { ...base, status: "same", proposed: UNCHECKED, isDefault: true };
  const option = agrees ? agreeingOption(field.options) : optingOutOption(field.options);
  // A group of boxes that are each a consent ("By clicking this box … you consent to our Applicant Privacy Statement")
  // has every box ticked, as a single consent box is (2026-12-14). One that opts in or refuses leaves it to the BDE.
  if (!option && agrees && field.kind === "checkbox" && field.options.every(({ label }) => isConsentStatement(label))) {
    const proposed = field.options.map(({ label }) => label).join(", ");
    return { ...base, status: holdsAnswer(field, proposed) ? "same" : "ready", proposed, isDefault: true,
      write: { type: "check", checked: true, optionIds: field.options.map(({ id }) => id) } };
  }
  return option ? asDefault(rowFor(base, option.label)) : null;
}

/** A consent or opt-in's default for a field the rules left without an answer ("Do you consent to a background
 * check?" with no saved answer). */
function lateConsent(scanned: Base): ReviewRow | null {
  const asked: TabField = { ...scanned.field, label: questionOf(scanned.field.label) };
  const kind = formDefaultKind(scanned.field, false, typeIn(asked));
  return kind === "consent" || kind === "opt-in" ? consentRow(scanned, kind) : null;
}

function reviewCore(
  scanned: Base,
  repeated: boolean,
  { bank, byType, job, skills, history }: Review,
  saved: Saved,
): ReviewRow {
  const { field } = scanned;
  const asked: TabField = { ...field, label: questionOf(field.label) };
  const found = typeIn(asked);
  // "Salary expectations (hourly rate)" asks the hourly rate, which BenchQ keeps apart from the yearly salary: read
  // from the whole label, as the note in brackets says it.
  const type = found === "salary-expectation" && asksHourly(field.label) ? "pay-rate" : found;
  const blocked = neverFillReason(field) ?? (type && manualOnlyReason(type));
  if (blocked)
    return {
      ...scanned,
      status: "blocked",
      reason: blocked,
      isUnsaved: staysOutOfSavedForm(blocked),
    };
  if (asksForToday(asked)) return rowFor(scanned, todayFor(asked));
  // Self-identification (the EEO questions, pronouns) is never kept in the form saved with an application (docs/02 §8.1).
  const base =
    type?.startsWith("eeo-") ||
    type === "pronouns" ||
    ambiguousVeteranLabel(asked.label)
      ? { ...scanned, isUnsaved: true }
      : scanned;
  const manual = (reason: string): ReviewRow => ({
    ...base,
    status: "manual",
    reason,
  });
  const unanswered = (): ReviewRow => ({ ...manual(NO_ANSWER), resolution: "missing_answer" });
  const wording = canonical(asked.label);
  // Consents and opt-ins take their defaults before any saved answer, which could only be another question's
  // ("Disclosure and authorization" isn't the work authorization), unless the candidate saved this very question, or
  // it's the background check, a known question (2026-12-10, as plan v4's PR 10 had it).
  const defaultKind = formDefaultKind(field, false, type);
  // The candidate's own choice for this kind of consent (texts, WhatsApp, future openings…), saved on the Autofill
  // screen, comes before the default (2026-12-13).
  if (defaultKind === "consent" || defaultKind === "opt-in" || (CHOICE_KINDS.has(field.kind) || field.kind === "checkbox")) {
    const consentKey = consentKeyOf(field);
    const choice = consentKey ? bank.find((entry) => entry.key === consentKey && polarity(entry.answer)) : undefined;
    if (choice) {
      const yes = polarity(choice.answer) === "yes";
      const option = field.options.length ? (yes ? agreeingOption(field.options) : optingOutOption(field.options)) : undefined;
      return rowFor(base, option?.label ?? (yes ? "Yes" : "No"), choice);
    }
  }
  if ((defaultKind === "consent" || defaultKind === "opt-in") && type !== "background-check"
    && !bank.some((entry) => canonical(entry.question) === wording)) {
    const row = consentRow(base, defaultKind);
    if (row) return row;
  }
  // Whether the candidate holds a degree comes from the résumé's Education records alone, never a saved answer
  // (2026-12-10): `educationFill` answers it from them after the review.
  if (educationWording(field.label)) return unanswered();
  if (ambiguousVeteranLabel(asked.label) && !asksMilitaryService(asked.label))
    return eitherVeteranRow({ ...base, isUnsaved: true }, { bank, byType, job, skills, ...(history ? { history } : {}) }, type);
  if (asksMilitaryService(asked.label)) {
    const privateField = { ...base, isUnsaved: true };
    const claims = bank.filter(
      (entry) =>
        isMilitaryEntry(entry) ||
        (entry.key === "veteran-status" &&
          (Boolean(militaryWordings(entry.answer)) ||
            declinesMilitaryService(entry.answer))),
    );

    const exact = claims.find(
      (entry) => !entry.key && canonical(entry.question) === wording,
    );

    const service = claims.find((entry) => entry.key === "military-service") ?? claims.find(
      (entry) =>
        !entry.key &&
        /^(?:what is your )?military (?:service )?status$/.test(
          canonical(entry.question),
        ),
    );

    const keyed = claims.find((entry) => entry.key === "veteran-status");

    const source = exact ?? service ?? (keyed && !isCampaignBadgeVeteran(keyed.answer) ? keyed : undefined);
    const claim = (entry: BankEntry) =>
      militaryWordings(entry.answer)?.[0] ?? canonical(entry.answer);
    const protectedStatus = saved("eeo-veteran");
    if (protectedStatus && isCampaignBadgeVeteran(protectedStatus.answer)) {
      if (source && claim(source) === "no military service") {
        return {
          ...privateField,
          status: "manual",
          reason:
            "The saved military and protected-veteran answers conflict. Review both in BenchQ.",
        };
      }
      if (!source) {
        // Only the standalone equivalent is supported here. The combined Vietnam option needs separate evidence.
        const labels = militaryWordings(protectedStatus.answer);
        const options = field.options.filter(({ label }) =>
          labels?.includes(canonical(label)),
        );
        return options.length === 1
          ? rowFor(privateField, options[0]!.label)
          : {
              ...privateField,
              status: "manual",
              reason:
                "Choose the option that matches the candidate’s saved military status.",
            };
      }
    }
    if (!source || claims.some((entry) => !entry.key && claim(entry) !== claim(source))) {
      return {
        ...privateField,
        status: "manual",
        reason:
          "Save the candidate’s military service status in BenchQ or choose it here.",
      };
    }
    if (source === exact) return fromBank(privateField, source, type);
    // A Yes/No question takes what the saved status means for it: any service is Yes to "Have you served?", only service
    // that has ended to "Are you a veteran?", and never served is No to both (2026-12-10).
    const yesNo = CHOICE_KINDS.has(field.kind) ? yesNoOptions(field.options) : null;
    if (yesNo) {
      const isDecline = declinesMilitaryService(source.answer);
      const sign = isDecline ? null : servedSign(source.answer, BARE_VETERAN.test(wording));
      const option = isDecline ? yesNo.decline : sign === "yes" ? yesNo.yes : sign === "no" ? yesNo.no : undefined;
      return option ? rowFor(privateField, option.label, source) : { ...privateField, status: "manual", reason: NO_ANSWER };
    }
    // An explicit status answers a status list.
    if (
      field.options.length > 0 &&
      CHOICE_KINDS.has(field.kind) &&
      (militaryWordings(source.answer) || declinesMilitaryService(source.answer))
    )
      return fromBank(privateField, source, type);
    return { ...privateField, status: "manual", reason: NO_ANSWER };
  }
  if (isVeteranSelfId(wording, field.options) && !ambiguousVeteranLabel(asked.label)
    && !(byType.get("eeo-veteran") ?? []).some((entry) => !isServiceStatus(entry.answer))) {
    const service = bank.find(isMilitaryEntry) ?? bank.find((entry) => entry.key === "veteran-status" && isServiceStatus(entry.answer));
    if (service && CHOICE_KINDS.has(field.kind) && field.options.length > 0) {
      const privateField = { ...base, isUnsaved: true };
      const option = servedSign(service.answer, false) === "no"
        ? notProtectedOption(field.options) ?? yesNoOptions(field.options)?.no : undefined;
      return option ? rowFor(privateField, option.label, service) : { ...privateField, status: "manual", reason: SERVICE_ONLY };
    }
  }
  const narrative = bank.find(
    (entry) =>
      (entry.key === "why-this-role" || entry.key === "describe-project") &&
      canonical(entry.question) === wording,
  );
  if (narrative)
    return {
      ...manual("Review this saved answer for the current job."),
      suggestions: [narrative],
    };
  const scoped =
    /\b(certification name|vaccination status|public official|compact or multistate|veterans? preference|secondary nationality|export control|shift availability|which shifts|weekends? (and|or) (evenings?|holidays?)|willing to undergo a security clearance investigation|may we contact (your )?(current|present|previous|former) (employer|supervisor|manager))\b/.test(
      wording,
    ) ||
    /\?\s*[^?]*\b(only|unless|provided|if|within|except)\b/i.test(asked.label);
  if (
    /^(are you (?:a )?(?:us |u s )?citizen or (?:a )?(?:lawful |legal )?permanent resident)$/.test(
      wording,
    )
  ) {
    const source = saved("visa-type");
    const status = canonical(source?.answer ?? "");
    return source &&
      /^(usc|us citizen|green card(?: holder)?|(?:lawful )?permanent resident|gc)$/.test(
        status,
      )
      ? rowFor(base, "Yes", source)
      : unanswered();
  }
  const experience = scopedExperienceAnswer(field.label, history?.work ?? []);
  if (experience !== undefined) {
    const exact = bank.filter(
      (entry) =>
        !entry.key && canonical(entry.question) === canonical(field.label),
    );
    if (exact.length === 1) return rowFor(base, exact[0]!.answer, exact[0]);
    return experience === null ? unanswered() : rowFor(base, experience);
  }
  const skill = skillAnswer(asked.label, skills);
  if (skill !== undefined) {
    const exact = bank.find(
      (entry) =>
        entry.question.trim().toLowerCase() ===
        asked.label.trim().toLowerCase(),
    );
    if (exact) return rowFor(base, exact.answer, exact);
    return skill === null ? unanswered() : rowFor(base, skill);
  }
  // "Which position(s) are you applying for?": the job's own title (2026-12-13).
  if (job?.title && /^(?:which|what) (?:position|role|job)(?: s)? (?:are you applying for|do you want to apply for)$/.test(canonical(questionOf(field.label)))) {
    const title = canonical(job.title);
    const same = field.options.filter(({ label }) => canonical(label) === title);
    if (!field.options.length) return rowFor(base, job.title);
    if (same.length === 1) return rowFor(base, same[0]!.label);
  }
  const general = generalAnswer(asked, bank, history, job?.company, skills);
  if (general !== undefined) {
    const exact = bank.find((entry) => canonical(entry.question) === wording);
    return exact
      ? rowFor(base, exact.answer, exact)
      : general === null
        ? namedRelocationAlternative.exec(wording)?.[2]
          ? { ...manual("Confirm willingness to relocate to this location."), isUnsaved: true }
          : namedHybridSchedule.test(canonical(field.label))
            ? { ...manual("Confirm that the candidate can meet this office schedule."), isUnsaved: true }
            : unanswered()
        : rowFor(base, general);
  }
  const hours = bank.filter((entry) => entry.key === "hours-per-week");
  const hoursSource =
    new Set(hours.map((entry) => entry.answer)).size === 1
      ? hours[0]
      : undefined;
  for (const [source, unit] of [
    [saved("years-experience"), "years"],
    [hoursSource, "hours"],
  ] as const) {
    const comparison = numericRequirement(asked.label, source, unit);
    if (comparison === undefined) continue;
    const exact = bank.filter(
      (entry) => !entry.key && canonical(entry.question) === wording,
    );
    if (exact.length === 1) return rowFor(base, exact[0]!.answer, exact[0]);
    return comparison === null
      ? unanswered()
      : rowFor(base, comparison ? "Yes" : "No", source);
  }
  if (scoped) {
    const exact = bank.filter((entry) => canonical(entry.question) === wording);
    return exact.length === 1
      ? rowFor(base, exact[0]!.answer, exact[0])
      : unanswered();
  }
  if (asksForSelfRating(asked.label))
    return manual("This asks for a self-rating, so it's yours to answer.");
  if (field.kind === "custom")
    return manual("BenchQ can't fill this kind of control yet.");
  if (!field.label && !type) return manual("This field has no label.");
  // Whose answer it is comes before a repeat: two "Company" fields under References are the references' employers,
  // and a repeat's reason would let `withHistory` give them the candidate's (the PR 129 review, finding 1).
  const section = normalize(field.clues.sectionHeading);
  if (type && PERSON_KINDS.has(type) && SOMEONE_ELSES_SECTION.test(section))
    return manual(
      "This section asks about someone else, so it's yours to fill.",
    );
  // The question itself, without its examples: "Job title (e.g. Engineering Manager)" is the candidate's.
  if (
    type &&
    PERSON_KINDS.has(type) &&
    SOMEONE_ELSES_LABEL.test(normalize(asked.label))
  )
    return manual("This asks about someone else, so it's yours to fill.");
  if (type === "start-date" && HISTORY_SECTION.test(section))
    return manual("This date belongs to an entry in the candidate's history.");
  // Forms often ask a self-ID question twice, in their own survey and the EEO section. The answer is the same.
  if (repeated && !type?.startsWith("eeo-"))
    return manual("This question appears more than once on the form.");
  // The job applied for is the linked job, whatever the bank says.
  if (type === "job-applied")
    return job?.title ? rowFor(base, job.title) : unanswered();
  if (type === "phone-country-code") {
    const code = derivedAnswer(type, asked, saved);
    return code ? rowFor(base, code.answer, code.source) : unanswered();
  }

  // The currency a bare pay number is in: the candidate's saved one (2026-12-07), else US dollars (`payUnitClash`).
  const savedCurrency =
    bank.find((entry) => entry.key === "salary-currency")?.answer ?? null;
  const answers = (entry: BankEntry) =>
    answersField(type, field, asked.label, entry, job, savedCurrency);
  // A race answer brings the saved Hispanic one along, for forms that ask both in one list. A phone number saved without
  // its code gets the home country's where the field wants the whole number.
  const answerOf = (entry: BankEntry) =>
    type === "eeo-race"
      ? raceAnswer(field, entry.answer, saved)
      : type === "phone"
        ? withHomeCode(entry.answer, field, saved)
        : type === "address-city"
          ? cityInList(field, entry.answer, saved)
          : type === "referral-source"
            ? referralAnswer(field, entry.answer)
            : entry.answer;
  const fromSaved = (entry: BankEntry) =>
    fromBank(base, entry, type, answerOf(entry));
  const later = type === "start-date" ? startAfterPassed(saved) : null;
  if (later) return rowFor(base, later.answer, later.source);
  let match = matchBank(asked.label, bank);
  // Fixed answers that tie are settled by the very wording, small words too ("Expected salary from" is the range's low
  // end), then by the one that answers what the field asks: "Expected salary" is the expected salary, not the range's
  // ends, which only share its words (2026-12-11). Saved questions that tie are still the BDE's choice.
  if (match.status === "tie" && match.entries.every((entry) => entry.key)) {
    const wording = canonical(questionOf(asked.label));
    const exact = match.entries.filter((entry) => canonical(questionOf(entry.question)) === wording);
    const own = type ? match.entries.filter((entry) => byType.get(type)?.includes(entry)) : [];
    const settled = exact.length === 1 ? exact : own;
    if (settled.length === 1) match = { status: "match", entry: settled[0]! };
    else if (!exact.length && !own.length && type && byType.get(type)?.length) match = { status: "none" };
  }
  // The same words can still want another kind of answer: "Do you live in the US?" isn't "Where do you live?". Then the
  // other ways get their turn, and the saved answer shows only if none of them has one.
  let fallback: ReviewRow | null = null;
  if (match.status === "match") {
    const clash = payUnitClash(
      type,
      field.label,
      match.entry.answer,
      true,
      savedCurrency,
    );
    const row = clash
      ? { ...manual(clash), proposed: match.entry.answer, source: match.entry }
      : fromSaved(match.entry);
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
  if (derived?.source && (type === "city-state" || type === "address-region"))
    return fromBank(base, derived.source, type, derived.answer);
  if (derived)
    return rowFor(
      base,
      type === "middle-name"
        ? shaped(type, derived.answer, asked)
        : derived.answer,
      derived.source,
    );
  if (fallback) return fallback;
  // Too few years in total is too few in any line of work: that "No" is certain, so it comes before a close wording.
  const short = shortOfYears(asked, saved);
  if (short) return rowFor(base, short.answer, short.source);
  const entry = closestBankEntry(asked.label, bank, answers);
  if (entry && answers(entry)) return fromSaved(entry);
  // Pay saved in another unit: shown, but never converted.
  const otherUnit = type
    ? (byType.get(type) ?? []).find((saved) =>
        payUnitClash(type, field.label, saved.answer, false, savedCurrency),
      )
    : undefined;
  if (otherUnit)
    return {
      ...manual(
        payUnitClash(
          type,
          field.label,
          otherUnit.answer,
          false,
          savedCurrency,
        )!,
      ),
      proposed: otherUnit.answer,
      source: otherUnit,
    };
  const suggestions = suggestionsFor(field, asked.label, type, {
    bank,
    byType,
    job,
    skills,
    history,
  });
  return suggestions
    ? { ...unanswered(), suggestions }
    : unanswered();
}

/** "Employer 2" after "Employer 1", "Other phone" after "Phone": the same question again, for another entry, with the
 * same saved answer. The first one takes it; a later one is the BDE's, since the same answer twice is rarely right. A
 * self-ID question asked twice is the exception: its answer is the same, wherever the form asks it. */
function handBackRepeats(rows: ReviewRow[]): ReviewRow[] {
  const answered = new Set<string>();
  return rows.map((row) => {
    if (
      !row.source ||
      !row.proposed ||
      row.isUnsaved ||
      (row.status !== "ready" && row.status !== "same")
    )
      return row;
    const asked = normalize(row.field.label)
      .replace(ENTRY_MARKER, " ")
      .replace(/\s+/g, " ")
      .trim();
    if (!asked) return row;
    const repeat = `${row.field.frameId}:${row.field.formId ?? ""}:${row.source.id}\u0000${normalize(row.proposed)}\u0000${asked}`;
    if (!answered.has(repeat)) {
      answered.add(repeat);
      return row;
    }
    return row.status === "ready"
      ? { ...row, status: "manual", reason: REPEATED, write: undefined }
      : row;
  });
}

/** A bare "Date" right before or after a signature, in the same frame: the signing date. */
const besideSignature = (fields: TabField[], position: number) => {
  const field = fields[position]!;
  return (
    isBareDate(field) &&
    [fields[position - 1], fields[position + 1]].some(
      (next) =>
        next !== undefined &&
        next.frameId === field.frameId &&
        isSignature(next),
    )
  );
};

/** One row per scanned field, in the form's order. `key` survives a rescan, so what a tab remembers about a field does.
 * `job` is the linked job, which answers "Position applied for" and names the company a question is about. */
export function buildReview(
  fields: TabField[],
  bank: BankEntry[],
  job: Job | null = null,
  skills: SkillFact[] = [],
  history?: HistoryRecords,
): ReviewRow[] {
  const review: Review = {
    fields,
    history,
    skills,
    bank,
    byType: indexBankByType(bank),
    job,
  };
  // A question about someone else is that person's: it doesn't make the candidate's own "Company" a repeat, whose saved
  // answer would then be held back.
  const questionKey = (field: TabField) =>
    `${field.frameId}:${field.formId ?? ""}:${normalize(field.label)}`;
  const counts = new Map<string, number>();
  // A currency list beside an amount under the same label (Keka's "Expected Salary" list in INR, 2026-12-13): not a second
  // ask of the question. Only a currency list, and only beside a field of its own label.
  const currencyList = fields.map(isCurrencyList);
  const amountKeys = new Set(fields.filter((_, i) => !currencyList[i]).map(questionKey));
  const isUnit = (i: number) => Boolean(currencyList[i]) && amountKeys.has(questionKey(fields[i]!));
  const unitCurrency = new Map<string, string>();
  fields.forEach((field, i) => {
    if (isUnit(i) && /^[A-Z]{3}$/.test(field.current.trim())) unitCurrency.set(questionKey(field), field.current.trim());
  });
  const savedCurrency = String(regionalPay(history,job)?.currency ?? bank.find((entry) => entry.key === "salary-currency")?.answer ?? "USD").trim().toUpperCase().slice(0, 3);
  for (const [i, field] of fields.entries()) {
    if (isSomeoneElses(field) || isUnit(i)) continue;
    const label = questionKey(field);
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  const seen = new Map<string, number>();
  const dateControls = datedHistoryControls(fields);
  const numbered = numberedEmployment(fields);
  return withSpecify(notApplicable(handBackRepeats(
    fields.map((field, position) => {
      const label = normalize(field.label);
      const index = seen.get(label) ?? 0;
      seen.set(label, index + 1);
      const key = `${field.frameId}:${field.kind}:${label}:${index}`;
      const signingDate = besideSignature(fields, position);
      // A signature, initials and the signing date stay with the BDE; a consent and an opt-in take their default in
      // the review (2026-12-10).
      if (
        field.requiresOnPage ||
        isSignedOnPage(formDefaultKind(field, signingDate, typeOf(field)))
      ) {
        return {
          key,
          field: { ...field, requiresOnPage: true },
          status: field.current.trim() ? "kept" : "manual",
          reason: "Complete this field directly on the employer’s form.",
        };
      }
      // The unit list itself: kept as the form set it, else the saved currency when the list offers it.
      if (isUnit(position)) {
        if (field.current.trim()) return { key, field, status: "kept" as const };
        const option = field.options.find(({ label: text }) => text.trim().toUpperCase().startsWith(savedCurrency));
        return option ? rowFor({ key, field }, option.label)
          : { key, field, status: "manual" as const, reason: "Pick the currency or period the form asks for." };
      }
      const dateControl = dateControls.get(field);
      if (numbered.has(field)) {
        const blocked = neverFillReason(field);
        return { key, field, status: blocked ? "blocked" : field.current.trim() ? "kept" : "manual",
          isUnsaved: true, reason: blocked ?? WORK_RECORD_NOTE };
      }
      if (dateControl) return { key, field, status: field.current.trim() ? "kept" : "manual",
        isUnsaved: true, reason: dateControl.kind === "work" ? WORK_RECORD_NOTE : "Check this education record and its dates." };
      if (EMPLOYER_PHONE.test(canonical(questionOf(field.label))) || historyType(field) === "job-departure")
        return { key, field, status: field.current.trim() ? "kept" : "manual", isUnsaved: true, reason: NO_ANSWER };
      const row = reviewField(
        { key, field },
        Boolean(label) && (counts.get(questionKey(field)) ?? 0) > 1,
        review,
      );
      const fallbackRow = withFallbacks(row, bank);
      const unit = unitCurrency.get(questionKey(field));
      return unit && unit !== savedCurrency && fallbackRow.status === "ready"
        ? { key, field, status: "manual" as const, reason: `The form asks for this in ${unit}; the saved amount is in ${savedCurrency}.` }
        : fallbackRow;
    }),
  )), bank, history);
}

/** After a list where BenchQ picked "Other" for a school it doesn't name, the "please specify" box gets the school
 * (2026-12-13). Only the next field, only when it's an empty text box asking to specify. */
const OTHER_EXPLAIN = /^(?:[a-z0-9]+ )?other (?:please )?(?:explain|specify)$/;

function withSpecify(rows: ReviewRow[], bank: readonly BankEntry[], history?: HistoryRecords): ReviewRow[] {
  const school = bank.find((entry) => entry.key === "education-school")?.answer?.trim();
  const us = history?.rights?.find(record => record.country === "US");
  const visa = us?.citizen === false && !(typeof us.expiry === "string" && us.expiry < new Date().toISOString().slice(0, 10))
    && isH1bHolder(bank) ? bank.find(entry => entry.key === "work-auth-status") : undefined;
  if (!school && !visa) return rows;
  return rows.map((row, index) => {
    const before = rows[index - 1];
    const field = row.field;
    if (visa && before && row.status === "manual" && !field.current.trim() && !field.requiresOnPage
      && (field.kind === "text" || field.kind === "textarea") && /^if (?:you selected )?other (?:please )?(?:explain|specify)$/.test(canonical(field.label))
      && canonical(before.field.label) === "citizenship status" && OTHER_EXPLAIN.test(canonical(before.field.current))
      && before.field.frameId === field.frameId && field.formId && before.field.formId === field.formId) {
      return rowFor({ key: row.key, field, isUnsaved: true }, visa.answer, visa);
    }
    const picked = before?.status === "ready" ? canonical(before.proposed ?? "") : "";
    const asksSpecify = /\b(?:if other|other please specify|please specify|not listed|if not listed|specify other|other university|other school|other institution)\b/.test(canonical(row.field.label));
    return school && before && typeOf(before.field) === "education-school" && /\bother\b/.test(picked) && row.status === "manual"
      && !row.field.current.trim() && (row.field.kind === "text" || row.field.kind === "textarea") && asksSpecify
      ? rowFor({ key: row.key, field: row.field }, school) : row;
  });
}

/** A candidate who never served: the saved military service says so. */
const neverServed = (bank: readonly BankEntry[]) => /\b(?:no military service|never served|not (?:served|a veteran))\b|^no$/.test(
  canonical(bank.find((entry) => entry.key === "military-service")?.answer ?? ""));

/** Other wordings a dropdown that loads its options only when opened is tried with, after the answer (2026-12-13): "Other"
 * for where the candidate found the job when the list has no job-board option; "No, I am not a veteran" for a candidate
 * who never served, as lists without a protected-veteran option say it; a list's Other for a school it doesn't name. On a
 * list whose options are known, the same wordings pick its one matching option. */
function withFallbacks(row: ReviewRow, bank: readonly BankEntry[]): ReviewRow {
  const type = typeOf(row.field);
  // A notice period in days on a list of periods ("Immediate | 30 days | 60 days"): the bucket that covers it; a list
  // the page loads on opening gets the days, and the page picks the same way (2026-12-14).
  if (type === "notice-period" && !row.field.current.trim()) {
    // Saved as a number of days, or as the bank words it ("15 days", "2 weeks", "Immediately").
    const saved = String(bank.find((entry) => entry.key === "notice-period-days")?.answer ?? "").trim();
    const days = /^\d+$/.test(saved) ? Number(saved) : noticeDays(saved);
    if (days !== null && Number.isFinite(days) && days >= 0) {
      const option = row.status === "manual" && row.field.options.length ? noticeOptionFor(days, row.field.options) : undefined;
      if (option) return rowFor({ key: row.key, field: row.field }, option.label);
      if (row.write?.type === "choice" && !row.field.options.length) return { ...row, write: { ...row.write, days } };
    }
  }
  // A work-status list that doesn't name the candidate's visa ("US citizen | LPR Status | Other", "(f) Other (please
  // explain)") takes its Other; one that loads its options on opening is tried with Other after the visa (2026-12-14).
  if (type && STATUS_TYPES.has(type) && canonical(row.field.label) !== "citizenship status" && !row.field.current.trim()) {
    const status = canonical(bank.find((entry) => entry.key === "work-auth-status")?.answer ?? "");
    const onVisa = Boolean(status) && !/\b(?:us citizen|usc|citizen|green card|gc|permanent resident|lpr)\b/.test(status);
    const others = row.field.options.filter(({ label }) => /^(?:[a-z0-9] )?others?\b/.test(canonical(label)));
    if (onVisa && row.status === "manual" && others.length === 1) return rowFor({ key: row.key, field: row.field }, others[0]!.label);
    if (onVisa && row.status === "ready" && row.write?.type === "choice" && !row.field.options.length && canonical(row.write.value) === status) {
      const write = row.write;
      return { ...row, write: { ...write, also: [...new Set([...(write.also ?? []), "Other"])] } };
    }
  }
  // A required list whose one option acknowledges ("Massachusetts Notification: Acknowledge/Confirm") leaves nothing to
  // choose: it's acknowledged (2026-12-14).
  if (row.status === "manual" && row.field.required && row.field.options.length === 1 && !row.field.current.trim()
    && agreeingOption(row.field.options)) {
    return { ...rowFor({ key: row.key, field: row.field }, row.field.options[0]!.label), isDefault: true };
  }
  const extra = type === "referral-source" ? ["Other", "Others"]
    : type === "eeo-veteran" && neverServed(bank) && /\bprotected veteran\b/.test(canonical(bank.find((entry) => entry.key === "veteran-status")?.answer ?? ""))
        && (row.status !== "ready" || /\bprotected veteran\b/.test(canonical(row.write?.type === "choice" ? row.write.value : row.proposed ?? "")))
      ? ["No, I am not a veteran", "I am not a veteran"]
    : type === "education-school" ? ["Other", "Others", "0 - Other", "Other (Specify)", "Not listed"]
    // A visa list that names other visas ("Yes, EU Blue Card", "Yes, F-1 OPT"): an H-1B holder's Yes is its catch-all.
    : type === "visa-sponsorship" && isH1bHolder(bank) && row.status === "ready" && polarity(row.proposed ?? "") === "yes"
      ? ["Yes, but not one of the visas listed here", "Yes, other", "Yes - other"] : [];
  if (!extra.length) return row;
  if (row.status === "ready" && row.write?.type === "choice") {
    const write = row.write;
    const also = [...new Set([...(write.also ?? []), ...extra])].filter((value) => value !== write.value);
    return { ...row, write: { ...write, also } };
  }
  // A veteran list that loads only when opened, for a candidate who never served: the saved answer, then its wordings.
  if (type === "eeo-veteran" && row.status === "manual" && !row.field.options.length && !row.field.current.trim()
    && (row.field.kind === "combobox" || row.field.kind === "select")) {
    const saved = bank.find((entry) => entry.key === "veteran-status")?.answer;
    const filled = saved ? rowFor({ key: row.key, field: row.field }, saved) : null;
    return filled?.write?.type === "choice" ? { ...filled, write: { ...filled.write, also: extra } } : row;
  }
  if (row.status !== "manual" || !row.field.options.length || row.field.current.trim()) return row;
  if (type === "education-school") {
    const id = otherSchoolOption(row.field.options);
    const fallback = row.field.options.find(option => option.id === id);
    return fallback && row.proposed && (row.field.kind === "select" || row.field.kind === "radio")
      ? { ...row, status: "ready", reason: undefined, proposed: fallback.label, write: { type: "option", optionId: fallback.id } }
      : row;
  }
  const picks = extra.map((wording) => optionFor(wording, row.field.options)).filter((id): id is string => Boolean(id));
  const option = row.field.options.find(({ id }) => id === picks[0]);
  return option ? rowFor({ key: row.key, field: row.field }, option.label) : row;
}

const CURRENCIES = new Set(("USD INR EUR GBP AED SAR QAR KWD BHD OMR CAD AUD SGD JPY CNY CHF NZD ZAR SEK NOK DKK PLN MXN BRL HKD")
  .split(" "));

/** A list of currencies: named so in its own markup, or only currency codes as options ("INR", "USD"). Pay-period lists
 * are left as they were. */
function isCurrencyList(field: TabField): boolean {
  if (field.kind !== "select" && field.kind !== "combobox") return false;
  if (/(?:^|[._-])currency(?:$|[._-])/i.test(`${field.clues.name} ${field.clues.id}`)) return true;
  return field.options.length > 1 && field.options.every(({ label }) => CURRENCIES.has(label.trim().slice(0, 3).toUpperCase())
    && /^[A-Z]{3}(?:\b|$)/.test(label.trim()));
}

/** A follow-up that only applies after a Yes: "If yes, …", "Please confirm whether the official mentioned above …". */
const AFTER_YES = /^(?:if (?:yes|so)\b|if you answered yes\b|please (?:confirm|explain|specify|describe|provide)\b.*\b(?:above|previous)\b)/;

/** A required follow-up whose question was answered No gets "N/A" (2026-12-13). */
function notApplicable(rows: ReviewRow[]): ReviewRow[] {
  const isFollowUp = (row: ReviewRow) => AFTER_YES.test(canonical(questionOf(row.field.label)));
  return rows.map((row, index) => {
    const { field } = row;
    if (row.status !== "manual" || !field.required || field.current.trim() || !(field.kind === "text" || field.kind === "textarea") || !isFollowUp(row)) return row;
    let parent = index - 1;
    while (parent >= 0 && isFollowUp(rows[parent]!)) parent -= 1;
    const before = rows[parent];
    if (!before || before.field.frameId !== field.frameId || before.field.formId !== field.formId) return row;
    const section = canonical(field.clues.sectionHeading);
    const parentSection = canonical(before.field.clues.sectionHeading);
    if (section && parentSection && section !== parentSection) return row;
    const answer = before ? (before.status === "ready" ? before.proposed ?? "" : before.field.current) : "";
    return answer && polarity(answer) === "no" ? rowFor({ key: row.key, field }, "N/A") : row;
  });
}
