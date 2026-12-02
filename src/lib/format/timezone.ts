import { formatDistanceToNow } from "date-fns";
import { formatInTimeZone } from "date-fns-tz";

/**
 * Timezone helpers per docs/01 §4 lib/format/.
 * IST is the firm's operating timezone, the client's local timezone is
 * whatever the browser reports — never assume America/New_York, the docs
 * only use it as the default client timezone, not a hardcode.
 */

export function formatIst(iso: string, pattern = "MMM d, h:mm a"): string {
  return formatInTimeZone(new Date(iso), "Asia/Kolkata", pattern);
}

export function formatLocal(iso: string, pattern = "MMM d, h:mm a"): string {
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return formatInTimeZone(new Date(iso), tz, pattern);
}

export function formatRelative(iso: string): string {
  return formatDistanceToNow(new Date(iso), { addSuffix: true });
}

const DAY_MS = 86_400_000;

/**
 * "today", "1 day ago", "3 days ago": whole days since a job was posted, counted down, never rounded up.
 * Sources mostly give a date with no time ("2026-11-20", read as midnight UTC), so rounding would add a day
 * that the posting never had.
 */
export function formatPostedAge(iso: string, now: Date = new Date()): string {
  const days = Math.floor((now.getTime() - new Date(iso).getTime()) / DAY_MS);
  if (days < 1) return "today";
  return days === 1 ? "1 day ago" : `${days} days ago`;
}

/** "Mon, 25 Aug 2025" — used for due-date style columns (local timezone). */
export function formatDueDate(iso: string): string {
  return formatLocal(iso, "EEE, dd MMM yyyy");
}

export const IST_ZONE = "Asia/Kolkata";

/** A zone's short name at that moment: "IST", "EST", "EDT", or "GMT+4" where a zone has no common abbreviation. */
export function zoneLabel(iso: string, timeZone: string): string {
  if (timeZone === IST_ZONE) return "IST";
  const part = new Intl.DateTimeFormat("en-US", { timeZone, timeZoneName: "short" }).formatToParts(new Date(iso))
    .find((piece) => piece.type === "timeZoneName");
  return part?.value ?? timeZone;
}

/** "28 Nov 2026, 11:42 PM IST": the full date and time in `timeZone`, named. */
export function formatInZone(iso: string, timeZone: string): string {
  return `${formatInTimeZone(new Date(iso), timeZone, "d MMM yyyy, h:mm a")} ${zoneLabel(iso, timeZone)}`;
}
