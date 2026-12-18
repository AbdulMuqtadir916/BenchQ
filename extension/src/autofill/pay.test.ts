import { describe, expect, it } from "vitest";
import { payUnitClash } from "./pay";

describe("total compensation (plan v4, PR 2)", () => {
  it("isn't answered by a saved base pay", () => {
    expect(payUnitClash("salary-expectation", "What is your expected total compensation?", "120000")).not.toBeNull();
    expect(payUnitClash("salary-expectation", "Expected OTE (USD)", "$120,000")).not.toBeNull();
  });

  it("takes an answer saved for this very question, and base pay still answers a salary question", () => {
    expect(payUnitClash("salary-expectation", "What is your expected total compensation?", "150000", true)).toBeNull();
    expect(payUnitClash("salary-expectation", "What is your expected salary?", "120000")).toBeNull();
  });
});
