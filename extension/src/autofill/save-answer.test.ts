import { describe, expect, it } from "vitest";
import { builtAnswers, saveOffer, shownAnswers } from "./save-answer";
import type { BankEntry, FieldKind, ReviewRow, TabField } from "./types";

const field = (label: string, current: string, kind: FieldKind = "text"): TabField => ({
  id: label, frameId: 0, pageUrl: "https://jobs.acme.test/1", kind, label, hints: "", autocomplete: "", required: false, current,
  options: [], maxLength: null, inAccountForm: false,
  clues: { name: "", id: "", placeholder: "", ariaLabel: "", nearbyText: "", sectionHeading: "", className: "", dataAttrs: "" },
});
const typed = (label: string, current: string, extra: Partial<ReviewRow> = {}): ReviewRow =>
  ({ key: label, status: "same", field: field(label, current), ...extra });
const fixed = (key: string, answer: string): BankEntry => ({ id: `key:${key}`, question: key, answer, category: "OTHER", key });
const own = (question: string, answer: string): BankEntry => ({ id: `custom:${question}`, question, answer, category: "OTHER" });
const none = new Map<string, unknown>();

describe("saving a typed answer for next time (07 Q58)", () => {
  it("never offers to save an education answer: the Education records give them (2026-12-10)", () => {
    expect(saveOffer(typed("Do you have a Bachelor's degree in Physics?", "Yes"), [], none)).toBeNull();
    expect(saveOffer(typed("University", "JNTU"), [fixed("education-school", "Osmania")], none)).toBeNull();
    expect(saveOffer(typed("Graduation year", "2019"), [], none)).toBeNull();
  });

  it("keeps a question BenchQ has no kind for in the form's own words", () => {
    expect(saveOffer(typed("Why do you want to work here?", "Their payments work."), [], none)).toEqual({
      label: "Save for next time", change: { add: { "Why do you want to work here?": "Their payments work." } },
    });
  });

  it("sees the saved phone number in one the form wrote its own way, with its country code or spaced out", () => {
    const bank = [fixed("phone", "9866138693")];
    expect(saveOffer(typed("Phone", "+91 98661 38693"), bank, none)).toBeNull();
    expect(saveOffer(typed("Phone", "98661-38693"), bank, none)).toBeNull();
    // Another number, or one with a code that isn't a country's, is one to save.
    expect(saveOffer(typed("Phone", "+91 98661 00000"), bank, none)?.label).toBe("Update the saved answer (9866138693 → +91 98661 00000)");
    expect(saveOffer(typed("Phone", "+999 9866138693"), bank, none)).not.toBeNull();
  });

  it("offers to update a different saved answer to the same question, never a second one (Q21)", () => {
    const bank = [own("Why do you want to work here?", "Payments.")];
    expect(saveOffer(typed("Why do you want to work here?", "Fintech."), bank, none)).toEqual({
      label: "Update the saved answer (Payments. → Fintech.)", change: { add: { "Why do you want to work here?": "Fintech." } },
    });
    expect(saveOffer(typed("Why do you want to work here?", "payments"), bank, none)).toBeNull();
  });

  it("saves a field asking one of BenchQ's questions word for word as that question (CodeRabbit #129)", () => {
    const bank: BankEntry[] = [{ id: "p", question: "What is your professional title?", answer: "Engineer", category: "OTHER", key: "professional-title" }];
    const offer = saveOffer(typed("What is your professional title?", "Staff Engineer"), bank, new Map(), new Map([["professional-title", "Engineer"]]));
    expect(offer?.change).toEqual({ edit: { "professional-title": "Staff Engineer" }, built: { "professional-title": null },
      answered: { "professional-title": "Engineer" } });
    expect(shownAnswers([{ key: "pay-rate", answer: 95, built: 85 }, { question: "Own?", answer: "Yes" }])).toEqual(new Map([["pay-rate", 95]]));
  });

  it("saves the newer questions and never a shortened, ranged or unlikely pay (CodeRabbit #129)", () => {
    const rate = (current: string) => saveOffer(typed("What is your expected rate?", current), [fixed("pay-rate", "85")], new Map());
    expect(rate("$95/hr")?.change).toMatchObject({ edit: { "pay-rate": 95 } });
    for (const current of ["$95k", "$90-100/hr", "95000", "$120,000 per year"]) expect(rate(current), current).toBeNull();
    const floor = saveOffer(typed("What is your floor rate?", "$80/hr"), [fixed("floor-rate", "75")], new Map());
    expect(floor?.change).toMatchObject({ edit: { "floor-rate": 80 } });
  });

  it("saves a field of one of BenchQ's questions as an edit of its key, with the built answer shown (Q20)", () => {
    const bank = [{ ...fixed("professional-title", "Engineer"), question: "What is your professional title?" }];
    expect(saveOffer(typed("What is your professional title?", "Lead Engineer"), bank, new Map([["professional-title", "Engineer"]]))).toEqual({
      label: "Update the saved answer (Engineer → Lead Engineer)",
      change: { edit: { "professional-title": "Lead Engineer" }, built: { "professional-title": "Engineer" } },
    });
    expect(saveOffer(typed("Email", "ravi@new.test"), [], none)).toBeNull();
    expect(saveOffer(typed("Full name", "Other Name"), [], none)).toBeNull();
  });

  it("offers nothing for what BenchQ works out, keeps away from, or can't read", () => {
    expect(saveOffer(typed("First name", "Ravi"), [], none)).toBeNull();
    expect(saveOffer(typed("Gender", "Male", { isUnsaved: true }), [], none)).toBeNull();
    expect(saveOffer(typed("Password", "secret", { status: "blocked" }), [], none)).toBeNull();
    expect(saveOffer({ ...typed("Resume", "cv.pdf"), field: field("Resume", "cv.pdf", "file") }, [], none)).toBeNull();
    expect(saveOffer(typed("Why us?", "  "), [], none)).toBeNull();
  });

  it("reads each built answer by key, an edit's from what it replaced", () => {
    const built = builtAnswers([
      { question: "What is your expected rate?", answer: 95, kind: "EDITED", key: "pay-rate", built: 85 },
      { question: "Which city do you live in?", answer: "Irving", kind: "FIXED", key: "address-city" },
      { question: "Why us?", answer: "Payments.", kind: "CUSTOM" },
    ]);
    expect([...built]).toEqual([["pay-rate", 85], ["address-city", "Irving"]]);
  });
});
