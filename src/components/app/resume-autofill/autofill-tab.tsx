"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { z } from "zod";
import { CircleAlert, Info } from "lucide-react";
import { ErrorState } from "@/components/app/error-state";
import { NotFoundState } from "@/components/app/not-found-state";
import { Button } from "@/components/ui/button";
import { useStudio } from "@/components/app/resume-studio/studio-store";
import { ApiError, isNotFoundError } from "@/lib/api/client";
import { describeError } from "@/lib/api/error-text";
import { resetAllChange } from "@/lib/derive/autofill";
import { autofillSections, reloadRows, sourceOf, statusOf, summarize, type AutofillTopicId } from "@/lib/derive/autofill-view";
import { useResumeAutofill, useSaveResumeAutofill } from "@/lib/hooks/use-resume-autofill";
import { useHref } from "@/lib/routes/use-href";
import { useUrlState } from "@/lib/routes/use-url-state";
import type { ResumeSectionKey } from "@/lib/schemas/resume-document";
import { AutofillFooter } from "./autofill-footer";
import type { SaveAutofill } from "./autofill-row";
import { AutofillRail, AutofillSearch } from "./autofill-rail";
import { AutofillSectionCard } from "./autofill-section";
import { AutofillSkeleton } from "./autofill-skeleton";
import { AutofillToolbar } from "./autofill-toolbar";
import { useDraftRows } from "./use-unsaved-answers";

/** The search, in the URL (CLAUDE.md): a stale or hand-typed value falls back to none. The filters went with the
 * 2026-12-08 design: the topics and each card's count say what's left. */
const AutofillView = z.object({ q: z.string().catch("") });

const isTyping = (target: EventTarget | null) =>
  target instanceof HTMLElement && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName));

type AutofillTabProps = {
  versionId: string;
  /** The version's number, for the tag at the top. */
  versionNumber?: number;
  /** `canChangeResume`, as saving the résumé: a viewer and a support view only read. */
  canEdit: boolean;
  /** A list of records (the work history…) is changed in the Builder: this opens its section there. */
  onEditInBuilder: (section: ResumeSectionKey) => void;
};

/**
 * The studio's Autofill answers tab (docs/04, 07 Q6, Q13), as a form editor (the 2026-12-08 design): what the extension
 * fills on application forms from this résumé version, every question once, by topic, with the topics on the side.
 * BenchQ's answers come from the résumé and the profile; a BDE's replace them on this version only (decided 2026-11-11).
 * A save's outcome shows in the studio's status bar. `J` / `K` move through the questions, Enter edits one, `/`
 * searches, Esc cancels an edit and otherwise closes the studio.
 */
