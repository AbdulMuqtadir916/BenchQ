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
  const matches = facts.filter(skill => [skill.name, ...skill.aliases].some(alias => alias.toLowerCase() === name));
  if (matches.length !== 1) return null;
  const fact = matches[0]!;
  const scope = test?.[3] ?? years?.[1];
  if (scope === "production " || (scope && !fact.professional)) return null;
  const duration = scope ? fact.professional_years : fact.years;
  if (years) return duration == null ? null : String(duration);
  if (!test?.[1]) return "Yes";
  if (duration == null) return null;
  const enough = test[1] === "at least" ? duration >= Number(test[2]) : duration > Number(test[2]);
  return enough ? "Yes" : null;
}
