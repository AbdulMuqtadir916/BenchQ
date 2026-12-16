"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { z } from "zod";
import { CircleAlert, Info } from "lucide-react";
import { useReducedMotion } from "motion/react";
import { ErrorState } from "@/components/app/error-state";
import { NotFoundState } from "@/components/app/not-found-state";
import { Button } from "@/components/ui/button";
import { useStudio } from "@/components/app/resume-studio/studio-store";
import { ApiError, isNotFoundError } from "@/lib/api/client";
import { describeError } from "@/lib/api/error-text";
import { isEditable, resetAllChange } from "@/lib/derive/autofill";
import { guardLocationChange, isLocationKey } from "@/lib/derive/autofill-location";
import { autofillSections, draftRowOf, reloadRows, sourceOf, statusOf, summarize, topicOf, type AutofillTopicId } from "@/lib/derive/autofill-view";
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
import { closeSections, isSavingAllAnswers, useDraftRows, useSavingAutofill, useUnsavedAnswers } from "./use-unsaved-answers";

const AutofillView = z.object({ q: z.string().catch(""), show: z.enum(["all", "missing", "review", "yours"]).catch("all") });
const FILTERS = { all: "All questions", missing: "To answer", review: "Needs review", yours: "Set by BDE" } as const;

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
  // A section opened for editing belongs to this version on this visit: another version, or leaving the tab, closes it.
  useEffect(() => closeSections, [versionId]);
  const editingSections = useUnsavedAnswers((state) => state.sections);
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
    setView({ q: "", show: "all" });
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
      setView({ q: search, show: view.show });
    }, 250);
    return () => window.clearTimeout(timer);
  }, [search, view.q, view.show, setView]);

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
  const queriedEntries = autofillQuery.data?.entries;
  const entries = useMemo(() => queriedEntries?.filter(entry => entry.key !== "target-roles"), [queriedEntries]);
  const batchSaving = useSavingAutofill();
  const onSave = useCallback<SaveAutofill>(async (build, row) => {
    if (!candidateId) return false;
    try {
      await saving.mutateAsync({ candidateId, change: guardLocationChange(build(true), entries ?? []) });
      // The footer's Save changes shows one notice for all its answers (v5 §6, decided 2026-12-08).
      if (!isSavingAllAnswers()) notify("Saved to this version.");
      return true;
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) {
        setIsStale(true);
        if (row) setRefused((current) => new Set(current).add(row));
      }
      const text = describeError(error, { fallback: "The save didn't go through. Try again." });
      if (!isSavingAllAnswers()) notify(text.message, "danger", text.reference);
      return false;
    }
  }, [candidateId, entries, notify, saving]);

  const summary = useMemo(() => summarize((entries ?? []).filter(e => topicOf(e) !== "self-id" && !e.key?.endsWith("-score"))), [entries]);
  const hints: [AutofillTopicId,string][] = [];
  const answer = (key:string) => entries?.find(e => e.key === key)?.answer;
  const schools = answer("education-history");
  if (!Array.isArray(schools) || !schools.length) hints.push(["education","Add education"]);
  else schools.forEach((school,i) => {
    if (typeof school !== "object" || !school) return;
    const missing = ["school","degree","field","graduation_date","grade"].filter(k=>!school[k]);
    if (missing.length) hints.push(["education","Education "+(i+1)+" — review "+missing.join(", ").replace("graduation_date","graduation date")]);
  });
  const rights = answer("country-rights");
  const destinations = answer("countries-to-work");
  if (!Array.isArray(rights) || !rights.length) hints.push(["authorization","Review country work rights"]);
  else {
    const regions = new Intl.DisplayNames(["en"],{type:"region"});
    const known = new Set<string>();
    for (const record of rights) {
      if (typeof record !== "object" || typeof record.country !== "string" || !/^[A-Z]{2}$/.test(record.country)) continue;
      const name = regions.of(record.country) ?? record.country;
      known.add(name);
      known.add(record.country);
      if ([record.authorized,record.now,record.future].some(v=>typeof v !== "boolean"))
        hints.push(["authorization","Complete work rights for "+name]);
    }
    if (Array.isArray(destinations)) for (const place of new Set(destinations.filter((d):d is string=>typeof d==="string"))) {
      if (!known.has(place)) hints.push(["authorization","Review work rights for "+place]);
    }
  }
  if (!answer("work-history")) hints.push(["experience","Review employment history"]);
  if (!answer("salary-expectation") && !answer("regional-pay") && !answer("pay-rate")) hints.push(["preferences","Review compensation"]);
  if (!answer("address-city")) hints.push(["location","Complete location"]);
  const drafts = useDraftRows();
  const [entrySnapshot, setEntrySnapshot] = useState({ entries, missing: [] as NonNullable<typeof entries> });
  if (entries && entrySnapshot.entries !== entries) {
    const available = new Set(entries.map(draftRowOf));
    const missing = [...(entrySnapshot.entries ?? []), ...entrySnapshot.missing].filter(entry =>
      drafts.has(draftRowOf(entry)) && !available.has(draftRowOf(entry)));
    setEntrySnapshot({ entries, missing });
  }
  const sections = useMemo(() => {
    const missing = entrySnapshot.missing.filter(entry => drafts.has(draftRowOf(entry))).map(entry => ({ ...entry, answer: null }));
    return autofillSections([...(entries ?? []), ...missing], view.show, view.q, drafts);
  }, [entries, entrySnapshot.missing, view.show, view.q, drafts]);
  // The BDE answers over BenchQ's, which the footer's Reset puts back; an answer only a BDE adds isn't one.
  const pendingLocation = [...drafts].some(isLocationKey);
  const resettable = useMemo(() => (entries ?? []).filter((entry) =>
    !drafts.has(draftRowOf(entry)) && !(pendingLocation && isLocationKey(entry.key)) &&
    isEditable(entry) && statusOf(entry) === "edited" && !["self-id", "ask"].includes(sourceOf(entry, entries) ?? "")), [entries, drafts, pendingLocation]);

  const reduceMotion = useReducedMotion();
  const scrollingTo = useRef(false);
  const scrollSettled = useRef<number>(undefined);
  const trackTopic = useCallback(() => {
    const pane = contentRef.current;
    if (!pane || scrollingTo.current) return;
    const cards = Array.from(pane.querySelectorAll<HTMLElement>("[data-autofill-topic]"));
    const bounds = pane.getBoundingClientRect();
    const overflow = pane.scrollHeight - pane.clientHeight;
    const atEnd = overflow > 1 && overflow - pane.scrollTop < 2;
    const line = bounds.top + Math.min(80, pane.clientHeight * 0.24);
    const active = atEnd ? cards.at(-1) : cards.findLast(card => card.getBoundingClientRect().top <= line) ?? cards[0];
    setActiveId((active?.dataset.autofillTopic as AutofillTopicId | undefined) ?? null);
  }, []);
  const resumeTracking = useCallback(() => {
    window.clearTimeout(scrollSettled.current);
    scrollingTo.current = false;
    trackTopic();
  }, [trackTopic]);
  const pickTopic = (id: AutofillTopicId) => {
    const pane = contentRef.current;
    const card = pane?.querySelector<HTMLElement>(`[data-autofill-topic="${id}"]`);
    if (!pane || !card) return;
    setActiveId(id);
    scrollingTo.current = true;
    window.clearTimeout(scrollSettled.current);
    pane.scrollTo({ top: pane.scrollTop + card.getBoundingClientRect().top - pane.getBoundingClientRect().top - 12,
      behavior: reduceMotion ? "instant" : "smooth" });
    scrollSettled.current = window.setTimeout(resumeTracking, 175);
  };
  const topics = sections.map(({ id }) => id).join(" ");
  const hasData = Boolean(entries);
  useEffect(() => {
    const pane = contentRef.current;
    if (!pane) return;
    let frame = 0;
    const onScroll = () => {
      if (scrollingTo.current) {
        window.clearTimeout(scrollSettled.current);
        scrollSettled.current = window.setTimeout(resumeTracking, 140);
      } else {
        cancelAnimationFrame(frame);
        frame = requestAnimationFrame(trackTopic);
      }
    };
    const observer = new ResizeObserver(onScroll);
    observer.observe(pane);
    pane.querySelectorAll("[data-autofill-topic]").forEach(card => observer.observe(card));
    pane.addEventListener("scroll", onScroll, { passive: true });
    pane.addEventListener("wheel", resumeTracking, { passive: true });
    pane.addEventListener("touchstart", resumeTracking, { passive: true });
    pane.addEventListener("pointerdown", resumeTracking);
    onScroll();
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
      window.clearTimeout(scrollSettled.current);
      scrollingTo.current = false;
      pane.removeEventListener("scroll", onScroll);
      pane.removeEventListener("wheel", resumeTracking);
      pane.removeEventListener("touchstart", resumeTracking);
      pane.removeEventListener("pointerdown", resumeTracking);
    };
  }, [hasData, topics, trackTopic, resumeTracking]);

  const onListKey = (event: KeyboardEvent<HTMLDivElement>) => {
    if (scrollingTo.current && !isTyping(event.target) && /^(ArrowUp|ArrowDown|PageUp|PageDown|Home|End| |j|k)$/.test(event.key)) resumeTracking();
    if (event.metaKey || event.ctrlKey || event.altKey || isTyping(event.target) || (event.key !== "j" && event.key !== "k")) return;
    const rows = Array.from(listRef.current?.querySelectorAll<HTMLElement>("[data-autofill-nav]") ?? []);
    if (!rows.length) return;
    event.preventDefault();
    const at = rows.indexOf(document.activeElement as HTMLElement);
    rows[event.key === "j" ? Math.min(rows.length - 1, at + 1) : Math.max(0, at < 0 ? 0 : at - 1)]?.focus();
  };

  if (!entries && isNotFoundError(autofillQuery.error)) {
    return <Scroll><NotFoundState title="Autofill answers not found" description="This resume version doesn't exist or isn't available to you." backHref={toHref("resumes")} backLabel="Back to resumes" /></Scroll>;
  }
  if (!entries && autofillQuery.error) {
    return <Scroll><div className="mx-auto w-full max-w-3xl p-4"><ErrorState variant="page" error={autofillQuery.error} onRetry={() => void autofillQuery.refetch()} /></div></Scroll>;
  }
  if (!autofillQuery.data) return <AutofillSkeleton />;

  const rowProps = { canEdit, isSaving: saving.isPending || batchSaving, onSave, onEditInBuilder, openKey, onOpened: () => setOpenKey(null), onPickQuestion: pickQuestion, reloads, refused };
  const query = view.q.trim();
  const active = activeId && sections.some(({ id }) => id === activeId) ? activeId : sections[0]?.id ?? null;
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-[var(--color-surface)] lg:flex-row">
      <AutofillRail sections={sections} activeId={active} onPick={pickTopic}>
        <AutofillSearch search={search} onSearch={setSearch} searchRef={searchRef} />
      </AutofillRail>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <div ref={contentRef} className="min-h-0 flex-1 overflow-y-auto">
        <div ref={listRef} onKeyDown={onListKey} className="@container mx-auto w-full max-w-245 px-3 pb-4 pt-4 sm:px-6 sm:pt-6">
          <AutofillToolbar summary={summary} versionNumber={versionNumber} isDirty={isDirty} />
          {hints.length > 0 && !query && view.show === "all" && (
            <details className="mt-3 rounded-lg border border-[var(--color-border)] p-3 text-sm">
              <summary className="cursor-pointer font-medium">Suggested details to review ({hints.length})</summary>
              <div className="mt-2 flex flex-wrap gap-2">{hints.map(([id,label]) =>
                <Button key={label} type="button" size="sm" variant="secondary" className="h-auto max-w-full whitespace-normal" onClick={()=>pickTopic(id)}>{label}</Button>)}</div>
            </details>
          )}
          <div className="mt-4 flex flex-wrap items-center gap-2">
            <label htmlFor="autofill-filter" className="text-caption text-[var(--color-text-2)]">Show</label>
            <select id="autofill-filter" className="bq-input w-auto" value={view.show} onChange={(event) => {
              const show = AutofillView.shape.show.parse(event.target.value);
              setView({ q: search, show });
            }}>
              {Object.entries(FILTERS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </div>
          <div className="mt-4 space-y-4 sm:space-y-5">
            {isDirty ? (
              <Note tone="info">This resume has unsaved changes. These answers come from the last saved version: save it in the Builder to see your changes here.</Note>
            ) : null}
            {isStale ? (
              <Note tone="danger" action={<Button size="sm" variant="secondary" disabled={batchSaving || saving.isPending || autofillQuery.isFetching} onClick={() => {
                void autofillQuery.refetch().then((result) => {
                  if (!result.isSuccess) return;
                  setReloads((current) => reloadRows(current, refused));
                  setIsStale(false);
                  setRefused(new Set());
                });
              }}>Reload</Button>}>
                An answer changed since you opened this page. Reload to see the latest, then make your change again.
              </Note>
            ) : null}
            {!canEdit ? <Note tone="info">You can view these answers. The candidate&apos;s BDE changes them.</Note> : null}
            {sections.length > 0 ? sections.map((section) => (
              <AutofillSectionCard key={section.id} section={section} entries={entries ?? []} {...rowProps}
                isEditingSection={canEdit && editingSections.has(section.id)} />
            )) : (
              <div className="rounded-[var(--radius-lg)] border border-dashed border-[var(--color-border-strong)] px-4 py-10 text-center">
                <p className="text-body-strong text-[var(--color-text)]">{query ? `No question matches “${query}”.` : view.show === "all" ? "No questions yet." : "No questions match this filter."}</p>
                {query ? (
                  <Button size="sm" variant="ghost" className="mt-2" onClick={() => { setSearch(""); setView({ q: "", show: view.show }); }}>Clear the search</Button>
                ) : null}
                {view.show !== "all" ? (
                  <Button size="sm" variant="ghost" className="mt-2" onClick={() => setView({ q: search, show: "all" })}>Show all questions</Button>
                ) : null}
              </div>
            )}
          </div>
        </div>
        </div>
          <AutofillFooter canEdit={canEdit} hasDrafts={drafts.size > 0} resettable={resettable.length} isSaving={saving.isPending}
            onReset={() => onSave((onlyThis) => resetAllChange(resettable, onlyThis))} />
      </div>
    </div>
  );
}

function Scroll({ children }: { children: React.ReactNode }) {
  return <div className="min-h-0 min-w-0 flex-1 overflow-y-auto bg-[var(--color-surface)]">{children}</div>;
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
