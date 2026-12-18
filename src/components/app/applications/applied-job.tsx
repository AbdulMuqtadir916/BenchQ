"use client";

import { Building2 } from "lucide-react";
import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { ErrorState } from "@/components/app/error-state";
import { CompanyDetails } from "@/components/app/jobs/company-details";
import { JobDescription } from "@/components/app/jobs/job-description";
import { isNotFoundError } from "@/lib/api/client";
import { describeJob, splitAboutCompany } from "@/lib/format/job-description";
import type { Job } from "@/lib/schemas/job";

/** The applied job as its query has it: loading, failed (not found apart), or the job. */
export type AppliedJobState = { job: Job | undefined; isLoading: boolean; error: Error | null; onRetry: () => void };

/** The job's description less its part about the employer, which the company's card shows (2026-12-10). */
function splitJob(job: Job) {
  return splitAboutCompany(describeJob(job.description), job.company.name);
}

function Loading({ label }: { label: string }) {
  return (
    <div role="status" aria-busy="true" aria-label={label} className="space-y-2">
      <Skeleton className="h-3 w-3/4" />
      <Skeleton className="h-3 w-full" />
      <Skeleton className="h-3 w-5/6" />
    </div>
  );
}

/** The applied job's description (2026-12-10), laid out as the job's own page lays it out. */
export function AppliedJobDescription({ state }: { state: AppliedJobState }) {
  const { job, isLoading, error, onRetry } = state;
  const body = isLoading ? <Loading label="Loading the job description" />
    : error && !isNotFoundError(error) ? <ErrorState error={error} onRetry={onRetry} />
      : !job ? <p className="text-sm text-[var(--color-text-3)]">BenchQ no longer has this job, so its description can&apos;t be shown.</p>
        : !job.description.trim() ? <p className="text-sm text-[var(--color-text-3)]">This job has no description.</p>
          : <JobDescription blocks={splitJob(job).rest} />;
  return (
    <Card>
      <h2 className="mb-4 text-h3 text-[var(--color-text)]">Job description</h2>
      {body}
    </Card>
  );
}

/** What BenchQ knows about the applied job's employer (2026-12-10): the employer's page's facts, else the description's
 * "About us". `companyName`: the name the application was made under, for while the job loads or when it's gone. */
export function AppliedJobCompany({ state, companyName }: { state: AppliedJobState; companyName: string }) {
  const { job, isLoading, error, onRetry } = state;
  const body = isLoading ? <Loading label="Loading the company's details" />
    : error && !isNotFoundError(error) ? <ErrorState error={error} onRetry={onRetry} />
      : !job ? <p className="text-sm text-[var(--color-text-3)]">BenchQ has no details about this company yet.</p>
        : <CompanyDetails company={job.company} about={splitJob(job).about} />;
  return (
    <Card>
      <h2 className="mb-3 flex items-center gap-2 text-h3 text-[var(--color-text)]">
        <Building2 size={15} aria-hidden />About {job?.company.name || companyName}
      </h2>
      {body}
    </Card>
  );
}