export function AutofillTab({ versionId, versionNumber, canEdit, onEditInBuilder }: AutofillTabProps) {
  const toHref = useHref();
  const autofillQuery = useResumeAutofill(versionId);
  const saving = useSaveResumeAutofill(versionId);
  const notify = useStudio((s) => s.notify);
  const isDirty = useStudio((s) => s.isDirty);
  const [view, setView] = useUrlState(AutofillView);
  const [search, setSearch] = useState(view.q);
  // A search the URL brings (back, forward, a link) shows in the field; one typed reaches the URL below. `written` is the
  // last one typed that reached it, so its own echo doesn't undo newer typing.
  const [urlSearch, setUrlSearch] = useState(view.q);
  const [written, setWritten] = useState(view.q);
  if (view.q !== urlSearch) {
    setUrlSearch(view.q);
    if (view.q !== written) setSearch(view.q);
  }
  const [isStale, setIsStale] = useState(false);
  // The rows whose save was refused (409) since the last Reload, then the Reloads that re-based each: only those rows'
  // open editors re-base on the answers each brought (Abdul's review of #140).
  const [refused, setRefused] = useState<ReadonlySet<string>>(() => new Set());
  const [reloads, setReloads] = useState<ReadonlyMap<string, number>>(() => new Map());
  // One of BenchQ's questions picked from Add a question: its row opens its editor (the list shows every question).
  const [openKey, setOpenKey] = useState<string | null>(null);
  const [activeId, setActiveId] = useState<AutofillTopicId | null>(null);
  const pickQuestion = useCallback((key: string) => {
    setSearch("");
    setView({ q: "" });
    setOpenKey(key);
    requestAnimationFrame(() => document.querySelector(`[data-autofill-key="${CSS.escape(key)}"]`)?.scrollIntoView({ block: "center" }));
  }, [setView]);
  const listRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  // The search reaches the URL once typing pauses, so each key doesn't replace the page's address.
  useEffect(() => {
    if (search === view.q) return;
    const timer = window.setTimeout(() => {
      setWritten(search);
      setView({ q: search });
    }, 250);
    return () => window.clearTimeout(timer);
  }, [search, view.q, setView]);

  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "/" || event.metaKey || event.ctrlKey || event.altKey || isTyping(event.target)) return;
      event.preventDefault();
      searchRef.current?.focus();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const candidateId = autofillQuery.data?.candidateId;
  const onSave = useCallback<SaveAutofill>(async (build, row) => {
    if (!candidateId) return false;
    try {
      await saving.mutateAsync({ candidateId, change: build(true) });
      notify("Saved to this version.");
      return true;
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) {
        setIsStale(true);
        if (row) setRefused((current) => new Set(current).add(row));
      }
      const text = describeError(error, { fallback: "The save didn't go through. Try again." });
      notify(text.message, "danger", text.reference);
      return false;
    }
  }, [candidateId, notify, saving]);

  const entries = autofillQuery.data?.entries;
  const summary = useMemo(() => summarize(entries ?? []), [entries]);
  const drafts = useDraftRows();
  const sections = useMemo(() => autofillSections(entries ?? [], "all", view.q, drafts), [entries, view.q, drafts]);
  // The BDE answers over BenchQ's, which the footer's Reset puts back; an answer only a BDE adds isn't one.
  const resettable = useMemo(() => (entries ?? []).filter((entry) =>
    statusOf(entry) === "edited" && !["self-id", "ask"].includes(sourceOf(entry, entries) ?? "")), [entries]);

  // The topic in view, for the side's mark: the first card in the top half of the list.
  const topics = sections.map(({ id }) => id).join(" ");
  useEffect(() => {
    const root = contentRef.current;
    if (!root || typeof IntersectionObserver === "undefined") return;
    const showing = new Map<Element, boolean>();
    const observer = new IntersectionObserver((seen) => {
      seen.forEach((record) => showing.set(record.target, record.isIntersecting));
      const first = Array.from(root.querySelectorAll<HTMLElement>("[data-autofill-topic]")).find((card) => showing.get(card));
      if (first) setActiveId(first.dataset.autofillTopic as AutofillTopicId);
    }, { root, rootMargin: "0px 0px -55% 0px" });
    root.querySelectorAll("[data-autofill-topic]").forEach((card) => observer.observe(card));
    return () => observer.disconnect();
  }, [topics]);

  const onListKey = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.metaKey || event.ctrlKey || event.altKey || isTyping(event.target) || (event.key !== "j" && event.key !== "k")) return;
    const rows = Array.from(listRef.current?.querySelectorAll<HTMLElement>("[data-autofill-nav]") ?? []);
    if (!rows.length) return;
    event.preventDefault();
    const at = rows.indexOf(document.activeElement as HTMLElement);
    rows[event.key === "j" ? Math.min(rows.length - 1, at + 1) : Math.max(0, at < 0 ? 0 : at - 1)]?.focus();
  };

  if (isNotFoundError(autofillQuery.error)) {
    return <Scroll><NotFoundState title="Autofill answers not found" description="This resume version doesn't exist or isn't available to you." backHref={toHref("resumes")} backLabel="Back to resumes" /></Scroll>;
  }
  if (autofillQuery.error) {
    return <Scroll><div className="mx-auto w-full max-w-3xl p-4"><ErrorState variant="page" error={autofillQuery.error} onRetry={() => void autofillQuery.refetch()} /></div></Scroll>;
  }
  if (!autofillQuery.data) return <Scroll><AutofillSkeleton /></Scroll>;

  const rowProps = { canEdit, isSaving: saving.isPending, onSave, onEditInBuilder, openKey, onOpened: () => setOpenKey(null), onPickQuestion: pickQuestion, reloads };
  const query = view.q.trim();
  const active = activeId && sections.some(({ id }) => id === activeId) ? activeId : sections[0]?.id ?? null;
  return (
    <div className="flex min-h-0 flex-1 flex-col bg-[var(--color-surface)] lg:flex-row">
      <AutofillRail sections={sections} activeId={active} onPick={setActiveId}>
        <AutofillSearch search={search} onSearch={setSearch} searchRef={searchRef} />
      </AutofillRail>
      <div ref={contentRef} className="flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto">
        <div ref={listRef} onKeyDown={onListKey} className="mx-auto w-full max-w-245 flex-1 px-4 pb-10 pt-7 sm:px-8">
          <AutofillToolbar summary={summary} versionNumber={versionNumber} isDirty={isDirty} />
          <div className="mt-7 space-y-7">
            {isDirty ? (
              <Note tone="info">This resume has unsaved changes. These answers come from the last saved version: save to see your changes here.</Note>
            ) : null}
            {isStale ? (
              <Note tone="danger" action={<Button size="sm" variant="secondary" onClick={() => {
                setIsStale(false);
                setRefused(new Set());
                // Once the answers now saved are in, the editors whose save was refused re-base on them and show them; any
                // other open editor keeps the answer it opened on (Abdul's reviews of #140).
                void autofillQuery.refetch().then(() => setReloads((current) => reloadRows(current, refused)));
              }}>Reload</Button>}>
                An answer changed since you opened this page. Reload to see the latest, then make your change again.
              </Note>
            ) : null}
            {!canEdit ? <Note tone="info">You can view these answers. The candidate&apos;s BDE changes them.</Note> : null}
            {sections.length > 0 ? sections.map((section) => (
              <AutofillSectionCard key={section.id} section={section} entries={autofillQuery.data.entries} {...rowProps} />
            )) : (
              <div className="rounded-[var(--radius-lg)] border border-dashed border-[var(--color-border-strong)] px-4 py-10 text-center">
                <p className="text-body-strong text-[var(--color-text)]">{query ? `No question matches “${query}”.` : "No questions yet."}</p>
                {query ? (
                  <Button size="sm" variant="ghost" className="mt-2" onClick={() => { setSearch(""); setView({ q: "" }); }}>Clear the search</Button>
                ) : null}
              </div>
            )}
          </div>
        </div>
        {canEdit ? (
          <AutofillFooter resettable={resettable.length} isSaving={saving.isPending}
            onReset={() => onSave((onlyThis) => resetAllChange(resettable, onlyThis))} />
        ) : null}
      </div>
    </div>
  );
}

function Scroll({ children }: { children: React.ReactNode }) {
  return <div className="min-h-0 flex-1 overflow-y-auto bg-[var(--color-surface)]">{children}</div>;
}

function Note({ tone, action, children }: { tone: "info" | "danger"; action?: React.ReactNode; children: React.ReactNode }) {
  const Icon = tone === "danger" ? CircleAlert : Info;
  return (
    <div role={tone === "danger" ? "alert" : "status"}
      className={tone === "danger"
        ? "flex flex-wrap items-center gap-x-3 gap-y-2 rounded-[var(--radius-md)] bg-[var(--color-danger-bg)] px-3 py-2 text-sm text-[var(--color-danger-fg)]"
        : "flex flex-wrap items-center gap-x-3 gap-y-2 rounded-[var(--radius-md)] border border-[var(--color-border)] bg-[var(--color-surface-2)] px-3 py-2 text-sm text-[var(--color-text-2)]"}>
      <Icon size={14} aria-hidden className="shrink-0" />
      <span className="min-w-0 flex-1">{children}</span>
      {action}
    </div>
  );
}
