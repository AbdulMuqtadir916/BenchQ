import { describe, expect, it } from "vitest";
import { answerBlocks, sourcesLine } from "./assistant-answer";

describe("an admin assistant answer, drawn as blocks", () => {
  it("reads the headline, the caption, the rows with their shares and the takeaway", () => {
    const answer = [
      "$0.149",
      "AI cost · client firms · Nov 1–27, IST",
      "Résumé tailoring: $0.124 · 84%",
      "Résumé parsing: $0.024 · 16%",
      "Search titles, email classification: under $0.0001 each",
      "Tailoring is most of this month's cost.",
    ].join("\n");
    expect(answerBlocks(answer)).toEqual([
      { kind: "headline", text: "$0.149" },
      { kind: "caption", text: "AI cost · client firms · Nov 1–27, IST" },
      { kind: "row", label: "Résumé tailoring", value: "$0.124", share: "84%" },
      { kind: "row", label: "Résumé parsing", value: "$0.024", share: "16%" },
      { kind: "row", label: "Search titles, email classification", value: "under $0.0001 each", share: null },
      { kind: "text", text: "Tailoring is most of this month's cost." },
    ]);
  });

  it("takes the share out of a row wherever it sits", () => {
    expect(answerBlocks("$0.149\nRésumé tailoring: $0.124 · 84% · 87 calls · 2 failed")[1]).toEqual(
      { kind: "row", label: "Résumé tailoring", value: "$0.124 · 87 calls · 2 failed", share: "84%" });
  });

  it("drops the dashes and bold marks the model adds anyway", () => {
    expect(answerBlocks("**$0.149**\n- Résumé tailoring: **$0.124**")).toEqual([
      { kind: "headline", text: "$0.149" },
      { kind: "row", label: "Résumé tailoring", value: "$0.124", share: null },
    ]);
  });

  it("keeps a refusal or a question back as plain text", () => {
    expect(answerBlocks("I can only read firm data. To delete a firm, use the firm's page.")).toEqual([
      { kind: "text", text: "I can only read firm data. To delete a firm, use the firm's page." },
    ]);
  });

  it("takes the follow-up questions out of the answer, to offer under it", () => {
    const blocks = answerBlocks("2 failed\nTailorings · client firms\nFailed: 2\nFollow-up: Which firm had the failures?\nFollow-up: Show AI calls that failed today");
    expect(blocks.filter((b) => b.kind === "followup")).toEqual([
      { kind: "followup", text: "Which firm had the failures?" },
      { kind: "followup", text: "Show AI calls that failed today" },
    ]);
    expect(blocks.filter((b) => b.kind !== "followup").map((b) => b.kind)).toEqual(["headline", "caption", "row"]);
  });

  it("names its sources in plain words, once each", () => {
    expect(sourcesLine(["ai_spend", "tailoring_summary", "ai_spend"])).toBe("AI spend, Tailorings");
  });
});
