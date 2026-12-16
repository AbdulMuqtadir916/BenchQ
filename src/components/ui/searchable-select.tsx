"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Check, ChevronDown, Search } from "lucide-react";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/cn";

export interface SearchableOption {
  value: string;
  label: string;
}

interface SearchableSelectProps {
  value: string;
  options: SearchableOption[];
  onValueChange: (value: string) => void;
  "aria-label": string;
  searchPlaceholder: string;
  className?: string;
  placeholder?: string;
  disabled?: boolean;
  fullWidth?: boolean;
  /** Shown under the options, e.g. that they are still loading or failed to load. */
  notice?: React.ReactNode;
}

/** A dropdown you can type into: click it, type part of a name, and pick from what's left. */
export function SearchableSelect({ value, options, onValueChange, searchPlaceholder, className, notice, placeholder, disabled,
  fullWidth, "aria-label": ariaLabel }: SearchableSelectProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const [placement, setPlacement] = useState<{ above: boolean; listHeight: number }>();
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const optionsRef = useRef<HTMLUListElement>(null);
  const listboxId = useId();
  const selected = options.find((option) => option.value === value) ?? (placeholder === undefined ? options[0] : undefined);
  const shown = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return needle ? options.filter((option) => option.label.toLowerCase().includes(needle)) : options;
  }, [options, query]);

  useEffect(() => {
    if (!isOpen) return;
    function dismiss(event: MouseEvent) {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) setIsOpen(false);
    }
    document.addEventListener("mousedown", dismiss);
    return () => document.removeEventListener("mousedown", dismiss);
  }, [isOpen]);

  useEffect(() => {
    if (isOpen) searchRef.current?.focus({ preventScroll: true });
  }, [isOpen, disabled]);

  useEffect(() => {
    const list = optionsRef.current;
    const option = document.getElementById(`${listboxId}-${activeIndex}`);
    if (!isOpen || !list || !option) return;
    const bounds = list.getBoundingClientRect();
    const active = option.getBoundingClientRect();
    if (active.top < bounds.top) list.scrollTop += active.top - bounds.top;
    if (active.bottom > bounds.bottom) list.scrollTop += active.bottom - bounds.bottom;
  }, [isOpen, activeIndex, listboxId, shown]);

  function open() {
    setQuery("");
    const index = options.findIndex((option) => option.value === value);
    setActiveIndex(Math.max(0, index));
    const trigger = triggerRef.current;
    if (fullWidth && trigger) {
      const bounds = trigger.getBoundingClientRect();
      const pane = trigger.closest(".overflow-y-auto");
      const viewport = pane?.getBoundingClientRect();
      const footer = pane?.querySelector(":scope > footer")?.getBoundingClientRect();
      const above = bounds.top - Math.max(0, viewport?.top ?? 0);
      const below = Math.min(window.innerHeight, viewport?.bottom ?? Infinity, footer?.top ?? Infinity) - bounds.bottom;
      const opensAbove = below < 310 && above > below;
      setPlacement({ above: opensAbove, listHeight: Math.min(256, Math.max(56, (opensAbove ? above : below) - 62)) });
    }
    setIsOpen(true);
  }

  function close() {
    setIsOpen(false);
    triggerRef.current?.focus({ preventScroll: true });
  }

  function pick(option: SearchableOption | undefined) {
    if (!option) return;
    onValueChange(option.value);
    close();
  }

  function onSearchKey(event: React.KeyboardEvent<HTMLInputElement>) {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const step = event.key === "ArrowDown" ? 1 : -1;
      setActiveIndex((index) => (shown.length ? (index + step + shown.length) % shown.length : 0));
    } else if (event.key === "Enter") {
      event.preventDefault();
      event.stopPropagation();
      pick(shown[activeIndex]);
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();          // closes this list, and doesn't also go back a level on the page
      close();
    }
  }

  return (
    <div ref={rootRef} className={cn("relative", className)} onBlur={(event) => {
      if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setIsOpen(false);
    }}>
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={isOpen}
        onClick={() => (isOpen ? setIsOpen(false) : open())}
        className="bq-input inline-flex h-8 w-full items-center justify-between gap-2 text-sm disabled:cursor-not-allowed disabled:opacity-60"
      >
        <span className="min-w-0 truncate">{selected?.label ?? placeholder}</span>
        <ChevronDown size={14} aria-hidden="true" className="shrink-0 text-[var(--color-text-3)]" />
      </button>
      {isOpen && !disabled ? (
        <div className={cn("absolute right-0 z-40 rounded-[var(--radius-lg)] border border-[var(--color-border)] bg-[var(--color-surface)] p-1 shadow-[var(--shadow-md)]",
          placement?.above ? "bottom-full mb-1.5" : "top-full mt-1.5", fullWidth ? "w-full" : "w-64 max-w-[calc(100vw-2rem)]")}>
          <div className="relative mb-1">
            <Search size={14} aria-hidden="true" className="absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--color-text-3)]" />
            <Input
              ref={searchRef}
              role="combobox"
              aria-expanded
              aria-controls={listboxId}
              aria-activedescendant={shown[activeIndex] ? `${listboxId}-${activeIndex}` : undefined}
              aria-label={searchPlaceholder}
              value={query}
              placeholder={searchPlaceholder}
              onChange={(event) => { setQuery(event.target.value); setActiveIndex(0); }}
              onKeyDown={onSearchKey}
              className="h-8 pl-8"
            />
          </div>
          <ul ref={optionsRef} id={listboxId} role="listbox" aria-label={ariaLabel} className="max-h-64 overflow-y-auto overscroll-contain"
            style={placement ? { maxHeight: placement.listHeight } : undefined}>
            {shown.map((option, index) => {
              const isSelected = option.value === value;
              return (
                <li
                  key={option.value}
                  id={`${listboxId}-${index}`}
                  role="option"
                  aria-selected={isSelected}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => pick(option)}
                  className={cn(
                    "flex min-h-8 cursor-pointer items-center gap-2 rounded-[var(--radius-md)] px-2 text-sm text-[var(--color-text-2)] hover:bg-[var(--color-bg-subtle)]",
                    index === activeIndex && "bg-[var(--color-bg-subtle)] text-[var(--color-text)]",
                  )}
                >
                  <span className="min-w-0 flex-1 truncate">{option.label}</span>
                  {isSelected ? <Check size={13} aria-hidden="true" className="shrink-0" /> : null}
                </li>
              );
            })}
            {shown.length === 0 ? <li role="presentation" className="px-2 py-2 text-sm text-[var(--color-text-3)]">No matches</li> : null}
          </ul>
          {notice ? <div role="status" className="border-t border-[var(--color-border)] px-2 py-2 text-sm text-[var(--color-text-3)]">{notice}</div> : null}
        </div>
      ) : null}
    </div>
  );
}
