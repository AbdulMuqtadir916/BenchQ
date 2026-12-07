import { describe, expect, it } from "vitest";
import { fieldTypeFor } from "./match";
import { answersFromResume } from "./resume-answers";
import { buildReview } from "./review";
import type { BankEntry, TabField } from "./types";

/** The profile questions forms ask the way Jobright's profile asks them (2026-12-07): the county, the phone's type, the
 * salary's currency and range, and LGBTQ+ as a question of its own. */

let next = 0;
const clues = { name: "", id: "", placeholder: "", ariaLabel: "", nearbyText: "", sectionHeading: "", className: "", dataAttrs: "" };
const field = (label: string, overrides: Partial<TabField> = {}): TabField => ({
  id: `f${next++}`, frameId: 0, pageUrl: "https://jobs.example.test/apply", kind: "text", label, hints: "", autocomplete: "",
  required: false, current: "", options: [], maxLength: null, inAccountForm: false, clues, ...overrides,
});
const options = (...labels: string[]) => labels.map((label, index) => ({ id: `o${index}`, label }));
/** A saved answer as the backend sends it, with the other wordings forms use (`also`, docs/02 §8.1). */
const saved = (key: string, question: string, answer: unknown, also: string[] = []) => ({ question, answer, kind: "EDITED", key, built: null, also });
const PHONE = "+1 512 555 0100";
const contact = [saved("phone", "What is your phone number?", PHONE), saved("sexual-orientation", "What is your sexual orientation?", "Heterosexual")];
const bank = answersFromResume([
  ...contact,
  saved("phone-type", "What type of phone number is it?", "Mobile", ["Phone type", "Phone device type"]),
  saved("address-county", "What county do you live in?", "Travis", ["County"]),
  saved("salary-expectation", "What is your expected annual salary?", 120000),
  saved("salary-currency", "In which currency is your expected salary?", "USD", ["Currency", "Salary currency"]),
  saved("salary-range-min", "What is the lowest annual salary you would accept?", 110000, ["Minimum salary"]),
  saved("salary-range-max", "What is the highest annual salary you are looking for?", 140000, ["Maximum salary"]),
]);
const row = (asked: TabField, answers: BankEntry[] = bank) => buildReview([asked], answers, { title: "QA Engineer", company: "Acme" })[0]!;
const phoneTypes = () => options("Mobile", "Home", "Work");
const lgbtq = (label: string) => field(label, { kind: "radio", options: options("Yes", "No", "I don't wish to answer") });

describe("the profile questions (2026-12-07)", () => {
  it("answers a phone's type with the type, never the number", () => {
    expect(row(field("Phone type", { kind: "select", options: phoneTypes() }))).toMatchObject({ status: "ready", proposed: "Mobile" });
    const unsaved = row(field("Phone device type", { kind: "select", options: phoneTypes() }), answersFromResume(contact));
    expect(unsaved.status).toBe("manual");
    expect(unsaved.proposed).not.toBe(PHONE);
  });

  it("fills the county from its own answer", () => {
    expect(row(field("County"))).toMatchObject({ status: "ready", proposed: "Travis" });
  });

  it("answers a currency with the currency, not the salary", () => {
    expect(row(field("Currency", { kind: "select", options: options("USD", "CAD", "EUR") }))).toMatchObject({ status: "ready", proposed: "USD" });
    expect(row(field("Salary currency", { kind: "select", options: options("USD", "CAD", "EUR") }))).toMatchObject({ proposed: "USD" });
  });

  it("fills each end of a salary range from its own answer", () => {
    expect(row(field("Minimum salary")).proposed).toMatch(/^\$?110,?000$/);
    expect(row(field("Maximum salary")).proposed).toMatch(/^\$?140,?000$/);
  });

  it("asks LGBTQ+ apart from the orientation, and leaves it to the BDE when nothing is saved", () => {
    expect(fieldTypeFor(lgbtq("Do you identify as LGBTQ+?"))).toBe("eeo-lgbtq");
    expect(fieldTypeFor(field("What is your sexual orientation?", { kind: "select" }))).toBe("eeo-orientation");
    expect(row(lgbtq("Do you identify as LGBTQ+?"))).toMatchObject({ status: "manual", isUnsaved: true });
    const answered = answersFromResume([saved("lgbtq", "Do you identify as LGBTQ+?", "No")]);
    expect(row(lgbtq("Are you a member of the LGBTQ+ community?"), answered)).toMatchObject({ status: "ready", proposed: "No" });
    const declined = answersFromResume([saved("lgbtq", "Do you identify as LGBTQ+?", "I don't wish to answer")]);
    expect(row(lgbtq("Do you identify as LGBTQ+?"), declined)).toMatchObject({ status: "ready", proposed: "I don't wish to answer" });
  });
});
