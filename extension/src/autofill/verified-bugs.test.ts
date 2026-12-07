import { describe, expect, it } from "vitest";
import { answersFromResume, historyOf } from "./resume-answers";
import { buildReview } from "./review";
import type { BankEntry, TabField } from "./types";

/** The bugs the second autofill review found and 2026-12-04 verified on `main` (c15556a0), each with its right
 * behaviour: a ZIP code's leading zero, a notice period in a number box, a LinkedIn link without its scheme, a green
 * card holder asked "citizen or LPR", a Yes to relocating that doesn't say who pays, B.S. as a degree, a US status asked about Canada, and pay asked in
 * another unit or currency. */
let next = 0;
const clues = { name: "", id: "", placeholder: "", ariaLabel: "", nearbyText: "", sectionHeading: "", className: "", dataAttrs: "" };
const field = (label: string, overrides: Partial<TabField> = {}): TabField => ({
  id: `f${next++}`, frameId: 0, pageUrl: "https://jobs.example.test/apply", kind: "text", label, hints: "", autocomplete: "",
  required: false, current: "", options: [], maxLength: null, inAccountForm: false, clues, ...overrides,
});
const options = (...labels: string[]) => labels.map((label, index) => ({ id: `o${index}`, label }));
const fixed = (key: string, question: string, answer: unknown) => ({ question, answer, kind: "FIXED", key });
const row = (asked: TabField, entries: unknown[]) => buildReview([asked], answersFromResume(entries) as BankEntry[], { title: "QA Engineer", company: "Acme" })[0]!;

describe("the second review's verified bugs (2026-12-04)", () => {
  it("zip keeps its leading zero", () => {
    expect(row(field("Zip Code"), [fixed("address-postal", "What is your ZIP or postal code?", "02139")]).proposed).toBe("02139");
  });
  it("a notice period in days goes into a number box", () => {
    const r = row(field("Notice period (days)", { kind: "number" }), [fixed("notice-period-days", "What is your notice period in days?", 14)]);
    expect([r.status, r.proposed]).toEqual(["ready", "14"]);
  });
  it("scheme-less LinkedIn into a url box", () => {
    const r = row(field("LinkedIn Profile", { kind: "url" }), [fixed("linkedin-url", "What is your LinkedIn profile URL?", "linkedin.com/in/lakshmi")]);
    expect([r.status, r.proposed]).toEqual(["ready", "https://linkedin.com/in/lakshmi"]);
  });
  it("green card holder is a citizen or LPR", () => {
    const r = row(field("Are you a U.S. citizen or lawful permanent resident?", { kind: "radio", options: options("Yes", "No") }),
      [fixed("work-auth-status", "What is your work authorization?", "Green Card"), fixed("citizenship", "Are you a U.S. citizen?", false)]);
    expect(r.proposed).not.toBe("No");
  });
  it("a plain Yes to relocating doesn't promise paying for it", () => {
    const r = row(field("Are you willing to relocate?", { kind: "select", options: options("Yes, at my own expense", "Yes, with relocation assistance", "No") }),
      [fixed("relocation-willing", "Are you willing to relocate?", true)]);
    expect(r.proposed).not.toBe("Yes, at my own expense");
  });
  it("B.S. picks Bachelor of Science", () => {
    const r = row(field("Degree", { kind: "select", options: options("Bachelor of Arts", "Bachelor of Science", "Master of Science") }),
      [fixed("education-degree", "What is your highest degree?", "B.S. Computer Science")]);
    expect(r.proposed).toBe("Bachelor of Science");
  });

  it("a US status doesn't answer Canada's", () => {
    const r = row(field("What is your current immigration status in Canada?", { kind: "select", options: options("Canadian citizen", "Permanent resident", "Work permit", "None of the above") }),
      [fixed("work-auth-status", "What is your work authorization?", "H-1B")]);
    expect(r.status).toBe("manual");
  });
  it("an annual salary doesn't go into a monthly box", () => {
    const r = row(field("Expected monthly salary"), [fixed("salary-expectation", "What is your expected annual salary?", 120000)]);
    expect(r.status).toBe("manual");
  });
  it("a salary in USD doesn't go into a EUR box", () => {
    const r = row(field("Expected salary (EUR)"), [fixed("salary-expectation", "What is your expected annual salary?", 120000)]);
    expect(r.status).toBe("manual");
  });
});

