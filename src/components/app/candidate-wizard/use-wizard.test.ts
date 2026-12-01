import { describe, expect, it } from "vitest";
import { stepsBackToLeave } from "./use-wizard";

describe("leaving the new-candidate flow", () => {
  it("goes back past its steps only when the page it opened on is there (Abdul's review on #175)", () => {
    expect(stepsBackToLeave(2, 3)).toBe(3);             // opened from a page: back over two steps and the first one
    expect(stepsBackToLeave(0, 1)).toBe(1);
    // A fresh tab: the flow's first step is entry 0. Two steps on, then back once: entry 1 at depth 1, with a forward
    // entry still there, so history.length (3) would wrongly allow going back 2.
    expect(stepsBackToLeave(1, 1)).toBeNull();
    expect(stepsBackToLeave(0, 0)).toBeNull();
    expect(stepsBackToLeave(1, null)).toBeNull();      // a browser without the Navigation API: the candidates list
    expect(stepsBackToLeave(1, undefined)).toBeNull();
  });
});
