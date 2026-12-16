import { documentOf } from "./documents";
import { filledValue } from "./form-memory";
import { ALERT_ICON, CHECK, EYE_ICON } from "./icons";
import { needsYou } from "./ReviewList";
import type { ReviewRow } from "./types";

const DONE = "flex items-center gap-1 text-caption font-[550] text-[var(--color-success-fg)] [&_svg]:size-[var(--icon-sm)] [&_svg]:flex-none";
/** The résumé missing after a run, as the design mock draws a warning: an amber card, its mark on the left, what's wrong,
 * what to do, and the way to the field as a text link (2026-12-14: a bare box with a white button didn't look like BenchQ). */
/** The reminder after every run, in the primary tint: BenchQ fills, the BDE checks and submits (2026-12-14). */
const REVIEW = "flex items-start gap-2 rounded-[var(--radius-md)] border border-[color-mix(in_srgb,var(--color-primary)_22%,transparent)] bg-[var(--color-primary-subtle)] px-2.5 py-2 text-caption font-[550] text-[var(--color-primary-subtle-fg)] [&_svg]:mt-px [&_svg]:size-[var(--icon-sm)] [&_svg]:flex-none";
const MISSING = "flex gap-2.5 rounded-[var(--radius-lg)] border border-[color-mix(in_srgb,var(--color-warning-fg)_26%,transparent)] bg-[color-mix(in_srgb,var(--color-warning-bg)_55%,transparent)] px-3 py-2.5";
const MISSING_MARK = "mt-px flex-none text-[var(--color-warning-fg)] [&_svg]:size-[var(--icon-md)]";
const GO_TO = "mt-1 justify-self-start rounded-[var(--radius-sm)] text-caption font-[700] text-[var(--color-warning-fg)] hover:underline";

type AutofillDoneProps = {
  /** What the run filled. */
  filled: number;
  rows: ReviewRow[];
  /** The last file BenchQ attached on this page, and whether a chip naming it still shows where the site swapped the
   * upload out (07 Q53). */
  attached: string | null;
  attachedShown?: boolean;
  /** Whether the panel can keep typed answers, as the review list's Save for next time does. */
  canSave: boolean;
  onGoTo: (row: ReviewRow) => void;
};

/** How a run went, once it ended (Q11), in place of a bare "Autofill complete": what BenchQ filled, what's still the
 * BDE's (the list's Needs you), what it left as the form had it, and whether the résumé went on the form, with the way
 * to its field when it didn't. Counted from the rows, so it follows the form. */
export default function AutofillDone({ filled, rows, attached, attachedShown = false, canSave, onGoTo }: AutofillDoneProps) {
  const rest = rows.filter(({ field }) => !documentOf(field));
  const needs = needsYou(rest, canSave).length;
  const kept = rest.filter((row) => row.status === "kept").length;
  // What the form's résumé upload holds now, as the page reads it: a file a site took and then cleared isn't attached.
  // The name BenchQ attached stands in only while the site's chip still names it; with neither, the résumé is missing.
  const upload = rows.find(({ field }) => field.kind === "file" && documentOf(field) === "resume");
  const onForm = upload ? filledValue(upload) : attachedShown ? attached : null;
  const isResumeMissing = upload ? !onForm : Boolean(attached) && !attachedShown;
  const summary = [`Filled ${filled}`, needs ? `${needs} need${needs === 1 ? "s" : ""} you` : "",
    kept ? `${kept} kept as ${kept === 1 ? "it was" : "they were"}` : ""].filter(Boolean).join(" · ");
  return <div className="grid gap-1.5 empty:hidden">
    <p data-slot="autofill-done" className={`${DONE} sr-only`} role="status">{CHECK}{summary}</p>
    <p data-slot="autofill-done-review" className={REVIEW}>{EYE_ICON}<span>Review every answer on the form before you submit.</span></p>
    {onForm && <p data-slot="autofill-done-file" className="sr-only">Resume attached: {onForm}</p>}
    {isResumeMissing && <div data-slot="autofill-done-no-file" className={MISSING} role="alert">
      <span className={MISSING_MARK} aria-hidden="true">{ALERT_ICON}</span>
      <div className="grid min-w-0 gap-0.5">
        <p className="text-sm font-[650] text-[var(--color-text)]">The resume isn&apos;t on the form yet.</p>{" "}
        <p className="text-caption text-[var(--color-text-2)]">Attach it by hand.</p>
        {upload && <button type="button" data-slot="autofill-done-go" className={GO_TO} onClick={() => onGoTo(upload)}>Go to field</button>}
      </div>
    </div>}
  </div>;
}
