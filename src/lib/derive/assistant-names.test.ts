import { describe, expect, it } from "vitest";
import { boldParts, withNames } from "./assistant-names";

describe("the admin assistant's firm placeholders", () => {
  it("shows a known placeholder as its firm's name, wherever it sits in the text", () => {
    expect(withNames("FIRM-3A9B1C spent $0.0123; FIRM-3A9B1C ran 4 tailorings.", { "FIRM-3A9B1C": "Acme Staffing" }))
      .toBe("Acme Staffing spent $0.0123; Acme Staffing ran 4 tailorings.");
  });

  it("leaves an unknown placeholder, and text that only looks like one, as it is", () => {
    expect(withNames("FIRM-000000 and FIRM-3a9b1c and XFIRM-3A9B1C", { "FIRM-3A9B1C": "Acme" })).toBe("FIRM-000000 and FIRM-3a9b1c and XFIRM-3A9B1C");
  });

  it("splits **bold** marks out of an answer, and leaves a lone asterisk as text", () => {
    expect(boldParts("Spent **$0.1490** this month; 2 * 3")).toEqual([
      { text: "Spent ", isBold: false }, { text: "$0.1490", isBold: true }, { text: " this month; 2 * 3", isBold: false },
    ]);
  });
});
