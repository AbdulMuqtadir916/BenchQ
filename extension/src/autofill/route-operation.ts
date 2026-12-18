import type { RouteMatch } from "../api";
import type { BankEntry, TabField } from "./types";

type Unit = NonNullable<RouteMatch["unit"]>;
const SCALE: Record<Unit, number> = { years: 12, months: 1, days: 1, weeks: 7, hours: 1 };
const GROUP: Record<Unit, string> = { years: "experience", months: "experience", days: "notice", weeks: "notice", hours: "hours" };
const SOURCE_UNIT: Record<string, Unit> = { "years-experience": "years", "notice-period-days": "days", "hours-per-week": "hours" };
const WORD_NUMBERS: Record<string, number> = {
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  twelve: 12, fifteen: 15, twenty: 20, thirty: 30, sixty: 60, ninety: 90,
};
const RELATION = {
  "at least": "gte", "minimum of": "gte", "no less than": "gte", "more than": "gt", over: "gt",
  "at most": "lte", "no more than": "lte", "up to": "lte", within: "lte", "less than": "lt", under: "lt", exactly: "eq",
} as const;
const COMPARISON = new RegExp(
  String.raw`\b(${Object.keys(RELATION).join("|")})\s+(\d+(?:\.\d+)?|${Object.keys(WORD_NUMBERS).join("|")})\s+(years?|months?|days?|weeks?|hours?)\b`, "gi",
);
const TOTAL = /^(?:(?:do you have|have you had) )?(.+?) (?:of )?(?:(?:overall|total|professional|work) )?experience[?.]*$/i;
const HOURS = /^(?:can you work|are you available to work|are you able to work) (.+?) (?:per|a|each) week[?.]*$/i;
const NUMERIC_RANGE = /^(?:between (\d+(?:\.\d+)?) and (\d+(?:\.\d+)?)|(\d+(?:\.\d+)?)\s*[–-]\s*(\d+(?:\.\d+)?)) (years?|months?|hours?)$/i;
const MINIMUM_PLUS = /^(\d+(?:\.\d+)?)\+ (years?|months?|hours?)$/i;
const RELATIVE = /\b(?:not|never|except|unless|without|excluding|less than|more than|at least|at most|minimum|maximum|within|past|spent|tenure)\b/i;
const SCOPED = /\b(?:experience (?:in|with|using|at|as|on)|years? (?:in|with|at|as)|this (?:industry|role|field)|current (?:employer|company|position|role)|hands.on|production)\b/i;
const YES_NO = /^(?:yes|no)$/i;

function evidenceOf(entry: BankEntry, unit: Unit) {
  if (unit === "days" && /^Immediately$/i.test(entry.answer)) return { min: 0, max: 0 };
  const numeric = /^(\d+(?:\.\d+)?)(\+)?(?:\s*[-–]\s*(\d+(?:\.\d+)?))?(?:\s*(years?|months?|days?|weeks?|hours?))?$/i.exec(entry.answer.trim());
  if (!numeric) return null;
  const written = numeric[4] ? (numeric[4].toLowerCase().replace(/s?$/, "s") as Unit) : unit;
  if (GROUP[written] !== GROUP[unit]) return null;
  const min = Number(numeric[1]) * SCALE[written];
  const max = numeric[2] || entry.mayBeRoundedDown ? Infinity : Number(numeric[3] ?? numeric[1]) * SCALE[written];
  return Number.isFinite(min) && min <= max ? { min, max } : null;
}

function compares(min: number, max: number, op: string, value: number): boolean | null {
  switch (op) {
    case "gte": return min >= value ? true : max < value ? false : null;
    case "gt": return min > value ? true : max <= value ? false : null;
    case "lte": return max <= value ? true : min > value ? false : null;
    case "lt": return max < value ? true : min >= value ? false : null;
    case "eq": return min === max && min === value ? true : value < min || value > max ? false : null;
    default: return null;
  }
}

/** Resolve short, unscoped thresholds from the same local bounds used by routed comparisons. A lower-bound résumé
 * total can prove a minimum but cannot prove that the candidate falls short of one. */
