import { describe, expect, it } from "vitest";
import { buildReview } from "./review";
import type { BankEntry, TabField } from "./types";

const field = (label: string, overrides: Partial<TabField> = {}): TabField => ({
  id: "f0", frameId: 0, pageUrl: "https://jobs.example.test/apply", kind: "select", label, hints: "", autocomplete: "",
  required: true, current: "", options: [], maxLength: null, inAccountForm: false,
  clues: { name: "", id: "", placeholder: "", ariaLabel: "", nearbyText: "", sectionHeading: "", className: "", dataAttrs: "" },
  ...overrides,
});
const options = (...labels: string[]) => labels.map((label) => ({ id: label, label }));
const choice = (key: string, answer: string): BankEntry => ({ id: key, question: key, answer, category: "OTHER", key });

describe("the candidate's own consent choices (2026-12-13)", () => {
  const sms = field("We may use SMS during the hiring process. Do you give us permission to text you?", { options: options("Yes", "No") });
  const whatsapp = field("WhatsApp", { kind: "radio", options: options("Yes - I consent to receiving WhatsApp messages", "No - I do not consent to receiving WhatsApp messages") });

  it("applies separate choices to recruiter SMS and promotional SMS", () => {
    const questions = [
      field("I would like recruiter updates about my application via text and/or SMS.", { options: options("Yes", "No") }),
      field("I would like to receive promotional texts and SMS messages about recruiting events.", { options: options("Yes", "No") }),
    ];
    expect(buildReview(questions, [choice("consent-sms", "Yes"), choice("consent-marketing", "No")])
      .map(row => row.proposed)).toEqual(["Yes", "No"]);
    expect(buildReview([questions[1]!], [choice("consent-sms", "Yes")])[0]?.proposed).toBe("No");
  });

  it("fills a consent with the saved Yes, and the opt-out option with a saved No", () => {
    expect(buildReview([sms], [choice("consent-sms", "Yes")])[0]?.proposed).toBe("Yes");
    expect(buildReview([whatsapp], [choice("consent-whatsapp", "Yes")])[0]?.proposed).toBe("Yes - I consent to receiving WhatsApp messages");
    expect(buildReview([whatsapp], [choice("consent-whatsapp", "No")])[0]?.proposed).toBe("No - I do not consent to receiving WhatsApp messages");
  });

  it("keeps today's default when nothing is saved: an opt-in left No", () => {
    expect(buildReview([sms], [])[0]?.proposed).toBe("No");
  });

  it("ticks or leaves a future-openings box by the saved choice", () => {
    const future = field("I'd like to be considered for future opportunities at the company", { kind: "checkbox" });
    expect(buildReview([future], [choice("consent-future-roles", "Yes")])[0]?.write).toEqual({ type: "check", checked: true });
  });

  it("still agrees to a privacy notice, which no choice covers", () => {
    const privacy = field("I have read and agree to the Privacy Notice", { kind: "checkbox" });
    expect(buildReview([privacy], [choice("consent-sms", "No")])[0]?.write).toEqual({ type: "check", checked: true });
  });
});

describe("privacy-policy consents that name their yes their own way (2026-12-14)", () => {
  const statements = options(
    "By clicking this box and submitting your application, you consent to our Applicant Privacy Statement.",
    "By clicking this box and submitting your application, you consent to Strider Technologies conducting third-party background checks as part of your application process.",
  );

  it("ticks every box of a group that is each a consent (Gemini's Applicant Privacy Statement)", () => {
    const group = field("Applicant Privacy Statement", { kind: "checkbox", options: statements });
    const [row] = buildReview([group], []);
    expect(row?.write).toEqual({ type: "check", checked: true, optionIds: statements.map(({ id }) => id) });
    expect(row?.isDefault).toBe(true);
  });

  it("leaves a group with an opt-in among its consents to the BDE", () => {
    const group = field("Applicant Privacy Statement", { kind: "checkbox", options: [...statements, ...options("By clicking this box, you agree to receive SMS messages about new roles.")] });
    expect(buildReview([group], [])[0]?.write).toBeUndefined();
  });

  it("asks the page for the agreeing option of a consent dropdown it can't read yet", () => {
    const policy = field("Candidate Privacy Policy", { kind: "combobox" });
    expect(buildReview([policy], [])[0]?.write).toMatchObject({ type: "choice", value: "Yes", agree: true });
  });
});
