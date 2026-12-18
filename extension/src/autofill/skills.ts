import type { HistoryRecords } from "./resume-answers";
import { canonical } from "./text";

export type SkillFact = {
  name: string; aliases: string[]; professional: boolean; years: number | null; professional_years: number | null;
};

const BACKEND_LANGUAGE = /^(?:(?:do you have hands on experience with (?:any of the )?programming languages? if yes )?which (?:back ?end|server side) (?:programming )?languages?(?: (?:have you used|did you use|do you use)(?: for (?:development|work))?)?|which programming languages? have you used for (?:back ?end|server side) development)$/;
const LANGUAGES = new Set(["c", "c++", "c#", "f#", "go", "java", "javascript", "typescript", "kotlin", "python", "ruby", "php", "rust", "scala", "swift", "elixir", "clojure", "perl"]);
const BACKEND = /\b(?:back[- ]?end|server[- ]side|(?:rest|http|web) apis?)\b/i;

/** A scoped activity needs a language linked to the backend work in the same statement or project. */
export function backendLanguages(label: string, history: HistoryRecords | undefined, skills: SkillFact[]): string[] | undefined {
  if (!BACKEND_LANGUAGE.test(canonical(label))) return undefined;
  const projects = history?.projects ?? [];
  const bullets = [...(history?.work ?? []), ...projects].flatMap(entry => Array.isArray(entry.bullets)
    ? entry.bullets.filter((bullet): bullet is string => typeof bullet === "string") : []);
  return skills.filter(fact => {
    if (!LANGUAGES.has(fact.name.toLowerCase())) return false;
    const aliases = [fact.name, ...fact.aliases].map(alias => alias.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
    const byLanguage = new RegExp(`\\b(?:with|using|in) (?:${aliases})(?![\\w+#])`, "i");
    const technology = new RegExp(`(?:^|[,;/]\\s*)(?:${aliases})\\s*(?:$|[,;/])`, "i");
    return bullets.some(bullet => /^(?:built|developed|implemented|maintained|wrote|designed)\b/i.test(bullet)
      && !/\b(?:not|no|without|frontend|front end|client side)\b/i.test(bullet)
      && BACKEND.test(bullet) && byLanguage.test(bullet))
      || projects.some(project => typeof project.name === "string" && BACKEND.test(project.name)
        && !/\b(?:frontend|front end|client side|full stack)\b/i.test(project.name)
        && typeof project.technologies === "string" && technology.test(project.technologies));
  }).map(fact => fact.name);
}

/** Match whole questions and preserve punctuation in skill names, including C++, C# and .NET. */
export function skillAnswer(label: string, facts: SkillFact[]): string | null | undefined {
  const question = label.trim().replace(/[?*:\s]+$/, "").toLowerCase();
  const test = /^(?:do you have|have you had) (?:(at least|more than|over) (\d+(?:\.\d+)?) years? of )?(professional |production )?experience (?:with|in|using) (.+)$/.exec(question);
  const years = /^(?:how many years of|years of) (professional |production )?experience(?: do you have)? (?:with|in|using) (.+?)(?: do you have)?$/.exec(question);
  const used = /^have you (?:used|worked with) (.+)$/.exec(question);
  if (!test && !years && !used) return undefined;
  const name = (test?.[4] ?? years?.[2] ?? used?.[1])!;
  const scope = test?.[3] ?? years?.[1];
  const matching = (wording: string) => facts.filter(skill => [skill.name, ...skill.aliases].some(alias => alias.toLowerCase() === wording));
  const matches = matching(name);
  if (matches.length !== 1) {
    if (matches.length || years || test?.[1] || scope || /\b(?:not|without|except)\b/.test(name)) return null;
    const and = /\s+and\s+/.test(name);
    const or = /\s+or\s+/.test(name);
    if (and === or) return null;
    const clauses = name.split(and ? /\s+and\s+/ : /\s+or\s+/);
    if (clauses.length > 5 || clauses.some(clause => !/^[a-z0-9.+# -]+$/i.test(clause))) return null;
    return (and ? clauses.every(clause => matching(clause).length === 1)
      : clauses.some(clause => matching(clause).length === 1)) ? "Yes" : null;
  }
  const fact = matches[0]!;
  if (scope === "production " || (scope && !fact.professional)) return null;
  const duration = scope ? fact.professional_years : fact.years;
  if (years) return duration == null ? null : String(duration);
  if (!test?.[1]) return "Yes";
  if (duration == null) return null;
  const enough = test[1] === "at least" ? duration >= Number(test[2]) : duration > Number(test[2]);
  return enough ? "Yes" : null;
}
