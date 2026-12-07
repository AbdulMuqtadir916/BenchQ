import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { initialsOf, todayFor } from "./form-defaults";
import { optionFor } from "./options";
import { answersFromResume } from "./resume-answers";
import { buildReview } from "./review";
import type { BankEntry, TabField } from "./types";

/** Form defaults (plan v4, PR 10): consents, signatures and the signing date. Self-ID has none (decided 2026-12-07). */

let next = 0;
const clues = { name: "", id: "", placeholder: "", ariaLabel: "", nearbyText: "", sectionHeading: "", className: "", dataAttrs: "" };
const field = (label: string, overrides: Partial<TabField> = {}): TabField => ({
  id: `f${next++}`, frameId: 0, pageUrl: "https://jobs.example.test/apply", kind: "text", label, hints: "", autocomplete: "",
  required: false, current: "", options: [], maxLength: null, inAccountForm: false, clues, ...overrides,
});
const options = (...labels: string[]) => labels.map((label, index) => ({ id: `o${index}`, label }));
const yesNo = options("Yes", "No");
const edited = (key: string, question: string, answer: unknown) => ({ question, answer, kind: "EDITED", key, built: null });
const bank = answersFromResume([edited("full-name", "Full name", "Priya Ravi Sharma")]);
const review = (fields: TabField[], answers: BankEntry[] = bank) => buildReview(fields, answers, { title: "QA Engineer", company: "Acme" });
const row = (asked: TabField, answers: BankEntry[] = bank) => review([asked], answers)[0]!;

describe("consents (plan v4, PR 10)", () => {
  it.each([
    "I agree to the terms and conditions", "I have read and acknowledge the privacy notice",
    "I certify that the information in this application is true and complete", "Background check disclosure and authorization",
    "I acknowledge the above", "By checking this box I confirm this is my electronic signature",
  ])("ticks a required consent box: %s", (label) => {
    expect(row(field(label, { kind: "checkbox", required: true }))).toMatchObject({ status: "ready", proposed: "Checked", isDefault: true });
  });

  it("ticks an acknowledgement the form didn't mark as required", () => {
    expect(row(field("I acknowledge that I have read the privacy policy", { kind: "checkbox" }))).toMatchObject({ status: "ready", isDefault: true });
  });

  it.each([
    "I agree to receive marketing emails", "Send me job alerts by text message", "Join our talent community",
    "I consent to Acme keeping my details for future opportunities", "I agree to share my information with partners",
  ])("leaves an optional opt-in unticked: %s", (label) => {
    expect(row(field(label, { kind: "checkbox" }))).toMatchObject({ status: "same", proposed: "Not checked", isDefault: true });
  });

  it("ticks an opt-in the form won't submit without", () => {
    expect(row(field("I agree to receive text messages about my application", { kind: "checkbox", required: true })))
      .toMatchObject({ status: "ready", proposed: "Checked", isDefault: true });
  });

  it("answers a consent asked as a choice with the answer that agrees", () => {
    expect(row(field("Do you agree to the terms above?", { kind: "radio", options: yesNo, required: true })))
      .toMatchObject({ status: "ready", proposed: "Yes", isDefault: true });
    expect(row(field("Privacy notice", { kind: "select", options: options("I do not agree", "I agree") }))).toMatchObject({ proposed: "I agree" });
    expect(row(field("Do you agree to the terms?", { kind: "combobox" })))
      .toMatchObject({ status: "ready", write: { type: "choice", value: "Yes" }, isDefault: true });
  });

  it("keeps a known question's saved answer first, and agrees when there's none", () => {
    const declined = answersFromResume([edited("background-check", "Are you willing to undergo a background check?", false)]);
    const asked = () => field("Do you consent to a background check?", { kind: "radio", options: yesNo });
    expect(row(asked(), declined)).toMatchObject({ proposed: "No" });
    expect(row(asked(), declined).isDefault).toBeUndefined();
    expect(row(asked(), [])).toMatchObject({ status: "ready", proposed: "Yes", isDefault: true });
  });

  it("never writes the work authorization into a background-check disclosure", () => {
    const answers = answersFromResume([edited("work-authorization", "Are you authorized to work in the US?", true)]);
    expect(row(field("Disclosure and Authorization", { kind: "checkbox", required: true }), answers))
      .toMatchObject({ proposed: "Checked", isDefault: true });
  });
});

describe("signatures and the signing date (plan v4, PR 10)", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 11, 7, 10));
  });
  afterEach(() => { vi.useRealTimers(); });

  it("signs with the candidate's full name, and initials from it", () => {
    expect(review([field("Signature"), field("Type your full name as your electronic signature"), field("Initials", { maxLength: 4 })])
      .map(({ status, proposed, isDefault }) => [status, proposed, isDefault])).toEqual([
      ["ready", "Priya Ravi Sharma", true], ["ready", "Priya Ravi Sharma", true], ["ready", "PRS", true],
    ]);
  });

  it("leaves a signature to the BDE when the candidate's name isn't saved", () => {
    expect(row(field("Signature"), [])).toMatchObject({ status: "manual" });
  });

  it("gives the signing date today's date in the field's format", () => {
    expect(review([
      field("Today's date", { clues: { ...clues, placeholder: "MM/DD/YYYY" } }),
      field("Date signed", { clues: { ...clues, placeholder: "DD/MM/YYYY" } }),
      field("Signature date", { kind: "date" }),
      field("Date of signature"),
    ]).map(({ proposed }) => proposed)).toEqual(["12/07/2026", "07/12/2026", "2026-12-07", "12/07/2026"]);
  });

  it("takes a bare Date beside a signature as the signing date, and leaves one elsewhere", () => {
    const rows = review([field("Signature"), field("Date", { kind: "date" }), field("Phone"), field("Date")]);
    expect(rows[1]).toMatchObject({ proposed: "2026-12-07", isDefault: true });
    expect(rows[3]!.isDefault).toBeUndefined();
  });

  it("formats dates and initials", () => {
    const now = new Date(2026, 0, 5);
    expect(todayFor(field("Date", { hints: "m/d/yyyy" }), now)).toBe("1/5/2026");
    expect(todayFor(field("Date", { clues: { ...clues, placeholder: "yyyy-mm-dd" } }), now)).toBe("2026-01-05");
    expect(initialsOf("Martin Luther King, Jr.")).toBe("MLK");
  });
});

