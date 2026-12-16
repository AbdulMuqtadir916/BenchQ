import { useEffect, useRef, useState } from "react";
import type { DraftEvidence, DraftResponse } from "../api";
import type { ReviewRow } from "./types";

export type DraftGenerator = (row: ReviewRow, signal: AbortSignal) => Promise<DraftResponse | null>;

/** Editable, transient copy for review before the BDE uses it. */
export function DraftAnswer({ row, generate, isFilling, actionClassName, noteClassName }: {
  row: ReviewRow; generate: DraftGenerator; isFilling: boolean; actionClassName: string; noteClassName: string;
}) {
  const [text, setText] = useState("");
  const [evidence, setEvidence] = useState<DraftEvidence[]>([]);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);

  function cancel() {
    pending.current?.abort();
    pending.current = null;
    setBusy(false);
  }

  async function draft() {
    if (pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    setMessage("");
    try {
      const result = await generate(row, controller.signal);
      if (controller.signal.aborted) return;
      if (result?.draft) {
        setText(result.draft);
        setEvidence(result.evidence ?? []);
      } else if (result?.status === "insufficient_evidence") {
        setMessage("There isn't enough relevant information to draft this answer.");
      } else {
        setMessage("The AI couldn't draft this one.");
      }
    } catch {
      if (!controller.signal.aborted) setMessage("Couldn't reach the AI. Try again.");
    } finally {
      if (pending.current === controller) {
        pending.current = null;
        setBusy(false);
      }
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
      {busy && <button type="button" className={actionClassName} onClick={cancel}>Cancel draft</button>}
      {text && <button type="button" className={actionClassName} onClick={() => void copy()}>Copy</button>}
    </span>
    {text && <textarea aria-label={`AI draft for ${row.field.label}`} value={text} onChange={(event) => setText(event.target.value)} rows={5}
      className="w-full resize-y rounded-[var(--radius-md)] border border-[var(--color-border)] bg-[var(--color-surface-2)] p-2 text-sm text-[var(--color-text)]" />}
    {!!evidence.length && <details className={noteClassName}>
      <summary>Supporting information</summary>
      <ul className="list-disc pl-4">{evidence.map(item => <li key={item.id}>{item.text}</li>)}</ul>
    </details>}
    {message && <span role="status" className={noteClassName}>{message}</span>}
  </div>;
}
