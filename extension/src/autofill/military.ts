import { polarity } from "./polarity";
import { canonical } from "./text";
import type { FieldOption } from "./types";

/** Labels that can ask either thing, protected-veteran status or military service: "Veteran status", "Veteran",
 * "Military/Veteran status" (2026-12-10). */
const SHORT_VETERAN = /^(?:(?:if you are based in the us )?what is your )?(?:military (?:or |and )?)?veteran(?: (?:or |and )?military)?(?: status)?$/;

export const ambiguousVeteranLabel = (label: string) => SHORT_VETERAN.test(canonical(label));

export const hasMilitaryOptions = (options: readonly FieldOption[]) =>
  options.some(({ label }) => !/\bprotected veteran\b/.test(canonical(label)) && militaryWordings(label) !== undefined);

/** Service history is independent of protected-veteran status, family affiliation and hiring preference. */
export function asksMilitaryService(label: string): boolean {
  const words = canonical(label);
  if (/\b(?:protected|preference|spouse|dependent|family|discharge)\b/.test(words)) return false;
  return /^(?:(?:what is|select|indicate) your )?military (?:service )?status$|^military service$|^(?:are you a veteran )?have you (?:ever )?served (?:in )?(?:any branch of )?(?:the )?(?:military|armed forces)$|^are you (?:a )?veteran$/.test(words);
}

const STATUS_WORDINGS = [
  ["no military service", "never served", "never served in the military", "never served in the armed forces",
    "i have never served", "i have never served in the military", "i have never served in the armed forces"],
  ["active reserve", "active reservist"],
  ["inactive reserve", "inactive reservist"],
  ["retired reserve", "retired reservist"],
  ["active duty", "currently on active duty", "i am on active duty"],
  ["retired military", "military retiree"],
  ["veteran", "former service member", "unspecified veteran"],
  ["retired"],
  ["vietnam era veteran"],
  ["vietnam veteran and other protected veteran"],
  // U.S. DOL VETS-4212 calls active-duty wartime or campaign-badge veterans “other protected veterans”.
  ["other protected veteran", "active duty wartime or campaign badge veteran"],
];

export const isCampaignBadgeVeteran = (answer: string) => militaryWordings(answer)?.[0] === "other protected veteran";
export const declinesMilitaryService = (answer: string) => /^(?:i dont wish to answer|prefer not to disclose|decline to self identify)$/.test(canonical(answer));

/** Exact or explicitly equivalent labels only. A reserve answer never establishes a subtype. */
export function militaryWordings(value: string): string[] | undefined {
  const saved = canonical(value);
  return STATUS_WORDINGS.find(group => group.includes(saved));
}

const DECLINE = /\b(?:decline|prefer not|dont wish|do not wish|do not want|choose not|rather not)\b/;
/** An option about protected-veteran status (VEVRAA), as against military service. */
const PROTECTED_OPTION = /\b(?:protected veterans?|veteran classifications?|(?:disabled|recently separated|armed forces service medal|campaign badge) veterans?)\b/;
const PROTECTED_CLASS = /^(?:(?:i am |im )?(?:a |an )?(?:protected|disabled|recently separated|active duty wartime or campaign badge|armed forces service medal|other protected) veteran)$/;
const SERVING = new Set(["active duty", "active reserve", "inactive reserve"]);

export const isDeclineLabel = (label: string) => DECLINE.test(canonical(label));
export const isProtectedOption = (label: string) => PROTECTED_OPTION.test(canonical(label));

/** Whether a saved protected-veteran answer says the candidate is one (`yes`) or isn't (`no`); a decline says neither. */
export function protectedSign(answer: string): "yes" | "no" | null {
  if (isDeclineLabel(answer) || declinesMilitaryService(answer)) return null;
  return polarity(answer) ?? (PROTECTED_CLASS.test(canonical(answer)) ? "yes" : null);
}

/** Whether a saved military status says the candidate served (`yes`) or never did (`no`). Asked "Are you a veteran?"
 * (`asksVeteran`), serving now on active duty or in the reserves says neither: that service hasn't ended. */
export function servedSign(answer: string, asksVeteran: boolean): "yes" | "no" | null {
  const status = militaryWordings(answer)?.[0];
  if (status === undefined) return null;
  if (status === "no military service") return "no";
  return asksVeteran && SERVING.has(status) ? null : "yes";
}

/** The Yes and No of a list that offers only those and perhaps a decline, none of them about protected status. */
export function yesNoOptions(options: readonly FieldOption[]): { yes: FieldOption; no: FieldOption; decline?: FieldOption } | null {
  const yes = options.filter(({ label }) => polarity(label) === "yes");
  const no = options.filter(({ label }) => polarity(label) === "no");
  const declines = options.filter(({ label }) => isDeclineLabel(label));
  if (yes.length !== 1 || no.length !== 1 || declines.length > 1 || options.length !== 2 + declines.length
    || options.some(({ label }) => isProtectedOption(label))) return null;
  return { yes: yes[0]!, no: no[0]!, ...(declines[0] ? { decline: declines[0] } : {}) };
}
