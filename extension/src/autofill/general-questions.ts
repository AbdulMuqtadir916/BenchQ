import { authorizedIn, sponsorshipIn } from "./authorization";
import { canonical } from "./text";
import type { BankEntry, TabField } from "./types";
import type { HistoryRecords } from "./resume-answers";
import type { SkillFact } from "./skills";
import { isoDate } from "./derive";

/** Undefined means ordinary matching may continue. Null reserves this question for a scoped, explicit answer. */
export function generalAnswer(field: TabField, bank: BankEntry[], history: HistoryRecords | undefined,
  company: string | null | undefined, skills: SkillFact[]): string | null | undefined {
  const label = canonical(field.label);
  const saved = (key: string) => bank.find(entry => entry.key === key)?.answer;
  const status = canonical(saved("work-auth-status") ?? "");
  if (/\b(military service|served in (?:the )?(?:military|armed forces)|veterans? preference)\b/.test(label)
    || /^(?:are you|have you been) (?:a |an? us )?veteran\b/.test(label)) return null;
  if (/\b(arrests?|arrested|pending charges|probation|expunged|sealed|pleaded|pled|deferred adjudication|juvenile)\b/.test(label)) return null;
  if (/\b(?:total compensation|total remuneration)\b/.test(label)) return null;
  if (/\bpublic trust\b/.test(canonical(saved("security-clearance") ?? "")) && /\bclearance\b/.test(label)) return null;
  const travelThreshold = /^(?:are you willing|can you|are you able) to travel up to (\d{1,3})(?: percent)?$/.exec(label);
  if (travelThreshold) {
    const max = /^(?:up to |yes,? )?(\d{1,3})\s*%$/i.exec(saved("willing-to-travel") ?? "");
    const required = Number(travelThreshold[1]);
    return required <= 100 && max && Number(max[1]) <= 100 ? (Number(max[1]) >= required ? "Yes" : "No") : null;
  }
  if (/^are you a (?:lawful |legal )?permanent resident$/.test(label))
    return /^(?:green card(?: holder)?|permanent resident|gc)$/.test(status) ? "Yes" : null;
  if (/^are you (?:eligible|authorized) to work for any employer$/.test(label))
    return /^(?:us citizen|usc|green card(?: holder)?|permanent resident|gc)$/.test(status) ? "Yes" : null;
  if (/^are you authorized to work without sponsorship$/.test(label)) {
    const auth = authorizedIn(saved("benchq:work-authorized") ?? "");
    const needs = sponsorshipIn(saved("visa-sponsorship") ?? "");
    return auth === true && needs === false ? "Yes" : auth === false ? "No" : null;
  }
  if (/^are you willing to work on a w 2 basis$/.test(label)) return /\bw[- ]?2\b/i.test(saved("employment-types") ?? "") ? "Yes" : null;
  if (/^(?:what percentage of travel are you willing to undertake|how much can you travel)$/.test(label)) {
    const travel = saved("willing-to-travel")?.trim();
    return travel && /^\d{1,3}(?:\s*[-–]\s*\d{1,3})?\s*%$/.test(travel) ? travel : null;
  }
  if (/^(?:are you available to start immediately|can you start within two weeks)$/.test(label)) {
    const start = isoDate(saved("start-date") ?? "");
    const today = new Date();
    const midnight = Date.UTC(today.getFullYear(), today.getMonth(), today.getDate());
    const notice = /^(\d+) days?$/.exec(saved("notice-period-days") ?? "")?.[1];
    const startDays = start ? (Date.parse(start) - midnight) / 86400000 : null;
    const noticeDays = notice ? Number(notice) : saved("notice-period-days") === "Immediately" ? 0 : null;
    if (startDays !== null && noticeDays !== null && noticeDays > Math.max(startDays, 0)) return null;
    const days = startDays ?? noticeDays;
    return days == null ? null : days <= (label.endsWith("immediately") ? 0 : 14) ? "Yes" : "No";
  }
  if (label === "are you currently employed") return history?.work.some(record => record.current === true) ? "Yes" : null;
  if (/^have you (?:ever )?worked (?:for|at) (?:this company|us) before$/.test(label))
    return company && history?.work.some(record => typeof record.company === "string" && canonical(record.company) === canonical(company)) ? "Yes" : null;
  if (label === "which technologies have you used") {
    if (field.kind !== "checkbox") return null;
    const matches = field.options.filter(opt => skills.some(s => [s.name, ...s.aliases].some(n => n.toLowerCase() === opt.label.trim().toLowerCase())));
    return matches.length ? matches.map(opt => opt.label).join(", ") : null;
  }
  if (/^(?:are you fluent in|can you read and write|are you bilingual|what is your sex|what time zone|is your clearance active|primary and secondary nationality|do you have a conflict of interest|were you referred by an employee)\b/.test(label)) return null;
  return undefined;
}
