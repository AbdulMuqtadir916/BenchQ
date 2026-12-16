import { describe, expect, it } from "vitest";
import { answersFromResume } from "./resume-answers";
import { buildReview, sponsorshipFor } from "./review";
import type { TabField } from "./types";

/** Sponsorship asked about now (v5 §3, decided 2026-12-08). The saved answer is "now or in the future": its No settles
 * now too, and its Yes holds now only for an H-1B holder, whose new employer files a transfer petition. */

const field = (label: string, props: Partial<TabField> = {}): TabField => ({
  id: "f0", frameId: 0, pageUrl: "https://jobs.example.test/", kind: "text", label, hints: "", autocomplete: "",
  required: false, current: "", options: [], maxLength: null, inAccountForm: false,
  clues: { name: "", id: "", placeholder: "", ariaLabel: "", nearbyText: "", sectionHeading: "", className: "", dataAttrs: "" },
  ...props,
});
const combined = "Will you now or in the future require visa sponsorship?";
const fillField = (asked: TabField, needs: boolean, status?: string) => {
  const bank = answersFromResume([{ key: "visa-sponsorship", question: combined, answer: needs },
    ...(status ? [{ key: "work-auth-status", question: "What is your work authorization?", answer: status }] : [])]);
  const [row] = buildReview([asked], bank);
  return row?.write ?? null;
};
const fill = (label: string, needs: boolean, status?: string) => fillField(field(label), needs, status);
const said = (value: string) => ({ type: "text", value });

describe("sponsorship asked about now (v5 §3, 2026-12-08)", () => {
  const now = "Do you currently require visa sponsorship?";

  it("fills Yes for an H-1B holder", () => {
    expect(fill(now, true, "H-1B")).toEqual(said("Yes"));
  });

  it.each(["OPT", "CPT", "H4 EAD", "TN"])("leaves a %s candidate's Yes for the BDE", (status) => {
    expect(fill(now, true, status)).toBeNull();
  });

  it("leaves a Yes for the BDE when the status is unknown", () => {
    expect(fill(now, true)).toBeNull();
  });

  it("keeps a saved No", () => {
    expect(fill(now, false, "US Citizen")).toEqual(said("No"));
  });

  it("reads 'at this time' as now", () => {
    // A Yes or No choice is matched by its shape, whatever its wording.
    const options = [{ id: "yes", label: "Yes" }, { id: "no", label: "No" }];
    const asked = field("Will you require visa sponsorship at this time?", { kind: "radio", options });
    expect(fillField(asked, true, "OPT")).toBeNull();
    expect(fillField(asked, true, "H-1B")).toEqual({ type: "option", optionId: "yes" });
  });

  it("answers the future for an H-1B holder's Yes, and keeps the combined question as it was (2026-12-13)", () => {
    expect(fill("Will you require visa sponsorship in the future?", true, "H-1B")).toEqual(said("Yes"));
    expect(fill(combined, true, "OPT")).toEqual(said("Yes"));
  });

  it.each(["OPT", "CPT", "H4 EAD", "TN"])("leaves a %s candidate's Yes about the future for the BDE", (status) => {
    expect(fill("Will you require visa sponsorship in the future?", true, status)).toBeNull();
  });

  it("answers the future with a saved No for any status", () => {
    expect(fill("Will you require visa sponsorship in the future?", false, "US Citizen")).toEqual(said("No"));
  });
});

describe("a sponsorship question the AI routed, by its scope (v5 §2–3, decided 2026-12-08)", () => {
  const bankOf = (needs: boolean, status?: string) => answersFromResume([{ key: "visa-sponsorship", question: combined, answer: needs },
    ...(status ? [{ key: "work-auth-status", question: "What is your work authorization?", answer: status }] : [])]);
  const picked = (needs: boolean, scope: string | undefined, status?: string) => sponsorshipFor(bankOf(needs, status), scope)?.key ?? null;

  it("takes the saved answer for now-or-future, and for now only a No or an H-1B holder's Yes", () => {
    expect(picked(true, "now_or_future", "OPT")).toBe("visa-sponsorship");
    expect(picked(false, "now", "OPT")).toBe("visa-sponsorship");
    expect(picked(true, "now", "H-1B")).toBe("visa-sponsorship");
    expect(picked(true, "now", "OPT")).toBeNull();
    expect(picked(true, "now")).toBeNull();
  });

  it("leaves an unclear or missing scope for the BDE", () => {
    expect(picked(false, "unclear", "H-1B")).toBeNull();
    expect(picked(false, undefined, "H-1B")).toBeNull();
  });
});

describe("sponsorship asked about now and later in two parts (2026-12-11)", () => {
  const options = [{ id: "yes", label: "Yes" }, { id: "no", label: "No" }];
  it.each([
    "Do you require sponsorship, or will you require sponsorship in the future for employment authorization in the United States?",
    "Sponsorship: Do you require sponsorship, or will you require sponsorship in the future for employment authorization in the United States?",
    "Do you require, or will you in the future require, visa sponsorship?",
  ])("answers %s as the combined question", (label) => {
    expect(fillField(field(label, { kind: "select", options }), true, "OPT")).toEqual({ type: "option", optionId: "yes" });
  });

  it("keeps a question about the future alone for the BDE, heading or not", () => {
    expect(fillField(field("Sponsorship: Will you require sponsorship in the future?", { kind: "select", options }), true, "OPT")).toBeNull();
  });
});