describe("May we contact your current employer? (plan v4, PR 10)", () => {
  const asked = () => field("May we contact your current employer?", { kind: "radio", options: yesNo });

  it("is an ordinary question, not a consent: the BDE's without a saved answer", () => {
    expect(row(asked())).toMatchObject({ status: "manual" });
  });

  it("takes the answer saved for it", () => {
    const saved: BankEntry = { id: "contact", question: "May we contact your current employer?", answer: "No", category: "OTHER" };
    expect(row(asked(), [...bank, saved])).toMatchObject({ status: "ready", proposed: "No" });
  });
});

describe("self-ID takes only saved answers (decided 2026-12-07)", () => {
  const selfId = () => [
    field("Gender", { kind: "select", options: options("Male", "Female", "Decline to self-identify") }),
    field("Are you Hispanic or Latino?", { kind: "radio", options: options("Yes", "No", "I don't wish to answer") }),
    field("Disability status", { kind: "radio", options: options("Yes, I have a disability", "No, I don't have a disability", "I do not want to answer") }),
    field("Veteran status", { kind: "select", options: options("I am a protected veteran", "I am not a protected veteran", "I don't wish to answer") }),
    field("Gender", { kind: "combobox" }),
  ];

  it("leaves a question with no saved answer to the BDE, out of the saved form", () => {
    expect(review(selfId()).map(({ status, isDefault, isUnsaved }) => [status, isDefault, isUnsaved]))
      .toEqual(Array(5).fill(["manual", undefined, true]));
  });

  it("fills a saved \"I don't wish to answer\" into the form's own wording for it", () => {
    const declined = answersFromResume([
      edited("gender", "What is your gender?", "I don't wish to answer"),
      edited("hispanic-latino", "Are you Hispanic or Latino?", "I don't wish to answer"),
      edited("disability-status", "Do you have a disability?", "I don't wish to answer"),
      edited("veteran-status", "Are you a protected veteran?", "I don't wish to answer"),
    ]);
    const rows = review(selfId(), declined);
    expect(rows.map(({ status, proposed, isDefault }) => [status, proposed, isDefault])).toEqual([
      ["ready", "Decline to self-identify", undefined], ["ready", "I don't wish to answer", undefined],
      ["ready", "I do not want to answer", undefined], ["ready", "I don't wish to answer", undefined],
      ["ready", "I don't wish to answer", undefined],
    ]);
    // A dropdown whose options show only when it opens picks the form's wording for it as it fills.
    expect(rows[4]!.write).toMatchObject({ type: "choice", value: "I don't wish to answer" });
    expect(optionFor("I don't wish to answer", options("Male", "Female", "Decline To Self Identify"))).toBe("o2");
  });

  it("fills it for race, orientation, transgender and pronouns too", () => {
    const declined = answersFromResume([
      edited("race", "What is your race?", "I don't wish to answer"),
      edited("hispanic-latino", "Are you Hispanic or Latino?", "I don't wish to answer"),
      edited("sexual-orientation", "What is your sexual orientation?", "I don't wish to answer"),
      edited("transgender", "Do you identify as transgender?", "I don't wish to answer"),
      edited("pronouns", "What are your pronouns?", "I don't wish to answer"),
    ]);
    const rows = review([
      field("Race", { kind: "select", options: options("American Indian or Alaska Native", "Asian", "Black or African American",
        "Hispanic or Latino", "White", "Two or More Races", "Decline To Self Identify") }),
      field("Race/Ethnicity", { kind: "combobox" }),
      field("Sexual orientation", { kind: "select", options: options("Heterosexual", "Gay", "Lesbian", "Bisexual", "I don't wish to answer") }),
      field("Do you identify as transgender?", { kind: "radio", options: options("Yes", "No", "I prefer not to say") }),
      field("Pronouns", { kind: "select", options: options("He/him", "She/her", "They/them", "Prefer not to say") }),
    ], declined);
    expect(rows.map(({ status, proposed, isUnsaved }) => [status, proposed, isUnsaved])).toEqual([
      ["ready", "Decline To Self Identify", true], ["ready", "I don't wish to answer", true],
      ["ready", "I don't wish to answer", true], ["ready", "I prefer not to say", true], ["ready", "Prefer not to say", true],
    ]);
  });

  it("keeps a saved answer", () => {
    const answers = answersFromResume([edited("gender", "What is your gender?", "Female")]);
    expect(row(field("Gender", { kind: "select", options: options("Male", "Female", "Decline to self-identify") }), answers))
      .toMatchObject({ proposed: "Female" });
  });
});

describe("still never filled (plan v4, PR 10)", () => {
  it.each([["I am not a robot", "checkbox"], ["Social Security Number", "text"], ["Date of birth", "date"], ["Create a password", "text"]] as const)(
    "%s", (label, kind) => {
      expect(row(field(label, { kind })).status).toBe("blocked");
    });
});
