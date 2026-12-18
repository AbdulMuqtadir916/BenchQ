import { describe, expect, it } from "vitest";
import { optionFor } from "./options";
import { answersFromResume } from "./resume-answers";
import { buildReview } from "./review";
import type { BankEntry, TabField } from "./types";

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

describe("consents are agreed to, opt-ins left, signatures the BDE's (decided 2026-12-10)", () => {
  it.each([
    "I agree to the terms and conditions", "I have read and acknowledge the privacy notice",
    "I certify that the information in this application is true and complete", "Background check disclosure and authorization",
    "I acknowledge the above",
  ])("ticks a consent box, required or not: %s", (label) => {
    for (const required of [false, true]) {
      expect(row(field(label, { kind: "checkbox", required }))).toMatchObject({ status: "ready", proposed: "Checked", isDefault: true });
    }
  });

  it.each([
    "I agree to receive marketing emails", "Send me job alerts by text message", "Join our talent community",
    "I consent to Acme keeping my details for future opportunities",
  ])("leaves an opt-in unticked, required or not: %s", (label) => {
    for (const required of [false, true]) {
      expect(row(field(label, { kind: "checkbox", required }))).toMatchObject({ status: "same", proposed: "Not checked", isDefault: true });
    }
  });

  it("answers a consent asked as a choice with the answer that agrees", () => {
    expect(row(field("Do you agree to the terms above?", { kind: "radio", options: yesNo, required: true })))
      .toMatchObject({ status: "ready", proposed: "Yes", isDefault: true });
    expect(row(field("Privacy notice", { kind: "select", options: options("I do not agree", "I agree") }))).toMatchObject({ proposed: "I agree" });
    expect(row(field("Do you agree to the terms?", { kind: "combobox" })))
      .toMatchObject({ status: "ready", write: { type: "choice", value: "Yes" }, isDefault: true });
    // Accenture Federal's "Affirmation" dropdown, its words under it (2026-12-11).
    expect(row(field("Affirmation", { kind: "combobox", required: true })))
      .toMatchObject({ status: "ready", write: { type: "choice", value: "Yes", also: expect.arrayContaining(["I agree"]) }, isDefault: true });
  });

  it("keeps a known question's saved answer first, and agrees when there's none", () => {
    const declined = answersFromResume([edited("background-check", "Are you willing to undergo a background check?", false)]);
    const asked = () => field("Do you consent to a background check?", { kind: "radio", options: yesNo });
    expect(row(asked(), declined)).toMatchObject({ proposed: "No" });
    expect(row(asked(), declined).isDefault).toBeUndefined();
    expect(row(asked(), [])).toMatchObject({ status: "ready", proposed: "Yes", isDefault: true });
    expect(row({ ...asked(), current: "No" }, [])).toMatchObject({ field: { current: "No" } });
  });

  it("never writes the work authorization into a background-check disclosure", () => {
    const answers = answersFromResume([edited("work-authorization", "Are you authorized to work in the US?", true)]);
    expect(row(field("Disclosure and Authorization", { kind: "checkbox", required: true }), answers))
      .toMatchObject({ proposed: "Checked", isDefault: true });
  });

  it("leaves a box ticked as an electronic signature to the BDE", () => {
    const result = row(field("By checking this box I confirm this is my electronic signature", { kind: "checkbox", required: true }));
    expect(result).toMatchObject({ status: "manual", field: { requiresOnPage: true } });
    expect(result.write).toBeUndefined();
  });

  it("leaves signatures, initials and associated dates untouched", () => {
    const rows = review([
      field("Signature"), field("Date", { kind: "date" }),
      field("Type your full name as your electronic signature"), field("Initials"),
      field("Date signed"), field("Phone"), field("Date"),
    ]);
    expect(rows.slice(0, 5).map(({ field, status, write }) => [field.requiresOnPage, status, write]))
      .toEqual(Array(5).fill([true, "manual", undefined]));
    expect(rows[6]!.field.requiresOnPage).toBeUndefined();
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
