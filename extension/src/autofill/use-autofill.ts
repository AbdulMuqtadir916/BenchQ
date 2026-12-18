import { REFERRAL } from "./answer-keys";

/** The questions real forms ask most (44 forms, 2026-12-12) and the new ones they needed. */
const COMMON_KEYS = ["phone", "email", "linkedin-url", "current-company", "visa-sponsorship", "work-auth-status", "gender", "race", "veteran-status", "disability-status", "salary-expectation", "start-date", "notice-period-days", "years-experience", "address-city", "address-region", "address-country", "preferred-name", "portfolio-url", "github-url", "relocation-willing", "onsite-work", "former-employee", "government-work", "relative-at-company", "government-official", "us-eastern-hours", "clearance-eligible", "open-source"];
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { draftQuestion, routeQuestions, type AutofillFeatures, type ContextualAnswer, type RouteField, getResumeAnswers, getResumeFile, isSessionExpired, saveResumeAnswers } from "../api";
import { aiFill, canDraft, contextualQuestions, educationFill, hidesOptions, needsEducationOptions, ROUTING_BUDGET_MS, routedQuestions, routeFieldOf, withShownOptions } from "./ai-step";
import { TRACE_AUTOFILL, traceAutofill } from "./autofill-trace";
import { educationWording, NEEDS_CREDENTIAL } from "./education-question";
import { routedAnswer } from "./route-operation";
import { accepts, documentOf, DOCX_MIME, fileKey, fitsUpload, formatFor, PDF_MIME, resumeUploadOf, uploadOf, withCoverLetterFile, withResumeFile, type DocumentKind } from "./documents";
import { locationSearch, usLocationRegion } from "./options";
import { REMOTE_RESIDENCE } from "./match";
import { appliedForm, cannotVerifyForm, fieldLabel, forgetForms, formOf, needsRequiredAnswer, rememberRows } from "./form-memory";
import { forgetOwnFiles } from "./own-files";
import { pendingPicks } from "./pending-fill";
import { ownOptions, writeFor, writeForEach } from "./choices";
import { ambiguousVeteranLabel, asksMilitaryService } from "./military";
import { sendToBackground } from "./connection-store";
import { checkJob, confirmationKey, hostOf } from "./job-check";
import { withJobSite } from "./job-site";
import { answersFromResume, historyOf, type HistoryRecords } from "./resume-answers";
import { afterSwitch } from "./candidate-switch";
import { agreeingOption } from "./form-defaults";
import { buildReview, isEducationRecordField, isLocationChoice, sponsorshipFor, suggestedRow, typeOf, withHistory } from "./review";
import { builtAnswers, saveOffer, shownAnswers } from "./save-answer";
import { missingAccess, requestAccess, type SiteAccess } from "./site-access";
import { canonical, questionOf } from "./text";
import {
  addEntryIn, chooseChoice, fileShownOnPage, fillChoice, fillField, flaggedFields, focusField, keepPageMemory, listChoices, probeChoices, readTab, recallPageMemory, rejectedFields, removeDetectedAttachment, removeFileOnPage, scanTab, takeBackField, undoCount, undoFills,
  type TabScan,
} from "./tab-bridge";
import type {
  AppliedForm, AutofillRun, BankEntry, Connection, FillResult, FieldWrite, PageSignals, ResumeFile, ResumeFileSource, ReviewRow, RunItem, TabField, WriteContext,
} from "./types";

const RESCAN_DELAY_MS = 500;
const WATCH_MS = 2000;
const LAST_LOOK_MS = 4000;
const TOP_FRAME = 0;
const DOCUMENT_KINDS = ["resume", "cover-letter"] as const;
const LATE_CHECK_MS = 300;
/** Allow nested dependent fields, with a ceiling for pages that keep creating new controls. */
const PASSES = 5;
/** "Add another" (#132): at most this many blocks a run adds, with a pause for each block to appear. */
const MAX_ENTRIES = 5;
const ENTRY_MS = 700;
type MatchingRun = { signal: AbortSignal; context?: WriteContext; authorized?: Promise<boolean> };

/** A résumé's answers with what came with them, kept together: its built answers by key (a save says which one the BDE
 * was shown, docs/02 §8.4) and its school and job records (`withHistory`). */
type Answers = { features?: AutofillFeatures; skills?: import("./skills").SkillFact[]; entries: BankEntry[]; built: Map<string, unknown>; answered: Map<string, unknown>; history: HistoryRecords };
const NO_HISTORY: HistoryRecords = { education: [], work: [] };
const noAnswers = (): Answers => ({ entries: [], built: new Map(), answered: new Map(), history: NO_HISTORY });
/** Once the résumé is attached, the form is read every 400 ms until it has been still for three looks, after five at
 * least (2 s) and 30 at most: a site that reads the file (Lever's "Analyzing resume…") fills fields of its own first. */
const SETTLE = { every: 400, least: 5, still: 3, most: 30 };
/** Once BenchQ took its old file off, the page only has to bring its upload back: a look every 250 ms, still for one. */
const SETTLE_AFTER_REMOVE = { every: 250, least: 2, still: 1, most: 16 };
/** A new page of the form gets to finish loading (its dropdowns, its later fields) before it fills on its own: a look
 * every 300 ms until it has been still for two, six seconds at most. */
const SETTLE_NEW_PAGE = { every: 300, least: 2, still: 2, most: 20 };
/** What a run is doing before it fills, said in the panel so a change of résumé never looks stuck. */
const STEP_REMOVING = "Taking the old resume's file off…";
const STEP_CLEARING = "Clearing what the old resume filled…";
const STEP_READING = "Letting the page read the file…";
const STEP_NEW_PAGE = "New page: letting it finish loading…";
/** Said while AI answers what the rules left: what is happening, not how, and no promise that all of it fills (2026-12-14). */
const STEP_AI = "Working on the remaining questions…";
/** The Autofill press reads the dropdowns that show their options only once opened, before anything is filled. */
const STEP_SCAN = "Scanning fields…";
/** A question that keeps several answers says so: "mark all that apply", "select any that apply". */
const ALL_THAT_APPLY = /\b(?:all|any)\s+that\s+apply\b/i;
/** How often a run looks at the form after a pass before it counts the form as changed under it, and the wait between. */
const LOOKS_AFTER_PASS = 3;
const LOOK_AGAIN_MS = 250;
const STALE: FillResult = { status: "stale", current: "" };
const PAGE_UNREADABLE = "BenchQ can't read this page. You can still fill the form yourself.";
const REVIEW_FAILED = "BenchQ couldn't work out this form.";
const ANSWERS_UNAVAILABLE = "Could not load this resume's answers. Try again.";
const PAGE_RESET = "The page reset this value.";
/** An upload the site emptied once BenchQ put the file on, with no chip naming it anywhere: not a reset, as a site that
 * reads a file often empties its upload. */
const FILE_NOT_SHOWN = "The form doesn't show this file. Check it's attached, or attach it again.";
/** An upload the site took away holds another résumé's file than the one picked: the form has no upload to put it in. */
const GONE_UPLOAD = "The form shows another file here. Remove it on the form, then attach this one.";
const STILL_UPLOADING = "The form hasn't finished uploading this file. Check it, or attach it again.";
const FORM_FLAGGED = "The form flagged this value.";
const UNVERIFIED = "BenchQ couldn't verify this value. Check it on the form.";
/** A résumé upload the page swapped out once it took a file (a chip for it, with a new input): the BDE changes it there. */
const UPLOAD_GONE = "The page changed this upload, so change the file there.";
const SAVE_STALE = "This answer changed in BenchQ after the page loaded, so it wasn't saved. The new one is shown now.";
const SAVE_FAILED = "Could not save this answer. Try again.";
const FAILURE_REASONS: Partial<Record<FillResult["status"], string>> = {
  changed: "This field changed after the review.",
  failed: "The form didn't accept this value.",
  "no-match": "None of the form's options clearly match this answer.",
  // The page drew the field again under the write: it's left for review and the run goes on (2026-12-10).
  stale: "BenchQ couldn't fill this field. Fill it on the form.",
};

/** Why a run stopped: BenchQ lost the application page, the tab moved to another job, or the candidate changed. Only
 * these stop a run; a form that changes under it doesn't (2026-12-10). */
export type StopReason = "access" | "job" | "candidate";
export type Outcome = { filled: number; handedBack: number; stopped: boolean; reason?: StopReason };
type FillableRow = ReviewRow & { write: FieldWrite };
type Pass = { filled: FillableRow[]; failed: number; late: number; stopped: boolean };

const isAttachment = (row: FillableRow) => row.write.type === "file";
const isFillable = (row: ReviewRow): row is FillableRow => row.status === "ready" && Boolean(row.write) && !row.field.isGone;

/** `resumeId`: the résumé version the answers come from (docs/02 §8.1); null when the candidate has none, so the form is
 * reviewed with no answers; undefined while the panel is still finding out, so nothing is reviewed yet. `fileName`: what
 * its file is called on the form, without the extension (07 Q52). */
type Options = {
  connection: Connection;
  firmId: string | null;
  resumeId: string | null | undefined;
  draftCompany?: string | null;
  fileName?: string | null;
  /** A file the BDE picked from their computer for this candidate (the résumé card's upload button): it goes on the form
   * in place of the résumé's own, named the same way. Kept in the panel's memory only, never saved or sent to BenchQ. */
  pickedFile?: ResumeFile | null;
  /** The cover letter the BDE picked from their computer for this job (the Cover letter section): it goes on the form's
   * cover-letter upload as it is, by its own name. Kept in the panel's memory only, never saved or sent to BenchQ. */
  coverLetterFile?: ResumeFile | null;
  onSessionExpired: () => void;
  onAccessLost: () => void;
  /** The tab shows another job's page the BDE hasn't kept (the panel asks whether to disconnect): nothing fills, on its
   * own (a next page) or from a click, until they answer (PR #140's review, Abdul's #1). */
  isHeld?: boolean;
};

/** What a tab's review remembers while the panel is open. Switching tabs unmounts the review, so this lives outside it. */
type TabMemory = {
  lastScan: number;
  // Whether a new page of this application's form fills on its own (07 Q4): on once the BDE runs Autofill here, off
  // after Undo. It lasts through the form's pages, page loads included.
  autoSteps: boolean;
  // What each field held once BenchQ filled it. A form can reformat a value, and that field is done, not fillable again.
  settled: Map<string, string>;
  // What BenchQ couldn't fill, and why. Those are the BDE's until the page loads again.
  handedBack: Map<string, string>;
  // The options each handed-back field listed then: a list that changes since (a State list that loads once the country
  // is picked) makes the field fillable again (plan v4, PR 1).
  handedOptions: Map<string, string>;
  // What each field held when last read, and the fields that changed since without BenchQ: Autofill leaves those alone.
  seen: Map<string, string>;
  edited: Set<string>;
  // Fields that held a value when BenchQ first saw them, typed earlier or filled by the site: Autofill leaves those too.
  found: Set<string>;
  // Dropdowns Autofill opened and found no clear option in: the BDE can pick one from the panel.
  unmatched: Set<string>;
  // The résumé each of BenchQ's fills came from. Another résumé picked later refills those fields, and only those.
  filledFrom: Map<string, string | null>;
  // The answer BenchQ wrote into each field. A saved answer changed since then refills a field still holding what
  // BenchQ wrote (Q7); the form reformatting that same answer isn't a change.
  wrote: Map<string, string>;
  // Which file BenchQ attached to each upload (`fileKey`): another file of the same name is a new file (#148).
  attachedId: Map<string, string>;
  // The file BenchQ attached to each upload: the Resume section still shows it when the site swaps the input for a chip.
  attached: Map<string, string>;
  // Each upload BenchQ attached a file to, as the form had it then, and where among the form's fields: a site that takes
  // the upload away once it has the file, naming the file instead (Reddit's Greenhouse form), keeps its row (`goneUpload`).
  uploads: Map<string, { field: TabField; index: number }>;
  // What the BDE saved for next time, by field, and to which résumé: the row says so while the field still holds it and
  // that résumé is picked (07 Q58).
  saved: Map<string, { resumeId: string; value: string }>;
  // The questions the AI was asked on this page load (`routeIdentity`) and the saved answer or draft it pointed each
  // to. A question is asked once, whatever came back (no retries, decided 2026-12-10), and another tab picked, or the
  // panel opened again, doesn't offer Autofill again for questions already asked (2026-12-08).
  routed: Set<string>;
  routeHints: Map<string, string>;
  optionProbes: Map<string, Awaited<ReturnType<typeof probeChoices>>>;
  contextualAnswers: Map<string, ContextualAnswer>;
  // A run the panel left before it ended (another tab picked, the panel closed): it goes on, from the fields still to
  // fill, once the panel is back on this page.
  resumeRun: boolean;
};

/** What a page load wipes. */
const pageMemory = () => ({
  settled: new Map<string, string>(), handedBack: new Map<string, string>(), handedOptions: new Map<string, string>(), seen: new Map<string, string>(), edited: new Set<string>(),
  found: new Set<string>(), unmatched: new Set<string>(), filledFrom: new Map<string, string | null>(), wrote: new Map<string, string>(), attachedId: new Map<string, string>(),
  attached: new Map<string, string>(), uploads: new Map<string, { field: TabField; index: number }>(),
  saved: new Map<string, { resumeId: string; value: string }>(),
  routed: new Set<string>(), routeHints: new Map<string, string>(),
  optionProbes: new Map<string, Awaited<ReturnType<typeof probeChoices>>>(), contextualAnswers: new Map<string, ContextualAnswer>(),
  resumeRun: false,
});


const tabMemory = new Map<string, TabMemory>();

function memoryOf({ tabId, applicationId, userId, generation }: Connection): TabMemory {
  const key = JSON.stringify([tabId, userId, applicationId, generation]);
  const found = tabMemory.get(key);
  if (found) return found;
  const fresh: TabMemory = { lastScan: 0, autoSteps: false, ...pageMemory() };
  tabMemory.set(key, fresh);
  return fresh;
}

/** The tab memory, kept for the page load it's about (`TabScan.loadId`) by BenchQ's own script on the page, in memory
 * only (`keepPageMemory`): the panel's own memory goes when it closes, and a panel opened again on the same page takes
 * up what BenchQ filled there, so its own fills (the résumé's file among them) aren't taken for someone else's. A
 * reload of the page starts afresh, and closing the tab drops it. It holds the form's answers, so none of it goes into
 * Chrome storage (docs/team/arbaz.md, `form_data`; PR #169's review). */
type Stored<T> = T extends Map<infer K, infer V> ? [K, V][] : T extends Set<infer V> ? V[] : T;
type StoredMemory = { [K in keyof Omit<TabMemory, "contextualAnswers">]: Stored<TabMemory[K]> } & { loadId: string };
type MemoryOwner = Pick<Connection, "tabId" | "applicationId" | "userId" | "generation">;
/** By the BDE and the application: another BDE signed in on this browser never takes it up. */
const memoryKey = ({ applicationId, userId, generation }: MemoryOwner) => generation ? JSON.stringify([userId, applicationId, generation]) : `${userId}:${applicationId}`;

