import { useState } from "react";
import { draftKind } from "./ai-step";
import type { ReviewRow } from "./types";

/** "Draft with AI" on a long-answer question's row (plan v4): the AI drafts an answer from the candidate's résumé and
 * the job, and it shows here for the BDE to read, edit and copy. Nothing goes onto the form (decided 2026-12-07). */
export function DraftAnswer({ row, generate, isFilling, actionClassName, noteClassName }: {
  row: ReviewRow; generate: (kind: string) => Promise<string | null>; isFilling: boolean; actionClassName: string; noteClassName: string;
}) {
  const [text, setText] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const kind = draftKind(row.field.label);
  async function draft() {
    if (!kind) return;
    setBusy(true);
    setMessage("");
    try {
      const result = await generate(kind);
      setText(result ?? "");
      setMessage(result ? "" : "The AI couldn't draft this one.");
    } catch {
      setMessage("Couldn't reach the AI. Try again.");
    } finally {
      setBusy(false);
    }
  }
  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setMessage("Copied.");
    } catch {
      setMessage("Couldn't copy. Select the text instead.");
    }
  }
  return <div data-slot="review-draft" className="grid gap-1.5 pl-[calc(var(--icon-md)+var(--spacing)*2)]">
    <span className="flex flex-wrap gap-3">
      <button type="button" className={actionClassName} disabled={busy || isFilling} aria-label={`Draft an answer to ${row.field.label} with AI`}
        onClick={() => void draft()}>{busy ? "Drafting…" : text ? "Draft again" : "Draft with AI"}</button>
      {text && <button type="button" className={actionClassName} onClick={() => void copy()}>Copy</button>}
    </span>
    {text && <textarea aria-label={`AI draft for ${row.field.label}`} value={text} onChange={(event) => setText(event.target.value)} rows={5}
      className="w-full resize-y rounded-[var(--radius-md)] border border-[var(--color-border)] bg-[var(--color-surface-2)] p-2 text-sm text-[var(--color-text)]" />}
    {message && <span role="status" className={noteClassName}>{message}</span>}
  </div>;
}
