import type { AutofillSummary } from "@/lib/derive/autofill-view";

type AutofillToolbarProps = {
  summary: AutofillSummary;
  /** The version's number, for its tag; none when the studio doesn't number it. */
  versionNumber?: number;
  /** The resume has changes not saved yet: the tag says so. */
  isDirty: boolean;
};

/**
 * The top of the Autofill tab (the 2026-12-08 design): what it is, the version's tag, and how many questions have an
 * answer. Every number is counted from the answers.
 */
export function AutofillToolbar({ summary, versionNumber, isDirty }: AutofillToolbarProps) {
  const percent = summary.total ? Math.round((summary.answered / summary.total) * 100) : 0;
  return (
    <>
      <div className="flex flex-col gap-2.5 sm:flex-row sm:items-start sm:justify-between sm:gap-6">
        <div className="min-w-0 max-w-2xl space-y-1">
          <h2 className="text-h2 text-[var(--color-text)]">Autofill answers</h2>
          <p className="text-body text-[var(--color-text-2)]">
            Edit the answers BenchQ uses when completing application forms. Work rights apply across this candidate’s resumes. Other answers follow your save scope.
          </p>
        </div>
        {versionNumber ? (
          <p className="shrink-0 self-start rounded-[var(--radius-sm)] border border-[var(--color-border)] bg-[var(--color-surface-2)] px-2 py-1.5 text-mono-sm uppercase text-[var(--color-text-3)]">
            Version · {String(versionNumber).padStart(2, "0")} / {isDirty ? "Unsaved" : "Saved"}
          </p>
        ) : null}
      </div>

      <div className="mt-6.5 space-y-2">
        <div className="flex items-baseline justify-between gap-3 text-sm text-[var(--color-text-2)]">
          <span>
            <span className="tabular text-body-strong text-[var(--color-text)]">{summary.answered}</span> of{" "}
            <span className="text-mono-sm tabular">{summary.total}</span> questions complete, excluding voluntary disclosures and test scores
          </span>
          <span>{summary.missing} remaining</span>
        </div>
        {summary.commonBlank > 0 && (
          <p data-slot="common-blank" className="text-sm text-[var(--color-text-2)]">
            <span className="tabular text-body-strong text-[var(--color-text)]">{summary.commonBlank}</span>{" "}
            {summary.commonBlank === 1 ? "question forms ask most is" : "questions forms ask most are"} still blank.
          </p>
        )}
        <div role="progressbar" aria-label="Questions complete" aria-valuemin={0} aria-valuemax={summary.total} aria-valuenow={summary.answered}
          className="h-2 overflow-hidden rounded-[var(--radius-full)] bg-[var(--color-surface-3)]">
          <div className="h-full rounded-[var(--radius-full)] bg-[image:var(--gradient-primary)] transition-[width] motion-reduce:transition-none"
            style={{ width: `${percent}%` }} />
        </div>
      </div>
    </>
  );
}
