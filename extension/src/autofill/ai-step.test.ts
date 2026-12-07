import { describe, expect, it } from "vitest";
import { aiFill, canDraft, draftKind, routedQuestions, routeFieldOf } from "./ai-step";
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

describe("draftKind", () => {
  it.each([
    ["Describe a project you are proud of", "project"], ["Tell us about your most recent project.", "project"],
    ["Tell us about yourself", "background"], ["Briefly summarize your professional background", "background"],
    ["Why do you want to work here?", "interest"], ["Why are you interested in this role? *", "interest"],
    ["What excites you about this opportunity?", "interest"],
  ] as const)("%s asks for a %s", (label, kind) => {
    expect(draftKind(label)).toBe(kind);
  });

  it("takes \"Why Acme?\" as interest when Acme is the job's company", () => {
    expect(draftKind("Why Acme?", "Acme")).toBe("interest");
    expect(draftKind("Why Acme?")).toBeNull();
  });

  it.each(["Why are you leaving your current job?", "Describe your background check history", "Describe your experience with Python",
    "Cover letter"])("leaves %s alone", (label) => {
    expect(draftKind(label)).toBeNull();
  });
});

describe("canDraft", () => {
  it("offers a draft on a long-answer question left empty", () => {
    expect(canDraft(open("Why do you want to work here?", { kind: "textarea" }))).toBe(true);
  });

  it("not once the field holds something, on a one-line box, or on self-ID", () => {
    expect(canDraft(open("Why do you want to work here?", { kind: "textarea", current: "Because" }))).toBe(false);
    expect(canDraft(open("Why do you want to work here?"))).toBe(false);
    expect(canDraft(open("Tell us about yourself", { kind: "textarea" }, { isUnsaved: true }))).toBe(false);
  });
});

describe("routedQuestions", () => {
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
