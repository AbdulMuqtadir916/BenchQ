import type { SaveOffer } from "./save-answer";

/** What the side panel, the background worker and the page script say to each other. Types only: the page script
 * must stay free of shared runtime code (vite.config.ts checks it). */

/** `key`: what a résumé's fixed question asks (docs/02 §8.1), so it finds a form's field by that, not by its wording
 * (`answer-keys.ts`). A saved question has none. */
export type BankEntry = { id: string; question: string; answer: string; category: string; items?: string[]; key?: string; routingKey?: string; mayBeRoundedDown?: boolean };

export type FieldKind =
  | "text" | "email" | "tel" | "url" | "number" | "month" | "date" | "textarea" | "select" | "radio" | "checkbox"
  | "combobox" | "password" | "file" | "custom";

export type FieldOption = { id: string; label: string };

/** What the engine reads about a field beyond its label. */
export type FieldClues = {
  name: string;
  id: string;
  placeholder: string;
  ariaLabel: string;
  nearbyText: string;
  sectionHeading: string;
  className: string;
  dataAttrs: string;
};

export type ScannedField = {
  id: string;
  kind: FieldKind;
  label: string;
  hints: string;
  clues: FieldClues;
  autocomplete: string;
  required: boolean;
  /** Whether a required control is complete on the site. A password exposes only this flag. */
  complete?: boolean;
  current: string;
  options: FieldOption[];
  /** AI routing only. Search results can be partial or personalized. */
  choiceMode?: "search" | "load-on-open";
  /** The applicant must act on the employer's own consent or signature control. */
  requiresOnPage?: boolean;
  maxLength: number | null;
  inAccountForm: boolean;
  /** An upload's `accept` list as the page wrote it (`.pdf,.docx`); empty takes any file. Uploads only. */
  accept?: string;
  /** The site shows a pre-existing file and a scoped remove control in place of the input. */
  isAttachmentChip?: boolean;
  /** An upload still showing its progress bar where its file input was (page/scan.ts): nothing to write to. */
  isUploading?: boolean;
  /** The same control keeps this id across scans of one page load, so what the panel remembers about it stays with it
   * when fields come or go above it. */
  stableId?: string;
  formId?: string;
  prefilledIdentity?: boolean;
};

export type TabField = ScannedField & {
  frameId: number; pageUrl: string;
  /** An upload the site took away once it had BenchQ's file, naming the file instead (Reddit's Greenhouse form): kept as
   * its row, holding the file, and never written to, since there's no upload left to write to. */
  isGone?: boolean;
};

export type PageSignals = {
  url: string;
  title: string;
  heading: string;
  siteName: string;
  posting: { title: string; company: string } | null;
  /** The page says its job is over: expired, closed or filled (`isExpiredPosting`). */
  hasExpiredNotice?: boolean;
  /** The job's board sent its link back to the list with an error, as Greenhouse does for a closed job (`isClosedRedirect`). */
  isClosedRedirect?: boolean;
};

/** `loadId`: which load of the page this is, the same for every scan until it loads again. */
export type FrameScan = { scanId: number; url: string; fields: ScannedField[]; signals: PageSignals | null; loadId?: string };

/** A frame's fields as they stand, by field id. `moved`: the form has changed shape, so a scan is due. */
export type FrameRead = { scanId: number; values: Record<string, string>; moved: boolean; required?: Record<string, boolean>;
  /** The top frame holds no field and says its job is over (`isExpiredPosting`). */
  hasExpiredNotice?: boolean };

export type FieldWrite =
  /** `also`: other ways to write the same value, tried in turn when the form refuses `value`, like a phone number's
   * digits alone (#148). */
  | { type: "text"; value: string; also?: string[] }
  | { type: "option"; optionId: string }
  | { type: "check"; checked: boolean; optionIds?: string[] }
  /** `also`: other wordings of the answer, tried in turn when the dropdown has no option for `value`, like the status a
   * candidate's authorization answers come to. */
  | { type: "choice"; value: string; items?: string[]; also?: string[]; agree?: boolean; days?: number; binaryOnly?: boolean }
  /** The picked résumé's own file, for the form's résumé upload (07 Q49–Q52). `data` is the file in base64, as a
   * message to the page carries it. */
  | { type: "file" } & ResumeFile;

/** A résumé's file as the panel holds it: its name on the form, its type and its bytes in base64. */
/** `id`: which file this is, apart from its name on the form: the BDE's own file and BenchQ's can share a name. */
export type ResumeFile = { name: string; mimeType: string; data: string; source?: ResumeFileSource; id?: string };

/** Where the file came from: the résumé's upload as it was uploaded, made by BenchQ from the version's text (docs/02
 * §8.2), or picked by the BDE from their computer in the panel. */
export type ResumeFileSource = "uploaded" | "generated" | "picked";

