"use client";

import type { ReactNode, RefObject } from "react";
import { useReducedMotion } from "motion/react";
import { Search } from "lucide-react";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/cn";
import type { AutofillSection, AutofillTopicId } from "@/lib/derive/autofill-view";
import { TOPIC_ICONS } from "./topic-icons";

const TOPIC = "flex h-8.5 w-full items-center gap-2 whitespace-nowrap rounded-[var(--radius-md)] border px-2.5 text-left text-sm transition-colors duration-150 ease-out motion-reduce:transition-none lg:px-1.5";
const TOPIC_IDLE = "border-[var(--color-border)] bg-[var(--color-surface)] text-[var(--color-text-2)] hover:bg-[var(--color-surface-3)] hover:text-[var(--color-text)] lg:border-transparent lg:bg-transparent";
const TOPIC_ACTIVE = "border-[var(--color-border)] bg-[var(--color-surface)] text-[var(--color-primary)] shadow-[var(--shadow-xs)]";

type AutofillRailProps = {
  sections: readonly AutofillSection[];
  /** The topic in view (the tab watches the cards); a click marks its own at once. */
  activeId: AutofillTopicId | null;
  onPick: (id: AutofillTopicId) => void;
  /** The search, at the top of the panel. */
  children: ReactNode;
};

/**
 * The Autofill tab's side (the 2026-12-08 design): the search, then the topics, each with its count; the one in view is
 * marked, and a click scrolls to it. Below `lg` it's a strip across the top, its topics scrolling sideways.
 */
export function AutofillRail({ sections, activeId, onPick, children }: AutofillRailProps) {
  const reduce = useReducedMotion() ?? false;
  return (
    <aside aria-label="Autofill topics"
      className="flex shrink-0 items-center gap-2 border-b border-[var(--color-border)] bg-[var(--color-surface-2)] px-3 py-2.5 lg:h-full lg:w-46 lg:flex-col lg:items-stretch lg:gap-5 lg:overflow-y-auto lg:border-b-0 lg:border-r lg:py-6">
      {children}
      {sections.length > 0 ? (
        <nav aria-label="Autofill sections" className="min-w-0 flex-1 lg:flex-none">
          <p className="hidden px-2 pb-2.5 text-label text-[var(--color-text-3)] lg:block">Topics</p>
          <ul className="flex gap-1 overflow-x-auto [scrollbar-width:none] lg:flex-col lg:gap-px lg:overflow-visible">
            {sections.map((section) => {
              const Icon = TOPIC_ICONS[section.id];
              const isActive = section.id === activeId;
              const isReview = section.id === "review";
              return (
                <li key={section.id} className="shrink-0">
                  <button type="button" aria-current={isActive ? "location" : undefined}
                    onClick={() => {
                      onPick(section.id);
                      document.getElementById(`autofill-${section.id}`)?.scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "start" });
                    }}
                    className={cn(TOPIC, isActive ? TOPIC_ACTIVE : TOPIC_IDLE, isReview && !isActive && "text-[var(--color-warning-fg)]")}>
                    <Icon size={15} aria-hidden
                      className={cn("shrink-0", isReview ? "text-[var(--color-warning-fg)]" : isActive ? "text-[var(--color-primary)]" : "text-[var(--color-text-3)]")} />
                    <span className="min-w-0 truncate">{section.title}</span>
                    <span className="ml-auto hidden text-mono-sm tabular text-[var(--color-text-3)] lg:inline">{section.entries.length}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        </nav>
      ) : null}
    </aside>
  );
}

/** The search over the questions, their other wordings and their answers: `/` reaches it, Esc clears it. */
export function AutofillSearch({ search, onSearch, searchRef }: {
  search: string;
  onSearch: (search: string) => void;
  searchRef: RefObject<HTMLInputElement | null>;
}) {
  return (
    <div className="relative w-44 shrink-0 lg:w-full">
      <Search size={14} aria-hidden className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[var(--color-text-3)]" />
      <Input ref={searchRef} type="search" value={search} onChange={(event) => onSearch(event.target.value)} placeholder="Search questions"
        aria-label="Search questions" aria-keyshortcuts="/" className="w-full pl-9 pr-8"
        onKeyDown={(event) => { if (event.key === "Escape" && search) { event.preventDefault(); event.stopPropagation(); onSearch(""); } }} />
      {!search ? <kbd aria-hidden className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-mono-sm text-[var(--color-text-3)]">/</kbd> : null}
    </div>
  );
}
