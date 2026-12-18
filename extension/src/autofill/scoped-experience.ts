import type { HistoryRecords } from "./resume-answers";

const ETL = String.raw`(?:ETL|extract,? transform,? (?:and )?load)`;
const QUALIFIERS = String.raw`((?:(?:large[- ]scale|production) )*)`;
const ETL_QUESTION = new RegExp(
  String.raw`^(?:(?:do you have|have you had) )?(?:(at least|more than|over) (\d+(?:\.\d+)?)|(\d+(?:\.\d+)?)\+) (years?|months?) of experience (?:working )?(?:with|in|using) ${QUALIFIERS}${ETL}(?: systems?)?` +
  String.raw`(?: \(implementation, strategy, and maintenance\), building clean, maintainable code and systems(?: \([\w.+# -]+ preferred\))?)?( in (?:a )?production(?: environment)?)?[.?!]*$`, "i",
);
const ETL_BULLET = new RegExp(
  String.raw`^(?:built|implemented|maintained|operated|managed|developed)(?: and (?:built|implemented|maintained|operated|managed|developed))? ${QUALIFIERS}${ETL}(?: systems?| pipelines?)?( in (?:a )?production(?: environment)?)? from (\d{4}-\d{2}) through (\d{4}-\d{2})\.?$`, "i",
);

function monthIndex(value: string): number {
  const year = Number(value.slice(0, 4));
  const month = Number(value.slice(5));
  return year && month >= 1 && month <= 12 ? year * 12 + month - 1 : NaN;
}

function coveredMonths(intervals: [number, number][]): number {
  let months = 0;
  let coveredUntil = -Infinity;
  for (const [start, end] of intervals.sort(([a], [b]) => a - b)) {
    months += Math.max(0, end - Math.max(start, coveredUntil));
    coveredUntil = Math.max(coveredUntil, end);
  }
  return months;
}

/** Dated professional activity supports a minimum, not a complete history. The scope and dates must belong to the
 * same explicit statement. A job's outer dates or adjacent bullets can't establish that association. */
export function scopedExperienceAnswer(label: string, work: HistoryRecords["work"]): "Yes" | null | undefined {
  const question = ETL_QUESTION.exec(label.trim());
  if (!question) return undefined;
  const [, comparison, minimum, plusMinimum, unit, qualifiers = "", production] = question;
  const requiresProduction = Boolean(production) || /\bproduction\b/i.test(qualifiers);
  const requiresScale = /\blarge[- ]scale\b/i.test(qualifiers);
  const threshold = Number(minimum ?? plusMinimum) * (unit?.toLowerCase().startsWith("year") ? 12 : 1);
  const today = new Date();
  const thisMonth = today.getFullYear() * 12 + today.getMonth();
  const intervals: [number, number][] = [];
  for (const { bullets } of work) {
    if (!Array.isArray(bullets)) continue;
    for (const bullet of bullets) {
      const statement = typeof bullet === "string" ? ETL_BULLET.exec(bullet.trim()) : null;
      if (!statement) continue;
      const [, scope = "", ranInProduction, first, last] = statement;
      if (requiresProduction && !ranInProduction && !/\bproduction\b/i.test(scope)) continue;
      if (requiresScale && !/\blarge[- ]scale\b/i.test(scope)) continue;
      const start = monthIndex(first!);
      const end = monthIndex(last!);
      // “From … through …” includes both months. The current and future months can't prove completed work.
      if (end >= start && end < thisMonth) intervals.push([start, end + 1]);
    }
  }
  const months = coveredMonths(intervals);
  const strict = comparison !== undefined && comparison.toLowerCase() !== "at least";
  return threshold > 0 && (strict ? months > threshold : months >= threshold) ? "Yes" : null;
}