/** `runId`: the Autofill run the fill belongs to, which scopes a wait for ADP's form that ran out. */
export type WriteContext = { generation?: string; applicationId: string; userId: string; matchingId?: string; matchingUntil?: number };
export type MatchingWriteContext = WriteContext & { matchingId: string; matchingUntil: number };
/** A step above zero is one more selection of the same multi-select answer. */
export type WriteAttempt = { run: string; field: string; step: number };
export type FillRequest = { scanId: number; fieldId: string; write: FieldWrite; current: string; runId?: string; context?: WriteContext; attempt?: WriteAttempt };
export type FillResult = { status: "filled" | "failed" | "stale" | "changed" | "no-match"; current: string; reason?: string };
export type UndoResult = { restored: number; kept: number; skipped: number };

/** A custom dropdown's options exist only once it's open, so its answer is matched at fill time. */
export type ChoiceRequest = { scanId: number; fieldId: string; current: string; search: string; searchHint?: string; searchFirst?: boolean; routingProbe?: boolean; items?: string[]; location?: boolean; context?: WriteContext; attempt?: WriteAttempt };
export type PickRequest = ChoiceRequest & { optionId: string };
/** `multiple`: the dropdown keeps several choices, like a "mark all that apply" list. */
export type ChoiceList = { status: "open"; options: FieldOption[]; multiple?: boolean } | { status: "empty" | "stale" | "changed" };
export type FieldTarget = { scanId: number; fieldId: string };

/** What the page script exposes in its isolated world. */
/** A job as its page shows it, for adding it to a candidate's jobs (the add-job plan, 2026-11-11): `description` as the
 * page wrote it (HTML from its JobPosting data, else its main text). */
/** `isJobPage`: the page is a job's page (`page/job.ts`); on any other page the rest is empty. */
/** What a job's page states about its employer (2026-12-10, page/company-profile.ts; BenchQ's `company_profile`). */
export type CompanyProfile = { website?: string; about?: string; industry?: string; size?: string; headquarters?: string };

export type PageJob = {
  logoUrl?: string;
  /** The job is over: its page says so (`isExpiredPosting`), or its board sent the link back to the list. */
  isExpired?: boolean;
  /** What the page's structured data states about the employer, for About company and Add job. */
  companyProfile?: CompanyProfile;
  /** Verified listing link for saving. url remains the live tab address for navigation checks. */
  postingUrl?: string;
  title: string; company: string; description: string; location: string | null; url: string; isJobPage: boolean;
  /** On a page that isn't a job's: whether it holds a form to fill (three fields or more), which BenchQ can't connect to a
   * job, so the BDE fills it by hand (2026-12-10). */
  hasForm?: boolean;
  /** The frame the page shows its job in, from a system BenchQ reads (a careers page's Greenhouse embed): the panel reads
   * the job there and keeps the page's own link and company (2026-12-10). */
  jobFrame?: string;
  /** The codes the page gives its job (its JobPosting identifier, a "Job ID:" line), lowercase, and the other links it
   * gives itself (canonical, og:url), for knowing a job the candidate already has. */
  ids?: string[]; links?: string[];
  /** What the page states besides (`src/page/job-details.ts`), each only when it says it: how the job is done, its
   * employment type ("Full-time, Contract"), its pay (the currency only when named, the period only when said), when it
   * was posted (YYYY-MM-DD) and its requisition ID. */
  workMode?: "remote" | "hybrid" | "onsite"; employmentType?: string; salaryMin?: number; salaryMax?: number;
  salaryCurrency?: string; salaryPeriod?: "hour" | "day" | "week" | "month" | "year"; postedAt?: string; requisitionId?: string;
};

export type PageApi = {
  version: string;
  readJob(): PageJob;
  /** `force`: read the page as a job's whatever its signals say (the BDE's "Read this page as a job"). */
  readJobForSave(force?: boolean): Promise<PageJob>;
  readLinkedInDescription(): { url: string; description: string } | null;
  /** Clicks the form's "Add another" for a kind of history entry (#132): whether one was found. */
  addEntry(kind: "education" | "work", context?: WriteContext): Promise<boolean>;
  scan(): Promise<FrameScan>;
  read(): FrameRead | null;
  fill(request: FillRequest): Promise<FillResult>;
  openChoices(request: ChoiceRequest): Promise<ChoiceList>;
  searchChoices(request: ChoiceRequest): Promise<ChoiceList>;
  pickChoice(request: PickRequest): Promise<FillResult>;
  closeChoices(request: ChoiceRequest): Promise<boolean>;
  rollbackChoices(request: ChoiceRequest & { picked: number }): Promise<boolean>;
  rejected(scanId: number, fieldIds: string[]): string[];
  flagged(scanId: number, fieldIds: string[], context?: WriteContext): Promise<string[]>;
  focusField(target: FieldTarget): boolean;
  takeBack(target: FieldTarget & { context?: WriteContext }): Promise<boolean>;
  showsFile(name: string): boolean;
  removeFile(name: string): Promise<boolean>;
  removeAttachment(target: FieldTarget & { name: string }): Promise<boolean>;
  undo(context?: WriteContext): Promise<UndoResult>;
  undoCount(): number;
  /** What the panel knew of this page load, by connection, held by this script in memory only: a panel opened again on
   * the page takes it up, and it goes with the page. It holds the form's answers, so never Chrome storage. */
  keepMemory(key: string, memory: unknown): void;
  recallMemory(key: string): unknown;
};

