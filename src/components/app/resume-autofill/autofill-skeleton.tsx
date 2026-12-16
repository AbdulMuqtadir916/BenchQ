import { cn } from "@/lib/cn";
import { Skeleton } from "@/components/ui/skeleton";

/** A placeholder line that holds still when the reader asks for reduced motion. */
const Line = ({ className }: { className?: string }) => <Skeleton className={cn("motion-reduce:animate-none", className)} />;

/** The Autofill tab while it loads, in the tab's own shape (2026-12-10): the topics rail with its search, the header and
 * progress, cards of questions (a label line over an answer line), and the footer's status and three buttons. The studio
 * shows it too when it opens on the Autofill tab, in place of the résumé's paper. */
export function AutofillSkeleton() {
  return (
    <div role="status" aria-busy="true" aria-label="Loading autofill answers"
      className="flex h-full min-h-0 min-w-0 flex-1 flex-col bg-[var(--color-surface)] lg:flex-row">
      {/* The rail: a strip of topics on narrow screens, a column on wide ones. */}
      <div data-slot="skeleton-rail"
        className="flex shrink-0 items-center gap-2 overflow-hidden border-b border-[var(--color-border)] bg-[var(--color-surface-2)] px-3 py-2.5 lg:w-64 lg:flex-col lg:items-stretch lg:gap-5 lg:border-b-0 lg:border-r lg:py-6">
        <div className="flex min-w-0 flex-1 gap-1 lg:flex-none lg:flex-col lg:gap-2">
          <Line className="hidden h-3 w-14 lg:mx-2 lg:block" />
          {Array.from({ length: 7 }, (_, index) => (
            <div key={index} className="flex shrink-0 items-center gap-2 px-2 py-1.5">
              <Line className="size-3.5 shrink-0" />
              <Line className="h-3 w-20 lg:w-28" />
              <Line className="ml-auto hidden h-3 w-4 lg:block" />
            </div>
          ))}
        </div>
        <Line className="hidden h-[var(--control-height)] w-44 shrink-0 sm:block lg:w-full" />
      </div>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <div className="min-h-0 flex-1 overflow-hidden">
          <div className="mx-auto w-full max-w-245 space-y-4 px-3 pb-4 pt-4 sm:space-y-5 sm:px-6 sm:pt-6">
            <div className="space-y-2">
              <Line className="h-6 w-48" />
              <Line className="h-4 w-full max-w-xl" />
            </div>
            <div className="space-y-2 pt-2.5">
              <Line className="h-3.5 w-44" />
              <Line className="h-2 w-full rounded-[var(--radius-full)]" />
            </div>
            <Line className="h-[var(--control-height)] w-40" />
            {Array.from({ length: 3 }, (_, card) => (
              <div key={card} data-slot="skeleton-section"
                className="overflow-hidden rounded-[var(--radius-lg)] border border-[var(--color-border)] shadow-[var(--shadow-xs)]">
                <div className="flex items-center gap-3 border-b border-[var(--color-border)] bg-[var(--color-surface-2)] px-4 py-3.5">
                  <Line className="size-4 shrink-0" />
                  <Line className="h-4 w-32" />
                  <Line className="ml-auto h-3 w-20" />
                  <Line className="h-[var(--control-sm)] w-24" />
                </div>
                {Array.from({ length: 3 }, (_, row) => (
                  <div key={row} className="space-y-2 border-b border-[var(--color-border)] px-4 py-3 last:border-b-0">
                    <Line className="h-3 w-56 max-w-full" />
                    <Line className="h-4 w-40 max-w-full" />
                  </div>
                ))}
              </div>
            ))}
          </div>
        </div>
        <div data-slot="skeleton-footer"
          className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-2.5 sm:px-6">
          <Line className="h-3.5 w-56 max-w-full" />
          <div className="flex w-full gap-2 sm:w-auto">
            <Line className="h-[var(--control-height)] flex-1 sm:w-20 sm:flex-none" />
            <Line className="h-[var(--control-height)] flex-1 sm:w-20 sm:flex-none" />
            <Line className="h-[var(--control-height)] flex-1 sm:w-32 sm:flex-none" />
          </div>
        </div>
      </div>
    </div>
  );
}
