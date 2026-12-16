import { isNewScreeningAnswer } from "./save-answer";
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import { applicationUrl, resumeAutofillUrl, resumeStudioUrl, type Application } from "../api";
import { ShortcutKeys, useShortcuts } from "../shortcuts";
import { isVisiblePanelInWindow } from "../panel-window";
import {
  ALERT,
  button,
  MOTION,
  MUTED_TEXT,
  SOFT_TEXT,
  TEXT_BUTTON,
} from "../ui";
import { sendToBackground } from "./connection-store";
import {
  confirmsSmartApplication,
  smartApplication,
} from "./smart-application";
import { isOtherJobOnSite } from "./AddJobCard";
import AppliedPage from "./AppliedPage";
import AutofillDone from "./AutofillDone";
import DocumentSections from "./DocumentSections";
import { accepts, documentOf, fileKey, readOwnFile, resumeFileName } from "./documents";
import { cannotVerifyForm, needsRequiredAnswer } from "./form-memory";
import FormProgress from "./FormProgress";
import {
  ALERT_ICON,
  CHECK,
  CHEVRON_DOWN_ICON,
  RESUME_ICON,
  SPARKLES_ICON,
  SPINNER_ICON,
} from "./icons";
import CoverLetterUpload from "./CoverLetterUpload";
import JobCard from "./JobCard";
import JobDetails from "./JobDetails";
import { savedJobFacts } from "./job-details";
import { isThisJob, usePageJob } from "./use-page-job";
import { usePosting } from "./use-posting";
import { useKeepDescription } from "./use-keep-description";
import MarkApplied from "./MarkApplied";
import OutcomeNote from "./OutcomeNote";
import ResumePicker from "./ResumePicker";
import ReviewList from "./ReviewList";
import RunList from "./RunList";
import { revealReviewRow } from "./review-scroll";
import type {
  AppliedForm,
  Connection,
  ReviewRow,
  ShortcutMessage,
} from "./types";
import { SiteAccessNotice } from "./SiteAccessNotice";
import { useAutofill, type Outcome } from "./use-autofill";
import {
  finishOwnFile,
  letterKey,
  removeOwnFile as forgetOwnFile,
  settleSwap,
  startOwnFile,
  useOwnFile,
} from "./own-files";
import { useResumes, type ApplicationContextStatus } from "./use-resumes";
import TailorResume from "./TailorResume";
import { useTailoring } from "./use-tailoring";
import { fillContext, finishedPages, pendingPicks, type PendingFill } from "./pending-fill";

type AutofillPanelProps = {
  connection: Connection;
  /** The connected tab's address now: on another job's page of the job's site, the panel asks whether to disconnect. */
  tabUrl?: string | null;
  /** The BDE's firm: its id reaches the candidate's résumés, its slug links to them on the website. */
  firmId?: string | null;
  firmSlug?: string | null;
  /** The saved application behind the tab, once the job list has it: where the job is, its pay, its documents. */
  details?: Application | null;
  /** Loading until the connected application's saved-job record is confirmed. */
  applicationStatus?: ApplicationContextStatus;
  onRetryContext?: () => void;
  /** The candidate's résumés on the website, when the firm is known. */
  resumesUrl?: string | null;
  candidateName: string;
  applying: boolean;
  isApplied: boolean;
  shortcutsBlocked?: boolean;
  /** Marks the job applied with the form as it stands and the résumé the answers came from, the one sent. */
  onApply?: (form: AppliedForm, resumeId: string | null) => void;
  onDisconnect: () => void;
  /** Closes the job's tab, which ends the connection: the job card's Disconnect, and an expired job after its notice. */
  onCloseTab: () => void;
  onSessionExpired: () => void;
  onAccessLost: () => void;
};

/** What a run is doing before its first fill, beside a spinner. */
const STEP =
  "flex items-center gap-1.5 text-sm text-[var(--color-text-2)] [&_svg]:size-[var(--icon-sm)] [&_svg]:flex-none [&_svg]:animate-spin [&_svg]:text-[var(--color-primary)] motion-reduce:[&_svg]:animate-none";
/** A page with no form yet: a quiet card that says what to do. */
const NO_FORM =
  "grid justify-items-center gap-1.5 rounded-[var(--radius-lg)] border border-dashed border-[var(--color-border-strong)] px-3 py-4 text-center";
/** Why Mark applied waits: one quiet amber line over it. */
const REQUIRED_LEFT =
  "flex items-center justify-center gap-1.5 text-caption font-[550] text-[var(--color-warning-fg)] [&_svg]:size-[var(--icon-sm)] [&_svg]:flex-none";

/** To "Autofill complete" once a run ends, or to the note of a run that stopped, so the BDE sees how it went: just
 * below the fields header. Smoothly, unless the BDE's
 * system asks for less motion. With neither on show, to Needs you, where the BDE takes over; with nothing there
 * either, back to the top of the fields section. */
const LOOK_EVERY_MS = 150;
const LOOKS_AFTER_RUN = 12;

function scrollToResult(card: HTMLElement | null, isLastLook: boolean, focusResult: boolean): boolean {
  const list = card?.querySelector<HTMLElement>("#autofill-fields-list");
  if (!list || list.hidden) return true;
  const behavior = window.matchMedia?.("(prefers-reduced-motion: reduce)")
    .matches
    ? "auto"
    : "smooth";
  // A run that stopped says why first. Then what Autofill couldn't fill, so the BDE starts there (the keyboard lands on
  // it too), and only a form with nothing left goes to "Autofill complete" and Mark applied.
  const stopped = list.querySelector<HTMLElement>(
    "[data-slot='autofill-result']",
  );
  const needed = stopped
    ? null
    : list.querySelector<HTMLElement>("[data-slot='review-needed']");
  const target =
    stopped ??
    needed ??
    list.querySelector<HTMLElement>("[data-slot='autofill-done']");
  if (target && revealReviewRow(target, "start", behavior)) {
    if (focusResult) {
      needed
        ?.querySelector<HTMLElement>("[data-slot='review-needed-title']")
        ?.focus({ preventScroll: true });
    }
    return true;
  }
  if (!isLastLook) return false;
  list.scrollTo?.({ top: 0, behavior });
  return true;
}

/** The connected tab's job and its form, top to bottom: the job, the résumé the answers come from, Autofill, the run as
 * it goes, the résumé and the cover letter, then the rest of the form. The form stays theirs to submit. */
/** The design mock's state cards (job mismatch, marked applied): centred, a round mark over the title, tinted by meaning. */
const NOTICE = {
  danger:
    "grid justify-items-center gap-2 rounded-[var(--radius-lg)] border border-[color-mix(in_srgb,var(--color-danger-fg)_24%,transparent)] bg-[color-mix(in_srgb,var(--color-danger-bg)_55%,transparent)] px-3 py-4 text-center",
  warning:
    "grid justify-items-center gap-2 rounded-[var(--radius-lg)] border border-[color-mix(in_srgb,var(--color-warning-fg)_26%,transparent)] bg-[color-mix(in_srgb,var(--color-warning-bg)_55%,transparent)] px-3 py-4 text-center",
  success:
    "grid justify-items-center gap-2 rounded-[var(--radius-lg)] border border-[color-mix(in_srgb,var(--color-success-fg)_24%,transparent)] bg-[color-mix(in_srgb,var(--color-success-bg)_55%,transparent)] px-3 py-4 text-center",
} as const;
const MARK = "grid size-10 place-items-center rounded-full [&_svg]:size-5";
const MARK_TINT = {
  danger: "bg-[var(--color-danger-bg)] text-[var(--color-danger-fg)]",
  warning: "bg-[var(--color-warning-bg)] text-[var(--color-warning-fg)]",
  success: "bg-[var(--color-success-bg)] text-[var(--color-success-fg)]",
} as const;
/** A state card's buttons: one under the other, full width, the way out first. */
const STACKED = "mt-1 grid w-full gap-1.5";
/** Facts in a state card, as the mock's monospace box: small caps names, then the values. */
const COMPARE =
  "grid w-full gap-1 rounded-[var(--radius-md)] border border-[var(--color-border)] bg-[var(--color-surface)] px-2.5 py-2 text-left text-sm text-[var(--color-text)]";
