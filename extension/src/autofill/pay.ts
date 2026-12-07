import type { EngineFieldType } from "../engine/field-types";
import { normalize } from "./text";

/** Pay comes hourly or yearly, and BenchQ never converts one into the other: a C2C rate isn't a salary. */

type Unit = "hourly" | "yearly" | "monthly";

const PAY = new Set<EngineFieldType>(["salary-expectation", "current-pay", "pay-rate", "floor-rate"]);
const HOURLY = /\b(per hour|hourly|an hour|hr|hrs|ph|p h)\b/;
const YEARLY = /\b(per year|per annum|annual|annually|yearly|yr|pa|p a|lpa|ctc|package)\b/;
const AMOUNT = /(\d[\d,]*(?:\.\d+)?)\s*(k)?\b/i;

function unitIn(text: string): Unit | null {
  if (/\b(monthly|per month|a month|mo)\b/.test(text)) return "monthly";
  if (HOURLY.test(text)) return "hourly";
  return YEARLY.test(text) ? "yearly" : null;
}

/** What a saved answer says, else its size: an hourly rate never runs to thousands. */
function answerUnit(answer: string): Unit | null {
  const said = unitIn(normalize(answer));
  if (said) return said;
  const [, digits, thousands] = AMOUNT.exec(answer) ?? [];
  if (!digits) return null;
  const amount = Number(digits.replace(/,/g, "")) * (thousands ? 1000 : 1);
  if (!Number.isFinite(amount) || amount <= 0) return null;
  return amount >= 1000 ? "yearly" : "hourly";
}

/** What a field's label says, else what its kind usually means: a rate is hourly, a salary yearly. */
function fieldUnit(type: EngineFieldType, label: string, statedOnly: boolean): Unit | null {
  const words = normalize(label);
  const said = unitIn(words);
  if (said || statedOnly) return said;
  if (type === "pay-rate" || type === "floor-rate") return "hourly";
  return /\b(salary|ctc|package)\b/.test(words) ? "yearly" : null;
}

const TOTAL_PAY = /\b(total (compensation|comp|pay|package|rewards|remuneration)|on[ -]target earnings|ote)\b/i;

/** Why a saved pay answer can't go into this field, or null when it can. `statedOnly` goes by a unit the label states,
 * for an answer saved for this very question: the BDE's "$85/hr" for "Expected salary" is what they meant to give. */
/** A pay answer saved as a bare number ("120000") is in the candidate's saved salary currency, else US dollars: the
 * candidates are paid in the US. A form asking another currency gets it for review, never converted (the second
 * review's verified bugs, 2026-12-04). */
const BARE_AMOUNT = /^[\d,.]+\s*k?$/i;

export function payUnitClash(type: EngineFieldType | null, label: string, answer: string, statedOnly = false, savedCurrency: string | null = null): string | null {
  if (!type || !PAY.has(type)) return null;
  const currency = (text: string) => {
    const code = /\b(USD|EUR|GBP|CAD|AUD|INR)\b/i.exec(text)?.[1]?.toUpperCase();
    return code ?? (text.includes("€") ? "EUR" : text.includes("£") ? "GBP" : text.includes("₹") ? "INR" : text.includes("$") ? "USD" : null);
  };
  // Total compensation counts bonus and equity too: a saved base pay doesn't answer it, unless the BDE saved this very
  // question's answer (plan v4, PR 2).
  if (!statedOnly && TOTAL_PAY.test(label) && !TOTAL_PAY.test(answer)) return "This field asks for total compensation, and the saved answer is base pay.";
  const requested = currency(label);
  const supplied = currency(answer) ?? (BARE_AMOUNT.test(answer.trim()) ? currency(savedCurrency ?? "") ?? "USD" : null);
  if (requested && supplied && requested !== supplied) return "The form and saved answer use different currencies.";
  const [wanted, saved] = [fieldUnit(type, label, statedOnly), answerUnit(answer)];
  return wanted && saved && wanted !== saved ? `This field asks for ${wanted} pay, and the saved answer is ${saved}.` : null;
}
