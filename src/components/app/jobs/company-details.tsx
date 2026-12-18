"use client";

import { useState } from "react";
import { ExternalLink } from "lucide-react";
import type { Company } from "@/lib/schemas/company";

/** A website's address as people say it: its host, without "www.". */
function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

/** Over this many characters, the text about the company shows its first lines, with "Show more". */
const LONG_ABOUT = 360;

/**
 * What BenchQ knows about a job's employer (2026-12-10): a few lines about it (what the employer's page states, else
 * the job description's "About us"), its industry, size and headquarters, whether it's a known H-1B sponsor, and its
 * website. Only what is known: nothing is looked up or guessed.
 */
export function CompanyDetails({ company, about }: { company: Company; about: string | null }) {
  const [isExpanded, setIsExpanded] = useState(false);
  const text = company.about || about;
  const size = company.size || (company.employeeBand ? `${company.employeeBand} employees` : null);
  const rows = [
    company.industry ? { label: "Industry", value: company.industry } : null,
    size ? { label: "Size", value: size } : null,
    company.headquarters ? { label: "Headquarters", value: company.headquarters } : null,
    company.h1b?.sponsorsH1b ? { label: "H-1B", value: "Known sponsor" } : null,
  ].filter((row): row is { label: string; value: string } => row !== null);
  if (!text && rows.length === 0 && !company.websiteUrl) {
    return <p className="text-sm text-[var(--color-text-3)]">BenchQ has no details about this company yet.</p>;
  }
  const isLong = Boolean(text && text.length > LONG_ABOUT);
  return (
    <div className="space-y-3 text-sm">
      {text ? (
        <div>
          <p id={`about-${company.id}`} className={`whitespace-pre-line leading-6 text-[var(--color-text-2)] ${isLong && !isExpanded ? "line-clamp-6" : ""}`}>{text}</p>
          {isLong ? (
            <button type="button" aria-expanded={isExpanded} aria-controls={`about-${company.id}`} onClick={() => setIsExpanded((now) => !now)}
              className="mt-1 rounded-[var(--radius-sm)] text-sm font-[550] text-[var(--color-primary-subtle-fg)] hover:underline">
              {isExpanded ? "Show less" : "Show more"}
            </button>
          ) : null}
        </div>
      ) : null}
      {rows.length ? (
        <dl className="space-y-2">
          {rows.map((row) => (
            <div key={row.label} className="flex items-start justify-between gap-3">
              <dt className="shrink-0 text-[var(--color-text-3)]">{row.label}</dt>
              <dd className="text-right text-[var(--color-text-2)]">{row.value}</dd>
            </div>
          ))}
        </dl>
      ) : null}
      {company.websiteUrl ? (
        <a href={company.websiteUrl} target="_blank" rel="noreferrer"
          className="inline-flex items-center gap-1.5 rounded-[var(--radius-sm)] text-[var(--color-primary-subtle-fg)] hover:underline">
          {hostOf(company.websiteUrl)}<ExternalLink size={12} aria-hidden /><span className="sr-only"> (opens in a new tab)</span>
        </a>
      ) : null}
    </div>
  );
}
