"use client";

import { useEffect, useId, useRef, useState } from "react";
import { ChevronDown, Download, FileText, LoaderCircle } from "lucide-react";
import { Button } from "@/components/ui/button";

const ITEM = "flex w-full items-center gap-2 rounded-[var(--radius-md)] px-2.5 py-2 text-left text-sm text-[var(--color-text-2)] hover:bg-[var(--color-surface-2)] hover:text-[var(--color-text)] focus-visible:bg-[var(--color-surface-2)] disabled:opacity-50";

interface ExportMenuProps {
  /** PDF through the browser's print. */
  onPdf: () => void;
  /** The saved version as an editable Word file, or a notice saying why not yet (unsaved edits, a new draft). */
  onWord: () => void;
  isMakingWord?: boolean;
}

/**
 * The editor's one Export button, with PDF and Word in its menu (2026-12-11). Keys as the résumé card's ⋯ menu: arrows
 * move, Home / End jump, Esc closes and returns focus to the button without closing the editor.
 */
export function ExportMenu({ onPdf, onWord, isMakingWord = false }: ExportMenuProps) {
  const [isOpen, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const menuId = useId();

  useEffect(() => {
    if (!isOpen) return;
    menuRef.current?.querySelector<HTMLElement>("[role=menuitem]")?.focus();
    const onDoc = (e: MouseEvent) => { if (!rootRef.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, [isOpen]);

  function choose(act: () => void) {
    setOpen(false);
    buttonRef.current?.focus();
    act();
  }

  function onKeyDown(e: React.KeyboardEvent) {
    if (!isOpen) return;
    const all = [...(menuRef.current?.querySelectorAll<HTMLElement>("[role=menuitem]") ?? [])];
    const at = all.indexOf(document.activeElement as HTMLElement);
    const go = (i: number) => { e.preventDefault(); all[(i + all.length) % all.length]?.focus(); };
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); setOpen(false); buttonRef.current?.focus(); }
    else if (e.key === "ArrowDown") go(at + 1);
    else if (e.key === "ArrowUp") go(at - 1);
    else if (e.key === "Home") go(0);
    else if (e.key === "End") go(all.length - 1);
    else if (e.key === "Tab") setOpen(false);
  }

  return (
    <div ref={rootRef} className="relative shrink-0" onKeyDown={onKeyDown}>
      <Button ref={buttonRef} size="sm" onClick={() => setOpen((open) => !open)} aria-label="Export" title="Download as PDF or Word"
        aria-haspopup="menu" aria-expanded={isOpen} aria-controls={isOpen ? menuId : undefined}>
        {isMakingWord ? <LoaderCircle size={14} className="animate-spin" aria-hidden /> : <Download size={14} aria-hidden />}
        <span className="hidden lg:inline">Export</span>
        <ChevronDown size={14} aria-hidden className="hidden sm:inline" />
      </Button>
      {isOpen ? (
        <div ref={menuRef} id={menuId} role="menu" aria-label="Export"
          className="absolute right-0 top-full z-30 mt-1.5 min-w-44 rounded-[var(--radius-lg)] border border-[var(--color-border)] bg-[var(--color-surface)] p-1.5 shadow-[var(--shadow-md)]">
          <button type="button" role="menuitem" tabIndex={-1} className={ITEM} onClick={() => choose(onPdf)}>
            <Download size={14} aria-hidden />Export PDF
          </button>
          <button type="button" role="menuitem" tabIndex={-1} className={ITEM} disabled={isMakingWord} onClick={() => choose(onWord)}>
            <FileText size={14} aria-hidden />Export Word
          </button>
        </div>
      ) : null}
    </div>
  );
}
