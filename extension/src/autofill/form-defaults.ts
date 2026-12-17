import type { EngineFieldType } from "../engine/field-types";
import { normalize, questionOf } from "./text";
import type { FieldOption, TabField } from "./types";

/** What a form asks the candidate to agree to, sign or date. BenchQ agrees to a consent and leaves an opt-in as the form
 * shows it, unticked; a signature, initials and the signing date stay with the BDE on the form (decided 2026-12-10). */
export type DefaultKind = "consent" | "opt-in" | "signature" | "initials" | "sign-date";

/** Terms, privacy notices, certifying the application is true, the background-check disclosure and authorization, and
 * any acknowledgement. "May we contact your current employer?" is an ordinary question, not one of these. */
const CONSENT = /\b(i (hereby )?(have read|agree|accept|consent|acknowledge|certify|attest|declare|understand|confirm|authori[sz]e)|(do|will) you (agree|accept|consent|acknowledge|certify|attest|authori[sz]e)\b|terms (and )?conditions|terms of (service|use)|(agree|accept|consent)\b.*\bterms|terms\b.*\b(agree|accept)|disclosure and authori[sz]ation|privacy (policy|notice|statement)|gdpr|consent|acknowledg\w*)\b/;
/** None is needed to apply: marketing, newsletters, texts, job alerts, talent communities, sharing with partners or
 * third parties. */
const OPT_IN = /\b(marketing|newsletters?|promotion(al|s)?|special offers|job alerts?|email alerts?|(text|sms) (messages?|alerts|updates|notifications)|texts|texting|sms|whatsapp|talent (community|network|pool|pipeline)|keep (me )?(in touch|informed|updated|posted)|subscribe|news and updates|shar\w* .*\bwith\b.*\b(third part(y|ies)|partners?|affiliates?))\b/;
/** A consent to keep the application for other or future openings is a talent pool's. Asked as a question of its own
 * ("Would you like to be considered for other roles?") it's the BDE's. */
const FUTURE_OPENINGS = /\b(future|other|similar) (job )?(opportunities|openings|vacancies|roles|positions|jobs)\b/;
const SIGNATURE = /\b(signature|e ?sign\w*|sign here|digitally sign\w*|electronic(ally)? sign\w*|sign (your|with your) (full )?name|type (in )?your (full |legal )*name (to|as|below to) (sign|confirm|certify|acknowledge|agree)|(full |legal )*name as (your )?(electronic |e )?signature)\b/;
const INITIALS = /^(your |applicants? |candidates? )?initials?$|\binitials\b|\b(initial here|please initial|initial below)\b/;
const SIGN_DATE = /\b(date signed|signed date|signature date|date of signature|signing date|date of signing)\b/;
/** A field headed "Affirmation" or "Attestation" is one: its words sit under the choice, which the page doesn't read. */
const HEADED_CONSENT = /^(affirmation|attestation)$/;
const STANDALONE_DATE = /^(?:todays date|date today|current date)$/;
const BARE_DATE = /^date$/;
const CHOICE_KINDS = new Set(["checkbox", "radio", "select", "combobox"]);

const label = (field: TabField) => normalize(questionOf(field.label));

export const isSignature = (field: TabField) => field.kind !== "checkbox" && SIGNATURE.test(normalize(`${field.label} ${field.hints}`));

/** A field with no other label than "Date": the signing date when it stands beside a signature. */
export const isBareDate = (field: TabField) => BARE_DATE.test(label(field)) || STANDALONE_DATE.test(label(field));

export const asksForToday = (field: TabField) => STANDALONE_DATE.test(label(field));

