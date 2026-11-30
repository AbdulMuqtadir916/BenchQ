import type { Application } from "../api";
import { button, WARNING } from "../ui";
import { documentOf } from "./documents";
import { filledValue } from "./form-memory";
import { CHECK, EXTERNAL_ICON } from "./icons";
import type { ResumeFileSource, ReviewRow } from "./types";

type DocumentSectionsProps = {
  rows: ReviewRow[];
  details: Application | null;
  /** The candidate's résumés on the website, when the panel can link there. */
  resumesUrl: string | null;
  isFilling: boolean;
  /** The résumé Autofill answers from, which is the one to attach. `file`: the name Autofill attaches it by, once BenchQ
   * has the file; `source`: where that file came from (as uploaded, or made from the version's text: docs/02 §8.2), or
   * the BDE's own pick; `meta`: the version as the picker names it ("Base 2 · v1"). Without a file the BDE attaches it. */
  picked?: { label: string; meta?: string; url: string | null; file?: string | null; source?: ResumeFileSource | null } | null;
  /** The last file BenchQ attached on this page: shown even when the site swapped its input for a chip (07 Q53). */
  attached?: string | null;
  /** The picked résumé's file couldn't be loaded or made this time; Try again asks once more. */
  fileProblem?: boolean;
  onRetryFile?: () => void;
  /** A file from the BDE's computer in place of the résumé's own (Q5), why one was refused, and taking it off again. */
  ownFileError?: string | null;
  onRemoveOwnFile?: () => void;
  /** The BDE's own file while they use one, whether or not this form's upload takes it. */
  ownFile?: { name: string } | null;
  /** The kinds the form's résumé upload takes, when the file offered isn't one of them. */
  refusedAccept?: string | null;
};

const FILE_STATUS = "flex items-center gap-1 font-[550] text-[var(--color-success-fg)] [&_svg]:size-[var(--icon-sm)] [&_svg]:flex-none";
function AttachedFile({ name }: { name: string }) {
  return <div data-slot="document-attached" className="flex min-w-0 flex-1 items-center justify-end gap-2">
    <span data-slot="document-value" className="min-w-0 truncate text-sm font-[550] text-[var(--color-text)]" title={name}>{name}</span>
    <span className="flex flex-none items-center gap-2 text-caption">
      <span className={FILE_STATUS}>{CHECK}<span className="sr-only">Attached</span></span>
    </span>
  </div>;
}

function resumeHeld(details: Application | null): string | null {
  if (!details) return null;
  const name = details.tailored_resume_name;
  if (!name) return "No tailored resume for this job yet.";
  return details.tailored_resume_deleted ? `Tailored for this job: ${name} (deleted in BenchQ)` : `Tailored for this job: ${name}`;
}

const TAG = "flex-none rounded-full px-1.5 text-caption font-[550]";
const SOURCE_TAG: Record<ResumeFileSource, string> = {
  generated: `${TAG} bg-[var(--color-primary-subtle)] text-[var(--color-primary-subtle-fg)]`,
  uploaded: `${TAG} bg-[var(--color-surface-3)] text-[var(--color-text-2)]`,
  picked: `${TAG} bg-[var(--color-teal-bg)] text-[var(--color-teal-fg)]`,
};

type ResumeFileProps = Pick<DocumentSectionsProps, "fileProblem" | "onRetryFile" | "onRemoveOwnFile" | "ownFile" | "refusedAccept"> & {
  picked: NonNullable<DocumentSectionsProps["picked"]>;
  isFilling: boolean;
  /** A file is on the form already: only the BDE's own file says so, with Remove to stop using it. */
  isOnForm?: boolean;
};

/** What the Resume section says about the picked résumé's file: the file Autofill attaches and where it came from (made
 * from the version, as uploaded, or the BDE's own), with a way to use a file from their computer instead (Q5); that it
 * couldn't be made, with Try again; that the form's upload doesn't take its kind; or that it's the BDE's to attach. The
 * BDE's own file keeps Remove in every case, on the form or not, taken or not, so they can always stop using it. */
