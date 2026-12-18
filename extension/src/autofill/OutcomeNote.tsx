import { MOTION } from "../ui";
import { ALERT_ICON, CROSS_ICON } from "./icons";
import type { StopReason } from "./use-autofill";

const NOTE = "flex items-center gap-1.5 rounded-[var(--radius-md)] border border-[color-mix(in_srgb,currentColor_18%,transparent)] bg-[var(--color-warning-bg)] py-1 pr-0.5 pl-2 text-caption text-[var(--color-warning-fg)]";
const MARK = "flex-none [&_svg]:size-[var(--icon-sm)]";
const CLOSE = `grid size-[var(--control-sm)] flex-none place-items-center rounded-[var(--radius-sm)] transition-[background] ${MOTION} hover:bg-[color-mix(in_srgb,currentColor_12%,transparent)] [&_svg]:size-[var(--icon-sm)]`;

/** What stopped a run, said as it happened. Only these stop one: a form that changes under it doesn't (2026-12-10). */
const STOPS: Record<StopReason, readonly [title: string, detail: string]> = {
  access: ["BenchQ stopped: it lost access to the application", "The page was closed, reloaded or moved on."],
  job: ["BenchQ stopped: the job changed", "This tab shows a different job now."],
  candidate: ["BenchQ stopped: the candidate changed", "A different candidate or resume was picked."],
};

/** A run that stopped before it finished: the note says why and stays until the BDE closes it. A run that ends as it
 * should leaves no note: "Autofill complete" says so, the progress says how far the form is, and the list shows what's
 * left to the BDE. */
export default function OutcomeNote({ reason, onDismiss }: { reason: StopReason; onDismiss: () => void }) {
  const [title, detail] = STOPS[reason];
  return <div data-slot="autofill-result" role="status" className={`${NOTE} animate-rise-in`}>
    <span className={MARK}>{ALERT_ICON}</span>
    <p className="min-w-0 flex-1">
      <span data-slot="autofill-result-title" className="font-[550]">{title}</span>
      {" "}<span data-slot="autofill-result-detail">{detail}</span>
    </p>
    <button type="button" className={CLOSE} aria-label="Dismiss this note" title="Dismiss" onClick={onDismiss}>{CROSS_ICON}</button>
  </div>;
}
