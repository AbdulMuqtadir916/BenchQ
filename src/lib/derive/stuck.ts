import type { Application } from "@/lib/schemas/application";
import type { StoredApplicationStatus } from "@/lib/schemas/enums";

/**
 * Applications stuck in one status (decided 2026-12-01): the dashboards' "N applications in one status 5+ days" and the
 * Applications list's `?stuck=` filter. The same rule as the backend's (backend/applications/stuck.py), so the number
 * and the list it opens always agree:
 * - stuck after `days` full days (24 hours each) in the status it is in now,
 * - counted from when it entered that status: its last status change when that change led to the status it has now,
 *   else when it was applied to (a history row whose time can't be read is already left out of `events`, by the DTO
 *   mapper, as the backend skips it),
 * - reviews confirming the same status do not restart the clock,
 * - Saved (not applied to yet), Offer and Move on never count, nor do older (legacy) statuses.
 */

export const STUCK_DEFAULT_DAYS = 5;
/** The most days a reader may type: ten years. */
export const STUCK_MAX_DAYS = 3650;

const DAY_MS = 86_400_000;
const STUCK_STATUSES: ReadonlySet<StoredApplicationStatus> = new Set<StoredApplicationStatus>([
  "APPLIED", "SCREENING_CALL", "SHORTLISTED", "INTERVIEW_SCHEDULE_REQUEST", "INTERVIEW_SCHEDULED", "ASSESSMENT",
  "INCOMPLETE_APPLICATION",
]);

/** When the application entered the status it is in now, or null when nothing says. */
export function enteredStatusAt(app: Pick<Application, "status" | "events" | "appliedAt">): string | null {
  const last = app.events.findLast((event) => event.fromStatus !== event.toStatus);
  return last && last.toStatus === app.status ? last.createdAt : app.appliedAt;
}

/** Whole days in its current status, or null when it isn't in a status that can be stuck. */
export function daysInStatus(app: Pick<Application, "status" | "events" | "appliedAt">, now: Date): number | null {
  if (!STUCK_STATUSES.has(app.status)) return null;
  const since = enteredStatusAt(app);
  return since === null ? null : Math.max(0, Math.floor((now.getTime() - new Date(since).getTime()) / DAY_MS));
}

export function isStuck(app: Pick<Application, "status" | "events" | "appliedAt">, days: number, now: Date): boolean {
  if (!STUCK_STATUSES.has(app.status)) return false;
  const since = enteredStatusAt(app);
  return since !== null && now.getTime() - new Date(since).getTime() >= days * DAY_MS;
}

/** A number of days as typed or read from a URL: a whole number from 1 to `STUCK_MAX_DAYS`, else null. */
export function parseStuckDays(value: string | number | null | undefined): number | null {
  const text = String(value ?? "").trim();
  if (!/^\d{1,4}$/.test(text)) return null;
  const days = Number(text);
  return days >= 1 && days <= STUCK_MAX_DAYS ? days : null;
}
