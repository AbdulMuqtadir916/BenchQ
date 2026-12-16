import { describe, expect, it, vi } from "vitest";
import { aiFill, canDraft, educationFill, isDraftable, routedQuestions, routeFieldOf, routingEligibility, staysLocal } from "./ai-step";
import type { BankEntry, ReviewRow, TabField } from "./types";

/** The AI in the extension (plan v4): what an Autofill run asks it, how its match fills, and "Draft with AI". */

const clues = { name: "", id: "", placeholder: "", ariaLabel: "", nearbyText: "", sectionHeading: "", className: "", dataAttrs: "" };
const field = (label: string, overrides: Partial<TabField> = {}): TabField => ({
  id: label, frameId: 0, pageUrl: "https://jobs.example.test/apply", kind: "text", label, hints: "", autocomplete: "",
  required: false, current: "", options: [], maxLength: null, inAccountForm: false, clues, ...overrides,
});
const open = (label: string, overrides: Partial<TabField> = {}, extra: Partial<ReviewRow> = {}): ReviewRow => ({
  key: label, status: "manual", reason: "No answer in the bank.", field: field(label, overrides), ...extra,
});
const employer: BankEntry = { id: "e", question: "Current company", answer: "Globex", category: "OTHER", key: "current-company" };

describe("local education fallback", () => {
  const choice = { kind: "radio" as const, options: [{ id: "yes", label: "Yes" }, { id: "no", label: "No" }] };
  const education = [
    { degree: "B.S.", field: "Physics", graduation_date: "2017" },
    { degree: "M.S.", field: "Computer Science", graduation_date: "2020" },
  ];

  it("uses both the degree level and discipline on one completed education record", () => {
    const row = open("Do you have a master's degree in Computer Science?", choice);
    expect(educationFill(row, education)?.proposed).toBe("Yes");
    expect(educationFill(open(row.field.label, { ...choice, current: "No" }), education)).toBeNull();
  });

  it("does not combine credentials from different records or infer a missing qualification", () => {
    const question = "Do you have a bachelor's degree in Computer Science?";
    expect(educationFill(open(question, choice), education)).toBeNull();
    expect(educationFill(open(question, choice), [{ degree: "B.S.", field: "Computer Science", graduation_date: "In progress" }])).toBeNull();
    expect(routingEligibility(open(question, choice))).toBe("local_qualification_unresolved");
  });

  it("proves an alternative from the same completed record and leaves an unverified qualification open", () => {
    const question = "Do you have a Bachelor's degree in computer science or a quant educational field?";
    const row = open(question, choice);
    expect(educationFill(row, [])).toBeNull();
    expect(educationFill(row, education)).toBeNull();
    expect(educationFill(row, [{ degree: "B.S.", field: "Computer Science", graduation_date: "2025" }])?.proposed).toBe("Yes");
    expect(educationFill(row, [{ degree: "B.S.", field: "Computer Science", graduation_date: "expected 2025" }])).toBeNull();
  });

  it("reads a graduation month and year, and a range by its end, as completed once the month is over (2026-12-11)", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 11, 11));
    const row = open("Do you have a Bachelor's degree in computer science?", choice);
    const record = (graduation_date: string) => [{ degree: "Bachelor of Engineering", field: "Computer Science", graduation_date }];
    for (const written of ["August 2024", "Aug. 2024", "May, 2018", "08/2024", "2024-08", "Aug 2020 – May 2024", "2018 - 2022", "November 2026"]) {
      expect([written, educationFill(row, record(written))?.proposed]).toEqual([written, "Yes"]);
    }
    for (const written of ["December 2026", "May 2027", "Aug 2024 - Present", "Spring semester"]) {
      expect([written, educationFill(row, record(written))]).toEqual([written, null]);
    }
    vi.useRealTimers();
  });

  it("returns No only when the question asks what the résumé lists and the listed records are complete", () => {
    const row = open("Does your résumé list a bachelor's degree in Computer Science?", choice);
    expect(educationFill(row, education)?.proposed).toBe("No");
    expect(educationFill(row, [...education, { degree: "B.S." }])).toBeNull();
  });
});

describe("isDraftable (v5 §5, decided 2026-12-08)", () => {
  it.each([
    "Describe a project you are proud of", "Tell us about your most recent project.", "Tell us about yourself",
    "Briefly summarize your professional background", "Why do you want to work here?", "Why are you interested in this role? *",
    "What excites you about this opportunity?", "Describe your experience with Python", "Cover letter",
    "Describe a time you led a team through a difficult deadline.", "What are your greatest strengths?",
    "Why should we hire you?", "How did you handle a technical challenge at work?",
  ])("drafts %s", (label) => {
    expect(isDraftable(label)).toBe(true);
  });

  it("takes \"Why Acme?\" as a draft when Acme is the job's company", () => {
    expect(isDraftable("Why Acme?", "Acme")).toBe(true);
    expect(isDraftable("Why Acme?")).toBe(false);
  });

  it.each(["Why are you leaving your current job?", "Describe your background check history", "Describe your salary expectations",
    "Explain any gap in your employment", "Tell us about your visa sponsorship needs", "Current employer", "Years of experience"])("leaves %s alone", (label) => {
    expect(isDraftable(label)).toBe(false);
  });
});

