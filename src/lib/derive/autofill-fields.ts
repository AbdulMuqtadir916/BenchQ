import { z } from "zod";
import countryCodes from "../data/autofill-country-codes.json";
import { normalizeProfileLink } from "../resume-doc/profile-link";
import type { AutofillAnswerType } from "../schemas/resume-autofill";
import { parseDraft, type Parsed } from "./autofill";
import { ANSWER_SUGGESTIONS } from "./autofill-view";

const territories = new Intl.DisplayNames(["en"], { type: "region" });
export const COUNTRIES = countryCodes.map(code => ({ code, name: territories.of(code) ?? code }))
  .sort((left, right) => left.name.localeCompare(right.name, "en"));

const countries = COUNTRIES.map(({ name }) => name);
const supported = typeof Intl.supportedValuesOf === "function";
const currencyNames = new Intl.DisplayNames(["en"], { type: "currency" });
const currencies = supported ? Intl.supportedValuesOf("currency").map(value => ({
  value, label: `${value} · ${currencyNames.of(value) ?? value}`,
})) : ANSWER_SUGGESTIONS["salary-currency"]!.map(value => ({ value, label: value }));

const CHOICES: Record<string, readonly string[]> = {
  ...ANSWER_SUGGESTIONS,
  nationality: countries,
  "office-days": ["0","1","2","3","4","5","6","7"],
  "time-zone": Intl.supportedValuesOf("timeZone"),
  "preferred-zones": Intl.supportedValuesOf("timeZone"),
  "countries-to-work": countries,
  languages: ["Arabic", "Bengali", "Chinese", "English", "French", "German", "Gujarati", "Hindi", "Italian", "Japanese",
    "Kannada", "Korean", "Malayalam", "Marathi", "Portuguese", "Punjabi", "Russian", "Spanish", "Tamil", "Telugu", "Urdu"],
  "employment-types": ["Full-time", "Part-time", "Contract", "Internship", "Temporary", "C2C", "W2", "1099"],
  "phone-type": ["Mobile", "Home", "Work", "Other"],
};

/** Military service is BenchQ's own question since 2026-12-10 (`military-service`); a version saved before then may still
 * hold the question a BDE added in these words, which takes the same choices. */
const MILITARY_SERVICE_QUESTION = "what is your military service status";

export function answerChoices(key: string | null | undefined, type: AutofillAnswerType | null, question?: string) {
  if (!key && question?.trim().toLowerCase().replace(/\?$/, "") === MILITARY_SERVICE_QUESTION) {
    return CHOICES["military-service"]!.map(value => ({ value, label: value }));
  }
  if (type === "boolean") return [{ value: "yes", label: "Yes" }, { value: "no", label: "No" }];
  if (key === "salary-currency") return currencies;
  if (key === "notice-period-days") {
    return [0, 7, 14, 30, 45, 60, 90].map(days => ({ value: String(days), label: days ? `${days} days` : "Immediate" }));
  }
  return key ? CHOICES[key]?.map(value => ({ value, label: value })) : undefined;
}

const EMAIL = z.email().max(254);
const GITHUB_RESERVED = new Set(["login", "join", "signup", "search", "topics", "explore", "marketplace", "settings", "notifications",
  "organizations", "features", "pricing", "about", "enterprise", "security", "sponsors", "trending", "collections"]);

export function parseFieldDraft(draft: string, type: AutofillAnswerType | null, key?: string | null): Parsed {
  const value = draft.trim();
  if (key === "email") return EMAIL.safeParse(value).success ? { answer: value } : { error: "Enter a single email address." };
  if (key === "linkedin-url" || key === "github-url") {
    const linkedin = key === "linkedin-url";
    const message = linkedin ? "Enter a LinkedIn profile URL, such as linkedin.com/in/name." : "Enter a GitHub profile URL, such as github.com/name.";
    const link = normalizeProfileLink(value);
    if (!link) return { error: message };
    const url = new URL(link);
    if (url.username || url.password || url.port) return { error: message };
    const isProfile = linkedin
      ? /^(?:[a-z]{2,3}\.)?linkedin\.com$/i.test(url.hostname) && /^\/in\/[\w%-]+\/?$/i.test(url.pathname)
      : /^(?:www\.)?github\.com$/i.test(url.hostname) && /^\/[a-z\d](?:[a-z\d-]{0,37}[a-z\d])?\/?$/i.test(url.pathname)
        && !GITHUB_RESERVED.has(url.pathname.split("/")[1]!.toLowerCase());
    if (!isProfile) return { error: message };
    return { answer: link };
  }
  return parseDraft(draft, type);
}
