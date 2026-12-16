export type SkillFact = {
  name: string; aliases: string[]; professional: boolean; years: number | null; professional_years: number | null;
};

/** Match whole questions and preserve punctuation in skill names, including C++, C# and .NET. */
export function skillAnswer(label: string, facts: SkillFact[]): string | null | undefined {
  const question = label.trim().replace(/[?*:\s]+$/, "").toLowerCase();
  const test = /^(?:do you have|have you had) (?:(at least|more than|over) (\d+(?:\.\d+)?) years? of )?(professional |production )?experience (?:with|in|using) (.+)$/.exec(question);
  const years = /^(?:how many years of|years of) (professional |production )?experience (?:with|in|using) (.+?)(?: do you have)?$/.exec(question);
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
