import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import type { Candidate } from "./api";
import { CHECK, CHEVRON_DOWN_ICON } from "./autofill/icons";
import { initialsOf } from "./SettingsDrawer";
import { MOTION } from "./ui";

const SELECT = `flex min-h-[var(--control-lg)] w-full min-w-0 items-center gap-2 rounded-[var(--radius-lg)] border border-[var(--color-border-strong)] bg-[var(--color-surface)] bg-[image:var(--gradient-neutral)] px-2.5 text-left text-sm font-[550] text-[var(--color-text)] shadow-[var(--shadow-control)] transition-[border-color,background] ${MOTION} enabled:hover:border-[var(--color-text-3)] enabled:hover:bg-[image:var(--gradient-neutral-hover)] focus-visible:border-[var(--color-focus-ring)] focus-visible:shadow-[var(--ring-input)] focus-visible:outline-none disabled:cursor-not-allowed disabled:bg-[var(--color-surface-2)] disabled:bg-none disabled:text-[var(--color-text-3)] disabled:shadow-none`;
const BADGE = "grid size-5 flex-none place-items-center rounded-full bg-[var(--color-primary-subtle)] text-caption font-[700] text-[var(--color-primary-subtle-fg)]";
const MENU = "absolute inset-x-0 top-full z-20 mt-1 grid max-h-52 gap-0.5 overflow-y-auto overscroll-contain rounded-[var(--radius-lg)] border border-[var(--color-border)] bg-[var(--color-surface)] p-1 shadow-[var(--shadow-lg)]";
const OPTION = "flex w-full min-w-0 cursor-pointer items-center gap-2 rounded-[var(--radius-md)] px-2 py-1.5 text-left text-sm text-[var(--color-text)] hover:bg-[var(--color-surface-2)] focus-visible:bg-[var(--color-surface-2)] focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[var(--color-focus-ring)] aria-selected:font-[650]";

type CandidatePickerProps = {
  candidates: Candidate[];
  selectedId: string;
  disabled: boolean;
  onPick: (id: string) => void;
};

const avatar = (name: string) => <span data-slot="candidate-badge" className={BADGE} aria-hidden="true">{initialsOf(name)}</span>;

/** Candidate rows keep the same initials badge as the selected candidate. */
export default function CandidatePicker({ candidates, selectedId, disabled, onPick }: CandidatePickerProps) {
  const [isOpen, setIsOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const search = useRef({ query: "", at: 0 });
  const canOpen = !disabled && candidates.length > 0;
  const showList = isOpen && canOpen;
  const selected = candidates.find(({ id }) => id === selectedId);

  useEffect(() => {
    if (!showList) return;
    list.current?.querySelector<HTMLElement>("[aria-selected='true']")?.focus();
    if (!list.current?.contains(document.activeElement)) list.current?.firstElementChild?.querySelector<HTMLElement>("[role='option']")?.focus();
    const onDown = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setIsOpen(false);
    };
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, [showList]);

  const close = () => {
    setIsOpen(false);
    trigger.current?.focus();
  };

  const onOptionKey = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      close();
      return;
    }
    const options = Array.from(list.current?.querySelectorAll<HTMLButtonElement>("[role='option']") ?? []);
    const index = options.indexOf(event.currentTarget);
    const last = options.length - 1;
    let next: number;
    switch (event.key) {
      case "ArrowDown": next = Math.min(last, index + 1); break;
      case "ArrowUp": next = Math.max(0, index - 1); break;
      case "Home": next = 0; break;
      case "End": next = last; break;
      default: {
        if (event.ctrlKey || event.metaKey || event.altKey || event.key.length !== 1 || event.key === " ") return;
        const now = event.timeStamp;
        const key = event.key.toLocaleLowerCase();
        const query = now - search.current.at < 500 ? search.current.query + key : key;
        search.current = { query, at: now };
        next = candidates.findIndex(({ full_name }) => full_name.toLocaleLowerCase().startsWith(query));
      }
    }
    event.preventDefault();
    options[next]?.focus();
  };

  return <div ref={root} className="relative" onBlur={(event) => {
    if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setIsOpen(false);
  }}>
    <button ref={trigger} type="button" id="candidate-select" value={selectedId} className={SELECT} disabled={!canOpen}
      aria-labelledby="candidate-label candidate-name" aria-haspopup="listbox" aria-expanded={showList}
      aria-controls={showList ? "candidate-options" : undefined} tabIndex={showList ? -1 : undefined}
      onClick={() => setIsOpen(!showList)} onKeyDown={(event) => {
        if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
        event.preventDefault();
        setIsOpen(true);
      }}>
      {selected && avatar(selected.full_name)}
      <span id="candidate-name" className="min-w-0 flex-1 truncate">{selected?.full_name ?? (candidates.length ? "Choose a candidate" : "No assigned candidates")}</span>
      <span className="flex-none text-[var(--color-text-3)] [&_svg]:size-[var(--icon-sm)]" aria-hidden="true">{CHEVRON_DOWN_ICON}</span>
    </button>
    {showList && <ul id="candidate-options" ref={list} className={MENU} role="listbox" aria-labelledby="candidate-label">
      {candidates.map(({ id, full_name }) => <li key={id} role="presentation">
        <button type="button" role="option" value={id} aria-selected={id === selectedId} tabIndex={-1} className={OPTION}
          onKeyDown={onOptionKey} onClick={() => { close(); if (id !== selectedId) onPick(id); }}>
          {avatar(full_name)}<span className="min-w-0 flex-1 truncate">{full_name}</span>
          {id === selectedId && <span className="flex-none text-[var(--color-primary)] [&_svg]:size-[var(--icon-sm)]" aria-hidden="true">{CHECK}</span>}
        </button>
      </li>)}
    </ul>}
  </div>;
}