function saveMemory(owner: MemoryOwner, memory: TabMemory, loadId: string | null | undefined) {
  if (!loadId) return;
  const { contextualAnswers: _answers, ...pageState } = memory;
  const stored = { ...Object.fromEntries(Object.entries(pageState).map(([name, value]) =>
    [name, value instanceof Map || value instanceof Set ? [...value] : value])), loadId };
  void Promise.resolve().then(() => keepPageMemory(owner.tabId, memoryKey(owner), stored)).catch(() => undefined);
}

/** The memory kept for this page load, put into `memory`: whether there was one. */
async function restoreMemory(owner: MemoryOwner, memory: TabMemory, loadId: string | null | undefined) {
  if (!loadId) return false;
  const stored = await Promise.resolve().then(() => recallPageMemory(owner.tabId, memoryKey(owner)))
    .catch(() => null) as StoredMemory | null;
  if (!stored || stored.loadId !== loadId) return false;
  Object.assign(memory, {
    lastScan: stored.lastScan, autoSteps: stored.autoSteps, settled: new Map(stored.settled), handedBack: new Map(stored.handedBack),
    handedOptions: new Map(stored.handedOptions ?? []),
    seen: new Map(stored.seen), edited: new Set(stored.edited), found: new Set(stored.found), unmatched: new Set(stored.unmatched),
    filledFrom: new Map(stored.filledFrom), wrote: new Map(stored.wrote), attachedId: new Map(stored.attachedId),
    attached: new Map(stored.attached), uploads: new Map(stored.uploads ?? []), saved: new Map(stored.saved), resumeRun: Boolean(stored.resumeRun),
    routed: new Set(stored.routed ?? []), routeHints: new Map(stored.routeHints ?? []),
    optionProbes: new Map(stored.optionProbes ?? []),
  } satisfies Omit<TabMemory, "contextualAnswers">);
  return true;
}

/** What closing the panel loses: the memory of the tabs it had open. What their pages keep stays. */
export function forgetOpenTabs() {
  tabMemory.clear();
}

export function forgetTabs() {
  tabMemory.clear();
  pendingPicks.clear();
  forgetForms();
  forgetOwnFiles();
}

/** What a tab remembers a field by: the control itself, which keeps its id while the page lasts, else its label and
 * place. A block of fields added above it then can't move what's remembered onto another field. */
const memoKeyOf = ({ key, field }: Pick<ReviewRow, "key" | "field">) => (field.stableId ? `${field.frameId}:${field.stableId}` : key);


/** The same answer for `field` as a later look found it: a pick of a list's option goes by its wording, as option ids
 * restart with every look, and is null once that option is gone. Any other write stays as it was. */
function sameAnswer(row: FillableRow, field: TabField): FieldWrite | null {
  const { write } = row;
  const idNow = (id: string) => {
    const label = row.field.options.find(option => option.id === id)?.label;
    return label === undefined ? undefined : field.options.find(option => option.label === label)?.id;
  };
  if (write.type === "option") {
    const optionId = idNow(write.optionId);
    return optionId === undefined ? null : { ...write, optionId };
  }
  if (write.type === "check" && write.optionIds) {
    const optionIds = write.optionIds.map(idNow);
    return optionIds.every((id): id is string => id !== undefined) ? { ...write, optionIds } : null;
  }
  return write;
}

type OnForm = { row: FillableRow } | { isSame: true } | { isGone: true } | { reason: string };

/** `row` as a later look found it on the form: the same control or, where the page drew it again, the same question. The
 * rules' answer is worked out again against what the field offers now; any other answer (the AI's, the BDE's pick) is
 * matched to it by its wording (2026-12-10). */
function onForm(row: FillableRow, shown: readonly ReviewRow[]): OnForm {
  const fresh = shown.find(item => memoKeyOf(item) === memoKeyOf(row)) ?? shown.find(item => item.key === row.key);
  if (!fresh || fresh.field.isGone) return { isGone: true };
  if (fresh.needsOwnershipCheck || fresh.status === "blocked") return { reason: FAILURE_REASONS.changed! };
  if (fresh.status === "same") return { isSame: true };
  // A value someone put there meanwhile (the site, or the BDE typing) stays: it's the form's shape that changed, not
  // whose answer the field holds. An emptied field, or one as it was, takes the answer.
  const now = fresh.field.current.trim();
  if (now && now !== row.field.current.trim()) return { reason: FAILURE_REASONS.changed! };
  if (isFillable(fresh)) return { row: fresh };
  const write = sameAnswer(row, fresh.field);
  return write ? { row: { ...row, key: fresh.key, field: fresh.field, write } } : { reason: FAILURE_REASONS["no-match"]! };
}

/** A choice's options, in any order: the same options reordered, or given new ids, are no change (the review of v4,
 * issue 6), so a field handed back stays handed back. */
const optionsOf = ({ options }: TabField) => options.map(({ label }) => label.trim()).sort().join("\u0000");

/** Keep the reason a field was handed back. When a dependent menu changes, the content writer still enforces the
 * original attempt boundary for a field that was already mutated. */
function handBack(memory: TabMemory, row: Pick<ReviewRow, "key" | "field">, reason: string) {
  const key = memoKeyOf(row);
  memory.handedBack.set(key, reason);
  memory.handedOptions.set(key, optionsOf(row.field));
}

/** The upload BenchQ attached `name` to, for a look that finds the upload gone while the page names the file: the field
 * as the form had it, holding the file and marked gone, and where it was. It reads as BenchQ's fill, which it is, not as
 * a value the BDE changed or the page reset. */
function goneUpload(memory: TabMemory, name: string, kind: DocumentKind): { key: string; field: TabField; index: number } | null {
  const found = [...memory.uploads].reverse().find(([key, { field }]) => memory.attached.get(key) === name && documentOf(field) === kind);
  if (!found) return null;
  const [key, { field, index }] = found;
  return { key, field: { ...field, current: name, complete: true, isGone: true }, index };
}

const uploadedFile = (memory: TabMemory, kind: DocumentKind) => [...memory.attached].reverse().find(([key]) => {
  const field = memory.uploads.get(key)?.field;
  return (field ? documentOf(field) : "resume") === kind;
})?.[1] ?? null;

const uploadedResume = (memory: TabMemory) => uploadedFile(memory, "resume");

/** A row for an upload the site took away (`goneUpload`): BenchQ's fill while it holds the file asked for, else the
 * BDE's to change on the form. */
const goneRow = (row: ReviewRow): ReviewRow => (!row.field.isGone || row.status === "same" ? row
  : { ...row, status: "manual", reason: row.field.isUploading ? STILL_UPLOADING : GONE_UPLOAD, write: undefined, isStale: undefined });

/** The message plus why, so a failure says what actually went wrong instead of looking like every other one. */
function explain(message: string, error: unknown): string {
  console.error("BenchQ autofill:", error);
  return `${message} (${error instanceof Error ? error.message : String(error)})`;
}

function plural(count: number, word: string) {
  return `${count} ${word}${count === 1 ? "" : "s"}`;
}

/** Fresh rows, given what the tab remembers. `justFilled` marks a look straight after BenchQ wrote to the form: what
 * changed then is BenchQ's doing. Any other change is the BDE's, and Autofill won't write over it, nor over a value the
 * form held when BenchQ first saw it: that one shows as kept, for the BDE to replace if they want. A field BenchQ
 * filled from another résumé than `resume` is ready again when this résumé answers it differently. */
function withMemory(rows: ReviewRow[], memory: TabMemory, resume: string | null, justFilled?: ReadonlySet<string>): ReviewRow[] {
  const { filledFrom, settled } = memory;
  return rows.map((row) => {
    const out = rememberedRow(row, memory, resume, justFilled);
    // Still holding what BenchQ wrote there for another résumé: it doesn't count as filled for this one.
    const key = memoKeyOf(row);
    const isOldFill = out.status !== "same" && filledFrom.has(key) && filledFrom.get(key) !== resume
      && Boolean(row.field.current) && settled.get(key) === row.field.current;
    return isOldFill ? { ...out, isOldFill: true } : out;
  });
}

function rememberedRow(row: ReviewRow, memory: TabMemory, resume: string | null, justFilled?: ReadonlySet<string>): ReviewRow {
  const { settled, handedBack, seen, edited, found, unmatched, filledFrom, wrote } = memory;
  const key = memoKeyOf(row);
  const { field: { current } } = row;
  // A fill of BenchQ's from another résumé, untouched since, that this résumé doesn't answer: it mustn't stay behind.
  const isStale = filledFrom.has(key) && filledFrom.get(key) !== resume && Boolean(current) && settled.get(key) === current;
  // Never filled, so there's nothing to remember, and a value like an SSN shouldn't linger here. Only an upload BenchQ
  // attached can be stale: the picked résumé has no file of its own.
  if (row.status === "blocked") return isStale && row.field.kind === "file" ? { ...row, isStale: true } : row;
  if (justFilled?.has(key)) {
    if (current) settled.set(key, current);
    else handBack(memory, row, row.field.kind === "file" ? FILE_NOT_SHOWN : PAGE_RESET);
  }
  const last = seen.get(key);
  seen.set(key, current);
  if (last === undefined && current && !justFilled?.has(key)) found.add(key);
  if (!justFilled && last !== undefined && last !== current) {
    edited.add(key);
    handedBack.delete(key);
    memory.handedOptions.delete(key);
  }
  const isOtherResumes = filledFrom.has(key) && filledFrom.get(key) !== resume;
  // The new context proposes the exact value already on the page. Keep it and update its source instead of taking it
  // back as stale and leaving the field empty.
  if (isOtherResumes && row.status === "same") {
    filledFrom.set(key, resume);
    return row;
  }
  // New options on the form ("State" once the country is picked): BenchQ tries the field again.
  if (handedBack.has(key) && memory.handedOptions.has(key) && memory.handedOptions.get(key) !== optionsOf(row.field)) {
    handedBack.delete(key);
    memory.handedOptions.delete(key);
    unmatched.delete(key);
  }
  const reason = handedBack.get(key);
  if (reason && (row.status === "same" || row.status === "ready")) {
    return { ...row, status: "manual", reason, write: undefined, ...(unmatched.has(key) ? { canChoose: true } : {}) };
  }
  if (row.status !== "ready") return isStale ? { ...row, isStale: true } : row;
  // The saved answer changed since BenchQ filled this field, which still holds what BenchQ wrote: ready again (Q7). For
  // an upload, another file, even one of the same name (#148).
  const offered = row.write?.type === "file" ? fileKey(row.write) : row.proposed ?? "";
  const isNewAnswer = wrote.has(key) && wrote.get(key) !== offered;
  if (settled.get(key) === current && !isOtherResumes && !isNewAnswer) return { ...row, status: "same" as const };
  if (current && edited.has(key)) return { ...row, status: row.write?.type === "text" ? "kept" : "same" };
  if (row.field.prefilledIdentity && ["first-name", "last-name", "full-name", "email", "phone"].includes(typeOf(row.field) ?? "")) return row;
  // A phone box the site starts with only its dial code ("+1") holds no number: Autofill types it over the code.
  if (current && found.has(key) && !settled.has(key) && !(typeOf(row.field) === "phone" && /^\+\d{1,4}$/.test(current.trim()))) {
    return { ...row, status: "kept" as const };
  }
  return row;
}

/** A field the BDE typed while BenchQ watched can be kept for next time (07 Q18, Q58): never one the form held before
 * BenchQ looked, and once saved the row says so while the field still holds what was saved. */
function withSaveOfferIn(memory: TabMemory, built: ReadonlyMap<string, unknown>, answered: ReadonlyMap<string, unknown>,
  resumeId: string | null) {
  return (row: ReviewRow, answers: BankEntry[]): ReviewRow => {
    const key = memoKeyOf(row);
    if (!memory.edited.has(key) || memory.found.has(key)) return row;
    const saved = memory.saved.get(key);
    if (saved && saved.resumeId === resumeId && saved.value === row.field.current.trim()) return { ...row, saveOffer: "saved" };
    const offer = saveOffer(row, answers, built, answered);
    return offer ? { ...row, saveOffer: offer } : row;
  };
}

/** One connected tab's review, held in memory: scan the page, match it against the picked résumé's answers, fill what
 * has an answer, verify it stuck, follow what happens on the form, and undo. Unmounting (another tab, sign-out) drops
 * the answers. */