function ResumeFile({ picked, isFilling, isOnForm = false, fileProblem = false, onRetryFile, onRemoveOwnFile,
  ownFile = null, refusedAccept = null }: ResumeFileProps) {
  const remove = ownFile && onRemoveOwnFile && <button type="button" data-slot="own-file-remove" className={button("secondary", "compact")}
    disabled={isFilling} title="Stop using your file for this candidate's forms" onClick={onRemoveOwnFile}>Remove</button>;
  const ownTag = ownFile && <span data-slot="resume-file-source" className={SOURCE_TAG.picked}>Your file</span>;
  // A refused file says so first, though an older one is on the form: that one stays there (#148's review).
  if (refusedAccept !== null) {
    const what = ownFile ? `Your file, ${ownFile.name}, isn't` : "The resume's file isn't";
    const stays = isOnForm ? " The file already on the form stays." : "";
    return <div data-slot="resume-file" className="grid basis-full gap-1.5">
      <p data-slot="resume-file-refused" className={WARNING} role="status">
        {what} a kind this form&apos;s upload takes{refusedAccept ? ` (${refusedAccept})` : ""}.{stays} Use another file, or attach one by hand.
      </p>
      <div className="flex flex-wrap items-center gap-2 empty:hidden">{ownTag}{remove}</div>
    </div>;
  }
  if (isOnForm) {
    if (ownFile) return <span data-slot="resume-file" className="flex flex-none items-center gap-2">{ownTag}{remove}</span>;
    return null;
  }
  if (fileProblem && !ownFile) {
    return <div data-slot="resume-file" className="grid basis-full gap-1.5">
      <p data-slot="resume-file-problem" className={WARNING} role="status">The resume file couldn&apos;t be made. Try again, or use a file from your computer.</p>
      {onRetryFile && <button type="button" className={`justify-self-start ${button("secondary", "compact")}`} disabled={isFilling} onClick={onRetryFile}>Try again</button>}
    </div>;
  }
  if (!picked.file) {
    return <span data-slot="resume-file" className="flex flex-none items-center gap-2" title={`Attach by hand: ${picked.label}`}>
      <span data-slot="document-held" className="sr-only">Attach by hand: {picked.label}</span>
      {ownFile && <>{ownTag}{remove}</>}
    </span>;
  }
  const tag = ownFile ? null : picked.source === "generated" ? `Made from ${picked.meta || picked.label}` : picked.source === "uploaded" ? "Uploaded file" : null;
  return <span data-slot="resume-file" className="flex flex-none items-center gap-2" title={`Autofill attaches: ${picked.file}`}>
    <span data-slot="document-held" className="sr-only">Autofill attaches: <span>{picked.file}</span></span>
    {ownTag}
    {tag && picked.source && <span data-slot="resume-file-source" className="sr-only">{tag}</span>}
    {remove}
  </span>;
}

/** The résumé and the cover letter, each in a section of its own whether or not the form asks for it. A section says
 * what the form wants, takes the BDE to the field, and says what goes there: Autofill attaches the picked résumé's file
 * when BenchQ has it, and otherwise says which résumé to attach; once a file is on the form, its card says so instead.
 * A cover letter is always the BDE's. */
export default function DocumentSections({ rows, details, resumesUrl, isFilling, picked = null, attached = null,
  fileProblem, onRetryFile, ownFileError, onRemoveOwnFile, ownFile = null, refusedAccept = null }: DocumentSectionsProps) {
  const resumes = rows.filter(({ field }) => documentOf(field) === "resume");
  const hasFile = resumes.some((row) => Boolean(filledValue(row))) || (resumes.length === 0 && Boolean(attached));
  // The line says what goes on the form's upload; once a file is on it, or the form has none (any more), it stays only
  // for the BDE's own file, so they can always stop using it.
  const hasUpload = resumes.length > 0;
  const fileLine = picked && (hasUpload ? !hasFile || ownFile || refusedAccept !== null : ownFile) ? <ResumeFile picked={picked} isOnForm={hasFile || !hasUpload}
    isFilling={isFilling} fileProblem={fileProblem}
    onRetryFile={onRetryFile} onRemoveOwnFile={onRemoveOwnFile} ownFile={ownFile}
    refusedAccept={refusedAccept} /> : null;
  // Why a file from the computer wasn't taken: shown whatever's on the form, as the card's Use a different file can pick
  // one with a file already attached (#148's review).
  const pickError = ownFileError ? <p data-slot="own-file-error" className="text-caption text-[var(--color-danger-fg)]" role="alert">{ownFileError}</p> : null;
  const extra = fileLine || pickError ? <>{fileLine}{pickError}</> : null;
  // A section the form doesn't ask for says nothing the BDE needs: it shows only for a field of its kind, a file BenchQ
  // put on the page, or the BDE's own file, which keeps Remove.
  // What needs the BDE about the résumé's file, on its card: the file a chip shows, the BDE's own file, a file that
  // couldn't be made or isn't taken, or Use a different file. Nothing else: the fields themselves are in the list.
  const isChip = resumes.length === 0 && Boolean(attached);
  const link = picked ? null : resumesUrl;
  if (!isChip && !extra && !(resumes.length > 0 && link)) return null;
  const status = resumes.length === 0 ? (attached ? "Attached" : "No field found") : resumes.some(({ field }) => field.required) ? "Required" : "Optional";
  const held = picked ? null : resumeHeld(details);
  return <div data-slot="documents" className="grid gap-1">
    <section data-slot="document" data-document="resume" className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1" aria-label="The resume's file">
      <span data-slot="document-status" className="sr-only">{status}</span>
      {isChip && <AttachedFile name={attached ?? ""} />}
      {extra}
      {!extra && resumes.length > 0 && held && <p data-slot="document-held" className="sr-only">{held}</p>}
      {resumes.length > 0 && link && <a className={button("secondary", "compact")} href={link} target="_blank" rel="noreferrer">Open in BenchQ{EXTERNAL_ICON}</a>}
    </section>
  </div>;
}
