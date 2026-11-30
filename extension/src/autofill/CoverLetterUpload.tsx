import { useRef, type ReactNode } from "react";
import { button, FILE_PICK, MUTED_TEXT, WARNING } from "../ui";
import { OWN_FILE_TYPES } from "./documents";
import { CHECK, LETTER_ICON, UPLOAD_ICON } from "./icons";

type CoverLetterUploadProps = {
  /** What the form on show asks for: an upload, which takes the BDE's file, or only a text box; null for neither. */
  field: { kind: "upload" | "text"; required: boolean } | null;
  onFormName?: string | null;
  /** The file the BDE picked for this job, while they use one: whether it's on the form, or the upload won't take it. */
  file: { name: string; isOnForm: boolean; isRefused: boolean } | null;
  isReading: boolean;
  /** Why a pick wasn't taken: not a PDF or Word file, or over 10 MB. */
  error: string | null;
  isBusy: boolean;
  onPick: (file: File) => void;
  onRemove: () => void;
};

/** The section's name in small capitals, as the résumé's. */
const LABEL = "flex-none text-caption font-[700] uppercase tracking-widest text-[var(--color-text-3)]";
/** The picked letter, as the résumé card shows its file. */
const FILE_ROW = "flex min-w-0 items-center gap-2 rounded-[var(--radius-lg)] border border-[var(--color-border-strong)] bg-[var(--color-surface)] px-3 py-2.5";
const ATTACHED = "flex flex-none items-center text-[var(--color-success-fg)] [&_svg]:size-[var(--icon-sm)]";

/**
 * The cover letter for this job's form, from the BDE's computer. BenchQ is removing its cover letters (decided
 * 2026-11-12), so the panel never reads one from it: a PDF or Word file up to 10 MB, kept in the panel's memory for this
 * job only, never saved or sent to BenchQ, which Autofill attaches to the form's cover-letter upload. A form that wants
 * the letter as text gets it pasted by the BDE. When no field is found, the BDE can still pick a file for this job.
 */
export default function CoverLetterUpload({ field, onFormName, file, isReading, error, isBusy, onPick, onRemove }: CoverLetterUploadProps) {
  const input = useRef<HTMLInputElement>(null);
  const status = field ? (field.required ? "Required" : "Optional") : "No field found";
  const displayedName = file?.name ?? onFormName;
  const pick = (content: ReactNode, className: string, label?: string) => <>
    <input ref={input} type="file" accept={OWN_FILE_TYPES} hidden data-slot="cover-letter-input" onChange={(event) => {
      const chosen = event.currentTarget.files?.[0];
      event.currentTarget.value = "";
      if (chosen) onPick(chosen);
    }} />
    <button type="button" data-slot="cover-letter-pick" className={className} disabled={isBusy || isReading} aria-label={label}
      onClick={() => input.current?.click()}>{content}</button>
  </>;
  return <section data-slot="cover-letter" className="grid flex-none gap-2" aria-labelledby="cover-letter-title">
    <div className="flex min-w-0 items-center gap-2">
      <h3 id="cover-letter-title" className={LABEL}>Cover letter</h3>
      <span data-slot="cover-letter-status" className="ml-auto text-caption text-[var(--color-text-3)]">{status}</span>
    </div>
    {displayedName ? <div data-slot="cover-letter-file" className={FILE_ROW}>
      <span className="flex-none text-[var(--color-primary)] [&_svg]:size-5" aria-hidden="true">{LETTER_ICON}</span>
      <span className="min-w-0 flex-1 truncate text-sm font-[650] text-[var(--color-text)]" title={displayedName}>{displayedName}</span>
      {(!file || file.isOnForm) && <span className={ATTACHED}>{CHECK}<span className="sr-only">Attached</span></span>}
      {pick("Change", button("secondary", "compact"), "Use a different cover letter")}
      <button type="button" data-slot="cover-letter-remove" className={button("secondary", "compact")} disabled={isBusy || isReading} onClick={onRemove}>{field || onFormName ? "Remove" : "Clear selection"}</button>
    </div>
      : field?.kind === "text" ? <p data-slot="cover-letter-text" className={MUTED_TEXT}>This form takes the letter as text. Paste it into the form.</p>
        : pick(<>{UPLOAD_ICON}{onFormName ? "Change cover letter" : field ? "Upload a cover letter" : "Choose a cover letter"}</>, FILE_PICK)}
    {onFormName && !file?.isOnForm && <p className={MUTED_TEXT}>On form: {onFormName}</p>}
    {isReading && <p data-slot="cover-letter-reading" className={MUTED_TEXT} role="status">Reading the file…</p>}
    {file?.isRefused && <p data-slot="cover-letter-refused" className={WARNING} role="status">
      This form&apos;s upload doesn&apos;t take this kind of file. Use another one, or attach it by hand.
    </p>}
    {file && !file.isOnForm && !file.isRefused && field?.kind === "upload" && <p data-slot="cover-letter-next" className={MUTED_TEXT}>
      {onFormName ? "The replacement hasn’t been attached yet." : "Autofill attaches it."}
    </p>}
    {file && !field && <p className={MUTED_TEXT}>BenchQ hasn&apos;t found a cover letter upload on this page.</p>}
    {error && <p data-slot="cover-letter-error" className="text-caption text-[var(--color-danger-fg)]" role="alert">{error}</p>}
  </section>;
}
