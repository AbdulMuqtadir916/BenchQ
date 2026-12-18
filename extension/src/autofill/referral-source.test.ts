import { describe, expect, it } from "vitest";
import { REFERRAL } from "./answer-keys";
import { JOB_BOARD, jobSite, withJobSite } from "./job-site";
import { optionFor } from "./options";
import { buildReview } from "./review";
import type { BankEntry, TabField } from "./types";

const saved = (question: string, answer: string): BankEntry => ({ id: question, question, answer, category: "OTHER" });
const options = (...labels: string[]) => labels.map((label) => ({ id: label, label }));
const field = (label: string, overrides: Partial<TabField> = {}): TabField => ({
  id: "f0", frameId: 0, pageUrl: "https://jobs.example.test/apply", kind: "text", label, hints: "", autocomplete: "",
  required: true, current: "", options: [], maxLength: null, inAccountForm: false,
  clues: { name: "", id: "", placeholder: "", ariaLabel: "", nearbyText: "", sectionHeading: "", className: "", dataAttrs: "" },
  ...overrides,
});

describe("How did you hear, for a job BenchQ can't place (2026-12-13)", () => {
  it("answers Job board for FreeHire and for a job saved from an employer's page", () => {
    expect(jobSite({ source: "freehire" })).toBe(JOB_BOARD);
    expect(jobSite({ url: "https://freehire.me/jobs/view/4496429001/" })).toBe(JOB_BOARD);
    const bank = withJobSite([saved("Email", "a@b.test")], { source: "extension", url: "https://boards.greenhouse.io/acme/jobs/1" });
    expect(bank.find((entry) => entry.key === REFERRAL)?.answer).toBe(JOB_BOARD);
  });

  it("keeps the candidate's own answer when BenchQ can't place the job", () => {
    const bank = [saved("How did you hear about us?", "A friend")];
    expect(withJobSite(bank, { source: "extension" })).toBe(bank);
  });

  it("puts Job board on the list's job-board option", () => {
    expect(optionFor(JOB_BOARD, options("LinkedIn", "Indeed", "Online job board", "Referral", "Other"))).toBe("Online job board");
  });

  it("picks Other where the list has no job-board option, and writes Job board in a text box", () => {
    const bank = withJobSite([], { source: "extension" });
    const [onList] = buildReview([field("How did you hear about this job?", { kind: "select", options: options("LinkedIn", "Employee referral", "Other") })], bank);
    expect(onList?.proposed).toBe("Other");
    const [inBox] = buildReview([field("How did you hear about us?")], bank);
    expect(inBox?.proposed).toBe(JOB_BOARD);
  });

  it("still names a board BenchQ knows, and picks it on the list", () => {
    const bank = withJobSite([], { source: "jobspy_linkedin" });
    const [row] = buildReview([field("How did you hear about this job?", { kind: "select", options: options("LinkedIn", "Indeed", "Other") })], bank);
    expect(row?.proposed).toBe("LinkedIn");
  });
});
