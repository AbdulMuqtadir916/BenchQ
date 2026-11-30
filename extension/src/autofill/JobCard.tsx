import type { Application } from "../api";
import { button, MOTION } from "../ui";
import { CompanyLogo } from "./CompanyLogo";
import { CHEVRON_DOWN_ICON } from "./icons";
import type { JobSummary } from "./types";

type JobCardProps = {
  job: JobSummary;
  /** The saved application, once the panel has it. Until then the card shows what the tab's connection carries. */
  details: Application | null;
  candidateName: string;
  onDisconnect: () => void;
  /** Opens the job's own page, with everything else about it (`JobDetails`). */
  onDetails?: () => void;
};

const BAR =
  "flex min-w-0 flex-none flex-wrap items-center gap-x-3 gap-y-2 rounded-[var(--radius-lg)] border border-[var(--color-border)] bg-[var(--color-surface-2)] px-3 py-2.5";
const TITLE =
  "truncate text-caption font-[700] leading-snug text-[var(--color-text)]";
const WHO =
  "truncate text-caption font-[600] tracking-wide text-[var(--color-text-2)]";
const COMPANY = "mt-0.5 truncate text-caption text-[var(--color-text-3)]";
/** The design mock's red Disconnect pill: small, and unmistakably the way out. */
const DISCONNECT = `flex-none rounded-[var(--radius-md)] border border-[color-mix(in_srgb,var(--color-danger-fg)_25%,transparent)] bg-[var(--color-danger-bg)] px-2 py-1 text-caption font-[700] text-[var(--color-danger-fg)] transition-[border-color] ${MOTION} hover:border-[var(--color-danger-fg)]`;

export default function JobCard({
  job,
  details,
  candidateName,
  onDisconnect,
  onDetails,
}: JobCardProps) {
  const title = job.title || details?.title || "Untitled role";
  const company = job.company || details?.company || "";
  return (
    <div data-slot="job-card" className={BAR}>
      <div className="flex min-w-0 grow basis-40 items-center gap-3">
        <CompanyLogo url={details?.logoUrl} company={company || title} size="md" />
        <div className="min-w-0 flex-1">
          <h2 id="autofill-title" className={TITLE} title={title}>{title}</h2>
          <p data-slot="job-card-candidate" className={WHO} title={candidateName}>{candidateName}</p>
          {company && <p data-slot="job-card-company" className={COMPANY} title={company}>{company}</p>}
        </div>
      </div>
      <div data-slot="job-card-actions" className="ml-auto flex flex-none items-center gap-2 whitespace-nowrap">
        {onDetails && (
          <button
            type="button"
            data-slot="job-details-open"
            className={`${button("secondary", "compact")} [&_svg]:-rotate-90`}
            onClick={onDetails}
          >
            Job details{CHEVRON_DOWN_ICON}
          </button>
        )}
        <button
          type="button"
          className={DISCONNECT}
          onClick={onDisconnect}
          aria-label="Disconnect this tab from the job"
          title="Disconnect this tab"
        >
          Disconnect
        </button>
      </div>
    </div>
  );
}
