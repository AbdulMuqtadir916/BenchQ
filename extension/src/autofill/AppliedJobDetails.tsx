import { useEffect, useRef } from "react";
import type { Application } from "../api";
import { button } from "../ui";
import JobDetails from "./JobDetails";
import { savedJobFacts } from "./job-details";
import { usePosting } from "./use-posting";

type AppliedJobDetailsProps = {
  job: Application;
  firmId: string | null;
  userId: string;
  onBack: () => void;
  onSessionExpired: () => void;
};

/**
 * An applied job's own details page in the panel (2026-12-10), from the Applied jobs' "Job details": what BenchQ saved
 * about it, its description included, as a connected job's details page shows it. Back (or Esc) returns to the list.
 */
export default function AppliedJobDetails({ job, firmId, userId, onBack, onSessionExpired }: AppliedJobDetailsProps) {
  const { posting, retry } = usePosting(firmId, userId, job.candidate_id ?? "", job.job_id ?? null, onSessionExpired);
  const page = useRef<HTMLDivElement>(null);
  // The page opens where the BDE can act on it: its Back button, as the list's button is gone.
  useEffect(() => { page.current?.querySelector<HTMLButtonElement>("[data-slot='job-details-back']")?.focus(); }, []);
  const facts = savedJobFacts({ title: job.title, company: job.company, url: job.url ?? "" }, job,
    posting.status === "ready" ? posting.posting : null, null);
  const descriptionStatus = facts.description ? "ready"
    : posting.status === "loading" ? "loading"
      : posting.status === "error" || posting.status === "missing" ? posting.status : "ready";
  return (
    <div ref={page} data-slot="applied-job-details" className="flex min-h-0 flex-1 flex-col"
      onKeyDown={(event) => { if (event.key === "Escape") { event.preventDefault(); onBack(); } }}>
      <JobDetails
        job={facts}
        descriptionStatus={descriptionStatus}
        onRetry={retry}
        onBack={onBack}
        actions={
          <>
            <button type="button" className={button("secondary", "large")} onClick={onBack}>Back to Applied</button>
            {job.url && <a className={button("primary", "large")} href={job.url} target="_blank" rel="noreferrer">Open posting</a>}
          </>
        }
      />
    </div>
  );
}
