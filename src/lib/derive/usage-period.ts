import { formatInTimeZone } from "date-fns-tz";

/** The periods /admin/usage offers; every one is IST calendar days, both ends included (docs/02 §3.2 S11). */
export const USAGE_RANGES = {
  today: "Today",
  "7d": "Last 7 days",
  "30d": "Last 30 days",
  month: "This month",
  lastMonth: "Last month",
  custom: "Custom range",
} as const;
export type UsageRange = keyof typeof USAGE_RANGES;

const DAY = /^\d{4}-\d{2}-\d{2}$/;

function istToday(now: Date): string {
  return formatInTimeZone(now, "Asia/Kolkata", "yyyy-MM-dd");
}

function addDays(day: string, days: number): string {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

/**
 * The IST days a range covers, or null for a custom range that isn't complete or ends before it starts (the page
 * asks for both dates instead of reading a wrong period).
 */
export function usagePeriod(range: UsageRange, now: Date, custom: { from: string; to: string } = { from: "", to: "" }): { from: string; to: string } | null {
  const today = istToday(now);
  const monthStart = `${today.slice(0, 7)}-01`;
  switch (range) {
    case "today":
      return { from: today, to: today };
    case "7d":
      return { from: addDays(today, -6), to: today };
    case "30d":
      return { from: addDays(today, -29), to: today };
    case "month":
      return { from: monthStart, to: today };
    case "lastMonth": {
      const lastDay = addDays(monthStart, -1);
      return { from: `${lastDay.slice(0, 7)}-01`, to: lastDay };
    }
    case "custom":
      return DAY.test(custom.from) && DAY.test(custom.to) && custom.from <= custom.to ? { from: custom.from, to: custom.to } : null;
  }
}