describe("canDraft", () => {
  it("offers a draft on a long-answer question left empty", () => {
    expect(canDraft(open("Why do you want to work here?", { kind: "textarea" }))).toBe(true);
  });

  it("leaves filled fields, short text boxes and self-ID alone", () => {
    expect(canDraft(open("Why do you want to work here?", { kind: "textarea", current: "Because" }))).toBe(false);
    expect(canDraft(open("Why do you want to work here?", { maxLength: 60 }))).toBe(false);
    expect(canDraft(open("Tell us about yourself", { kind: "textarea" }, { isUnsaved: true }))).toBe(false);
  });
});

describe("export-control questions (2026-12-14)", () => {
  it("never goes to the AI, as the rules leave them to the BDE", () => {
    expect(routingEligibility(open("US Export Control laws 2026: Do you hold an ADDITIONAL citizenship, nationality or permanent residency?", { kind: "combobox" })))
      .toBe("export_control");
    expect(routingEligibility(open("Do you hold dual citizenship?", { kind: "combobox" }))).toBe("export_control");
    expect(routingEligibility(open("Are you in an Americas time zone?", { kind: "combobox" }))).toBe("eligible");
    expect(routingEligibility(open("How many years of experience do you have?", { kind: "combobox" }))).toBe("eligible");
  });
});

describe("routedQuestions", () => {
  it("identifies the complete production ETL question as too long without mistaking it for a control problem", () => {
    const label = "3+ years of experience working with large-scale ETL systems (implementation, strategy, and maintenance), building clean, maintainable code and systems (Python preferred) in a production environment.";
    expect(label).toHaveLength(198);
    expect(routingEligibility(open(label, { kind: "combobox" }))).toBe("label_too_long");
    expect(routingEligibility(open("Do you have ETL experience?", { kind: "checkbox" }))).toBe("unsupported_control");
  });
  it("sends only what the rules left empty, never self-ID, a filled field, an upload or a question to draft", () => {
    const rows: ReviewRow[] = [
      open("Where do you work these days?"),
      open("Gender", { kind: "select", options: [{ id: "o0", label: "Female" }] }, { isUnsaved: true }),
      open("Current title", { current: "Engineer" }),
      { ...open("City"), status: "ready" },
      open("Portfolio", { kind: "file" }),
      open("Why do you want to work here?", { kind: "textarea" }),
      open("Anything else we should know?", { kind: "textarea" }),
    ];
    expect(routedQuestions(rows).map(({ key }) => key)).toEqual(["Where do you work these days?", "Anything else we should know?"]);
  });

  it("asks about 25 at most, as the backend takes", () => {
    expect(routedQuestions(Array.from({ length: 30 }, (_, index) => open(`Question ${index}`)))).toHaveLength(25);
  });

  it("sends the question's words, kind, options and section, never an answer", () => {
    const row = open("Highest degree", { kind: "select", options: [{ id: "o0", label: "Bachelor's" }], clues: { ...clues, sectionHeading: "Education" } });
    expect(routeFieldOf(row)).toEqual({ label: "Highest degree", kind: "select", options: ["Bachelor's"], section: "education" });
  });
});

describe("aiFill", () => {
  it("fills the matched saved answer into the row as it is now", () => {
    const asked = open("Where do you work these days?");
    expect(aiFill([asked], asked, employer)).toMatchObject({ status: "ready", write: { type: "text", value: "Globex" } });
  });

  it("leaves a row the form or the BDE filled meanwhile, or one that went", () => {
    const asked = open("Where do you work these days?");
    expect(aiFill([open("Where do you work these days?", { current: "Initech" })], asked, employer)).toBeNull();
    expect(aiFill([], asked, employer)).toBeNull();
  });
});

describe("what stays in BenchQ when the rules leave a question to the AI (2026-12-10)", () => {
  it.each(["Email address", "Phone", "LinkedIn profile", "Street address", "Zip code", "Gender", "Are you a protected veteran?",
    "Do you have a disability?", "Have you ever been convicted of a felony?", "Signature", "Preferred name"])("keeps %s local", (label) => {
    expect(staysLocal(label)).toBe(true);
  });

  it.each(["Are you legally authorized to work in the US?", "Will you require visa sponsorship?", "Desired salary",
    "City", "Do you consent to a background check?", "Expected hourly rate", "Years of Python experience"])("sends %s", (label) => {
    expect(staysLocal(label)).toBe(false);
  });
});