const COMPARE_ROW = "flex min-w-0 items-baseline gap-2";
const COMPARE_LABEL =
  "w-20 flex-none font-mono text-caption uppercase tracking-wider text-[var(--color-text-3)]";

/** The job's views, as tabs under its card. */
const VIEWS = [
  { id: "autofill", label: "Autofill", icon: SPARKLES_ICON },
  { id: "tailoring", label: "Résumé tailoring", icon: RESUME_ICON },
] as const;
/** Simplify's switch: the two views side by side in a soft track, the one on show raised. */
const VIEW_TABS =
  "grid flex-none grid-cols-2 gap-1 rounded-[var(--radius-lg)] bg-[var(--color-surface-2)] p-1";
const VIEW_TAB_BASE = `inline-flex min-w-0 items-center justify-center gap-1.5 rounded-[var(--radius-md)] px-2 py-1 text-sm font-[600] transition-[background,color,box-shadow] ${MOTION} [&_svg]:size-[var(--icon-sm)] [&_svg]:flex-none`;
const VIEW_TAB = `${VIEW_TAB_BASE} text-[var(--color-text-2)] hover:text-[var(--color-text)]`;
const VIEW_TAB_ON = `${VIEW_TAB_BASE} bg-[var(--color-surface)] text-[var(--color-primary)] shadow-[var(--shadow-xs)]`;
/** Simplify's big Autofill button, in BenchQ's blue gradient: the panel's first action, right under the job. */
const CTA = `bq-primary inline-flex min-h-10 w-full items-center justify-center gap-1.5 rounded-[var(--radius-md)] bg-[image:var(--gradient-primary)] px-4 text-body-strong transition-[background,box-shadow,transform] ${MOTION} enabled:hover:bg-[image:var(--gradient-primary-hover)] disabled:cursor-not-allowed disabled:bg-none [&_svg]:size-[var(--icon-md)] [&_svg]:flex-none`;
const SPIN = "[&_svg]:animate-spin motion-reduce:[&_svg]:animate-none";
/** The filled form's heading, Simplify's "Autofill complete!", kept at the top of the fields as they scroll. */
const FIELDS_HEAD =
  "grid flex-none gap-1.5 border-b border-[var(--color-border)] bg-[var(--color-surface-2)] px-3 py-2.5";
/** How long an expired job's notice shows before its tab closes (2026-12-08). */
const EXPIRED_NOTICE_MS = 2000;

/** The accordion's arrow: down while the fields are open, sideways while closed. */
const ACCORDION_MARK =
  "mt-0.5 flex-none text-[var(--color-text-3)] [&_svg]:size-[var(--icon-md)] [&_svg]:transition-transform motion-reduce:[&_svg]:transition-none";
/** Closed, the fields are their heading alone, as a card under the pickers. */
const FIELDS_HEAD_CLOSED =
  "rounded-[var(--radius-lg)] border border-[var(--color-border)] bg-[var(--color-surface-2)] px-3 py-2.5";
/** The space under the job, shared by the pickers and the fields. */
const STAGE =
  "flex min-h-0 flex-1 flex-col gap-2.5";
/** The expanded sheet takes the available height. Its header sits outside the scrolling list. */
const SHEET =
  "flex min-h-0 min-w-0 flex-1 flex-col overflow-clip rounded-[var(--radius-lg)] border border-[var(--color-border)] bg-[var(--color-surface)]";
const SHEET_LIST =
  "min-h-0 flex-1 content-start overflow-y-auto overscroll-contain scroll-pt-1 px-3 pt-1 pb-2.5 [scrollbar-color:var(--color-border-strong)_transparent] [scrollbar-width:thin]";
/** The one part of Autofill that scrolls: the form's fields and answers, with the job, the résumé and the actions fixed
 * around it. It shrinks with the panel and scrolls; it never spills over the actions under it. */
const FIELDS =
  "relative -mx-3 grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)] content-start gap-2.5 overflow-y-auto overscroll-contain px-3 pb-1 [scrollbar-color:var(--color-border-strong)_transparent] [scrollbar-width:thin] empty:hidden";

const isAdp = (url: string | null) => {
  try {
    return url !== null && /(?:^|\.)adp\.com$/.test(new URL(url).hostname);
  } catch {
    return false;
  }
};