/** `source`: where BenchQ found the job (`jobs.source`: `jobspy_linkedin`, `direct`…), for "How did you hear about
 * us?". A connection made before it was kept has none. */
export type JobSummary = { title: string | null; company: string | null; url: string; source?: string | null; location?: string | null };

/** A tab connected to a saved application: ids and the job's summary, never the candidate's answers. */
export type Connection = {
  generation?: string; // Absent on connections saved before the generation check.
  tabId: number;
  applicationId: string;
  candidateId: string;
  userId: string;
  job: JobSummary;
  /** The jobs the BDE confirmed with "It's the right job", each as its site and the job the page showed
   * (`confirmationKey`). */
  confirmedHosts: string[];
  /** The application this tab served before, when it was another one: the form may still hold that candidate's
   * answers, so values BenchQ didn't write for this one are checked by the BDE (plan v4, PR 1). Ids only. */
  previous?: { applicationId: string; candidateId: string; generation?: string; userId?: string };
};

export type NewConnection = Omit<Connection, "tabId" | "confirmedHosts" | "generation" | "previous">;

export type PanelMessage =
  | { type: "open-job"; connection: NewConnection }
  /** Connect a tab that already shows the job (one the BDE opened by hand), instead of opening it again. */
  | { type: "connect-tab"; connection: NewConnection; tabId: number }
  | { type: "disconnect-tab"; tabId: number }
  | { type: "disconnect-job"; applicationId: string }
  /** `host`: the confirmed job's `confirmationKey`, its site and the job the page showed. */
  | { type: "confirm-host"; tabId: number; host: string; applicationId: string; generation?: string }
  | { type: "start-ai-matching"; tabId: number; context: MatchingWriteContext }
  | { type: "stop-ai-matching"; tabId: number; matchingId: string }
  | { type: "clear-connections" };

export type PanelReply = { ok: true; tabId?: number } | { ok: false };

/** The keyboard shortcuts (manifest `commands`), which the worker passes on to the panel with the tab they were pressed
 * on: the panel acts only for its own job's tab. */
export type ShortcutCommand = "run-autofill" | "mark-applied";
export type ShortcutMessage = { type: "shortcut"; command: ShortcutCommand; tabId: number; windowId: number };

export type ReviewRow = {
  key: string;
  field: TabField;
  /** `kept`: the form held a different value before BenchQ first looked, so Autofill leaves it unless the BDE replaces it. */
  status: "ready" | "same" | "manual" | "blocked" | "kept";
  reason?: string;
  proposed?: string;
  write?: FieldWrite;
  /** The saved question and answer behind the value. */
  source?: BankEntry;
  alternatives?: string[];
  /** Never kept in the form saved with the application, whoever filled it in. */
  isUnsaved?: boolean;
  /** A dropdown Autofill opened but found no clear option in: the BDE can pick one from its options in the panel. */
  canChoose?: boolean;
  /** BenchQ filled it from another résumé, it's unchanged since, and the picked résumé doesn't answer it: Autofill takes
   * it back, so the old résumé's value doesn't stay on the form. */
  isStale?: boolean;
  /** BenchQ filled it from another résumé than the picked one, and it's unchanged since: Autofill replaces it or takes it
   * back. While a switch of résumé refills the form, the progress doesn't count it, so the count starts afresh. */
  isOldFill?: boolean;
  needsOwnershipCheck?: boolean;
  canDraftWithAi?: boolean;
  resolution?: "missing_answer";
  contextualAnswer?: import("../api").ContextualAnswer;
  /** Another candidate's value on a switched tab, cleared since this candidate has no answer for it (2026-12-07). */
  isCleared?: boolean;
  /** A form default (plan v4, PR 10): a consent ticked or an opt-in left unticked, a signature or the signing date. The
   * row says "Default". */
  isDefault?: boolean;
  /** An answer the BDE typed while BenchQ watched, which they can keep for next time (07 Q58): what saving it would do,
   * or "saved" once it's kept. */
  saveOffer?: SaveOffer | "saved";
  /** For a question no saved answer clearly matches: the closest of the candidate's own screening answers, which the
   * BDE can use with a click. Never filled on their own. */
  suggestions?: BankEntry[];
};

/** One field of an Autofill run, as the panel lists it while the run goes: the value it took, or why it didn't. */
export type RunItem = { key: string; label: string; status: "filling" | "filled" | "failed"; value?: string; reason?: string };
export type AutofillRun = { total: number; items: RunItem[] };

/** `applications.form_data`: one field as the employer's form last held it, and who put it there. */
export type AppliedField = { label: string; value: string; required: boolean; source: "autofill" | "bde";
  origin?: "saved" | "resume" | "ai" | "draft"; changed?: boolean; key?: string;
  reason?: "no-answer" | "no-option" | "dropdown" | "page-reset" | "never-fill";
  /** The site had a value there before Autofill; a question meant for a person; a self-ID field, kept with no answer (2026-12-13). */
  prefilled?: true; human_only?: true; self_id?: true };
export type AppliedForm = { fields: AppliedField[] };

export type JobCheck = { conflict: boolean; detected: string };