/** Which field-specific declaration a form asks for, if any. `besideSignature`: a bare "Date" next to a signature is the signing date. */
const AGREES = /^(yes|y|true|ok|i agree|agree|agreed|i accept|accept|accepted|i consent|consent|i acknowledge|acknowledged?|i certify|certified|i confirm|confirm(ed)?|i understand|understood|i authori[sz]e|authori[sz]ed?|i have read|i(?:'|’)ve read|i ve read|read and (?:agree|accept(?:ed)?|understood)|acknowledge)\b/;
const REFUSES = /\b(no|not|dont|disagree|decline|refuse|reject)\b/;
const OPTS_OUT = /^(no|n|false|i (do not|dont) (agree|consent|accept|wish)|opt out|decline|not now|no thanks)\b/;

/** The option that agrees ("Yes", "I agree"), and the one that stays out of an opt-in ("No", "No thanks"). */
// Only an option's first words can refuse: "Yes, I confirm … including but not limited to my résumé" agrees (2026-12-13).
export const agreeingOption = (options: FieldOption[]) =>
  options.find(({ label: text }) => AGREES.test(normalize(text)) && !REFUSES.test(normalize(text).split(" ").slice(0, 4).join(" ")));
/** An option that is a consent of its own ("By clicking this box … you consent to our Applicant Privacy Statement"):
 * not an opt-in, a talent pool or a refusal (2026-12-14). */
export const isConsentStatement = (text: string) => {
  const said = normalize(text);
  return CONSENT.test(said) && !OPT_IN.test(said) && !FUTURE_OPENINGS.test(said) && !REFUSES.test(said.split(" ").slice(0, 4).join(" "));
};
export const optingOutOption = (options: FieldOption[]) => options.find(({ label: text }) => OPTS_OUT.test(normalize(text)));

/** Which of the candidate's consent choices (saved on the Autofill screen) a consent or opt-in is about (2026-12-13). */
const CONSENT_KEYS: [RegExp, string][] = [
  [/\bwhatsapp\b/, "consent-whatsapp"],
  [/\b(?:sms|text messages?|texting|texts)\b.*\b(?:marketing|promotional?|advertising)\b|\b(?:marketing|promotional?|advertising)\b.*\b(?:sms|text messages?|texting|texts)\b/, "consent-marketing"],
  [/\b(sms|text messages?|texting|texts|text you)\b/, "consent-sms"],
  [/\b(ai|artificial intelligence)\b.*\b(note ?tak\w*|transcri\w*|record\w*)\b/, "consent-ai-notetaker"],
  [/\b(share|sharing)\b.*\b(partners?|third part(y|ies)|affiliates)\b|\b(partners?|third part(y|ies))\b.*\b(share|sharing)\b/, "consent-share-partners"],
  [/\b(future|other|similar) (job )?(opportunities|openings|vacancies|roles|positions|jobs)\b|\btalent (pool|community|network)\b/, "consent-future-roles"],
  [/\b(marketing|newsletters?|job alerts?|promotion(al|s)?)\b/, "consent-marketing"],
];
export const consentKeyOf = (field: TabField) => CONSENT_KEYS.find(([pattern]) => pattern.test(normalize(`${field.label} ${field.hints}`)))?.[1] ?? null;

/** What a dropdown whose options show only once it's open is tried with, in turn. */
// The forms' own agree options seen on real forms (Celonis "I confirm", Coinbase "Confirmed", Monzo "I've read it", 2026-12-13).
export const AGREE_WORDINGS = ["Yes", "I agree", "I accept", "I acknowledge", "I consent", "I confirm", "Confirmed", "I've read it", "I have read", "Acknowledged", "I understand"];

/** The kinds the BDE completes on the form: never filled by BenchQ. */
export const isSignedOnPage = (kind: DefaultKind | null) => kind === "signature" || kind === "initials" || kind === "sign-date";

export function formDefaultKind(field: TabField, besideSignature = false, type: EngineFieldType | null = null): DefaultKind | null {
  const asked = label(field);
  const text = normalize(`${field.label} ${field.hints}`);
  if (SIGN_DATE.test(asked) || (besideSignature && isBareDate(field))) return "sign-date";
  if (field.kind !== "checkbox" && INITIALS.test(asked)) return "initials";
  // A box ticked as a signature ("Checking this box is my electronic signature") is a signature too: the BDE's.
  if (isSignature(field) || (field.kind === "checkbox" && SIGNATURE.test(text))) return "signature";
  // A box ticked as a signature ("Checking this box is my electronic signature") is agreed to as a consent is.
  const isConsent = type === "consent-privacy" || HEADED_CONSENT.test(asked) || CONSENT.test(text) || SIGNATURE.test(text);
  const isOptIn = type === "consent-marketing" || (CHOICE_KINDS.has(field.kind) && OPT_IN.test(asked)) || (isConsent && (OPT_IN.test(text) || FUTURE_OPENINGS.test(text)));
  if (isOptIn) return "opt-in";
  return isConsent ? "consent" : null;
}

const DATE_FORMAT = /\b(yyyy|yy|mm?|dd?)([./-])(yyyy|yy|mm?|dd?)\2(yyyy|yy|mm?|dd?)\b/;

/** Today in the field's format: a date control's own, the format its placeholder or hint shows ("DD/MM/YYYY"), else
 * the US one. */
export function todayFor(field: TabField, now = new Date()): string {
  const year = String(now.getFullYear());
  const parts: Record<string, string> = {
    yyyy: year, yy: year.slice(2), mm: String(now.getMonth() + 1).padStart(2, "0"), m: String(now.getMonth() + 1),
    dd: String(now.getDate()).padStart(2, "0"), d: String(now.getDate()),
  };
  if (field.kind === "date") return `${parts.yyyy}-${parts.mm}-${parts.dd}`;
  const format = DATE_FORMAT.exec(`${field.clues.placeholder} ${field.hints} ${field.label}`.toLowerCase());
  return format ? [format[1]!, format[3]!, format[4]!].map((part) => parts[part]).join(format[2]) : `${parts.mm}/${parts.dd}/${parts.yyyy}`;
}
