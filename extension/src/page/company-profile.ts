import type { CompanyProfile } from "../autofill/types";
import { collapse } from "./labels";

/**
 * What a job's page states about its employer (2026-12-10): from its structured data only (the JobPosting's
 * hiringOrganization, an Organization record with the employer's name, the posting's industry), so nothing is guessed
 * from the page's text and nothing is looked up. Its website, a few lines about it, its industry, size and
 * headquarters, each only when stated. Runs in the page, so it must not import shared runtime code.
 */
type JsonRecord = Record<string, unknown>;

/** The lengths BenchQ keeps (backend/applications/postings.py COMPANY_PROFILE). */
const LIMITS = { about: 2000, industry: 120, size: 60, headquarters: 200 };
/** Profiles and job boards, not the employer's own website. */
const ELSEWHERE = /(?:^|\.)(?:linkedin|twitter|x|facebook|instagram|youtube|glassdoor|crunchbase|wikipedia|github|indeed|greenhouse|lever|ashbyhq|myworkdayjobs|workday|smartrecruiters|icims|jobvite|workable|bamboohr|taleo|oraclecloud|google|apple)\.[a-z.]+$/i;
const ORGANIZATION = /^(?:https?:\/\/schema\.org\/)?(?:Organization|Corporation|LocalBusiness|NGO|EducationalOrganization|GovernmentOrganization|MedicalOrganization|NewsMediaOrganization|SportsOrganization)$/;

/** Text from structured data: its HTML tags dropped, its entities read, its spaces tidied, cut to `limit`. */
function plain(value: unknown, limit: number): string | undefined {
  if (typeof value !== "string") return undefined;
  const area = document.createElement("textarea");
  area.innerHTML = value.replace(/<(?:br|\/p|\/li|\/div)\b[^>]*>/gi, " ").replace(/<[^>]+>/g, " ");
  const text = collapse(area.value);
  return text ? text.slice(0, limit).trim() : undefined;
}

const named = (value: unknown) => (typeof value === "string" ? value : (value as JsonRecord | null)?.name);
const isOrganization = (record: JsonRecord) =>
  (Array.isArray(record["@type"]) ? record["@type"] : [record["@type"]]).some((type) => typeof type === "string" && ORGANIZATION.test(type));

/** The employer's own website: its `url`, else a `sameAs` that isn't a profile on another site. */
function websiteOf(records: JsonRecord[]): string | undefined {
  const links = records.flatMap((record) => [record.url, ...(Array.isArray(record.sameAs) ? record.sameAs : [record.sameAs])]);
  for (const link of links) {
    if (typeof link !== "string") continue;
    try {
      const url = new URL(link.trim());
      if (/^https?:$/.test(url.protocol) && url.hostname.includes(".") && !ELSEWHERE.test(url.hostname) && url.href.length <= 2048) return url.href;
    } catch {
      // Not a link.
    }
  }
  return undefined;
}

/** "1,001–5,000 employees" or "250 employees", from a number or a QuantitativeValue. */
function sizeOf(value: unknown): string | undefined {
  const count = (number: unknown) => (typeof number === "number" && number > 0 ? number.toLocaleString("en-US")
    : typeof number === "string" && /^\d[\d,]*$/.test(number.trim()) ? Number(number.replace(/,/g, "")).toLocaleString("en-US") : undefined);
  const record = value as JsonRecord | null;
  const exact = count(value) ?? count(record?.value);
  const [low, high] = [count(record?.minValue), count(record?.maxValue)];
  const size = exact ? `${exact} employees` : low && high ? `${low}–${high} employees` : low ? `${low}+ employees` : undefined;
  return size?.slice(0, LIMITS.size);
}

/** "Austin, TX, United States" from a PostalAddress, or the address as written. */
function placeOf(value: unknown): string | undefined {
  if (typeof value === "string") return plain(value, LIMITS.headquarters);
  const address = value as JsonRecord | null;
  if (!address || typeof address !== "object") return undefined;
  const parts = [address.addressLocality, address.addressRegion, named(address.addressCountry)].map((part) => plain(part, 80)).filter(Boolean);
  return parts.length ? parts.join(", ").slice(0, LIMITS.headquarters) : undefined;
}

/** The employer's facts its page states: `posting` is the page's JobPosting (or none), `records` every structured
 * record on the page, `company` the employer's name as read. Undefined when the page states none. */
export function companyProfileOf(posting: JsonRecord | undefined, records: JsonRecord[], company: string): CompanyProfile | undefined {
  const employer = posting?.hiringOrganization;
  const name = collapse(company).toLowerCase();
  const organizations = [
    ...(employer && typeof employer === "object" && !Array.isArray(employer) ? [employer as JsonRecord] : []),
    ...records.filter((record) => record !== employer && isOrganization(record) && name
      && collapse(String(named(record) ?? "")).toLowerCase() === name),
  ];
  const first = <T>(read: (record: JsonRecord) => T | undefined) => organizations.map(read).find((value) => value !== undefined);
  const profile: CompanyProfile = {
    website: websiteOf(organizations),
    about: first((record) => {
      const about = plain(record.description, LIMITS.about);
      return about && about.length >= 40 ? about : undefined;
    }),
    industry: plain(named(posting?.industry), LIMITS.industry) ?? first((record) => plain(named(record.industry), LIMITS.industry)),
    size: first((record) => sizeOf(record.numberOfEmployees)),
    headquarters: first((record) => placeOf(record.address)),
  };
  const stated = Object.fromEntries(Object.entries(profile).filter(([, value]) => value)) as CompanyProfile;
  return Object.keys(stated).length ? stated : undefined;
}