export function numericRequirement(label: string, entry: BankEntry | undefined, unit: "years" | "hours"): boolean | null | undefined {
  const question = (unit === "years" ? TOTAL : HOURS).exec(label.trim());
  if (!question || !question[1]) return undefined;
  const wording = question[1];
  const evidence = entry ? evidenceOf(entry, unit) : null;
  const reading = (word: string | undefined) => word?.toLowerCase().replace(/s?$/, "s") as Unit | undefined;
  const range = NUMERIC_RANGE.exec(wording);
  if (range) {
    const written = reading(range[5]);
    if (!written || GROUP[written] !== GROUP[unit] || !evidence) return null;
    const min = Number(range[1] ?? range[3]) * SCALE[written];
    const max = Number(range[2] ?? range[4]) * SCALE[written];
    if (min > max) return null;
    return evidence.min >= min && evidence.max <= max ? true : evidence.max < min || evidence.min > max ? false : null;
  }
  const plus = MINIMUM_PLUS.exec(wording);
  const match = [...wording.matchAll(COMPARISON)].find(item => item[0] === wording);
  if (!plus && !match) return undefined;
  const written = reading(plus?.[2] ?? match?.[3]);
  if (!written || GROUP[written] !== GROUP[unit] || !evidence) return null;
  const amount = (plus?.[1] ?? match?.[2] ?? "").toLowerCase();
  const operation = plus ? "gte" : RELATION[match?.[1]?.toLowerCase() as keyof typeof RELATION];
  return compares(evidence.min, evidence.max, operation, (WORD_NUMBERS[amount] ?? Number(amount)) * SCALE[written]);
}

/** Apply a classification to local evidence only after checking the original wording and control. */
export function routedAnswer(field: TabField, entry: BankEntry, route: RouteMatch): BankEntry | null {
  const label = field.label;
  const operation = route.operation;
  if (!operation) return entry; // Legacy eight-key response.
  if (route.review) return operation === "identity" ? entry : null;
  const binary = field.options.length === 2 && field.options.every(({ label }) => YES_NO.test(label.trim()));
  const choice = field.kind === "select" || field.kind === "radio" || field.kind === "combobox";
  const unit = SOURCE_UNIT[route.key];
  if (route.key === "years-experience" && SCOPED.test(label)) return null;
  if (route.key === "visa-sponsorship") {
    const now = /\b(?:currently|right now|at this time|presently|today)\b/i.test(label);
    const both = /\b(?:now or|currently or|future)\b/i.test(label);
    if ((now && !both && route.scope !== "now") || (both && route.scope !== "now_or_future")
      || /\b(?:not|never|without|in the future only)\b/i.test(label)) return null;
    return (binary || !choice && field.kind !== "number") ? entry : null;
  }
  if (operation === "identity" || operation === "range_match") {
    if (RELATIVE.test(label) || binary && !YES_NO.test(entry.answer.trim())) return null;
    if (YES_NO.test(entry.answer.trim()) && /^(?:please )?(?:what|when|where|how many|describe)\b/i.test(label)) return null;
    if (operation === "range_match" && (!unit || !choice || !evidenceOf(entry, unit)
      || !/^\d+(?:\.\d+)?(?:\s*\w+)?$/.test(entry.answer) || entry.mayBeRoundedDown)) return null;
    if (unit) {
      const evidence = evidenceOf(entry, unit);
      if (!evidence || evidence.min !== evidence.max) return null;
      const asked = /\b(years?|months?|days?|weeks?|hours?)\b/i.exec(label)?.[1]?.toLowerCase().replace(/s?$/, "s") as Unit | undefined;
      if (asked && GROUP[asked] !== GROUP[unit]) return null;
      if (asked && asked !== unit) {
        const value = evidence.min / SCALE[asked];
        if (!Number.isInteger(value)) return null;
        return { ...entry, answer: String(value) };
      }
      if (field.kind === "number") return { ...entry, answer: String(evidence.min / SCALE[unit]) };
    }
    return entry;
  }
  if (!unit || !route.unit || GROUP[route.unit] !== GROUP[unit] || !Number.isFinite(route.threshold)
    || choice && !binary || field.kind === "number"
    || /\b(?:not|never|except|unless|without|excluding)\b/i.test(label.replace(/\bno (?:more|less) than\b/gi, ""))) return null;
  const found = [...label.matchAll(COMPARISON)];
  // The model may express an unrecognized paraphrase, but cannot choose a threshold unsupported by the label.
  const match = found.length === 1 ? found[0] : undefined;
  const relation = match?.[1]?.toLowerCase() as keyof typeof RELATION | undefined;
  const amount = match?.[2]?.toLowerCase();
  const spokenUnit = match?.[3]?.toLowerCase().replace(/s?$/, "s");
  const threshold = amount === undefined ? NaN : WORD_NUMBERS[amount] ?? Number(amount);
  if (!relation || RELATION[relation] !== operation || threshold !== route.threshold || spokenUnit !== route.unit) return null;
  const evidence = evidenceOf(entry, unit);
  if (!evidence) return null;
  const answer = compares(evidence.min, evidence.max, operation, threshold * SCALE[route.unit]);
  return answer === null ? null : { ...entry, answer: answer ? "Yes" : "No" };
}
