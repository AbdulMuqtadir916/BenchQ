"use client";

import { Search } from "lucide-react";
import { ShiftClock } from "./shift-clock";
import { ThemeToggle } from "@/components/theme/theme-toggle";
import { UserMenu } from "@/components/layout/user-menu";
import { useCommandPalette } from "@/components/command/command-palette";
import { NotificationsMenu } from "@/components/layout/notifications-menu";

/** The admin variant (docs/07 P2) has no shift clock; its bell shows only the Super Admin's own requests. */
export function Topbar({ variant = "firm", actions }: { variant?: "firm" | "admin"; actions?: React.ReactNode }) {
  const { open } = useCommandPalette();
  return (
    <header className="bq-topbar">
      <div className="min-w-0"><UserMenu align="start" /></div>
      <div className="flex shrink-0 items-center gap-2">
        {/* The BDE's shift isn't the admin's (docs/04 §14). */}
        {variant === "firm" ? <div className="hidden xl:block"><ShiftClock /></div> : null}
        <button type="button" onClick={open} aria-label="Open command palette" className="bq-secondary inline-flex h-8 items-center gap-2 rounded-[var(--radius-md)] px-2.5 text-sm">
          <Search size={14} aria-hidden />
          <span className="hidden sm:inline">Search</span>
          <kbd className="hidden sm:inline text-mono-sm text-[var(--color-text-3)] ml-3">⌘ K</kbd>
        </button>
        {/* Between Search and the bell: the admin's Ask AI (docs/04 §14.9c). */}
        {actions}
        <NotificationsMenu variant={variant} />
        <ThemeToggle />
      </div>
    </header>
  );
}