export function useAutofill({ connection, firmId, resumeId, draftCompany = null, fileName = null, pickedFile = null, coverLetterFile = null, onSessionExpired, onAccessLost, isHeld = false }: Options) {
  // Read when a fill is about to start, which can be well after the render that started its run (a next page settles).
  const held = useRef(isHeld);
  // Each Autofill run's id: a wait for ADP's form that ran out isn't repeated within the run (page/events.ts).
  const runCount = useRef(0);
  useEffect(() => { held.current = isHeld; });
  // Whether the rows on show came from a look begun or ended while held, which may have read another job's page.
  const heldLook = useRef(false);
  const { tabId, applicationId, candidateId, job, confirmedHosts, userId, generation } = connection;
  // The application this tab served before, when another one: only then may a value on the form be that candidate's.
  const previous = connection.previous;
  const switchedFrom = previous?.applicationId ?? null;
  const previousGeneration = previous?.generation;
  const previousUser = previous?.userId;
  // The panel's own connection: every page write is checked against it right before the page changes (plan v4, PR 1).
  const writeContext = useMemo(() => (generation ? { generation, applicationId, userId } : undefined), [generation, applicationId, userId]);
  // The résumé and application context the review in hand answers from; selection changes wait for this exact scan.
  const [answeredFrom, setAnsweredFrom] = useState<string | null | undefined>(undefined);
  const [reviewedFor, setReviewedFor] = useState<{ applicationId: string; candidateId: string; resumeId: string | null; fileId: string | null; letterFileId: string | null } | null>(null);
  const resumeSource = `${applicationId}:${candidateId}:${resumeId ?? "none"}`;
  // The source of BenchQ's fills includes the linked application: same résumé, different job context can change answers.
  const resume = useRef(resumeSource);
  useEffect(() => { resume.current = resumeSource; }, [resumeSource]);
  const routeRun = useRef<AbortController | null>(null);
  const automaticRun = useRef<string | null>(null);
  const continuingRun = useRef<{ resume: string; id: string } | null>(null);
  const stopMatching = useCallback(() => routeRun.current?.abort(), []);
  useEffect(() => {
    if (isHeld) stopMatching();
  }, [isHeld, stopMatching]);
  useEffect(() => stopMatching, [firmId, generation, resumeSource, stopMatching, tabId, userId]);
  const [rows, setRows] = useState<ReviewRow[] | null>(null);
  const [scanning, setScanning] = useState(true);
  const [error, setError] = useState("");
  // The site this tab is on, while Chrome hasn't been told BenchQ may read it (a site outside the built-in list).
  const [access, setAccess] = useState<SiteAccess | null>(null);
  const [isAccessDenied, setIsAccessDenied] = useState(false);
  const [isAsking, setIsAsking] = useState(false);
  // The site asked about last, and whether Chrome's prompt is open: a second click while it is waits for the first.
  const accessKey = useRef("");
  const asking = useRef(false);
  const [bankEmpty, setBankEmpty] = useState(false);
  const [commonBlank, setCommonBlank] = useState(0);
  // The older one-question drafts: off where the contextual call drafts, as it does whenever the AI is on.
  const [draftsEnabled, setDraftsEnabled] = useState(false);
  const [hasOptionWork, setHasOptionWork] = useState(false);
  const [draftPage, setDraftPage] = useState<string | null>(null);
  const [unreadableFrames, setUnreadableFrames] = useState(0);
  const [unreadableApplicationFrames, setUnreadableApplicationFrames] = useState(0);
  const [signals, setSignals] = useState<PageSignals | null>(null);
  const memory = useRef(memoryOf(connection));
  const previousPageMemory = useRef<{ loadId: string; generation: string; memory: TabMemory } | null>(null);
  const checkedValues = useRef(new Map<string, string>());
  // Whether this panel took up the memory the session kept for the page (`restoreMemory`), and the page load the
  // current look is of, for keeping the memory with it.
  // The first look starts taking it up, and every look waits for that same restore: none reads the page as new while
  // it's still coming back, so a field BenchQ couldn't fill stays the BDE's (plan v4, PR 1). `applied`: the panel took
  // it up, once.
  const restore = useRef<{ done: Promise<boolean>; applied: boolean } | null>(null);
  const loadOf = useRef<string | null>(null);
  // What the run is doing before it fills (taking the old file off, attaching, waiting for the page), for the panel.
  const [step, setStep] = useState<string | null>(null);
  // The last file BenchQ attached on this page (07 Q53).
  const [attachedFile, setAttachedFile] = useState<string | null>(() => uploadedResume(memoryOf(connection)));
  const [filling, setFilling] = useState(false);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [run, setRun] = useState<AutofillRun | null>(null);
  const [undoable, setUndoable] = useState(0);
  const [undoNote, setUndoNote] = useState("");
  const [isFollowingSteps, setIsFollowingSteps] = useState(() => memoryOf(connection).autoSteps);
  // A run this page's panel left unfinished, for the panel to go on with once it's ready (`TabMemory.resumeRun`).
  const [resumeQueued, setResumeQueued] = useState(() => memoryOf(connection).resumeRun);
  // What the page does once it moves on (`followPage`, defined after Autofill, which it can run).
  const followPageRef = useRef<(reuseBank: boolean) => Promise<void>>(async () => undefined);
  const latestScan = useRef(0);
  const isScanRunning = useRef(false);
  const busy = useRef(false);
  const frames = useRef<Pick<TabScan, "scanIds" | "unreadableFrames" | "unreadableApplicationFrames">>({ scanIds: new Map(), unreadableFrames: 0 });
  // The fields of the last look, in the form's order: where an upload was, for when the site takes it away.
  const readFields = useRef<TabField[]>([]);
  const shownRows = useRef<ReviewRow[] | null>(null);
  // The answers the latest scan took, with what came with them, and the file: always one résumé's, never a mix.
  // `isRefused`: a file was offered that the form's upload won't take, so nothing is to replace what's attached.
  const bank = useRef<(Answers & { resumeId: string | null; file: ResumeFile | null; isRefused: boolean; letter: ResumeFile | null }) | null>(null);
  /** The newest scan's page, for the check a next page runs between renders (followPage). */
  const latestSignals = useRef<Parameters<typeof checkJob>[1]>(null);
  // The picked résumé's files, by version and kind: a version's file never changes, so each is fetched once, and a form
  // that takes only Word doesn't have the PDF made again on every look. Null: not found.
  const files = useRef(new Map<string, Omit<ResumeFile, "name"> | null>());
  // The name of the file Autofill attaches to the résumé upload, while the picked résumé has one, and where it came from.
  const [attachment, setAttachment] = useState<string | null>(null);
  const [attachmentSource, setAttachmentSource] = useState<ResumeFileSource | null>(null);
  // The picked résumé's file couldn't be loaded or made this time (BenchQ unreachable, or it failed to make one).
  const [fileProblem, setFileProblem] = useState(false);
  // The kinds the form's résumé upload takes, when the file offered isn't one of them; else null.
  const [refusedAccept, setRefusedAccept] = useState<string | null>(null);
  // The site swapped the upload for a chip that names the file BenchQ attached (07 Q53).
  const [attachedShown, setAttachedShown] = useState(false);
  // A look skipped because a run was busy, to take once it ends.
  const missedLook = useRef(false);

  /** The picked résumé's answers, with "How did you hear about us?" from where BenchQ found the job, and what came with
   * them. No résumé, no answers. A backend that sends no autofill for the version can't answer either. Only the scan
   * that asked keeps them, and only while it's the latest: a late answer for another résumé changes nothing. */
  const loadAnswers = useCallback(async (): Promise<Answers | null> => {
    if (!resumeId) return noAnswers();
    if (!firmId) {
      setError(ANSWERS_UNAVAILABLE);
      return null;
    }
    try {
      let skills: Answers["skills"];
      let features: AutofillFeatures | undefined;
      const entries = await getResumeAnswers(firmId, candidateId, resumeId, (facts, flags) => { skills = facts; features = flags; });
      if (entries) {
        return { skills, features, entries: withJobSite(answersFromResume(entries), job), built: builtAnswers(entries), answered: shownAnswers(entries), history: historyOf(entries) };
      }
      setError(ANSWERS_UNAVAILABLE);
      return null;
    } catch (e) {
      if (isSessionExpired(e)) onSessionExpired();
      else if ((e as { status?: number }).status === 404) onAccessLost();
      else setError(ANSWERS_UNAVAILABLE);
      return null;
    }
  }, [firmId, candidateId, resumeId, job, onSessionExpired, onAccessLost]);

  /** The file for the form's résumé upload, named for the form (Q52): the one the BDE picked in the panel, else the
   * picked résumé's (an uploaded base's first version as uploaded, any other made from its text: docs/02 §8.2), as
   * `format` when the upload takes only that kind. One that won't load leaves the upload to the BDE, and says so. */
  const loadFile = useCallback(async (format?: "pdf" | "docx"): Promise<ResumeFile | null> => {
    const named = (file: Omit<ResumeFile, "name">, extension: string) => ({ ...file, name: `${fileName?.trim() || "Resume"}.${extension}` });
    if (pickedFile) {
      setFileProblem(false);
      return named(pickedFile, /\.(pdf|docx?)$/i.exec(pickedFile.name)?.[1]?.toLowerCase() ?? (pickedFile.mimeType === DOCX_MIME ? "docx" : "pdf"));
    }
    if (!resumeId || !firmId) return null;
    const key = `${resumeId}:${format ?? ""}`;
    let found = files.current.get(key);
    if (found === undefined) {
      found = await (format ? getResumeFile(firmId, candidateId, resumeId, format) : getResumeFile(firmId, candidateId, resumeId)).catch(() => undefined);
      if (found === undefined) {
        setFileProblem(true);
        return null;
      }
      files.current.set(key, found);
    }
    setFileProblem(false);
    return found && named({ ...found, id: `benchq:${key}` }, found.mimeType === DOCX_MIME ? "docx" : "pdf");
  }, [firmId, candidateId, resumeId, fileName, pickedFile]);

  /** The cover letter for the form's cover-letter upload: the one the BDE picked in the panel for this job; none picked,
   * none. BenchQ is removing its cover letters (decided 2026-11-12), so none is read from it. */
  const loadCoverLetter = useCallback(async (): Promise<ResumeFile | null> => coverLetterFile, [coverLetterFile]);

  const readPage = useCallback(async (isCurrent: () => boolean) => {
    try {
      const missing = await missingAccess(tabId);
      if (isCurrent()) {
        const key = missing?.origins.join() ?? "";
        // Another site, or none: a "no" given on the last one says nothing about this one.
        if (key !== accessKey.current) {
          accessKey.current = key;
          setAccess(missing);
          setIsAccessDenied(false);
        }
        // The last page's review isn't this page's: clear it, so Autofill and Mark applied can't act on it here.
        if (missing) {
          shownRows.current = null;
          setRows(null);
          setReviewedFor(null);
        }
      }
      if (missing) return null;
      return { ...await scanTab(tabId), pending: await undoCount(tabId) };
    } catch (e) {
      if (isCurrent()) setError(explain(PAGE_UNREADABLE, e));
      return null;
    }
  }, [tabId]);

  const [routeNotice, setRouteNotice] = useState("");
  const [isMatching, setIsMatching] = useState(false);
  const noticeFields = useRef<string[]>([]);
  const [hasRouteWork, setHasRouteWork] = useState(false);
  // A question's options aren't part of it: a list drawn again (State's, once the country is in) is the same question,
  // asked of the AI once (2026-12-10).
  const routeIdentity = useCallback((row: ReviewRow) => JSON.stringify([
    firmId, candidateId, resumeId, applicationId, generation, tabId, loadOf.current,
    row.key, row.field.frameId, row.field.pageUrl, row.field.formId, row.field.stableId ?? row.field.id,
    row.field.label, row.field.kind, row.field.choiceMode, row.field.clues.sectionHeading,
    ...(bank.current?.features?.contextual ? [bank.current.features.context_revision, row.field.maxLength] : []),
  ]), [firmId, candidateId, resumeId, applicationId, generation, tabId]);
  const pendingRoutes = useCallback((current: ReviewRow[]) => {
    if (!bank.current?.features?.routing || current.some(row => row.needsOwnershipCheck)) return [];
    const pending = current.filter(row => {
      const id = routeIdentity(row);
      return !memory.current.routed.has(id);
    });
    return bank.current.features.contextual ? contextualQuestions(pending, true) : routedQuestions(pending);
  }, [routeIdentity]);
  const hasMatchingWork = useCallback((current: ReviewRow[]) => pendingRoutes(current).length > 0, [pendingRoutes]);
  const localOptionProbes = useCallback((current: ReviewRow[]) => {
    if (current.some(row => row.needsOwnershipCheck)) return [];
    return current.filter(row => (row.status === "manual" || row.status === "ready")
      && !row.field.current && !row.field.requiresOnPage && hidesOptions(row)
      && !memory.current.optionProbes.has(routeIdentity(row)));
  }, [routeIdentity]);

  const showRows = useCallback((next: ReviewRow[]) => {
    if (memory.current.contextualAnswers.size) {
      next = next.map(row => {
        if (row.status !== "manual" || row.field.current.trim() || row.isUnsaved || row.field.requiresOnPage) return row;
        const answer = memory.current.contextualAnswers.get(routeIdentity(row));
        return answer ? { ...row, contextualAnswer: answer } : row;
      });
    }
    if (memory.current.routeHints.size) {
      next = next.map(row => {
        if (row.status !== "manual" || row.isUnsaved || row.field.current.trim()) return row;
        const hint = memory.current.routeHints.get(routeIdentity(row));
        if (hint === "draft") return { ...row, canDraftWithAi: true };
        const entry = hint && bank.current?.entries.find(item => item.routingKey === hint);
        if (!entry) return row;
        return { ...row, suggestions: [entry, ...(row.suggestions ?? []).filter(item => item.routingKey !== hint)] };
      });
    }
    shownRows.current = next;
    setRows(next);
    if (noticeFields.current.length && !next.some(row => noticeFields.current.includes(routeIdentity(row)))) {
      noticeFields.current = [];
      setRouteNotice("");
    }
    setHasRouteWork(hasMatchingWork(next));
    // A dropdown BenchQ couldn't fill is the BDE's: its options are read on the next press, but it doesn't bring Autofill
    // back by itself (2026-12-10).
    setHasOptionWork(localOptionProbes(next).some(row => !memory.current.handedBack.has(memoKeyOf(row))));
  }, [hasMatchingWork, localOptionProbes, routeIdentity]);

  const review = useCallback((fields: TabField[], answers: BankEntry[], justFilled?: ReadonlySet<string>) => {
    const withSaveOffer = withSaveOfferIn(memory.current, bank.current?.built ?? new Map(), bank.current?.answered ?? new Map(),
      bank.current?.resumeId ?? null);
    const history = bank.current?.history ?? NO_HISTORY;
    const reviewed = withCoverLetterFile(withResumeFile(withHistory(buildReview(fields, answers, job, bank.current?.skills, history), history)
      .map(row => educationFill(row, history.education) ?? (row.status === "manual" && !row.field.current
        && educationWording(row.field.label) && !needsEducationOptions(row, history.education) && !row.source
        ? { ...row, reason: NEEDS_CREDENTIAL } : row)),
      bank.current?.file ?? null), bank.current?.letter ?? null);
    const next = withMemory(reviewed, memory.current, resume.current, justFilled).map<ReviewRow>((row) => {
      const shown = goneRow(withSaveOffer(row, answers));
      // A value BenchQ didn't write for this candidate is checked only on a tab that served another application: on any
      // other form it's the site's or the BDE's, and it stays kept as before (plan v4, PR 1).
      if (!generation || !switchedFrom || !row.field.current.trim() || row.status === "blocked") return shown;
      const key = memoKeyOf(row);
      const owned = memory.current.filledFrom.get(key) === resume.current && memory.current.settled.get(key) === row.field.current;
      const verified = reviewed.find(item => item.key === row.key)?.status === "same" && row.field.kind !== "file";
      const checkKey = JSON.stringify([generation, loadOf.current, resume.current, key, row.field.label]);
      if (owned || verified || checkedValues.current.get(checkKey) === row.field.current) return shown;
      const prior = previousPageMemory.current;
      if (row.field.kind !== "file" && row.field.stableId && prior?.loadId === loadOf.current &&
          prior?.generation === previousGeneration && prior?.memory.filledFrom.has(key) &&
          !prior.memory.edited.has(key) && prior.memory.settled.get(key) === row.field.current) {
        return { ...afterSwitch(shown), needsOwnershipCheck: true };
      }
      // A recruiter edit or an employer default can look just like a previous candidate's value. Keep it on the page
      // for review unless the earlier connection recorded writing it to this exact control.
      return { ...shown, status: "kept", write: undefined, needsOwnershipCheck: true };
    });
    showRows(next);
    // While the panel asks whether the tab moved on to another job, the look goes on (it's how the job is checked), but
    // that page's fields aren't this application's: none go into its form for Mark applied (PR #140's review).
    if (held.current || heldLook.current) return;
    const { settled } = memory.current;
    const autofilled = new Map(next.flatMap((row) => {
      const value = settled.get(memoKeyOf(row));
      return value === undefined ? [] : [[row.key, value] as const];
    }));
    rememberRows(formOf(applicationId), next, autofilled);
    saveMemory({ tabId, applicationId, userId, generation }, memory.current, loadOf.current);
  }, [applicationId, job, showRows, tabId, userId, generation, switchedFrom, previousGeneration]);

  const scan = useCallback(async (justFilled?: ReadonlySet<string>, reuseBank = false) => {
    // The résumés are still loading: there's nothing to answer from yet.
    if (busy.current || resumeId === undefined) {
      // Another file picked while a run is busy: looked at once the run ends (#148).
      if (busy.current) missedLook.current = true;
      return;
    }
    const isHeldAtStart = held.current;
    latestScan.current += 1;
    const run = latestScan.current;
    const isCurrent = () => run === latestScan.current && !busy.current;
    isScanRunning.current = true;
    setScanning(true);
    const reused = reuseBank && bank.current?.resumeId === resumeId ? bank.current : null;
    // The BDE's cover letter for this job, when they picked one.
    const letterLoad = loadCoverLetter();
    // A next page of the form keeps the answers; its file is looked at again (kept by version, so nothing is fetched).
    const [answers, loaded] = reused ? [reused, await loadFile()] : await Promise.all([loadAnswers(), loadFile()]);
    const page = answers ? await readPage(isCurrent) : null;
    if (page?.loadId && switchedFrom && previousGeneration && previousUser === userId &&
        (previousPageMemory.current?.loadId !== page.loadId || previousPageMemory.current?.generation !== previousGeneration)) {
      const prior: TabMemory = { lastScan: 0, autoSteps: false, ...pageMemory() };
      await restoreMemory({ tabId, applicationId: switchedFrom, userId, generation: previousGeneration }, prior, page.loadId);
      if (isCurrent()) previousPageMemory.current = { loadId: page.loadId, generation: previousGeneration, memory: prior };
    }
    // A panel opened again on a page it filled takes up what it knew there, once: its own fills stay its own, the
    // résumé's file among them, and nothing reads as another résumé's (`restoreMemory`).
    if (page && (restore.current ? !restore.current.applied : memory.current.lastScan === 0)) {
      restore.current ??= { done: restoreMemory({ tabId, applicationId, userId, generation }, memory.current, page.loadId), applied: false };
      const restored = await restore.current.done;
      if (isCurrent() && !restore.current.applied) {
        restore.current.applied = true;
        if (restored) {
          setAttachedFile(uploadedResume(memory.current));
          setIsFollowingSteps(memory.current.autoSteps);
          setResumeQueued(memory.current.resumeRun);
        }
      }
    }
    // The site swapped the upload out: does it still show the file BenchQ attached (07 Q53)? Without a chip naming it,
    // the file isn't taken as on the form. Asked before this look counts as the current one, so a newer look started
    // meanwhile wins and this one shows nothing (#148).
    const attachments = page ? await Promise.all(DOCUMENT_KINDS.map(async (kind) => {
      const name = uploadedFile(memory.current, kind);
      const upload = uploadOf(page.fields.filter((field) => !field.isAttachmentChip), kind);
      const detected = page.fields.some((field) => field.isAttachmentChip && documentOf(field) === kind && field.current === name);
      const shown = Boolean(name && !upload?.current.trim() && (detected || await fileShownOnPage(tabId, name).catch(() => false)));
      const gone = shown && !upload && name ? goneUpload(memory.current, name, kind) : null;
      return { name, upload, shown, gone };
    })) : [];
    if (page) {
      for (const { name, upload, shown } of attachments) {
        if (name && upload && shown) {
          page.fields = page.fields.map((field) => field === upload ? { ...field, current: name, complete: true } : field);
        }
      }
      const gone = attachments.flatMap(({ gone }) => gone ? [gone] : []).sort((a, b) => a.index - b.index);
      for (const { index, field } of gone) {
        page.fields = page.fields.filter((found) => !found.isAttachmentChip || documentOf(found) !== documentOf(field)
          || found.current !== field.current || found.frameId !== field.frameId);
        page.fields = [...page.fields.slice(0, index), field, ...page.fields.slice(index)];
      }
    }
    // Use the hidden upload's original file types too, so its replacement is ready before we remove anything.
    const wanted = page && loaded?.source !== "picked" ? formatFor(page.fields, loaded?.mimeType ?? PDF_MIME) : null;
    const offered = wanted ? await loadFile(wanted) : loaded;
    const offeredLetter = await letterLoad;
    const letterUpload = page && uploadOf(page.fields, "cover-letter");
    const letter = offeredLetter && (!letterUpload || accepts(letterUpload.accept, offeredLetter.mimeType, offeredLetter.name)) ? offeredLetter : null;
    const file = offered && fitsUpload(page?.fields ?? [], offered.mimeType, offered.name) ? offered : null;
    const refused = offered && !file && page ? resumeUploadOf(page.fields)?.accept ?? "" : null;
    if (answers && page && isCurrent()) {
      try {
        // A page's scans count from one, so a lower count means it loaded afresh.
        const topScan = page.scanIds.get(TOP_FRAME) ?? 0;
        if (topScan < memory.current.lastScan) {
          Object.assign(memory.current, pageMemory());
          setAttachedFile(null);
        } else {
          for (const { gone } of attachments) {
            if (!gone) continue;
            memory.current.settled.set(gone.key, gone.field.current);
            memory.current.seen.set(gone.key, gone.field.current);
          }
        }
        memory.current.lastScan = topScan;
        if (loadOf.current !== null && loadOf.current !== page.loadId) stopMatching();
        loadOf.current = page.loadId ?? null;
        setDraftPage(loadOf.current);
        bank.current = { ...answers, resumeId, file, isRefused: refused !== null, letter };
        setDraftsEnabled(Boolean(answers.features?.drafts) && !answers.features?.contextual);
        heldLook.current = isHeldAtStart || held.current;
        review(page.fields, answers.entries, justFilled);
        setAttachment(file?.name ?? null);
        setAttachmentSource(file?.source ?? null);
        setRefusedAccept(refused);
        frames.current = page;
        readFields.current = page.fields;
        setSignals(page.signals);
        latestSignals.current = page.signals;
        // "How did you hear" from the job's source isn't the candidate's answer: an empty bank is still empty (2026-12-13).
        setBankEmpty(answers.entries.every((entry) => entry.id === `key:${REFERRAL}`));
        // The questions forms ask most that this résumé has no answer for (2026-12-13).
        setCommonBlank(COMMON_KEYS.filter((key) => !answers.entries.some((entry) => entry.key === key && String(entry.answer ?? "").trim())).length);
        setAnsweredFrom(resumeId);
        setReviewedFor({ applicationId, candidateId, resumeId, fileId: pickedFile ? fileKey(pickedFile) : null, letterFileId: offeredLetter ? fileKey(offeredLetter) : null });
        setAttachedShown(Boolean(attachments[0]?.shown && !attachments[0].upload));
        setUnreadableFrames(page.unreadableFrames);
        setUnreadableApplicationFrames(page.unreadableApplicationFrames ?? 0);
        setUndoable(page.pending);
        setError("");
      } catch (e) {
        setError(explain(REVIEW_FAILED, e));
      }
    }
    if (run === latestScan.current) {
      isScanRunning.current = false;
      setScanning(false);
    }
  }, [applicationId, candidateId, resumeId, pickedFile, tabId, userId, generation, switchedFrom, previousGeneration, previousUser, loadAnswers, loadFile, loadCoverLetter, readPage, review, stopMatching]);
  // The scan for the current résumé, for a click that started before the résumé changed (Allow, while Chrome asks).
  const currentScan = useRef(scan);
  useEffect(() => { currentScan.current = scan; }, [scan]);
  /** Takes a look skipped while the panel was busy (another file picked meanwhile), now, with what's picked now. */
  const drainMissedLook = useCallback(() => {
    if (!missedLook.current || busy.current) return;
    missedLook.current = false;
    void currentScan.current();
  }, []);

  // The hold lifted: the BDE kept the tab connected on the page it moved to, or the tab went back to the job. Nothing
  // went into this application's form while held, so a fresh look takes in the page the tab shows now; never the rows
  // from while it was held, which can be the other job's (PR #140's review).
  const wasHeld = useRef(isHeld);
  useEffect(() => {
    const isLifted = wasHeld.current && !isHeld;
    wasHeld.current = isHeld;
    if (!isLifted) return;
    const look = window.setTimeout(() => void currentScan.current(), 0);
    return () => window.clearTimeout(look);
  }, [isHeld]);

  useEffect(() => {
    const first = window.setTimeout(() => void scan(), 0);
    let pending: number | undefined;
    const onNavigated = (details: FrameDetails) => {
      if (details.tabId !== tabId || details.frameId !== 0) return;
      stopMatching();
      window.clearTimeout(pending);
      pending = window.setTimeout(() => {
        setOutcome(null);
        setUndoNote("");
        void followPageRef.current(false);
      }, RESCAN_DELAY_MS);
    };
    chrome.webNavigation.onCompleted.addListener(onNavigated);
    chrome.webNavigation.onHistoryStateUpdated.addListener(onNavigated);
    return () => {
      window.clearTimeout(first);
      window.clearTimeout(pending);
      chrome.webNavigation.onCompleted.removeListener(onNavigated);
      chrome.webNavigation.onHistoryStateUpdated.removeListener(onNavigated);
    };
  }, [scan, stopMatching, tabId]);

  /** The BDE's click on Allow: Chrome's own prompt, which needs this click, so the request comes before anything is awaited.
   * Once allowed, the page is scanned as if it had been on the list all along. */
  const allowAccess = useCallback(async () => {
    if (!access || asking.current) return;
    const requested = access.origins.join();
    asking.current = true;
    setIsAsking(true);
    try {
      const granted = await requestAccess(access).catch(() => false);
      // A "no" belongs to the site asked about: if the tab has moved to another one, that one was never asked.
      if (accessKey.current === requested) setIsAccessDenied(!granted);
      if (granted) {
        // Allowed now: this site's notice goes at once, whatever the scan finds, but not the notice of another site the
        // tab moved to while Chrome's prompt was open. The scan is the latest one, not the one this click began with:
        // the résumé may have changed meanwhile.
        if (accessKey.current === requested) {
          accessKey.current = "";
          setAccess(null);
        }
        await currentScan.current();
      }
    } finally {
      asking.current = false;
      setIsAsking(false);
    }
  }, [access]);

  /** A look at the form between scans: what the BDE has filled since, and whether fields came or went. The page has no
   * way to message the extension, so the panel asks. */
  const watchForm = useCallback(async () => {
    const canLook = () => !busy.current && !isScanRunning.current && shownRows.current !== null;
    if (!canLook()) return false;
    const snapshot = frames.current;
    const look = await readTab(tabId, frames.current).catch(() => null);
    if (!look || !canLook() || snapshot !== frames.current) return false;
    if (look.moved) {
      await followPageRef.current(true);
      return false;
    }
    // A notice drawn after the scan (an app that loads its page): the panel says the job is over (AutofillPanel).
    if (look.hasExpiredNotice && latestSignals.current && !latestSignals.current.hasExpiredNotice) {
      const next = { ...latestSignals.current, hasExpiredNotice: true };
      latestSignals.current = next;
      setSignals(next);
    }
    const shown = shownRows.current!;
    const chips = new Map(await Promise.all(DOCUMENT_KINDS.map(async (kind) => {
      const name = uploadedFile(memory.current, kind);
      const upload = name ? shown.find(({ field }) => field.kind === "file" && documentOf(field) === kind
        && (field.isGone || field.current === name))?.field : undefined;
      const key = upload && `${upload.frameId}:${upload.id}`;
      const checkChip = upload && key && (upload.isGone || look.required?.get(key) === false || !look.values.get(key)?.trim());
      const chip = checkChip && name && await fileShownOnPage(tabId, name).catch(() => false);
      return [upload, chip ? name : null] as const;
    })));
    if (!canLook() || snapshot !== frames.current || shown !== shownRows.current) return false;
    const fields = shown.map(({ field }) => {
      const key = `${field.frameId}:${field.id}`;
      const chip = chips.get(field);
      if (chip) return { ...field, current: chip, complete: true };
      if (field.isGone) return { ...field, current: "", complete: false };
      return { ...field, current: look.values.get(key) ?? field.current, complete: look.required?.get(key) ?? field.complete };
    });
    if (fields.every(({ current, complete }, i) => current === shown[i]!.field.current && complete === shown[i]!.field.complete)) return true;
    try {
      review(fields, bank.current?.entries ?? []);
      return true;
    } catch (e) {
      setError(explain(REVIEW_FAILED, e));
      return false;
    }
  }, [review, tabId]);

  useEffect(() => {
    let timer = 0;
    let stopped = false;
    const tick = async () => {
      if (document.visibilityState === "visible") await watchForm();
      if (!stopped) timer = window.setTimeout(() => void tick(), WATCH_MS);
    };
    timer = window.setTimeout(() => void tick(), WATCH_MS);
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, [watchForm]);

  const check = useMemo(() => checkJob(job, signals), [job, signals]);
  const host = signals ? hostOf(signals.url) : "";
  const confirmKey = signals ? confirmationKey(signals.url, check.detected) : "";
  const needsConfirmation = check.conflict && !confirmedHosts.includes(confirmKey);

  const targets = useMemo(() => (rows ?? []).filter((row): row is FillableRow =>
    row.status === "ready" && Boolean(row.write)), [rows]);

  // A run may outlive a résumé selection, its panel, or the job shown by a follow-up scan.
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  /** Why a run must stop now, or null: the panel closed, the candidate's résumé changed, or the tab shows another job. */
  const stopReason = useCallback((): StopReason | null => {
    if (!mounted.current) return "access";
    if (resume.current !== resumeSource) return "candidate";
    if (held.current) return "job";
    const page = latestSignals.current;
    if (!page) return null;
    const match = checkJob(job, page);
    return match.conflict && !confirmedHosts.includes(confirmationKey(page.url, match.detected)) ? "job" : null;
  }, [confirmedHosts, job, resumeSource]);
  const shouldStop = useCallback(() => stopReason() !== null, [stopReason]);

  /** Some pages reset a field when a later one changes, so the whole run is checked again once it has settled. */
  const lateFailures = useCallback(async (filled: FillableRow[], runShouldStop = shouldStop, matching?: WriteContext) => {
    if (filled.length === 0) return 0;
    await new Promise((resolve) => window.setTimeout(resolve, LATE_CHECK_MS));
    const filledFrames = new Set(filled.map(({ field }) => field.frameId));
    const context = matching ?? writeContext;
    let late = 0;
    for (const frameId of filledFrames) {
      const inFrame = filled.filter(({ field }) => field.frameId === frameId);
      const scanId = frames.current.scanIds.get(frameId) ?? 0;
      const ids = inFrame.map(({ field }) => field.id);
      if (matching && runShouldStop()) return late;
      const rejected = runShouldStop() ? null : await rejectedFields(tabId, frameId, scanId, ids).catch(() => null);
      if (matching && runShouldStop()) return late;
      const flagged = runShouldStop() ? null : await (context
        ? flaggedFields(tabId, frameId, scanId, ids, context)
        : flaggedFields(tabId, frameId, scanId, ids)).catch(() => null);
      for (const row of inFrame) {
        const id = row.field.id;
        const reason = rejected?.includes(id) ? (row.field.kind === "file" ? FILE_NOT_SHOWN : PAGE_RESET) : flagged?.includes(id) ? FORM_FLAGGED
          : rejected === null || flagged === null ? UNVERIFIED : null;
        if (!reason) continue;
        handBack(memory.current, row, reason);
        late += 1;
      }
    }
    return late;
  }, [shouldStop, tabId, writeContext]);

  /** Shows one field's result as soon as it's known, so the list fills in as the run goes. */
  const showResult = useCallback((key: string, update: (row: ReviewRow) => ReviewRow) => {
    showRows((shownRows.current ?? []).map((row) => (row.key === key ? update(row) : row)));
  }, [showRows]);

  /** Puts a field in the run's list as BenchQ reaches it, or updates it there once its result is known. */
  const track = useCallback((item: RunItem) => {
    setRun((current) => current && {
      ...current,
      items: current.items.some(({ key }) => key === item.key)
        ? current.items.map((entry) => (entry.key === item.key ? item : entry))
        : [...current.items, item],
    });
  }, []);

  /** One pass over `rows`, each field as BenchQ reaches it, then the check once the pass has settled. */
  const fillPass = useCallback(async (rows: FillableRow[], runShouldStop = shouldStop, matching?: WriteContext,
    lookAgain?: (filled: FillableRow[]) => Promise<boolean>): Promise<Pass> => {
    let failed = 0;
    const filled: FillableRow[] = [];
    // How many of `filled` were checked against the look they were written under.
    let checked = 0;
    let stopped = false;
    const queue = [...rows];
    // The questions written a second time, by key: the page may have drawn the control again. A pass looks again at
    // most once for each field it set out with.
    const again = new Set<string>();
    let looks = 0;
    while (queue.length > 0) {
      const row = queue.shift()!;
      // The tab moved on to another job mid-run: nothing more is written there (PR #140's review); the run ends as held.
      if (runShouldStop()) { stopped = true; break; }
      const { field, write, key } = row;
      const label = fieldLabel(field);
      track({ key, label, status: "filling" });
      const scanId = frames.current.scanIds.get(field.frameId);
      // The scanner's stable ID follows a DOM node. The ledger follows the question and repeated block even when the
      // ATS replaces the node with another control for the same question.
      const attempt = automaticRun.current ? {
        run: automaticRun.current, field: JSON.stringify([field.clues.sectionHeading, key]), step: 0,
      } : undefined;
      const request = { scanId: scanId ?? 0, fieldId: field.id, current: field.current, ...(attempt ? { attempt } : {}) };
      const context = matching ?? writeContext;
      const isLocation = write.type === "choice" && isLocationChoice(field);
      const isSchool = write.type === "choice" && typeOf(field) === "education-school";
      const region = write.type === "choice" && isLocation && REMOTE_RESIDENCE.test(canonical(field.label))
        ? usLocationRegion(write.value) : null;
      const fill = write.type === "choice"
        ? fillChoice(tabId, field.frameId, { ...request, search: isLocation ? locationSearch(write.value) : isSchool ? write.value.trim() : write.value.split(",")[0]!.trim(),
            ...(isLocation ? { location: true } : {}), ...(write.items ? { items: write.items } : {}),
            ...(matching?.matchingId && field.choiceMode === "search" ? { searchFirst: true } : {}),
            ...(context ? { context } : {}),
            ...(isSchool || /^discipline(?:\s*[*✱])?$/i.test(field.label.trim()) ? {
              searchHint: write.value.split(/[^\p{L}\p{N}]+/u).filter(word => word.length > 2 && !/^(?:university|college|the|and|institute|school|technology)$/i.test(word))
                .sort((a, b) => b.length - a.length)[0],
            } : {}) }, write.value, write.also, runShouldStop, { agree: write.agree, days: write.days, school: isSchool, binaryOnly: write.binaryOnly,
              ...(region ? { region } : {}) })
        : fillField(tabId, field.frameId, { ...request, write, runId: String(runCount.current),
            ...(context || /(?:^|\.)adp\.com$/i.test(hostOf(field.pageUrl)) ? { context: context ?? { applicationId, userId, generation } } : {}) });
      const result = scanId === undefined ? STALE : await fill.catch(() => STALE);
      if (TRACE_AUTOFILL) traceAutofill("write", row, shownRows.current?.findIndex(item => item.key === key) ?? -1,
        { outcome: result.status });
      if (result.status === "filled") {
        filled.push(row);
        memory.current.filledFrom.set(memoKeyOf(row), resumeSource);
        memory.current.wrote.set(memoKeyOf(row), write.type === "file" ? fileKey(write) : row.proposed ?? "");
        // Filled now, after a wait or a pick that missed before: no earlier hand-back stands.
        memory.current.handedBack.delete(memoKeyOf(row));
        memory.current.handedOptions.delete(memoKeyOf(row));
        memory.current.unmatched.delete(memoKeyOf(row));
        if (write.type === "file") {
          memory.current.attached.set(memoKeyOf(row), write.name);
          memory.current.attachedId.set(memoKeyOf(row), fileKey(write));
          const index = readFields.current.findIndex((field) => field.frameId === row.field.frameId && field.id === row.field.id);
          memory.current.uploads.set(memoKeyOf(row), { field: row.field, index: Math.max(0, index) });
          if (documentOf(row.field) !== "cover-letter") setAttachedFile(write.name);
        }
        track({ key, label, status: "filled", value: result.current || row.proposed });
        showResult(key, (item) => ({ ...item, status: "same", field: { ...item.field, current: result.current } }));
      } else if ((result.status === "stale" || result.status === "changed") && lookAgain && write.type !== "file" && !again.has(key)
        && looks < rows.length) {
        // The form changed under the write: the control drawn again, its options replaced, a value an earlier answer
        // cleared. BenchQ looks at the form as it is now and writes the same answer there at once, a second and last
        // time; the rest of the pass goes on from that look (2026-12-10).
        again.add(key);
        looks += 1;
        await lateFailures(filled.slice(checked), runShouldStop, matching);
        checked = filled.length;
        if (!await lookAgain(filled)) { stopped = true; break; }
        const now = [row, ...queue].map(item => [item, onForm(item, shownRows.current ?? [])] as const);
        queue.length = 0;
        for (const [item, found] of now) {
          if ("row" in found) {
            if (item === row) again.add(found.row.key);
            queue.push(found.row);
          } else if ("isSame" in found) {
            filled.push(item);
            track({ key: item.key, label: fieldLabel(item.field), status: "filled", value: item.proposed });
          } else if ("isGone" in found && item !== row) {
            // A question an earlier answer took off the form has nothing to fill.
            setRun((current) => current && { ...current, total: Math.max(current.items.length, current.total - 1) });
          } else {
            const reason = "reason" in found ? found.reason : FAILURE_REASONS[result.status]!;
            handBack(memory.current, item, reason);
            track({ key: item.key, label: fieldLabel(item.field), status: "failed", reason });
            showResult(item.key, (shown) => ({ ...shown, status: "manual", reason, write: undefined }));
            failed += 1;
          }
        }
      } else {
        // A field the page drew again under the write is left for review and the run goes on (2026-12-10); an upload
        // the page swapped out is the BDE's to change there.
        const reason = result.reason ?? (result.status === "stale" && write.type === "file" ? UPLOAD_GONE : FAILURE_REASONS[result.status])
          ?? FAILURE_REASONS.failed!;
        handBack(memory.current, row, reason);
        if (result.status === "no-match" && write.type === "choice") memory.current.unmatched.add(memoKeyOf(row));
        track({ key, label, status: "failed", reason });
        showResult(key, (item) => ({ ...item, status: "manual", reason, write: undefined }));
        failed += 1;
      }
    }
    await lateFailures(filled.slice(checked), runShouldStop, matching);
    // Filled, then taken back: the page reset it, flagged it, or a look found it empty.
    const late = filled.filter(row => memory.current.handedBack.has(memoKeyOf(row))).length;
    let isFileCleared = false;
    for (const row of filled) {
      const reason = memory.current.handedBack.get(memoKeyOf(row));
      if (!reason) continue;
      track({ key: row.key, label: fieldLabel(row.field), status: "failed", reason });
      // The site cleared a file it seemed to take: it isn't on the form, so nothing says it is (#148).
      if (row.write.type === "file") {
        memory.current.attached.delete(memoKeyOf(row));
        memory.current.attachedId.delete(memoKeyOf(row));
        memory.current.uploads.delete(memoKeyOf(row));
        isFileCleared = true;
      }
    }
    if (isFileCleared) setAttachedFile(uploadedResume(memory.current));
    return { filled, failed, late, stopped };
  }, [applicationId, generation, lateFailures, resumeSource, shouldStop, showResult, tabId, track, userId, writeContext]);

  /** Waits for the form to go still once the résumé is on it: a site that reads the file fills fields of its own, and
   * the answers go on after that, never under it (07 Q50). */
  const settle = useCallback(async ({ every, least, still: needed, most } = SETTLE) => {
    let last: string | null = null;
    let still = 0;
    for (let look = 1; look <= most; look += 1) {
      await new Promise((resolve) => window.setTimeout(resolve, every));
      const read = await readTab(tabId, frames.current).catch(() => null);
      const now = read ? JSON.stringify([read.moved, [...read.values]]) : "";
      still = now === last ? still + 1 : 0;
      last = now;
      if (look >= least && still >= needed) return;
    }
  }, [tabId]);

  /** Revisit newly answerable questions, including existing selects whose options depend on an earlier answer.
   * Each field is attempted once. The résumé goes on first so the form can finish reading it (07 Q50). */
  const fillRows = useCallback(async (first: FillableRow[], passes: number, runShouldStop = shouldStop, matching?: WriteContext) => {
    if (busy.current || needsConfirmation || runShouldStop()) return false;
    if (first.length === 0) return true;
    runCount.current += 1;
    busy.current = true;
    // Until the run ends here: a panel that leaves the page meanwhile goes on with it once it's back (`resumeRun`).
    memory.current.resumeRun = true;
    saveMemory({ tabId, applicationId, userId, generation }, memory.current, loadOf.current);
    setOutcome(null);
    setUndoNote("");
    setRun({ total: first.length, items: [] });
    setFilling(true);
    const total: Outcome = { filled: 0, handedBack: 0, stopped: false };
    const startLoad = loadOf.current;
    let isPageLost = false;
    let batch = first;
    const files = first.filter(isAttachment);
    const attempted = new Set(files.map(memoKeyOf));
    // A field that held something when the run began (the BDE's own answer, or the site's) stays as it was: a later look
    // that finds it empty doesn't make it BenchQ's to fill.
    const heldAtStart = new Set((shownRows.current ?? []).filter((row) => row.field.current.trim()).map(memoKeyOf));
    const refreshAfterPass = async (filled: FillableRow[]) => {
      if (runShouldStop()) return false;
      const previous = frames.current;
      const justFilled = new Set(filled.map(memoKeyOf).filter((key) => !memory.current.handedBack.has(key)));
      // A look can miss: another look took its place (the page navigating in place, a hold lifted) and both gave way.
      // The run looks again before it reads that as the form changing under it (2026-12-10).
      for (let look = 0; look < LOOKS_AFTER_PASS && frames.current === previous && !runShouldStop(); look += 1) {
        if (look > 0) await new Promise((resolve) => window.setTimeout(resolve, LOOK_AGAIN_MS));
        busy.current = false;
        try {
          await scan(justFilled, true);
        } finally {
          busy.current = true;
        }
      }
      return frames.current !== previous && !runShouldStop();
    };
    if (files.length > 0) {
      const [file] = files;
      setStep(`Attaching ${file!.write.type === "file" ? file!.write.name : "the resume"}…`);
      // An upload the page swapped out is the BDE's to change (`fillPass`); it doesn't stop the answers (07 Q24, Q50).
      const { filled, failed, late } = await fillPass(files, runShouldStop, matching);
      total.filled += filled.length - late;
      total.handedBack += failed + late;
      if (filled.length > 0) {
        setStep(STEP_READING);
        await settle();
      }
      setStep(null);
      // A look that counts what changed meanwhile as BenchQ's doing: a field the site filled from the file is no edit
      // of the BDE's, so its answer still goes on.
      total.stopped = !await refreshAfterPass(filled);
      isPageLost = total.stopped && !runShouldStop();
      const now = total.stopped ? [] : shownRows.current ?? [];
      batch = now.filter(isFillable).filter(row =>
        !isAttachment(row) && (passes > 1 || first.some(chosen => memoKeyOf(chosen) === memoKeyOf(row))));
      // An answer worked out from a dropdown's options is carried over: the new look doesn't show the options, so the
      // review alone would drop it (2026-12-11).
      const answered = new Set(batch.map(memoKeyOf));
      batch.push(...first.filter(row => !isAttachment(row) && !answered.has(memoKeyOf(row))).flatMap((row): FillableRow[] => {
        const found = onForm(row, now);
        return "row" in found ? [found.row] : [];
      }));
      const count = batch.length;
      setRun((current) => current && { ...current, total: files.length + count });
    }
    // Each field is tried once; one the page drew again under its write is left for review and the run goes on. Only a
    // lost page, another job or another candidate stops a run (2026-12-10).
    for (let pass = 0; pass < passes && batch.length > 0 && !runShouldStop(); pass += 1) {
      const count = batch.length;
      if (pass > 0) setRun((current) => current && { ...current, total: current.total + count });
      batch.forEach((row) => attempted.add(memoKeyOf(row)));
      const { filled, failed, late, stopped } = await fillPass(batch, runShouldStop, matching, refreshAfterPass);
      total.filled += filled.length - late;
      total.handedBack += failed + late;
      // A fresh look at the form, which also shows what the answers brought out.
      const refreshed = await refreshAfterPass(filled);
      if (stopped || !refreshed) {
        isPageLost = !refreshed && !runShouldStop();
        total.stopped = true;
        break;
      }
      // The résumé's file goes on once a run, first: a site that redraws its upload once it has the file shows a "new"
      // upload, which must not get the file again (and be emptied again).
      batch = (shownRows.current ?? []).filter(isFillable).filter(row => !isAttachment(row)
        && !row.field.current.trim() && !attempted.has(memoKeyOf(row)) && !heldAtStart.has(memoKeyOf(row)));
    }
    // A run the hold cut short ends as stopped, so the panel says why it didn't finish.
    if (runShouldStop()) total.stopped = true;
    if (total.stopped) {
      const reason = stopReason() ?? (isPageLost || loadOf.current !== startLoad ? "access" : undefined);
      if (reason) total.reason = reason;
    }
    busy.current = false;
    // Ended here, done or stopped by the page: nothing to go on with. One the panel left (it closed, or the BDE went to
    // another tab) stays queued for when it's back.
    if (mounted.current) {
      memory.current.resumeRun = false;
      setResumeQueued(false);
    }
    saveMemory({ tabId, applicationId, userId, generation }, memory.current, loadOf.current);
    setFilling(false);
    setRun(null);
    setOutcome(total);
    return !total.stopped;
  }, [applicationId, fillPass, needsConfirmation, scan, settle, shouldStop, stopReason, tabId, userId, generation]);

  /** Takes back BenchQ's fills from another résumé that the picked one doesn't answer, as Undo would, so the form holds
   * nothing of the old résumé; a field the BDE has changed since stays as it is. */
  const takeBackStale = useCallback(async (stale: ReviewRow[]) => {
    busy.current = true;
    setStep(STEP_CLEARING);
    for (const row of stale) {
      if (shouldStop()) break;
      const scanId = frames.current.scanIds.get(row.field.frameId);
      const target = { scanId: scanId ?? 0, fieldId: row.field.id };
      const isBack = scanId !== undefined && await takeBackField(tabId, row.field.frameId, target, writeContext).catch(() => false);
      if (!isBack) continue;
      const key = memoKeyOf(row);
      memory.current.filledFrom.delete(key);
      memory.current.wrote.delete(key);
      memory.current.settled.delete(key);
      memory.current.attached.delete(key);
      memory.current.attachedId.delete(key);
      memory.current.uploads.delete(key);
    }
    setAttachedFile(uploadedResume(memory.current));
    busy.current = false;
    // What changed is BenchQ's doing, so none of it counts as the BDE's edit.
    await scan(new Set());
  }, [scan, shouldStop, tabId, writeContext]);

  /** Takes the files BenchQ attached for another résumé off the page, through the page's own remove control, so the
   * picked résumé's file replaces them instead of being ignored beside them (Greenhouse shows a taken file as a chip and
   * ignores a new one put under it). Once one came off, the page gets to go still and is looked at again. `keep`: the
   * picked résumé's file, left where it is. A page with no remove control keeps its file, and the new one goes over it. */
  const removeOldFiles = useCallback(async (keep: string | null, kind: DocumentKind = "resume") => {
    // By identity: the BDE's own file and BenchQ's can share a name, and the new one must replace the old (#148).
    const old = [...memory.current.attached.entries()].filter(([key, name]) => {
      const field = memory.current.uploads.get(key)?.field;
      return (field ? documentOf(field) : "resume") === kind && (memory.current.attachedId.get(key) ?? name) !== keep;
    });
    if (old.length === 0) return;
    const hadHiddenUpload = (shownRows.current ?? []).some(({ field }) => field.isGone && documentOf(field) === kind);
    busy.current = true;
    setStep(kind === "resume" ? STEP_REMOVING : "Taking the old cover letter off…");
    let isRemoved = false;
    for (const [key, name] of old) {
      if (shouldStop()) break;
      const removed = await (writeContext ? removeFileOnPage(tabId, name, writeContext) : removeFileOnPage(tabId, name)).catch(() => false);
      if (!removed) continue;
      memory.current.attached.delete(key);
      memory.current.attachedId.delete(key);
      memory.current.uploads.delete(key);
      memory.current.settled.delete(key);
      memory.current.filledFrom.delete(key);
      memory.current.wrote.delete(key);
      isRemoved = true;
    }
    if (isRemoved) {
      setAttachedFile(uploadedResume(memory.current));
      await settle(SETTLE_AFTER_REMOVE);
    }
    busy.current = false;
    // What changed is BenchQ's doing, so none of it counts as the BDE's edit.
    if (!isRemoved || shouldStop()) return;
    await scan(new Set(), true);
    // A site may remove its chip before mounting the replacement input. Give a confirmed swap time to find it.
    if (keep && hadHiddenUpload) {
      for (let attempt = 0; attempt < SETTLE_AFTER_REMOVE.most && !shouldStop(); attempt += 1) {
        if ((shownRows.current ?? []).some(({ field }) => field.kind === "file" && !field.isGone && documentOf(field) === kind)) break;
        await new Promise((resolve) => window.setTimeout(resolve, SETTLE_AFTER_REMOVE.every));
        if (!shouldStop()) await scan(new Set(), true);
      }
    }
  }, [scan, settle, shouldStop, tabId, writeContext]);

  const removeCurrentAttachment = useCallback(async ({ field }: ReviewRow): Promise<boolean> => {
    const { frameId, id, current } = field;
    const scanId = frames.current.scanIds.get(frameId);
    if (scanId === undefined || shouldStop()) return false;
    busy.current = true;
    setStep(documentOf(field) === "resume" ? STEP_REMOVING : "Taking the old cover letter off…");
    try {
      return await removeDetectedAttachment(tabId, frameId, {
        scanId, fieldId: id, name: current, ...(writeContext ? { context: writeContext } : {}),
      }).catch(() => false);
    } finally {
      busy.current = false;
    }
  }, [shouldStop, tabId, writeContext]);

  const removeCoverLetter = useCallback(async (): Promise<boolean> => {
    if (busy.current || shouldStop()) return false;
    const attached = () => (shownRows.current ?? []).filter(({ field }) =>
      field.kind === "file" && Boolean(field.current) && documentOf(field) === "cover-letter");
    const candidates = attached();
    if (candidates.length > 1) return false;
    const [current] = candidates;
    try {
      if (!current || (current.field.isGone && !current.field.isAttachmentChip)) {
        await removeOldFiles(null, "cover-letter");
        return !shouldStop() && !uploadedFile(memory.current, "cover-letter") && attached().length === 0;
      }
      if (!await removeCurrentAttachment(current) || shouldStop()) return false;
      const key = memoKeyOf(current);
      memory.current.attached.delete(key);
      memory.current.attachedId.delete(key);
      memory.current.uploads.delete(key);
      memory.current.settled.delete(key);
      memory.current.filledFrom.delete(key);
      memory.current.wrote.delete(key);
      await scan(new Set(), true);
      return !shouldStop() && attached().length === 0;
    } finally {
      setStep(null);
      drainMissedLook();
    }
  }, [drainMissedLook, removeCurrentAttachment, removeOldFiles, scan, shouldStop]);

  /** Fills the form from the picked résumé. After a change of résumé, the file BenchQ attached for the old one comes off
   * first, then the old one's fills the new one doesn't answer go back, then the new one's answers and file go on. */
  /** "Add another" (#132): when the résumé has more schools or jobs than the form shows blocks for, the form's own Add
   * button makes the rest (at most MAX_ENTRIES), and they fill from the next records. A form with no such block, or no
   * Add button, is left as it is. */
  const addEntries = useCallback(async () => {
    // Bind both history lists to the résumé and page that started the run.
    const picked = resume.current;
    const page = loadOf.current;
    const interrupted = () => shouldStop() || resume.current !== picked || loadOf.current !== page;
    for (const kind of ["education", "work"] as const) {
      const wanted = Math.min((bank.current?.history ?? NO_HISTORY)[kind].length, MAX_ENTRIES);
      if (interrupted()) return;
      if (wanted === 0) continue;
      const current = () => shownRows.current ?? [];
      // A screening question can classify as current-company too ("May we contact your current employer?").
      const anchor = ({ field }: ReviewRow) => !field.isGone && (kind === "work"
        ? (field.kind === "text" || field.kind === "combobox") && !field.label.includes("?") &&
          typeOf(field) === "current-company"
        : isEducationRecordField(field));
      const frames = new Set(current().filter(anchor).map(({ field }) => field.frameId));
      if (frames.size > 1 || (kind === "work" && frames.size === 0)) continue;
      const frame = frames.values().next().value ?? TOP_FRAME;
      const count = () => {
        const counts = new Map<string, number>();
        for (const row of current()) {
          if (!anchor(row) || row.field.frameId !== frame) continue;
          const type = typeOf(row.field);
          if (type === "education-school" || type === "education-degree" || type === "current-company")
            counts.set(type, (counts.get(type) ?? 0) + 1);
        }
        return Math.max(0, ...counts.values());
      };
      let blocks = count();
      for (let clicks = 0; clicks < wanted && blocks < wanted && !interrupted(); clicks += 1) {
        if (!await addEntryIn(tabId, kind, interrupted, writeContext, frame).catch(() => false)) break;
        for (let look = 0; look < 3 && !interrupted() && count() <= blocks; look += 1) {
          await new Promise((resolve) => setTimeout(resolve, ENTRY_MS));
          if (!interrupted()) await scan(undefined, true);
        }
        const now = count();
        if (interrupted() || now <= blocks) break;
        blocks = now;
        // Finish this block before using Add again. Some forms disable Add until the newest block is complete.
        const ready = current().filter(isFillable).filter(row => row.field.frameId === frame && !row.field.current.trim()
          && (kind === "work" ? row.field.kind !== "file" : isEducationRecordField(row.field)));
        if (!await fillRows(ready, PASSES, interrupted)) break;
      }
    }
  }, [fillRows, scan, shouldStop, tabId, writeContext]);

  const replaceExisting = useCallback(async (kind: DocumentKind, file: ResumeFile | null | undefined): Promise<FillableRow | null | undefined> => {
    if (!file || shouldStop()) return;
    const matches = () => (shownRows.current ?? []).filter(({ field }) => field.kind === "file" && documentOf(field) === kind);
    const candidates = matches();
    const [old] = candidates;
    if (!old?.field.current || !accepts(old.field.accept, file.mimeType, file.name)) return;
    if (candidates.length !== 1) {
      setError("BenchQ found more than one matching upload. Replace the file on the form.");
      return null;
    }
    if (!old.field.isGone) {
      return { ...old, status: "ready", proposed: file.name, write: { type: "file", ...file } };
    }
    if (!old.field.isAttachmentChip) return;
    const { frameId, formId } = old.field;
    const removed = await removeCurrentAttachment(old);
    if (shouldStop()) return;
    if (!removed) {
      setError("BenchQ couldn't remove the old attachment. Replace the file on the form.");
      return null;
    }
    for (let attempt = 0; attempt < SETTLE_AFTER_REMOVE.most && !shouldStop(); attempt += 1) {
      await scan(new Set(), true);
      const targets = matches();
      const [target] = targets;
      if (targets.length === 1 && target && !target.field.isGone && target.field.frameId === frameId) {
        if ((!formId || target.field.formId === formId) && !target.field.current && accepts(target.field.accept, file.mimeType, file.name)) {
          return { ...target, status: "ready", proposed: file.name, write: { type: "file", ...file } };
        }
        break;
      }
      await new Promise((resolve) => window.setTimeout(resolve, SETTLE_AFTER_REMOVE.every));
    }
    if (!shouldStop()) setError("The old attachment was removed. Attach the replacement on the form.");
    return null;
  }, [removeCurrentAttachment, scan, shouldStop]);

  /** The AI step of an Autofill run (plan v4), for what the rules left empty: a question that asks for a saved answer in
   * other words gets it, filled as BenchQ's other answers are, and Undo takes it back. Nothing is asked while the
   * backend's switch is off, and the same questions on the same page are asked once. */
  const assistBatch = useCallback(async ({ signal, context, authorized }: MatchingRun): Promise<void> => {
    const page = loadOf.current;
    const interrupted = () => signal.aborted || shouldStop() || page !== loadOf.current;
    if (!bank.current?.features?.routing || !firmId || !resumeId || interrupted()) return;
    const contextual = bank.current.features.contextual;
    let candidates = pendingRoutes(shownRows.current ?? []);
    if (!candidates.length || (authorized && !await authorized) || interrupted()) return;
    let live = contextual ? await readTab(tabId, frames.current).catch(() => null) : null;
    if (live?.moved && !interrupted()) {
      await scan(undefined, true);
      candidates = pendingRoutes(shownRows.current ?? []);
      live = await readTab(tabId, frames.current).catch(() => null);
    }
    if (interrupted()) return;
    // A page that still reads as moved, or that can't be read, keeps the rows BenchQ has: AI used to be skipped there
    // (3 of 25 real forms, 2026-12-12).
    const usable = live && !live.moved ? live : null;
    const pending = usable ? candidates.filter(({ field }) => usable.values.get(`${field.frameId}:${field.id}`) === "") : candidates;
    const routed = contextual ? pending.slice(0, 100) : pending;
    if (!routed.length) return;
    const identities = routed.map(routeIdentity);
    noticeFields.current = identities;
    setRouteNotice("");
    setIsMatching(true);
    setStep(STEP_AI);
    let response: Awaited<ReturnType<typeof routeQuestions>>;
    const fields: RouteField[] = [];
    try {
      for (const row of routed) {
        if (interrupted()) return;
        const asked = routeFieldOf(row, contextual);
        const identity = routeIdentity(row);
        const probe = memory.current.optionProbes.get(identity);
        const field = withShownOptions(asked, hidesOptions(row) && probe?.status === "open" ? probe.options.map(option => option.label) : undefined);
        if (TRACE_AUTOFILL) {
          const index = shownRows.current?.findIndex(item => item.key === row.key) ?? -1;
          traceAutofill("route", row, index, { outcome: "included", optionCount: field.options.length });
        }
        fields.push(contextual ? { ...field,
          ...(row.field.maxLength && row.field.maxLength > 0 ? { max_length: Math.min(row.field.maxLength, 10000) } : {}),
          ...(row.field.kind === "combobox" ? { option_state: field.options.length ? "known"
            : row.field.choiceMode === "search" ? "query_dependent" : "unavailable" } : {}),
        } : field);
      }
      if (interrupted()) return;
      // Asked once, whatever comes back: no retries, and a question sent is never sent again (decided 2026-12-10).
      for (const id of identities) memory.current.routed.add(id);
      saveMemory({ tabId, applicationId, userId, generation }, memory.current, page);
      setHasRouteWork(hasMatchingWork(shownRows.current ?? []));
      const version = contextual ? 3 : bank.current?.features?.routing_version;
      response = contextual
        ? await routeQuestions(firmId, candidateId, resumeId, fields, 3, signal, applicationId)
        : await routeQuestions(firmId, candidateId, resumeId, fields, version, signal);
    } catch (e) {
      if (interrupted()) return;
      if (isSessionExpired(e)) { onSessionExpired(); return; }
      const status = (e as { status?: number })?.status;
      if (status === 403 || status === 404) { if (!shouldStop()) onAccessLost(); return; }
      if (!shouldStop() && page === loadOf.current) {
        setRouteNotice(contextual ? "AI could not resolve the remaining answers." : "AI matching failed.");
      }
      return;
    } finally {
      if (mounted.current) setStep(null);
    }
    if (interrupted() || shownRows.current?.some(row => row.needsOwnershipCheck)) return;
    if (bank.current?.features?.routing_version === 2 && response.matches.length > 0) {
      const prior = frames.current;
      await scan(undefined, true);
      if (interrupted() || prior === frames.current
        || shownRows.current?.some(row => row.needsOwnershipCheck)) return;
    }
    const results = response.results;
    const issue = results?.find(item => item.status === "failed" || item.status === "unavailable");
    if (issue) {
      const messages: Record<string, string> = {
        provider_timeout: "AI matching timed out.", malformed_response: "AI returned an unreadable match.",
        provider_rejected: "The AI provider could not complete matching.", provider_rate_limit: "The AI provider is rate limiting requests.",
        circuit_open: "AI matching is cooling down.",
        concurrency_limit: "AI matching is busy.", budget_exhausted: "The firm's daily AI budget is exhausted.",
        missing_configuration: "AI matching needs an active model and configuration.",
        unknown_pricing: "Pricing is unavailable for the matching model.",
      };
      const detail = messages[issue.reason] ?? "AI matching is unavailable.";
      setRouteNotice(detail);
    }
    if (response.mode !== "on") return;
    if (contextual) {
      const open = new Set(contextualQuestions(shownRows.current ?? [], true).map(routeIdentity));
      for (const item of results ?? []) {
        const id = identities[item.index];
        const { resolution, answer, evidence_ids } = item;
        if (id && open.has(id) && item.status === "matched" && (resolution === "draft" || resolution === "suggestion")
          && typeof answer === "string" && answer.trim() && Array.isArray(evidence_ids) && evidence_ids.length
          && evidence_ids.every(ref => typeof ref === "string")) {
          memory.current.contextualAnswers.set(id, { resolution, answer, evidence_ids });
        }
      }
      // A suggestion the backend checked fills on its own: one of the field's options, a number where it wants one, a
      // fact the résumé states. A draft waits for the BDE's Apply draft or Discard (decided 2026-12-10). No look first:
      // each is matched against the field's live options as it's selected, as any pick is, once.
      const current = shownRows.current ?? [];
      const suggested = identities.flatMap(id => {
        const saved = memory.current.contextualAnswers.get(id);
        const shown = saved ? current.find(row => routeIdentity(row) === id) : undefined;
        // A draft for a required long answer goes into the form too, marked as AI's, with Undo (2026-12-13).
        const asked = saved && shown && (saved.resolution === "suggestion" || (saved.resolution === "draft" && shown.field.required)) ? shown : undefined;
        const fill = saved && asked
          ? aiFill(current, asked, { id, question: asked.field.label, answer: saved.answer, category: "OTHER" }) : null;
        return fill && isFillable(fill) ? [fill] : [];
      });
      if (shownRows.current) showRows([...shownRows.current]);
      if (suggested.length) {
        await fillRows(suggested, 1, interrupted, context);
        // One the form no longer had an option for (or turned down) is the BDE's to review, without the suggestion. One the
        // page drew again under the write keeps it: Use suggestion puts it on with a click (2026-12-10).
        const dropped = new Set(suggested.filter(row => {
          const reason = memory.current.handedBack.get(memoKeyOf(row));
          return reason !== undefined && reason !== FAILURE_REASONS.stale;
        }).map(memoKeyOf));
        for (const row of suggested) if (dropped.has(memoKeyOf(row))) memory.current.contextualAnswers.delete(routeIdentity(row));
        if (dropped.size && shownRows.current) {
          showRows(shownRows.current.map(row => (dropped.has(memoKeyOf(row)) ? { ...row, contextualAnswer: undefined } : row)));
        }
      }
      return;
    }
    for (const item of results ?? []) {
      const id = identities[item.index];
      if (id && item.reason === "draft") memory.current.routeHints.set(id, "draft");
    }
    const ready = response.matches.flatMap(match => {
      const { index, key, scope } = match;
      const entries = bank.current?.entries ?? [];
      const current = shownRows.current ?? [];
      const id = identities[index];
      if (!id) return [];
      const asked = current.find(row => routeIdentity(row) === id);
      if (!asked) return [];
      const entry = key === "visa-sponsorship" ? sponsorshipFor(entries, scope)
        : entries.find(item => item.key === key || item.routingKey === key);
      if (!entry) return [];
      if (match.review || key.startsWith("custom-")) {
        if (entry.routingKey === key) memory.current.routeHints.set(id, key);
        return [];
      }
      const shown = fields[index]?.options;
      const fieldForAnswer = hidesOptions(asked) && shown?.length
        ? { ...asked.field, options: shown.map((label, i) => ({ id: String(i), label })) }
        : asked.field;
      const answer = routedAnswer(fieldForAnswer, entry, match);
      const fill = answer ? aiFill(current, asked, answer) : null;
      return fill && routeIdentity(fill) === identities[index] && isFillable(fill) ? [fill] : [];
    });
    if (memory.current.routeHints.size) saveMemory({ tabId, applicationId, userId, generation }, memory.current, page);
    if (memory.current.routeHints.size && shownRows.current) showRows(shownRows.current);
    await fillRows(ready, 1, interrupted, context);
  }, [candidateId, fillRows, firmId, resumeId, routeIdentity, pendingRoutes, hasMatchingWork, shouldStop, onSessionExpired, onAccessLost, scan, showRows,
    tabId, applicationId, userId, generation]);

  const draft = async (row: ReviewRow, signal: AbortSignal) => {
    if (!firmId || !resumeId || !bank.current?.features?.drafts) return null;
    const fieldIdentity = routeIdentity(row);
    const currentRow = () => shownRows.current?.find(item =>
      routeIdentity(item) === fieldIdentity && canDraft(item, draftCompany));
    const isCurrent = () => !signal.aborted && !shouldStop() && bank.current?.features?.drafts
      && !shownRows.current?.some(item => item.needsOwnershipCheck) && Boolean(currentRow());
    const stillOpen = async () => {
      if (!isCurrent()) return false;
      const live = await readTab(tabId, frames.current).catch(() => null);
      const field = currentRow()?.field;
      return live && !live.moved && field && live.values.get(`${field.frameId}:${field.id}`) === "" && isCurrent();
    };
    const question = questionOf(row.field.label).trim();
    if (!question || question.length > 300 || !await stillOpen()) return null;
    const maxLength = row.field.maxLength;
    try {
      const response = await draftQuestion(firmId, candidateId, resumeId, {
        question,
        ...(bank.current?.features?.draft_context && {
          application_id: applicationId,
          max_characters: maxLength && maxLength > 0 ? Math.min(maxLength, 10000) : undefined,
        }),
      }, signal);
      return await stillOpen() ? response : null;
    } catch (error) {
      if (isSessionExpired(error)) onSessionExpired();
      throw error;
    }
  };

  const autofill = useCallback(async (action?: "cover-letter" | "explicit-autofill", replace?: DocumentKind) => {
    if (automaticRun.current || busy.current || routeRun.current || needsConfirmation || shouldStop()) return;
    if (action === "cover-letter") automaticRun.current = crypto.randomUUID();
    else {
      if (action === "explicit-autofill" || continuingRun.current?.resume !== resumeSource) {
        continuingRun.current = { resume: resumeSource, id: crypto.randomUUID() };
      }
      automaticRun.current = continuingRun.current.id;
    }
    const page = loadOf.current;
    const controller = action === "explicit-autofill" && bank.current?.features?.routing ? new AbortController() : null;
    const deadline = controller ? window.setTimeout(() => controller.abort("deadline"), ROUTING_BUDGET_MS) : undefined;
    routeRun.current = controller;
    const context = controller && writeContext
      ? { ...writeContext, matchingId: crypto.randomUUID(), matchingUntil: Date.now() + ROUTING_BUDGET_MS } : undefined;
    const authorized = context
      ? sendToBackground({ type: "start-ai-matching", tabId, context }).then(reply => reply?.ok === true, () => false) : undefined;
    const matching = controller ? { signal: controller.signal, context, authorized } : null;
    const revoke = () => {
      if (context) void sendToBackground({ type: "stop-ai-matching", tabId, matchingId: context.matchingId }).catch(() => undefined);
    };
    controller?.signal.addEventListener("abort", revoke, { once: true });
    try {
      const letter = bank.current?.letter;
      if (action === "cover-letter") {
        if (!letter) return;
        await removeOldFiles(fileKey(letter), "cover-letter");
        const replacement = replace === "cover-letter" ? await replaceExisting("cover-letter", letter) : undefined;
        if (replacement !== null && !shouldStop()) await fillRows(replacement ? [replacement] : (shownRows.current ?? []).filter(isFillable)
          .filter(({ field }) => field.kind === "file" && documentOf(field) === "cover-letter"), 1);
        return;
      }
      memory.current.autoSteps = true;
      setIsFollowingSteps(true);
      // Keep a chip in place until its replacement is ready. Otherwise removing it would leave the upload empty.
      const file = bank.current?.file;
      const hiddenResume = (shownRows.current ?? []).some(({ field }) => field.isGone && documentOf(field) === "resume");
      if (!bank.current?.isRefused && (file || !hiddenResume)) await removeOldFiles(file ? fileKey(file) : null);
      if (letter && !shouldStop()) await removeOldFiles(fileKey(letter), "cover-letter");
      // Each step checks the hold again: the tab can move on to another job while one runs (PR #140's review).
      if (shouldStop()) return;
      // A file the upload won't take replaces nothing, here too: the attached one isn't taken back (#148).
      const stale = (shownRows.current ?? []).filter(({ field, isStale }) => isStale && (field.kind !== "file"
        || (documentOf(field) === "cover-letter" ? Boolean(bank.current?.letter) : !bank.current?.isRefused)));
      if (stale.length > 0) await takeBackStale(stale);
      if (shouldStop()) return;
      const replacement = replace === "resume" ? await replaceExisting("resume", file) : undefined;
      if (replacement === null || shouldStop()) return;
      setStep(null);
      const gone = () => shouldStop() || page !== loadOf.current;
      const interrupted = () => controller?.signal.aborted || gone();
      const explicit = action === "explicit-autofill";
      /** Opens each dropdown that shows its options only once opened and keeps what it lists, for the rules, the AI and
       * the panel's picker. A stop ends it, keeping what it read. Returns the ones that listed nothing. */
      const readOptions = async (rows: readonly ReviewRow[]) => {
        const unread = new Set<string>();
        // The row as the latest look has it: a look between two reads gives its field another id.
        const latest = (asked: ReviewRow) => (shownRows.current ?? []).find(row => memoKeyOf(row) === memoKeyOf(asked))
          ?? (shownRows.current ?? []).find(row => row.key === asked.key);
        const read = (row: ReviewRow) => {
          const scanId = frames.current.scanIds.get(row.field.frameId);
          return scanId === undefined ? Promise.resolve(null) : probeChoices(tabId, row.field.frameId, {
            scanId, fieldId: row.field.id, current: row.field.current, search: "", routingProbe: true, context: writeContext,
          }).catch(() => null);
        };
        for (const asked of rows) {
          if (interrupted()) break;
          let row = latest(asked);
          if (!row) continue;
          let probe = await read(row);
          if (probe?.status === "stale" && !interrupted()) {
            // The page drew the dropdown again: one look, and it's read as the form has it now (2026-12-10).
            await scan(undefined, true);
            const now = latest(asked);
            if (now && !interrupted()) {
              row = now;
              probe = await read(row);
            }
          }
          if (interrupted()) break;
          if (probe?.status === "stale" || probe?.status === "changed") continue;
          const probes = memory.current.optionProbes;
          // Kept for the field that was read: one the page drew again is another control.
          probes.set(routeIdentity(row), probe);
          if (probes.size > 500) probes.delete(probes.keys().next().value!);
          if (TRACE_AUTOFILL) traceAutofill("probe", row, shownRows.current?.indexOf(row) ?? -1,
            { outcome: probe?.status ?? "probe_failed", optionCount: probe?.status === "open" ? probe.options.length : 0 });
          if (probe?.status !== "open" || probe.options.length === 0) unread.add(memoKeyOf(row));
        }
        return unread;
      };
      /** A guarded question among `keys` that the options read let BenchQ answer, on the rows the
       * panel shows now. */
      const fromOptions = (keys: ReadonlySet<string>, attempted: ReadonlySet<string>) => {
        const answers = bank.current;
        if (!answers || !keys.size) return [];
        return (shownRows.current ?? []).flatMap((row): FillableRow[] => {
          const probe = keys.has(memoKeyOf(row)) ? memory.current.optionProbes.get(routeIdentity(row)) : undefined;
          if (probe?.status !== "open" || row.needsOwnershipCheck || attempted.has(memoKeyOf(row))) return [];
          const withOptions = { ...row.field, options: probe.options };
          // A list whose one option acknowledges goes through the rules too (2026-12-14).
          const hasWorkRights = row.reason === "Check work rights for this country.";
          const current = hasWorkRights ? shownRows.current ?? [] : [];
          const position = current.indexOf(row);
          const derived = position >= 0
            ? buildReview(current.map((entry, index) => index === position ? withOptions : entry.field),
                answers.entries, job, answers.skills, answers.history)[position]
            : ambiguousVeteranLabel(row.field.label) || asksMilitaryService(row.field.label)
            || (probe.options.length === 1 && agreeingOption(probe.options))
            ? buildReview([withOptions], answers.entries, job, answers.skills, answers.history)[0]
            : educationFill({ ...row, field: withOptions }, answers.history.education);
          return derived?.write?.type === "choice" && isFillable(derived) ? [{ ...derived, key: row.key, field: row.field }] : [];
        });
      };
      // The dropdowns the rules leave open and that hide their options are read before anything is filled, the panel
      // saying so, once: the AI gets the options this read found, and nothing is opened again before it (decided
      // 2026-12-10). One the rules answer isn't opened: its answer is picked by its label. Opening and closing dropdowns
      // can change the form (a control drawn again, a "required" note), so the fill starts from a fresh look at it,
      // never from a scan the reads may have outdated. A stop here still lets the rules fill; only the AI is skipped.
      const probed = new Set<string>();
      if (explicit && !interrupted()) {
        const hidden = localOptionProbes(shownRows.current ?? []).filter(row => row.status === "manual");
        if (hidden.length) {
          if (matching) setIsMatching(true);
          setStep(STEP_SCAN);
          hidden.forEach(row => probed.add(memoKeyOf(row)));
          await readOptions(hidden);
          setStep(null);
          if (gone()) return;
          await scan(undefined, true);
          if (gone()) return;
        }
      }
      const ready = (shownRows.current ?? []).filter(isFillable);
      const readyKeys = new Set(ready.map(({ key }) => key));
      const fills = [...ready, ...fromOptions(probed, new Set()).filter(({ key }) => !readyKeys.has(key))];
      if (TRACE_AUTOFILL) (shownRows.current ?? []).forEach((row, i) => traceAutofill("review", row, i));
      const completed = await fillRows(replacement ? [replacement, ...fills.filter(({ key }) => key !== replacement.key)] : fills, PASSES);
      if (gone() || !completed) return;
      await addEntries();
      if (matching && !gone()) await assistBatch(matching);
    } finally {
      automaticRun.current = null;
      window.clearTimeout(deadline);
      if (controller && !controller.signal.aborted) revoke();
      if (matching) routeRun.current = null;
      if (matching && mounted.current) setIsMatching(false);
      if (matching?.signal.aborted && mounted.current && !shouldStop() && page === loadOf.current) {
        setHasRouteWork(hasMatchingWork(shownRows.current ?? []));
        setRouteNotice(matching.signal.reason === "deadline" ? "AI matching timed out." : "");
      }
      setStep(null);
      drainMissedLook();
    }
  }, [addEntries, assistBatch, drainMissedLook, fillRows, hasMatchingWork, job, localOptionProbes, needsConfirmation, removeOldFiles, replaceExisting, resumeSource, routeIdentity, scan, shouldStop, tabId, takeBackStale, writeContext]);

  /** The page moved on: a new page or step of the form, or fields that came or went. A fresh look first. When most of
   * the fields are new, it's the form's next step rather than a question an answer brought out; once the BDE has run
   * Autofill on this application, that step fills on its own as soon as the page goes still (07 Q4). The BDE still
   * clicks Next and Submit. */
  const followPage = useCallback(async (reuseBank: boolean) => {
    const previousRows = shownRows.current ?? [];
    const before = new Set(previousRows.map(memoKeyOf));
    const priorLoad = loadOf.current;
    await scan(undefined, reuseBank);
    if (!memory.current.autoSteps || busy.current) return;
    const now = shownRows.current ?? [];
    // Removing either attachment on the page brings its upload back. Leave it empty until the BDE asks.
    if (priorLoad === loadOf.current && DOCUMENT_KINDS.some((kind) => previousRows.some(({ field }) => field.isGone && documentOf(field) === kind)
      && now.some(({ field }) => field.kind === "file" && !field.isGone && documentOf(field) === kind))
      && now.every(row => before.has(memoKeyOf(row)) || row.field.kind === "file")) return;
    const fresh = now.filter((row) => !before.has(memoKeyOf(row))).length;
    if (fresh === 0 || fresh * 2 < now.length || !now.some(isFillable)) return;
    const picked = resume.current;
    busy.current = true;
    setStep(STEP_NEW_PAGE);
    try {
      await settle(SETTLE_NEW_PAGE);
    } finally {
      busy.current = false;
      setStep(null);
    }
    // A résumé picked while the page settled had its look held back: look now with the one picked, and leave the
    // filling to the BDE, since this step's run was for the other one.
    await currentScan.current(undefined, true);
    if (resume.current !== picked) return;
    const page = latestSignals.current;
    const pageCheck = page === null ? null : checkJob(job, page);
    const isOtherJob = page !== null && pageCheck !== null && pageCheck.conflict
      && !confirmedHosts.includes(confirmationKey(page.url, pageCheck.detected));
    // Another job, by its page or by the panel's own rule (another posting on the job's site, not kept): no fill.
    if (isOtherJob || held.current) return;
    if (memory.current.autoSteps && !busy.current && (shownRows.current ?? []).some(isFillable)) await autofill();
  }, [autofill, confirmedHosts, job, scan, settle]);
  useEffect(() => {
    followPageRef.current = followPage;
  }, [followPage]);

  /** Apply the saved answers to the existing values the BDE explicitly chose to replace. */
  const replace = useCallback(async (chosen: ReviewRow[]) => {
    await fillRows(chosen.filter((row): row is FillableRow => row.status === "kept" && Boolean(row.write)), 1);
    drainMissedLook();
  }, [drainMissedLook, fillRows]);

  /** Fills a field with one of the saved answers suggested for it, which the BDE picked (Q26). It counts as BenchQ's
   * fill, so Undo takes it back too. An answer that doesn't fit the field says why instead. */
  const fillWith = useCallback(async (row: ReviewRow, entry: BankEntry) => {
    if (row.field.requiresOnPage) return;
    const picked = suggestedRow(row, entry);
    if (picked.status === "ready" && picked.write) {
      await fillRows([picked as FillableRow], 1);
      drainMissedLook();
      return;
    }
    if (picked.status === "manual") showResult(row.key, (item) => ({ ...item, reason: picked.reason }));
  }, [drainMissedLook, fillRows, showResult]);

  const editContextualDraft = useCallback((row: ReviewRow, answer: string) => {
    const identity = routeIdentity(row);
    const saved = memory.current.contextualAnswers.get(identity);
    if (saved?.resolution !== "draft" || !shownRows.current?.some(item => routeIdentity(item) === identity && !item.field.current)) return;
    memory.current.contextualAnswers.set(identity, { ...saved, answer });
    showRows([...shownRows.current]);
  }, [routeIdentity, showRows]);

  /** The BDE turned an AI draft down: the field stays empty for them, and the question isn't asked again. */
  const discardContextualAnswer = useCallback((row: ReviewRow) => {
    const identity = routeIdentity(row);
    if (!memory.current.contextualAnswers.delete(identity) || !shownRows.current) return;
    showRows(shownRows.current.map(item => routeIdentity(item) === identity ? { ...item, contextualAnswer: undefined } : item));
  }, [routeIdentity, showRows]);

  const applyContextualAnswer = useCallback(async (row: ReviewRow) => {
    const identity = routeIdentity(row);
    const saved = memory.current.contextualAnswers.get(identity);
    const fresh = shownRows.current?.find(item => routeIdentity(item) === identity && item.status === "manual"
      && !item.field.current.trim() && !item.field.requiresOnPage && !item.isUnsaved && !item.needsOwnershipCheck);
    if (!fresh || !saved?.answer.trim() || shouldStop()) return;
    await fillWith(fresh, { id: identity, question: fresh.field.label, answer: saved.answer, category: "OTHER" });
  }, [fillWith, routeIdentity, shouldStop]);

  /** A dropdown's options, for a row Autofill found no clear option for, so the BDE can choose one in the panel. */
  const listOptions = useCallback(async (row: ReviewRow): Promise<string[] | null> => {
    const { field } = row;
    if (field.requiresOnPage) return null;
    // A question that shows its answers (a select, radios, boxes) has them already: nothing is opened on the page.
    const own = ownOptions(field);
    if (own) return own;
    const probe = memory.current.optionProbes.get(routeIdentity(row));
    if (probe?.status === "open") return probe.options.map(({ label }) => label);
    const scanId = frames.current.scanIds.get(field.frameId);
    if (scanId === undefined || busy.current) return null;
    return listChoices(tabId, field.frameId, { scanId, fieldId: field.id, current: field.current, search: "" }).catch(() => null);
  }, [routeIdentity, tabId]);

  /** Picks the option the BDE chose in the panel. It counts as BenchQ's fill, so Undo takes it back too. */
  const choose = useCallback(async (row: ReviewRow, label: string) => {
    const { field } = row;
    if (field.requiresOnPage) return;
    const scanId = frames.current.scanIds.get(field.frameId);
    if (busy.current || held.current || scanId === undefined) return;
    busy.current = true;
    const request = { scanId, fieldId: field.id, current: field.current };
    // A question that shows its answers, yes or no and the sensitive ones among them: the BDE's pick goes straight on,
    // quietly, as a pick in a dropdown does (no run, so the panel stays as it is), checked on the page and kept for Undo.
    const write = ownOptions(field) ? writeFor(field, label) : null;
    const result = write
      ? await fillField(tabId, field.frameId, { ...request, write, runId: String(runCount.current) }).catch(() => STALE)
      : await chooseChoice(tabId, field.frameId, { ...request, search: label }, label, () => held.current).catch(() => STALE);
    const key = memoKeyOf(row);
    if (result.status === "filled") {
      memory.current.handedBack.delete(key);
      memory.current.unmatched.delete(key);
      if (educationWording(field.label)) memory.current.edited.add(key);
    }
    busy.current = false;
    await scan(result.status === "filled" ? new Set([key]) : undefined);
    drainMissedLook();
  }, [drainMissedLook, scan, tabId]);

  /** Whether a question keeps several answers: a group of boxes, a dropdown the page says keeps several, or one that
   * says to mark all that apply. The panel then lets the BDE pick several (2026-12-10). */
  const keepsSeveral = useCallback((row: ReviewRow) => {
    const { field } = row;
    if (field.kind === "checkbox") return field.options.length > 1;
    if (field.kind === "radio" || field.kind === "select") return false;
    const probe = memory.current.optionProbes.get(routeIdentity(row));
    return (probe?.status === "open" && probe.multiple === true) || ALL_THAT_APPLY.test(field.label);
  }, [routeIdentity]);

  /** The answers the BDE picked for a question that keeps several: a group's boxes ticked together, or a dropdown's
   * options picked in turn, as Autofill picks a race group's. */
  const chooseSeveral = useCallback(async (row: ReviewRow, labels: string[]) => {
    if (labels.length === 1) return choose(row, labels[0]!);
    const { field } = row;
    if (field.requiresOnPage || labels.length === 0) return;
    const scanId = frames.current.scanIds.get(field.frameId);
    if (busy.current || held.current || scanId === undefined) return;
    const own = ownOptions(field) ? writeForEach(field, labels) : null;
    if (ownOptions(field) && !own) return;
    busy.current = true;
    const request = { scanId, fieldId: field.id, current: field.current };
    const result = own
      ? await fillField(tabId, field.frameId, { ...request, write: own, runId: String(runCount.current) }).catch(() => STALE)
      : await fillChoice(tabId, field.frameId, { ...request, search: labels[0]!, items: labels }, labels.join(", "), [], () => held.current)
        .catch(() => STALE);
    const key = memoKeyOf(row);
    if (result.status === "filled") {
      memory.current.handedBack.delete(key);
      memory.current.unmatched.delete(key);
    }
    busy.current = false;
    await scan(result.status === "filled" ? new Set([key]) : undefined);
    drainMissedLook();
  }, [choose, drainMissedLook, scan, tabId]);

  /** Takes the BDE to a row's field on the form. If the page has moved on, a fresh review shows what's there now. */
  const goToField = useCallback(async ({ field }: ReviewRow) => {
    const scanId = frames.current.scanIds.get(field.frameId);
    const found = scanId !== undefined
      && await focusField(tabId, field.frameId, { scanId, fieldId: field.id }).catch(() => false);
    if (!found) await scan();
  }, [scan, tabId]);

  const undo = useCallback(async () => {
    if (busy.current || shouldStop()) return;
    busy.current = true;
    setStep("Restoring form values…");
    setOutcome(null);
    try {
      const { restored, kept, skipped } = await undoFills(tabId, writeContext);
      const notes = [`Restored ${plural(restored, "field")}.`];
      if (kept > 0) notes.push(`Kept ${plural(kept, "field")} you changed.`);
      if (skipped > 0) notes.push(`${plural(skipped, "field")} couldn't be restored. Check the form on the page.`);
      setUndoNote(notes.join(" "));
    } catch {
      setUndoNote("Could not undo: this page has changed.");
    }
    memory.current.settled.clear();
    memory.current.filledFrom.clear();
    memory.current.wrote.clear();
    memory.current.attached.clear();
    memory.current.attachedId.clear();
    memory.current.uploads.clear();
    // The BDE took the fills back: the next pages wait for them to run Autofill again.
    memory.current.autoSteps = false;
    setIsFollowingSteps(false);
    setAttachedFile(null);
    busy.current = false;
    setStep(null);
    await scan(new Set());
    drainMissedLook();
  }, [drainMissedLook, scan, shouldStop, tabId, writeContext]);

  /** Keeps an answer the BDE typed on the picked résumé, for next time (07 Q58): for all of the candidate's jobs, or the
   * picked résumé only. The answers load again, so the next form that asks it is filled. A résumé picked while it saved
   * keeps its own review: this save's outcome changes nothing on it. */
  const saveAnswer = useCallback(async (row: ReviewRow, isOnlyThisResume: boolean): Promise<boolean> => {
    if (!row.saveOffer || row.saveOffer === "saved" || !firmId || !resumeId || busy.current) return false;
    const picked = resume.current;
    // The field may have changed since the last look: read the form again, and save what it holds now (or nothing).
    await watchForm();
    const fresh = (shownRows.current ?? []).find((shown) => memoKeyOf(shown) === memoKeyOf(row)) ?? row;
    const offer = fresh.saveOffer;
    if (resume.current !== picked || !offer || offer === "saved") return false;
    const value = fresh.field.current.trim();
    try {
      await saveResumeAnswers(firmId, candidateId, resumeId, { ...offer.change, only_this: isOnlyThisResume });
    } catch (e) {
      if (isSessionExpired(e)) {
        onSessionExpired();
        return false;
      }
      if (resume.current !== picked) return false;
      // The answers changed in BenchQ meanwhile: a fresh look shows them, then the note says why nothing was saved.
      const isStale = (e as { status?: number }).status === 409;
      if (isStale) await scan();
      setError(isStale ? SAVE_STALE : SAVE_FAILED);
      return false;
    }
    if (resume.current !== picked) return true;
    memory.current.saved.set(memoKeyOf(row), { resumeId, value });
    await scan();
    return true;
  }, [candidateId, firmId, onSessionExpired, resumeId, scan, watchForm]);

  /** Confirm the current scan before changing status. A readable page with no controls can still have saved form data
   * from before submission. A failed read or a change to the form requires another check. */
  const finalForm = useCallback(async (): Promise<{ form: AppliedForm; complete: boolean }> => {
    let timer: number | undefined;
    try {
      const read = await Promise.race([watchForm(), new Promise<false>(resolve => { timer = window.setTimeout(() => resolve(false), LAST_LOOK_MS); })]);
      const complete = read && frames.current.scanIds.has(TOP_FRAME) && !heldLook.current && !shouldStop()
        && !cannotVerifyForm(frames.current, (shownRows.current ?? []).some(({ field }) => !field.isGone))
        && !(shownRows.current ?? []).some(row => row.needsOwnershipCheck || (row.isCleared && row.status === "ready") || needsRequiredAnswer(row));
      return { form: appliedForm(formOf(applicationId)), complete };
    } finally {
      window.clearTimeout(timer);
    }
  }, [applicationId, shouldStop, watchForm]);

  /** Whether a file BenchQ attached on this page is this one, by its identity (`fileKey`): the BDE's own file goes on
   * under the résumé's file name, so its name can't say (#148's review). For a click, not a render. */
  const holdsFile = useCallback((id: string) => [...memory.current.attachedId.values()].includes(id), []);


  return {
    confirmOwnership(row: ReviewRow) {
      if (!row.needsOwnershipCheck || !shownRows.current?.includes(row) || shouldStop()) return;
      const key = JSON.stringify([generation, loadOf.current, resume.current, memoKeyOf(row), row.field.label]);
      checkedValues.current.set(key, row.field.current);
      showRows(shownRows.current.map(item => item === row ? { ...item, needsOwnershipCheck: false } : item));
    },
    draft: draftsEnabled ? draft : undefined, draftPage, editContextualDraft, applyContextualAnswer, discardContextualAnswer,
    rows, scanning, error, needsAccess: access, isAccessDenied, isAsking, allowAccess, bankEmpty, commonBlank, unreadableFrames, filling, run, outcome, undoable, undoNote, check, host, answeredFrom, reviewedFor, attachment, attachmentSource, attachedFile, attachedShown, fileProblem, refusedAccept, step, isFollowingSteps,
    hasRouteWork, routeNotice, stopMatching: isMatching ? stopMatching : undefined,
    needsConfirmation, confirmKey, fillCount: targets.length, hasOptionWork,
    staleCount: (rows ?? []).filter((row) => row.isStale).length, rescan: scan, autofill, replace, fillWith, listOptions, choose, keepsSeveral, chooseSeveral, undo, goToField, finalForm,
    saveAnswer, holdsFile, resumeQueued, removeCoverLetter, unreadableApplicationFrames, isReplacingResume: step === STEP_REMOVING,
    // The job's board sent it back closed, or the page says it's over and holds no form: the panel says so, then closes
    // the tab (AutofillPanel).
    isExpired: Boolean(signals?.isClosedRedirect) || (Boolean(signals?.hasExpiredNotice) && rows?.length === 0),
  };
}
