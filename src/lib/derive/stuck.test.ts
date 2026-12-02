import { describe, expect, it } from "vitest";
import type { Application, ApplicationEvent } from "@/lib/schemas/application";
import { ApplicationsSearch } from "@/lib/schemas/list-search";
import { stuckAttention } from "@/features/dashboard/activity/activity-insights";
import { filterApplications } from "./list-filters";
import { daysInStatus, enteredStatusAt, isStuck, parseStuckDays } from "./stuck";

const NOW = new Date("2026-12-01T12:00:00.000Z");
const daysAgo = (days: number) => new Date(NOW.getTime() - days * 86_400_000).toISOString();
const move = (to: ApplicationEvent["toStatus"], at: string): ApplicationEvent => ({
  id: `e-${to}-${at}`, applicationId: "a", fromStatus: "SAVED", toStatus: to, note: null, actorUserId: null, isAutomated: false,
  createdAt: at, source: "ui", revision: null, emailId: null,
});
const confirmation = (status: ApplicationEvent["toStatus"], at: string): ApplicationEvent => ({
  ...move(status, at), fromStatus: status, source: "bde_review",
});
const app = (status: Application["status"], events: ApplicationEvent[], appliedAt: string | null = daysAgo(40)) =>
  ({ id: `${status}-${events.length}`, status, events, appliedAt, candidateId: "c" }) as Application;

describe("stuck applications (the same rule as backend/applications/stuck.py)", () => {
  it("counts full days from the move into the status it is in now", () => {
    const applied = app("APPLIED", [move("APPLIED", daysAgo(5))]);
    expect(isStuck(applied, 5, NOW)).toBe(true);
    expect(isStuck(app("APPLIED", [move("APPLIED", daysAgo(4.99))]), 5, NOW)).toBe(false);
    expect(daysInStatus(applied, NOW)).toBe(5);
  });

  it("keeps the status age when reviews confirm the existing status", () => {
    const screening = app("SCREENING_CALL", [
      move("SCREENING_CALL", daysAgo(20)),
      confirmation("SCREENING_CALL", daysAgo(1)),
      confirmation("SCREENING_CALL", daysAgo(0)),
    ]);
    expect(enteredStatusAt(screening)).toBe(daysAgo(20));
    expect(daysInStatus(screening, NOW)).toBe(20);
    expect(isStuck(screening, 5, NOW)).toBe(true);
  });

  it("uses appliedAt when the only history is a same-status confirmation", () => {
    const applied = app("APPLIED", [confirmation("APPLIED", daysAgo(0))], daysAgo(9));
    expect(enteredStatusAt(applied)).toBe(daysAgo(9));
    expect(isStuck(applied, 5, NOW)).toBe(true);
    expect(enteredStatusAt({ ...applied, appliedAt: null })).toBeNull();
  });

  it("restarts the clock for a genuine change after a confirmation", () => {
    const assessment = app("ASSESSMENT", [
      move("SCREENING_CALL", daysAgo(20)),
      confirmation("SCREENING_CALL", daysAgo(3)),
      { ...move("ASSESSMENT", daysAgo(2)), fromStatus: "SCREENING_CALL" },
      confirmation("ASSESSMENT", daysAgo(0)),
    ]);
    expect(daysInStatus(assessment, NOW)).toBe(2);
    expect(isStuck(assessment, 5, NOW)).toBe(false);
    expect(isStuck(assessment, 1, NOW)).toBe(true);
  });

  it("falls back to when it was applied to when its last move led elsewhere, or there was none", () => {
    const back = app("APPLIED", [move("SCREENING_CALL", daysAgo(20))], daysAgo(2));
    expect(enteredStatusAt(back)).toBe(daysAgo(2));
    expect(isStuck(app("SCREENING_CALL", [], daysAgo(9)), 7, NOW)).toBe(true);
  });

  it("never counts Saved, Offer, Move on or an older status", () => {
    for (const status of ["SAVED", "OFFER", "MOVE_ON", "PLACED"] as const) {
      expect(isStuck(app(status, [move(status, daysAgo(60))]), 5, NOW)).toBe(false);
      expect(daysInStatus(app(status, [move(status, daysAgo(60))]), NOW)).toBeNull();
    }
  });

  it("filters the Applications list the way the dashboard counts", () => {
    const list = [app("APPLIED", [move("APPLIED", daysAgo(6))]), app("ASSESSMENT", [move("ASSESSMENT", daysAgo(1))])];
    const filters = { status: "", reached: "", by: "applied", period: "", manager: "", bde: "", candidate: "", stuck: "5" } as const;
    expect(filterApplications(list, filters, [], NOW)).toEqual([list[0]]);
    expect(filterApplications(list, { ...filters, stuck: "" }, [], NOW)).toHaveLength(2);
  });

  it("takes a whole number of days from 1 to 3650 and nothing else", () => {
    expect([parseStuckDays("5"), parseStuckDays(" 12 "), parseStuckDays(3650)]).toEqual([5, 12, 3650]);
    expect([parseStuckDays(""), parseStuckDays("0"), parseStuckDays("3651"), parseStuckDays("2.5"), parseStuckDays("-1"), parseStuckDays(null)])
      .toEqual([null, null, null, null, null, null]);
  });

  it("keeps only 1 to 3650 days in a link, so a pasted 3651 isn't kept and then ignored", () => {
    expect(ApplicationsSearch.parse({ stuck: "3650" }).stuck).toBe("3650");
    expect([ApplicationsSearch.parse({ stuck: "3651" }).stuck, ApplicationsSearch.parse({ stuck: "05" }).stuck]).toEqual(["", ""]);
  });

  it("the dashboard notice counts the applications stuck the longest, and says how long", () => {
    const apps = [
      app("APPLIED", [], daysAgo(13.5)), app("SCREENING_CALL", [], daysAgo(13.1)), app("SHORTLISTED", [], daysAgo(7)),
      app("OFFER", [], daysAgo(40)), app("SAVED", [], daysAgo(60)), app("MOVE_ON", [], daysAgo(90)),
    ];
    expect(stuckAttention(apps, NOW)).toEqual([{ kind: "stuck", count: 2, days: 13 }]);
  });

  it("the dashboard notice is absent when nothing has been in its status a full day", () => {
    expect(stuckAttention([app("APPLIED", [], daysAgo(0.5)), app("OFFER", [], daysAgo(30))], NOW)).toEqual([]);
    expect(stuckAttention([], NOW)).toEqual([]);
  });
});