export default function AutofillPanel({
  connection,
  tabUrl = null,
  firmId = null,
  firmSlug = null,
  details = null,
  applicationStatus = "ready",
  onRetryContext = () => {},
  resumesUrl = null,
  candidateName,
  applying,
  isApplied,
  shortcutsBlocked = false,
  onApply,
  onDisconnect,
  onCloseTab,
  onSessionExpired,
  onAccessLost,
}: AutofillPanelProps) {
  const { tabId, job } = connection;
  // The address the BDE said to keep this tab connected on, though it shows another job's page.
  const [keptUrl, setKeptUrl] = useState<string | null>(null);
  // The job's two views: filling the form, and the résumé that goes on it (picked, tailored). Both stay mounted, so a
  // tailoring that runs or a pick in progress carries on while the other view shows.
  const [view, setView] = useState<"autofill" | "tailoring">("autofill");
  // The job's own page (JobDetails), over the panel, from the job's bar.
  const [isDetailsShown, setIsDetailsShown] = useState(false);
  // The job's posting, read once its details page opens: its description, type, mode and posted date are in BenchQ's
  // posting, not in the applications list the panel has.
  const { posting, retry: retryPosting } = usePosting(
    firmId,
    connection.userId,
    connection.candidateId,
    isDetailsShown && applicationStatus === "ready"
      ? (details?.job_id ?? null)
      : null,
    onSessionExpired,
  );
  // Once the form is filled the fields list can fold to its heading.
  const [isFieldsFolded, setIsFieldsFolded] = useState(false);
  const [isStartingAutofill, setIsStartingAutofill] = useState(false);
  const startingAutofill = useRef(false);
  const keepRunFocus = useRef(false);
  const markAppliedShortcut = useRef<(() => boolean) | null>(null);
  // The tab moved on to another job's page on the job's own site, and the BDE hasn't said to keep it connected there:
  // the panel asks first, and nothing fills, on its own or queued, until they answer (PR #140's review).
  const [verified, setVerified] = useState<{
    posting: string;
    form: string;
  } | null>(null);
  useEffect(() => {
    const target = smartApplication(job.url, tabUrl);
    if (!target || !tabUrl) return;
    const controller = new AbortController();
    void confirmsSmartApplication(job.url, target, controller.signal)
      .then((matches) => {
        if (matches && !controller.signal.aborted)
          setVerified({ posting: job.url, form: tabUrl });
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, [job.url, tabUrl]);
  const verifiedForm =
    verified?.posting === job.url && verified.form === tabUrl ? tabUrl : null;
  const reviewConnection = useMemo(
    () =>
      verifiedForm
        ? { ...connection, job: { ...connection.job, url: verifiedForm } }
        : connection,
    [connection, verifiedForm],
  );
  const movedAway = Boolean(
    !verifiedForm &&
    tabUrl &&
    job.url &&
    tabUrl !== keptUrl &&
    isOtherJobOnSite(tabUrl, job.url),
  );
  // The job's page as the tab shows it now, for its details page: read as it opens, while the tab still shows the job.
  const pageJob = usePageJob(connection.tabId, isDetailsShown && !movedAway);
  // A saved job BenchQ holds no description for keeps the one its page shows, for tailoring (2026-12-10).
  useKeepDescription({
    firmId,
    userId: connection.userId,
    candidateId: connection.candidateId,
    postingId: applicationStatus === "ready" ? (details?.job_id ?? null) : null,
    tabId: connection.tabId,
    tabUrl,
    job,
    details,
    isOnJob: !movedAway,
    onSaved: retryPosting,
  });
  const live = pageJob && isThisJob(pageJob, job, details) ? pageJob : null;
  const { resumes, pick, retry, refresh, refreshFailed, source } = useResumes({
    firmId,
    userId: connection.userId,
    candidateId: connection.candidateId,
    applicationId: connection.applicationId,
    applicationStatus,
    jobId: details?.job_id ?? null,
    namedId: details?.tailored_resume_id ?? null,
    onSessionExpired,
    onAccessLost,
  });
  const picked = resumes.status === "ready" ? resumes.picked : null;
  // Don't review from a fallback résumé until this application's own résumé is known and available.
  const canReview =
    applicationStatus === "ready" &&
    !["loading", "unavailable", "missing"].includes(resumes.status);
  const resumeId = canReview ? (picked?.id ?? null) : undefined;
  const fileName = picked ? resumeFileName(candidateName, picked.title) : null;
  // A file the BDE picked from their computer for this candidate (Q5): kept outside the panel while the side panel is
  // open (`own-files.ts`), so switching tabs and back keeps it (#148's review); never saved or sent to BenchQ. It goes on
  // the form in place of the résumé's own until they remove it. While a pick is still being read, nothing fills, from a
  // click, a shortcut or a next page, so the file the BDE replaced can't go on the form (#148); the hold lifts once the
  // read settles, and the form is looked at again. Each pick and Remove counts, so the last one wins.
  const own = useOwnFile(connection.candidateId);
  const pickedFile = own.file;
  const isReadingOwnFile = own.isReading;
  const [ownFileError, setOwnFileError] = useState<string | null>(null);
  // The cover letter the BDE picked from their computer for this job: BenchQ is removing its cover letters (decided
  // 2026-11-12), so none is read from it. Kept outside the panel while the side panel is open (`own-files.ts`, by job, as
  // a letter is written for one), never saved or sent to BenchQ; Autofill attaches it to the form's cover-letter upload.
  // While it's being read nothing fills, as for the résumé's file.
  const coverLetterKey = letterKey(connection.applicationId);
  const letter = useOwnFile(coverLetterKey);
  const isReadingLetter = letter.isReading;
  const [letterError, setLetterError] = useState<string | null>(null);
  const [isRemovingLetter, setIsRemovingLetter] = useState(false);
  const state = useAutofill({
    connection: reviewConnection,
    firmId,
    resumeId,
    draftCompany: details?.company,
    fileName,
    pickedFile,
    coverLetterFile: letter.file,
    onSessionExpired,
    onAccessLost,
    isHeld: movedAway || isReadingOwnFile || isReadingLetter,
  });
  // The job's page says it's over and holds no form: the notice shows, and two seconds later the tab closes and the
  // candidate's jobs show again (`onCloseTab`).
  const isExpired = !movedAway && Boolean(state.isExpired);
  const closeExpired = useEffectEvent(() => onCloseTab());
  useEffect(() => {
    if (!isExpired) return;
    const timer = window.setTimeout(() => closeExpired(), EXPIRED_NOTICE_MS);
    return () => window.clearTimeout(timer);
  }, [isExpired]);
  const {
    rows,
    scanning,
    error,
    filling,
    run,
    outcome,
    fillCount,
    staleCount,
    needsConfirmation,
    answeredFrom,
    reviewedFor,
    attachment,
    attachedShown,
    step,
  } = state;
  const context = fillContext(connection);
  const shortcuts = useShortcuts();
  const shortcut = shortcuts.status === "ready" ? shortcuts.keys["run-autofill"] : "";
  const panelLive = useRef(false);
  useEffect(() => {
    panelLive.current = true;
    return () => { panelLive.current = false; };
  }, []);
  // A pick, or another application linked to this tab, waits for its own résumé's review, then fills the form so
  // nothing of the last one stays (07 Q24). The panel is busy until that fill ends, unless the review failed: then the
  // BDE can pick again, and Try again picks the fill up.
  const [pendingFill, setPendingFill] = useState<PendingFill | null>(() => pendingPicks.get(context) ?? null);
  if (pendingFill?.swap !== undefined && pendingFill.swap !== (pendingFill.isCoverLetterSwap ? letter.swap : own.swap)) {
    setPendingFill(null);
  }
  // The application the panel was last ready for, as state, so a new one is seen in the render that shows it.
  const [readyContext, setReadyContext] = useState<string | null>(null);
  if (
    applicationStatus === "ready" &&
    resumes.status === "ready" &&
    readyContext !== context
  ) {
    setReadyContext(context);
    if (readyContext !== null)
      setPendingFill({ context, resumeId: picked?.id ?? null });
  }
  // A queued fill (a résumé pick, another application) waits for its review. On a site BenchQ may not read there is no review
  // to wait for until access is given, so the wait stays queued but no longer holds the panel, or Mark applied, busy.
  const isSelectionSyncing =
    pendingFill !== null && !(error && !scanning) && !state.needsAccess;
  // A résumé picked since the last fill: its press puts this résumé's file in place of the one on the form (2026-12-10).
  const [resumePick, setResumePick] = useState<{ context: string; resumeId: string } | null>(() => {
    const queued = pendingPicks.get(context);
    return queued?.isResumePick && queued.resumeId ? { context, resumeId: queued.resumeId } : null;
  });
  // While a picked résumé's answers load, the panel says so; once they're in, Autofill comes back (nothing fills by itself).
  const isResumeTransition = Boolean(pendingFill?.isResumePick && isSelectionSyncing && !movedAway && !needsConfirmation);
  const isRefillingResume = filling && isResumeTransition;
  if (isRefillingResume && isFieldsFolded) setIsFieldsFolded(false);
  // A run is busy from its first step (taking the old file off) to its last fill.
  const isWorking = isStartingAutofill || filling || Boolean(step) || isSelectionSyncing;
  // A review is this application's, this résumé's and this file's: one for an earlier pick from the computer isn't (#148).
  const reviewMatches =
    canReview &&
    reviewedFor?.applicationId === connection.applicationId &&
    reviewedFor.candidateId === connection.candidateId &&
    reviewedFor.resumeId === resumeId &&
    (reviewedFor.fileId ?? null) === (pickedFile ? fileKey(pickedFile) : null) &&
    (reviewedFor.letterFileId ?? null) === (letter.file ? fileKey(letter.file) : null);
  const currentRows = reviewMatches ? rows : null;
  const isNewResume = resumePick?.context === context && resumePick.resumeId === resumeId;
  const studioUrl = useCallback(
    (versionId: string) =>
      firmSlug ? resumeStudioUrl(firmSlug, versionId) : null,
    [firmSlug],
  );
  const pickResume = (id: string) => {
    // A résumé selected in the picker supplies both the answers and the attachment.
    if (own.file || own.isReading) {
      forgetOwnFile(connection.candidateId);
      setOwnFileError(null);
    }
    // Picking a résumé neither fills nor clears the form (2026-12-10): the panel waits for its answers (the pick stays
    // queued, so a panel rebuilt meanwhile waits too), then Autofill comes back, and its press fills with it.
    const next = { context, resumeId: id, isResumePick: true };
    pendingPicks.set(context, next);
    setPendingFill(next);
    setResumePick({ context, resumeId: id });
    pick(id);
  };
  // A file picked while BenchQ's is on the form takes its place at once, as a résumé pick does (07 Q24): once the read
  // settles and the form is looked at again, Autofill takes the old file off and puts this one on. The swap is the
  // candidate's, in the store, so a panel rebuilt while the file was read (a switch to another tab and back) still makes
  // it; whichever panel queues it settles it there, so none queues it twice. Remove does the same the other way, when
  // the BDE's file is the one on the form, known by its identity: it goes on under the résumé's file name (#148's review).
  const takeOwnFile = async (chosen: File) => {
    const candidateId = connection.candidateId;
    const pick = startOwnFile(candidateId, Boolean(state.attachedFile), context);
    const read = await readOwnFile(chosen).catch(
      () => "That file couldn't be read. Pick it again.",
    );
    if (
      !finishOwnFile(candidateId, pick, typeof read === "string" ? null : read)
    )
      return;
    setOwnFileError(typeof read === "string" ? read : null);
  };
  const [queuedSwap, setQueuedSwap] = useState<number | null>(null);
  // Queued once the résumés are in: one queued while they load would wait for a résumé that never comes (#148's review).
  if (
    own.swap !== null &&
    own.swapContext === context &&
    !own.isReading &&
    own.file &&
    own.swap !== queuedSwap &&
    !pendingFill &&
    canReview &&
    resumeId !== undefined
  ) {
    setQueuedSwap(own.swap);
    setPendingFill({ context, resumeId, isFileSwap: true, swap: own.swap });
  }
  const [queuedLetterSwap, setQueuedLetterSwap] = useState<number | null>(null);
  if (letter.swap !== null && letter.swapContext === context && !letter.isReading && letter.file && letter.swap !== queuedLetterSwap && !pendingFill && canReview && resumeId !== undefined) {
    setQueuedLetterSwap(letter.swap);
    setPendingFill({ context, resumeId, isCoverLetterSwap: true, swap: letter.swap });
  }
  const removeOwnFile = () => {
    const isOnForm = Boolean(
      pickedFile && state.holdsFile(fileKey(pickedFile)),
    );
    forgetOwnFile(connection.candidateId);
    setOwnFileError(null);
    if (isOnForm && resumeId !== undefined) {
      const next = { context, resumeId, isFileSwap: true };
      pendingPicks.set(context, next);
      setPendingFill(next);
    }
  };
  // Tailor for this job: the connected job as BenchQ holds it for the candidate, once its record is confirmed.
  const jobPostingId =
    applicationStatus === "ready" ? (details?.job_id ?? null) : null;
  const pickedId = picked?.id ?? null;
  // A tailoring that finished: the list again, the résumé in use kept (refresh pins it), so nothing changes under the
  // BDE until they use the new one.
  const onTailored = useCallback(() => refresh(), [refresh]);
  const {
    tailoring,
    start: tailor,
    dismiss: dismissTailoring,
    checkProgress,
    progressUnavailable,
  } = useTailoring({
    firmId,
    candidateId: connection.candidateId,
    jobId: jobPostingId,
    onSessionExpired,
    onTailored,
  });
  const listed = resumes.status === "ready" ? resumes.choices : [];
  const tailoredId =
    tailoring.status === "completed" ? tailoring.resumeId : null;
  const tailorView =
    jobPostingId && listed.length > 0 ? (
      <TailorResume
        tailoring={tailoring}
        from={source?.label ?? null}
        forJob={`${job.title || "Untitled role"}${job.company ? ` at ${job.company}` : ""}`}
        onBack={() => setView("autofill")}
        isAgain={Boolean(
          source &&
          listed.some(
            ({ isTailored, baseId }) => isTailored && baseId === source.baseId,
          ),
        )}
        isReadyListed={Boolean(
          tailoredId && listed.some(({ id }) => id === tailoredId),
        )}
        isInUse={Boolean(tailoredId && tailoredId === pickedId)}
        studioUrl={tailoredId ? studioUrl(tailoredId) : null}
        isBusy={isWorking}
        refreshFailed={refreshFailed}
        progressUnavailable={progressUnavailable}
        onCheckProgress={checkProgress}
        onStart={() => tailor(source?.resumeId ?? null)}
        onUse={() => {
          if (tailoredId) pickResume(tailoredId);
        }}
        onDismiss={dismissTailoring}
        onReload={refresh}
      />
    ) : null;
  // The tailoring view before it can tailor: why not yet.
  const tailorWaits = !jobPostingId
    ? "Tailoring opens once BenchQ has confirmed this job."
    : resumes.status === "ready"
      ? `${candidateName} has no resume in BenchQ to tailor yet.`
      : `Tailoring opens once ${candidateName}'s resumes are in.`;
  const { autofill } = state;
  // The pending fill already started, so each one starts once.
  const startedFill = useRef<PendingFill | null>(null);
  // A pick fills the form at once, once its answers are in, when the form is on the page and it's the right job.
  useEffect(() => {
    const wanted = pendingFill;
    // While the tab shows another job, the fill waits, queued: "Keep it connected" lets it run (PR #140's review).
    // A file still being read keeps the fill queued: it runs once the read settles, with that file (#148).
    if (
      !wanted ||
      movedAway ||
      needsConfirmation ||
      isReadingOwnFile ||
      isReadingLetter ||
      state.needsAccess ||
      step ||
      startedFill.current === wanted ||
      wanted.context !== context ||
      wanted.resumeId !== resumeId ||
      !reviewMatches ||
      scanning ||
      filling
    )
      return;
    startedFill.current = wanted;
    // A verified attachment can hide the upload entirely. A replacement file gives this run work before the input comes back.
    const canSwapAttachedResume = attachedShown && Boolean(attachment);
    const kind = wanted.isCoverLetterSwap ? "cover-letter" : "resume";
    const existing = rows?.find(({ field }) => field.kind === "file" && field.current && documentOf(field) === kind);
    const explicitPick = wanted.isResumePick || wanted.isCoverLetterSwap || wanted.isFileSwap;
    const isExternalResume = wanted.isResumePick && existing?.field.current !== state.attachedFile;
    const replace = explicitPick && existing && (existing.field.isAttachmentChip
      || (!existing.field.isGone && (isExternalResume || wanted.isCoverLetterSwap || existing.status !== "same")))
      ? kind : undefined;
    // A résumé pick only waits for its answers: it fills nothing (2026-12-10).
    const fill =
      !wanted.isResumePick &&
      !needsConfirmation &&
      rows?.length &&
      (fillCount > 0 || staleCount > 0 || wanted.isFileSwap || wanted.isCoverLetterSwap || canSwapAttachedResume || replace)
        ? (replace ? autofill(wanted.isCoverLetterSwap ? "cover-letter" : undefined, replace)
          : wanted.isCoverLetterSwap ? autofill("cover-letter") : autofill())
        : undefined;
    void Promise.resolve(fill).finally(() => {
      if (!panelLive.current) return;
      if (pendingPicks.get(context) === wanted) pendingPicks.delete(context);
      if (wanted.swap !== undefined) settleSwap(wanted.isCoverLetterSwap ? coverLetterKey : connection.candidateId, wanted.swap);
      setPendingFill((now) => (now === wanted ? null : now));
    });
  }, [
    pendingFill,
    coverLetterKey,
    connection.candidateId,
    state.needsAccess,
    step,
    movedAway,
    isReadingOwnFile,
    isReadingLetter,
    context,
    resumeId,
    reviewMatches,
    scanning,
    filling,
    rows,
    needsConfirmation,
    fillCount,
    staleCount,
    attachedShown,
    attachment,
    state.attachedFile,
    autofill,
  ]);
  // A run the panel left before it ended (the BDE went to another tab, or closed the panel) goes on from the fields still
  // to fill once the panel is back on its page and ready, queued as a pick's fill is: no Autofill button to press again.
  // Once per panel: the run itself clears what it left when it ends here.
  const [isResumeTaken, setIsResumeTaken] = useState(false);
  if (
    state.resumeQueued &&
    !isResumeTaken &&
    !pendingFill &&
    readyContext === context &&
    resumeId !== undefined
  ) {
    setIsResumeTaken(true);
    setPendingFill({ context, resumeId });
  }
  const [isCollecting, setIsCollecting] = useState(false);
  const [applyCheckFailed, setApplyCheckFailed] = useState(false);
  const card = useRef<HTMLElement>(null);
  const wasFilling = useRef(filling);
  const wasResumeTransition = useRef(false);
  // The note of a run that stopped, once the BDE closed it. A new run brings a new one.
  const [dismissed, setDismissed] = useState<Outcome | null>(null);
  const dismiss = useCallback(() => setDismissed(outcome), [outcome]);
  // A run follows its newest field down the panel, so once it ends the panel goes back up to how it went.
  useEffect(() => {
    if (filling) wasResumeTransition.current = isResumeTransition;
    const hasEnded = wasFilling.current && !filling;
    wasFilling.current = filling;
    const focusResult = !keepRunFocus.current;
    if (!hasEnded || wasResumeTransition.current || scrollToResult(card.current, false, focusResult)) return;
    // The form is read again after a run, so its Needs you list can show a moment later: look for it briefly.
    let looks = 0;
    const timer = setInterval(() => {
      looks += 1;
      if (scrollToResult(card.current, looks >= LOOKS_AFTER_RUN, focusResult))
        clearInterval(timer);
    }, LOOK_EVERY_MS);
    return () => clearInterval(timer);
  }, [filling, isResumeTransition]);
  // Once nothing is left to fill, Mark applied is the next step, so it takes the main button.
  const hasRunnableFields = fillCount > 0 || state.hasOptionWork || state.hasRouteWork;
  // Back on a page it had finished (another tab picked, then this one): Autofill stays away while the page is read
  // again, and comes back only if that review finds something to fill (2026-12-08).
  const [wasFinished] = useState(() => finishedPages.has(context));
  const [isFirstReview, setIsFirstReview] = useState(true);
  if (isFirstReview && reviewMatches && rows !== null) setIsFirstReview(false);
  const isRereadingFinished = wasFinished && isFirstReview && !filling && !error;
  const hasFillsLeft =
    canReview && !isRereadingFinished && (filling || !reviewMatches || hasRunnableFields || rows === null);
  useEffect(() => {
    if (!reviewMatches || rows === null || filling) return;
    if (hasFillsLeft) finishedPages.delete(context);
    else finishedPages.add(context);
  }, [context, filling, hasFillsLeft, reviewMatches, rows]);
  const isComplete = reviewMatches && !isResumeTransition && !error && !hasFillsLeft && Boolean(outcome?.filled);
  const hasForm = currentRows !== null && currentRows.length > 0;
  // A page BenchQ read and found nothing on it can fill (a form it can't reach, or none): the BDE fills it (2026-12-10).
  const hasNoFields = currentRows !== null && currentRows.length === 0 && !state.needsAccess && !movedAway;
  // Simplify's flow: before a run, the big Autofill and the résumé, with only how many fields it fills; once a run has
  // filled the form, or there's nothing BenchQ can fill, the fields themselves, in a section that takes the room left.
  const stage = filling || isStartingAutofill
    ? "during"
    : isResumeTransition || outcome || (hasForm && !hasFillsLeft)
      ? "after"
      : "before";
  // A required field counts once the form holds it, or says it's done (a password, a box the site ticks): a value
  // BenchQ only proposed doesn't.
  const emptyRequired = (currentRows ?? []).filter(needsRequiredAnswer);
  const toCheck = (currentRows ?? []).filter(row => row.needsOwnershipCheck);
  const newAnswers = (currentRows ?? []).filter(isNewScreeningAnswer);
  const [saveNew, setSaveNew] = useState(true);
  const unreadableForm = currentRows !== null && cannotVerifyForm(state, currentRows.some(({ field }) => !field.isGone));
  // Mark applied waits for the form on show to have every required field; once it has gone, or there's none, it doesn't.
  const requiredLeft =
    !movedAway && !state.needsAccess && hasForm ? emptyRequired.length : 0;
  // Every field of the form, the résumé's upload and the cover letter's too, as Simplify lists them.
  const rest = currentRows ?? [];
  const jobLine = `${job.title || "Untitled role"}${job.company ? ` at ${job.company}` : ""} · for ${candidateName}`;
  const goTo = (row: ReviewRow) => void state.goToField(row);
  // Another application in this tab whose résumés aren't ready yet: the form still holds the last one's fills.
  const contextChanged = readyContext !== null && readyContext !== context;
  const canApply =
    applicationStatus === "ready" &&
    !["loading", "unavailable", "missing"].includes(resumes.status) &&
    !contextChanged &&
    (!isSelectionSyncing || isResumeTransition);
  const confirmHost = () =>
    void sendToBackground({
      type: "confirm-host",
      tabId,
      host: state.confirmKey,
      applicationId: connection.applicationId,
      generation: connection.generation,
    });
  const apply = async () => {
    setApplyCheckFailed(false);
    setIsCollecting(true);
    const { form, complete } = await state.finalForm();
    setIsCollecting(false);
    if (!complete) {
      setApplyCheckFailed(true);
      return;
    }
    onApply?.(form, picked?.id ?? null);
  };

  const jobName = `${job.title || "Untitled role"}${job.company ? ` at ${job.company}` : ""}`;
  // Wait for the tab or site-access question before showing the form review.
  const isOpen = !movedAway && !state.needsAccess;
  // Open fields take the room under the job. Closing them brings the résumé and cover letter back above the heading.
  const isSheet = isOpen && stage !== "before";
  const isSheetUp = isSheet && (stage === "during" || !isFieldsFolded);
  // The form's cover-letter fields on show: an upload takes the BDE's file, a text box only the letter's text.
  const letterFields = (currentRows ?? []).filter(({ field }) => documentOf(field) === "cover-letter");
  const letterUpload = letterFields.find(({ field }) => field.kind === "file") ?? null;
  const letterField = letterUpload
    ? { kind: "upload" as const, required: letterUpload.field.required }
    : letterFields[0]
      ? { kind: "text" as const, required: letterFields[0].field.required }
      : null;
  const resumeUpload = currentRows?.find(({ field }) => field.kind === "file" && documentOf(field) === "resume");
  const canPickResumeFile = !resumeUpload?.field.current || resumeUpload.field.current === state.attachedFile;
  // A letter picked on a form Autofill already filled goes on now, in place of one on the form; before a run, it goes
  // on with Autofill. One that can't be read leaves the one before.
  const takeLetter = async (chosen: File) => {
    const isAttached = Boolean(letterUpload?.field.current || letterUpload?.field.isGone || (letter.file && state.holdsFile(fileKey(letter.file))));
    const pick = startOwnFile(coverLetterKey, Boolean(stage === "after" || isAttached), context);
    const read = await readOwnFile(chosen).catch(() => "That file couldn't be read. Pick it again.");
    if (!finishOwnFile(coverLetterKey, pick, typeof read === "string" ? null : read)) return;
    setLetterError(typeof read === "string" ? read : null);
  };
  const removeLetter = async () => {
    setPendingFill((pending) => pending?.isCoverLetterSwap ? null : pending);
    setIsRemovingLetter(true);
    try {
      const removed = await state.removeCoverLetter?.();
      if (removed === false) {
        setLetterError("BenchQ couldn't confirm removal. Check the cover letter on the form.");
        return;
      }
      forgetOwnFile(coverLetterKey);
      setLetterError(null);
    } finally {
      setIsRemovingLetter(false);
    }
  };
  // What the résumé's file needs the BDE for, on the résumé card (its own file, a file that couldn't be made, another file).
  const fileLine =
    isOpen && hasForm ? (
      <DocumentSections
        rows={currentRows}
        details={details}
        resumesUrl={resumesUrl}
        isFilling={filling}
        picked={
          picked
            ? {
                label: picked.label,
                meta: picked.meta,
                url: studioUrl(picked.id),
                file: answeredFrom === picked.id ? attachment : null,
                source:
                  answeredFrom === picked.id ? state.attachmentSource : null,
              }
            : null
        }
        attached={state.attachedShown ? state.attachedFile : null}
        fileProblem={state.fileProblem}
        onRetryFile={() => void state.rescan()}
        ownFileError={ownFileError}
        onRemoveOwnFile={removeOwnFile}
        ownFile={pickedFile ? { name: pickedFile.name } : null}
        refusedAccept={state.refusedAccept ?? null}
      />
    ) : null;
  // A question about the tab comes first, in Autofill.
  const shown = isOpen ? view : "autofill";
  const showAutofill = (hasFillsLeft || isNewResume) && !isResumeTransition;
  // Résumés that couldn't be loaded aren't a candidate with none: no run, so the error and Try again stay in view.
  const canStartAutofill = showAutofill && !isWorking && reviewMatches && !scanning && (hasRunnableFields || isNewResume) && !needsConfirmation
    && resumes.status !== "error";
  const startAutofill = (keepFocus: boolean) => {
    if (!canStartAutofill || startingAutofill.current) return;
    startingAutofill.current = true;
    keepRunFocus.current = keepFocus;
    setView("autofill");
    setIsFieldsFolded(false);
    setIsStartingAutofill(true);
    const onForm = isNewResume ? rows?.find(({ field }) => field.kind === "file" && field.current && documentOf(field) === "resume") : undefined;
    const replace = onForm && (onForm.field.isAttachmentChip
      || (!onForm.field.isGone && (onForm.field.current !== state.attachedFile || onForm.status !== "same"))) ? "resume" as const : undefined;
    void Promise.resolve(replace ? autofill("explicit-autofill", replace) : autofill("explicit-autofill")).finally(() => {
      startingAutofill.current = false;
      if (panelLive.current) {
        setIsStartingAutofill(false);
        setResumePick((now) => (now?.context === context ? null : now));
      }
    });
  };
  const onShortcut = useEffectEvent((message: unknown, sender: { id?: string; tab?: ChromeTab }) => {
    const request = message as Partial<ShortcutMessage> | null;
    if (sender.id !== chrome.runtime.id || sender.tab || request?.type !== "shortcut" || request.tabId !== tabId ||
      shortcutsBlocked || !isVisiblePanelInWindow(request.windowId) || !isOpen || isDetailsShown || isApplied ||
      card.current?.querySelector("dialog[open]")) return;
    if (request.command === "run-autofill") startAutofill(true);
    else if (request.command === "mark-applied" && markAppliedShortcut.current?.()) setView("autofill");
  });
  useEffect(() => {
    const listener = (message: unknown, sender: { id?: string; tab?: ChromeTab }) => {
      onShortcut(message, sender);
      return false;
    };
    chrome.runtime.onMessage.addListener(listener);
    return () => chrome.runtime.onMessage.removeListener(listener);
  }, []);
  // The views as tabs: the arrow keys, Home and End move between them, as tabs do.
  const onViewKey = (event: KeyboardEvent<HTMLDivElement>) => {
    const at = VIEWS.findIndex(({ id }) => id === shown);
    const next = (
      {
        ArrowRight: at + 1,
        ArrowLeft: at - 1,
        Home: 0,
        End: VIEWS.length - 1,
      } as Record<string, number | undefined>
    )[event.key];
    if (next === undefined) return;
    event.preventDefault();
    const to = VIEWS[(next + VIEWS.length) % VIEWS.length]!.id;
    setView(to);
    card.current
      ?.querySelector<HTMLButtonElement>(`[data-slot='job-view-${to}']`)
      ?.focus();
  };
  const jobUrl = details?.url ?? job.url;
  if (isDetailsShown) {
    // What Add job read and BenchQ saved, else the job's page as the tab shows it now, else what the jobs list has.
    const facts = savedJobFacts(
      job,
      details,
      posting.status === "ready" ? posting.posting : null,
      live,
    );
    const descriptionStatus = facts.description
      ? "ready"
      : posting.status === "loading"
        ? "loading"
        : posting.status === "error" || posting.status === "missing"
          ? posting.status
          : "ready";
    return (
      <div data-slot="autofill" className="flex min-h-0 flex-1 flex-col">
        <JobDetails
          job={facts}
          descriptionStatus={descriptionStatus}
          onRetry={retryPosting}
          onBack={() => setIsDetailsShown(false)}
          actions={
            <>
              <button
                type="button"
                className={button("secondary", "large")}
                onClick={() => setIsDetailsShown(false)}
              >
                Back to Autofill
              </button>
              {jobUrl && (
                <a
                  className={button("primary", "large")}
                  href={jobUrl}
                  target="_blank"
                  rel="noreferrer"
                >
                  Open posting
                </a>
              )}
            </>
          }
        />
      </div>
    );
  }
  if (!movedAway && isApplied && applicationStatus === "ready") {
    return (
      <div data-slot="autofill" className="flex min-h-0 flex-1 flex-col">
        <AppliedPage
          title={job.title || details?.title || "Untitled role"}
          company={job.company || details?.company || ""}
          logoUrl={details?.logoUrl}
          candidateName={candidateName}
          viewUrl={
            firmSlug ? applicationUrl(firmSlug, connection.applicationId) : null
          }
          onBack={onDisconnect}
        />
      </div>
    );
  }
  return (
    <section
      ref={card}
      data-slot="autofill"
      className="flex min-h-0 flex-1 flex-col pt-2.5"
      aria-labelledby="autofill-title"
    >
      {/* Simplify's layout: the job's two views as a switch at the top. Not while a question about the tab comes first. */}
      {isOpen && (
        <div
          role="tablist"
          aria-label="This job"
          data-slot="job-views"
          className={VIEW_TABS}
          onKeyDown={onViewKey}
        >
          {VIEWS.map(({ id, label, icon }) => (
            <button
              key={id}
              type="button"
              role="tab"
              id={`job-view-${id}`}
              data-slot={`job-view-${id}`}
              aria-selected={shown === id}
              aria-controls={`job-panel-${id}`}
              tabIndex={shown === id ? 0 : -1}
              className={shown === id ? VIEW_TAB_ON : VIEW_TAB}
              onClick={() => setView(id)}
            >
              {icon}
              {label}
            </button>
          ))}
        </div>
      )}

      {/* Autofill: the job and the résumé stay put; only the form's fields and answers scroll, between them and the actions. */}
      <div
        role="tabpanel"
        id="job-panel-autofill"
        aria-labelledby="job-view-autofill"
        hidden={shown !== "autofill"}
        data-slot="autofill-body"
        className="flex min-h-0 flex-1 flex-col gap-2.5 pt-2.5"
      >
        <JobCard
          job={job}
          details={details}
          candidateName={candidateName}
          onDisconnect={onCloseTab}
          onDetails={() => setIsDetailsShown(true)}
        />
        {isOpen && reviewMatches && state.stopMatching && (
          <div className="flex justify-end">
            <button type="button" className={TEXT_BUTTON} onClick={state.stopMatching}>Stop AI matching</button>
          </div>
        )}
        {isOpen && reviewMatches && state.routeNotice && (
          <div role="status" className={MUTED_TEXT}>{state.routeNotice}</div>
        )}
        {/* The expanded fields replace the pickers visually, keeping their choices mounted. */}
        <div data-slot="autofill-stage" className={STAGE}>
          {isOpen && (
            <div
              data-slot="autofill-pickers"
              className="grid flex-none gap-2.5"
              hidden={isSheetUp}
            >
              {/* Simplify's big button, right under the job: Autofill, and how many fields it fills. */}
              {showAutofill && (
                <div data-slot="autofill-cta" className="grid flex-none gap-1">
                  <button
                    type="button"
                    data-slot="autofill-run"
                    className={`${CTA} ${isWorking ? SPIN : ""}`}
                    disabled={!canStartAutofill}
                    onClick={() => startAutofill(false)}
                  >
                    {isWorking ? (
                      <>{SPINNER_ICON}Filling…</>
                    ) : (
                      <>{SPARKLES_ICON}Autofill this page</>
                    )}
                  </button>
                  {shortcut && (
                    <p className="flex flex-wrap items-center justify-center gap-1 text-caption text-[var(--color-text-3)]">
                      Press <ShortcutKeys keys={shortcut} />
                    </p>
                  )}
                  {reviewMatches && !filling && fillCount > 0 && (
                    <p data-slot="autofill-ready" className="sr-only">
                      Ready to fill {fillCount} field
                      {fillCount === 1 ? "" : "s"}
                      {attachment &&
                      answeredFrom === picked?.id &&
                      rows?.some(
                        (row) =>
                          row.status === "ready" && row.write?.type === "file",
                      )
                        ? ", the resume file first"
                        : ""}
                      .
                    </p>
                  )}
                </div>
              )}
              <ResumePicker
                resumes={resumes}
                candidateName={candidateName}
                resumesUrl={resumesUrl}
                studioUrl={studioUrl}
                detailsUrl={firmSlug && picked ? resumeAutofillUrl(firmSlug, picked.id) : null}
                isBusy={isWorking || applicationStatus !== "ready"}
                onPick={pickResume}
                onPickFile={canPickResumeFile ? takeOwnFile : undefined}
                onRetry={retry}
                onRetryContext={onRetryContext}
                onTailor={tailorView ? () => setView("tailoring") : undefined}
                fileLine={fileLine}
              />
              {resumeUpload?.field.current && (
                <p className={MUTED_TEXT}>On form: {resumeUpload.field.current}</p>
              )}
              <CoverLetterUpload
                field={letterField}
                onFormName={letterUpload?.field.current || null}
                file={letter.file ? {
                  name: letter.file.name,
                  isOnForm: letterUpload?.status === "same" && letterUpload.field.current === letter.file.name,
                  isRefused: Boolean(letterUpload && !accepts(letterUpload.field.accept, letter.file.mimeType, letter.file.name)),
                } : null}
                isReading={isReadingLetter}
                error={letterError}
                isBusy={isWorking || isRemovingLetter}
                onPick={(chosen) => void takeLetter(chosen)}
                onRemove={() => void removeLetter()}
              />
            </div>
          )}
          <div
            data-slot="autofill-fields"
            data-state={isSheet ? (isSheetUp ? "up" : "down") : undefined}
            className={isSheetUp ? `${SHEET} ${isRefillingResume ? "motion-safe:animate-rise-in" : ""}` : isSheet ? "mt-auto flex-none" : FIELDS}
          >
            {/* The tab moved on to another job: asked first, and nothing else shows until the BDE answers. */}
            {movedAway && (
              <div
                data-slot="moved-away"
                className={NOTICE.danger}
                role="alert"
              >
                <span
                  className={`${MARK} ${MARK_TINT.danger}`}
                  aria-hidden="true"
                >
                  {ALERT_ICON}
                </span>
                <strong className="text-body-strong text-[var(--color-text)]">
                  This tab now shows another job.
                </strong>
                <p className={`wrap-anywhere ${SOFT_TEXT}`}>
                  It&apos;s still connected to {jobName}. Disconnect it to add
                  or open the job on this page.
                </p>
                <div className={STACKED}>
                  <button
                    type="button"
                    className={button("primary")}
                    onClick={onDisconnect}
                  >
                    Disconnect
                  </button>
                  <button
                    type="button"
                    className={button("secondary")}
                    onClick={() => setKeptUrl(tabUrl)}
                  >
                    Keep it connected
                  </button>
                </div>
              </div>
            )}
            {/* The job's page says it's over: its tab closes two seconds after this shows. */}
            {isExpired && (
              <div
                data-slot="job-expired"
                className={NOTICE.danger}
                role="alert"
              >
                <span
                  className={`${MARK} ${MARK_TINT.danger}`}
                  aria-hidden="true"
                >
                  {ALERT_ICON}
                </span>
                <strong className="text-body-strong text-[var(--color-text)]">
                  This job has expired.
                </strong>
                <p className={`wrap-anywhere ${SOFT_TEXT}`}>
                  It no longer takes applications. Going back to{" "}
                  {candidateName}&apos;s jobs…
                </p>
              </div>
            )}
            {/* A site BenchQ may not read yet: its permission first, alone; the rest shows once it's given. */}
            {!movedAway && state.needsAccess && (
              <SiteAccessNotice
                access={state.needsAccess}
                isDenied={state.isAccessDenied}
                isAsking={state.isAsking}
                onAllow={() => void state.allowAccess()}
              />
            )}
            {isSheet && (
              <div
                data-slot="fields-head"
                className={isSheetUp ? FIELDS_HEAD : FIELDS_HEAD_CLOSED}
              >
                {/* Simplify's accordion: the heading opens and closes the fields, its arrow sideways while they're closed. While a
            run fills the form it says so, with how far it is, and stays open. */}
                <h3 className="text-body-strong text-[var(--color-text)]">
                  <button
                    type="button"
                    data-slot="fields-fold"
                    className="flex w-full min-w-0 items-start gap-2 rounded-[var(--radius-sm)] text-left focus-visible:outline-2 focus-visible:outline-[var(--color-focus-ring)]"
                    aria-expanded={isSheetUp}
                    aria-controls="autofill-fields-list"
                    disabled={filling || isStartingAutofill || isResumeTransition}
                    onClick={() => setIsFieldsFolded((now) => !now)}
                  >
                    <span data-slot="fields-status" role="status" aria-atomic="true" className="min-w-0 flex-1">
                      {isResumeTransition && state.isReplacingResume ? (
                        "Replacing résumé…"
                      ) : filling ? (
                        run ? (
                          `Autofilling ${run.total} field${run.total === 1 ? "" : "s"}`
                        ) : (
                          "Autofilling…"
                        )
                      ) : isResumeTransition ? (
                        "Updating résumé…"
                      ) : isStartingAutofill ? (
                        "Autofilling…"
                      ) : error ? (
                        "Autofill needs attention"
                      ) : !hasForm ? (
                        hasNoFields ? "Fill this form manually" : "Autofill fields"
                      ) : (
                        <>
                          {emptyRequired.length ? (
                            <>
                              Review{" "}
                              <span className="rounded-[var(--radius-sm)] bg-[var(--color-primary-subtle)] px-1.5 py-0.5 font-[700] text-[var(--color-primary-subtle-fg)] tabular-nums">
                                {emptyRequired.length}
                              </span>{" "}
                              required field
                              {emptyRequired.length === 1 ? "" : "s"}
                            </>
                          ) : (
                            `${outcome ? "Autofill complete! " : ""}Every required field is filled`
                          )}
                        </>
                      )}
                    </span>
                    {filling && run && (
                      <span
                        data-slot="fields-run-count"
                        className="flex-none self-center text-mono-sm text-[var(--color-text-3)]"
                        aria-hidden="true"
                      >
                        {
                          run.items.filter(({ status }) => status !== "filling")
                            .length
                        }{" "}
                        of {run.total}
                      </span>
                    )}
                    {!filling && !isStartingAutofill && (
                      <span
                        className={`${ACCORDION_MARK} ${isSheetUp ? "" : "[&_svg]:-rotate-90"}`}
                        aria-hidden="true"
                      >
                        {CHEVRON_DOWN_ICON}
                      </span>
                    )}
                  </button>
                </h3>
                {hasNoFields && !filling && !isStartingAutofill && (
                  <p data-slot="no-fields" className="text-caption text-[var(--color-text-2)]">
                    BenchQ couldn’t run Autofill on this page: it found no fields it can fill.
                  </p>
                )}
                {!isResumeTransition && !filling && isSheetUp && hasForm && (
                  <FormProgress
                    rows={currentRows}
                    isRestarting={pendingFill !== null}
                    isCompact
                  />
                )}
              </div>
            )}
            <div
              id="autofill-fields-list"
              hidden={isSheet && !isSheetUp}
              className={`grid grid-cols-[minmax(0,1fr)] gap-2.5 empty:hidden ${isSheetUp ? SHEET_LIST : ""}`}
            >
              {isOpen && needsConfirmation && (
                <div
                  data-slot="maybe-other-job"
                  className={NOTICE.warning}
                  role="alert"
                >
                  <span
                    className={`${MARK} ${MARK_TINT.warning}`}
                    aria-hidden="true"
                  >
                    {ALERT_ICON}
                  </span>
                  <strong className="text-body-strong text-[var(--color-text)]">
                    This page may be a different job.
                  </strong>
                  {/* The two jobs side by side, as the mock's code box: the one saved, and what this page says it is. */}
                  <dl className={COMPARE}>
                    <div className={COMPARE_ROW}>
                      <dt className={COMPARE_LABEL}>Saved</dt>
                      <dd className="min-w-0 wrap-anywhere">{jobName}</dd>
                    </div>
                    {state.check.detected && (
                      <div className={COMPARE_ROW}>
                        <dt className={COMPARE_LABEL}>This page</dt>
                        <dd className="min-w-0 wrap-anywhere">
                          {state.check.detected}
                        </dd>
                      </div>
                    )}
                  </dl>
                  <div className={STACKED}>
                    <button
                      type="button"
                      className={button("secondary")}
                      onClick={confirmHost}
                    >
                      It&apos;s the right job
                    </button>
                    <button
                      type="button"
                      className={button("secondary")}
                      onClick={onDisconnect}
                    >
                      Disconnect
                    </button>
                  </div>
                </div>
              )}

              {/* Marked applied: the mock's success card, over the form it was filled on. */}

              {isOpen && isComplete && (
                <AutofillDone
                  filled={outcome?.filled ?? 0}
                  rows={currentRows ?? []}
                  attached={state.attachedFile}
                  attachedShown={state.attachedShown}
                  canSave
                  onGoTo={goTo}
                />
              )}

              {isOpen && isAdp(tabUrl) && (
                <p data-slot="adp-focus" className={MUTED_TEXT}>
                  ADP only takes typing on its own page: after you click
                  Autofill, click the ADP form and BenchQ types in the details.
                  Alt+Shift+F on the form works too.
                </p>
              )}
              {isOpen && error && (
                <div role="alert">
                  <p data-slot="error" className={ALERT}>
                    {error}
                  </p>
                  <button
                    type="button"
                    className={TEXT_BUTTON}
                    disabled={scanning}
                    onClick={() => void state.rescan()}
                  >
                    Try again
                  </button>
                </div>
              )}
              {isOpen && canReview && currentRows === null && !error && (
                <p role="status" className="sr-only">
                  Scanning this page…
                </p>
              )}
              {isOpen && currentRows?.length === 0 && !scanning && !error && (
                <div data-slot="no-form" className={NO_FORM}>
                  <span
                    className={`${MARK} ${MARK_TINT.warning}`}
                    aria-hidden="true"
                  >
                    {ALERT_ICON}
                  </span>
                  <h3 className="text-body-strong text-[var(--color-text)]">
                    No form on this page yet
                  </h3>
                  <p className={`mt-0.5 ${SOFT_TEXT}`}>
                    Click Apply on the employer&apos;s page. BenchQ scans the
                    form when it opens, in this tab or a new one.
                  </p>
                  {unreadableForm && (
                    <p className={`mt-1 ${SOFT_TEXT}`}>
                      If the form is embedded, open it in its own tab so BenchQ
                      can verify it.
                    </p>
                  )}
                </div>
              )}
              {isOpen && hasForm && state.bankEmpty && picked && (
                <p className={MUTED_TEXT}>
                  This resume has no answers BenchQ can fill yet.
                </p>
              )}
              {isOpen && hasForm && !state.bankEmpty && state.commonBlank > 0 && picked && (
                <p data-slot="common-blank" className={MUTED_TEXT}>
                  {state.commonBlank === 1 ? "1 question forms ask most has" : `${state.commonBlank} questions forms ask most have`} no answer for {candidateName.split(" ")[0]}. Add them on the Autofill screen.
                </p>
              )}

              {isOpen && step && !(isResumeTransition && state.isReplacingResume) && (
                <p data-slot="autofill-step" role="status" className={STEP}>
                  {SPINNER_ICON}
                  {step}
                </p>
              )}
              {isOpen && filling && run && (
                <RunList run={run} isHeadless={isSheet} />
              )}
              {isOpen &&
                reviewMatches &&
                outcome?.reason &&
                outcome !== dismissed && <OutcomeNote reason={outcome.reason} onDismiss={dismiss} />}
              {isOpen && state.undoNote && (
                <p className={MUTED_TEXT} role="status">
                  {state.undoNote}
                </p>
              )}

              {isOpen && !isResumeTransition && stage === "after" && rest.length > 0 && (
                <ReviewList
                  key={JSON.stringify([connection.candidateId, resumeId, connection.tabId, connection.applicationId])}
                  onDraft={state.draft}
                  onEditContextualDraft={state.editContextualDraft}
                  onApplyContextualAnswer={(row) => void state.applyContextualAnswer(row)}
                  onDiscardContextualAnswer={state.discardContextualAnswer}
                  draftCompany={details?.company}
                  draftScope={JSON.stringify([connection.generation, state.draftPage])}
                  rows={rest}
                  isFilling={filling}
                  onGoTo={goTo}
                  onReplace={(chosen) => void state.replace(chosen)}
                  onListOptions={state.listOptions}
                  onChoose={(row, label) => void state.choose(row, label)}
                  keepsSeveral={state.keepsSeveral}
                  onChooseSeveral={(row, labels) => void state.chooseSeveral(row, labels)}
                  onSuggest={(row, entry) => void state.fillWith(row, entry)}
                  onSave={state.saveAnswer}
                />
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Résumé tailoring: rewriting the résumé for this job, its action fixed at the foot of the view. */}
      <div
        role="tabpanel"
        id="job-panel-tailoring"
        aria-labelledby="job-view-tailoring"
        hidden={shown !== "tailoring"}
        data-slot="tailoring-body"
        className="flex min-h-0 flex-1 flex-col"
      >
        {isOpen &&
          (tailorView ?? (
            <p
              data-slot="tailor-waits"
              className={`my-auto text-center ${MUTED_TEXT}`}
            >
              {tailorWaits}
            </p>
          ))}
      </div>

      {/* The main actions, fixed at the foot of the panel under the fields, so Autofill and Mark applied are always in reach
        however long the form is. */}
      <div
        data-slot="autofill-actions"
        hidden={shown !== "autofill"}
        className="-mx-3 mt-2.5 grid flex-none gap-1.5 border-t border-[var(--color-border)] bg-[var(--color-surface)] px-3 pt-2.5 pb-3 empty:hidden"
      >
        {/* Once the BDE has run Autofill on this application, its form's next pages fill as they open (07 Q4). */}
        {isOpen && state.isFollowingSteps && hasForm && !isWorking && (
          <p data-slot="autofill-follows" className="sr-only">
            Next pages of this form fill on their own as they open.
          </p>
        )}
        {/* Mark applied steps aside while a run fills the form, and is back once it ends. */}
        {/* Not while the tab shows another job: marking it would mark the connected job from another job's page. */}
        {/* What's left before the BDE submits the form, once Autofill has done its part (Simplify's line over Submit). */}
        {!movedAway && onApply && canApply && !isResumeTransition && !filling && unreadableForm && (
          <p role="status" className={REQUIRED_LEFT}>
            {ALERT_ICON}Open the embedded application in its own tab so BenchQ can verify it.
          </p>
        )}
        {!movedAway && onApply && canApply && !isResumeTransition && !filling && requiredLeft > 0 && (
          <p
            id="required-left"
            data-slot="required-left"
            className={REQUIRED_LEFT}
          >
            {ALERT_ICON}Fill {requiredLeft} required field
            {requiredLeft === 1 ? "" : "s"} to mark applied
          </p>
        )}
        {!movedAway &&
          onApply &&
          canApply &&
          !isResumeTransition &&
          !filling &&
          requiredLeft === 0 &&
          applyCheckFailed && (
            <p role="status" className={REQUIRED_LEFT}>
              {ALERT_ICON}BenchQ couldn&apos;t verify the form. Check the page
              and try again.
            </p>
          )}
        {!movedAway && toCheck.length > 0 && (
          <section aria-label="Check existing answers">
            <p>Check these existing answers for {candidateName} before submitting the form.</p>
            {toCheck.map(row => <div key={row.key} className="flex items-center justify-between gap-2">
              <button type="button" onClick={() => goTo(row)}>{row.field.label || "Application field"}</button>
              <button type="button" className={button("secondary", "small")} onClick={() => state.confirmOwnership(row)}>Checked</button>
            </div>)}
          </section>
        )}
        {!movedAway && onApply && canApply && (!filling || isResumeTransition) && (<>
          {newAnswers.length > 0 && <label data-slot="save-new-answers" className="flex items-center gap-2 text-xs text-muted-foreground">
            <input type="checkbox" checked={saveNew} onChange={(event) => setSaveNew(event.target.checked)} />
            {`Save ${newAnswers.length === 1 ? "1 new answer" : `${newAnswers.length} new answers`} for ${candidateName.split(" ")[0] ?? candidateName}`}
          </label>}
          <MarkApplied
            shortcutRef={markAppliedShortcut}
            aiWritten={(currentRows ?? []).filter(row => row.contextualAnswer && row.field.current.trim()).length}
            isPrimary={isResumeTransition || !hasFillsLeft}
            isSaving={applying || isCollecting}
            isDisabled={
              isWorking ||
              scanning ||
              !reviewMatches ||
              needsConfirmation ||
              unreadableForm ||
              toCheck.length > 0 ||
              Boolean(state.needsAccess)
            }
            jobLine={jobLine}
            requiredLeft={isResumeTransition ? 0 : requiredLeft}
            noteId="required-left"
            onConfirm={() => void (async () => {
              // New screening answers the BDE typed are kept for the candidate's next forms, unless unticked (2026-12-13).
              if (saveNew) for (const row of newAnswers) await state.saveAnswer(row, false);
              await apply();
            })()}
          />
        </>)}
        {isApplied && applicationStatus === "ready" && (
          <button
            type="button"
            className={button("secondary", "large")}
            disabled
          >
            {CHECK}Applied
          </button>
        )}
      </div>
    </section>
  );
}