const ids = (r: ReturnType<typeof row>) => { const w = r.write as { optionIds?: string[]; optionId?: string } | undefined; return w?.optionIds ?? (w?.optionId ? [w.optionId] : []); };
describe("a list answer keeps its items whole (the review of v4, issue 7)", () => {
  it("an item with \"and\" in it", () => {
    const r = row(field("Which industries do you prefer?", { kind: "checkbox", options: options("Research and Development", "Sales", "Marketing", "Operations") }),
      [fixed("preferred-industries", "Which industries do you prefer?", ["Research and Development"])]);
    expect([r.status, ids(r)]).toEqual(["ready", ["o0"]]);
  });
  it("an item with \"or\" in it", () => {
    const r = row(field("Race", { kind: "checkbox", options: options("Asian", "Native Hawaiian or Other Pacific Islander", "White") }),
      [{ question: "What is your race or ethnicity?", answer: ["Native Hawaiian or Other Pacific Islander"], kind: "EDITED", key: "race", built: null }]);
    expect([r.status, ids(r)]).toEqual(["ready", ["o1"]]);
  });
  it("an item with a comma in it", () => {
    const r = row(field("Preferred locations", { kind: "checkbox", options: options("Dallas, TX", "Austin, TX", "Remote") }),
      [fixed("preferred-locations", "Where would you like to work?", ["Dallas, TX"])]);
    expect([r.status, ids(r)]).toEqual(["ready", ["o0"]]);
  });
  it("an item with a slash in it", () => {
    const r = row(field("Skills", { kind: "checkbox", options: options("CI/CD", "CI", "CD", "Java") }),
      [fixed("skills", "What are your skills?", ["CI/CD", "Java"])]);
    expect([r.status, ids(r)]).toEqual(["ready", ["o0", "o3"]]);
  });
});

describe("a past employer on the résumé (plan Appendix C; the review of v4, §5)", () => {
  const worked = (company: string) => [fixed("former-employee", "Have you worked for the company before?", false),
    fixed("work-history", "What is your work history?", [{ company, title: "QA Lead", location: "Dallas, TX", start_date: "2019", end_date: "2021" }])];
  const ask = (entries: unknown[]) => buildReview([field("Have you previously worked for Acme?", { kind: "radio", options: options("Yes", "No") })],
    answersFromResume(entries), { title: "QA Engineer", company: "Acme" }, [], historyOf(entries))[0]!;

  it("answers Yes over a saved No when the résumé names the company", () => {
    expect(ask(worked("Acme, Inc."))).toMatchObject({ status: "ready", proposed: "Yes" });
  });

  it("leaves a near name to the BDE, and keeps the saved No for another employer", () => {
    expect(ask(worked("Acme Bank")).status).toBe("manual");
    expect(ask(worked("Globex"))).toMatchObject({ status: "ready", proposed: "No" });
  });
});

describe("follow-up questions and city lists (the second review, 2026-12-04)", () => {
  it("a bare Yes doesn't answer the question after the question mark", () => {
    const r = row(field("Are you willing to relocate? If yes, please list the cities you prefer.", { kind: "textarea" }),
      [fixed("relocation-willing", "Are you willing to relocate?", true)]);
    expect(r.proposed).not.toBe("Yes");
  });
  it("a city list whose options carry the state gets the saved city with its state", () => {
    const r = row(field("City", { kind: "select", options: options("Austin, TX", "Dallas, TX", "Dallas, GA") }),
      [fixed("address-city", "Which city do you live in?", "Dallas"), fixed("address-region", "Which state do you live in?", "TX")]);
    expect([r.status, r.proposed]).toEqual(["ready", "Dallas, TX"]);
  });
});
