import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { AnswerEditor } from "./answer-editor";

const editor = (type: "number" | "text") => renderToStaticMarkup(
  <AnswerEditor question="Expected rate" type={type} initial={undefined} isMultiline={false} isSaving={false}
    onSave={() => {}} onCancel={() => {}} draftRow="rate" />,
);

/** The PR 129 review, finding 4: Save refused a rate of 85.5 or 7.5 years, which the browser's whole-number step
 * rejects, though the contract and the parser take them (Enter saved through its own handler). */
describe("a number answer's field", () => {
  it("takes any fraction, and a text answer has no step", () => {
    expect(editor("number")).toContain('step="any"');
    expect(editor("text")).not.toContain("step=");
  });
});

/** Plan v4, PR 12: questions asked as a form asks them. */
describe("set answers", () => {
  const ask = (type: "boolean" | "text", answerKey: string, suggestions?: readonly string[]) => renderToStaticMarkup(
    <AnswerEditor answerKey={answerKey} question="Question" type={type} initial={undefined} isMultiline={false} suggestions={suggestions}
      isSaving={false} onSave={() => {}} onCancel={() => {}} draftRow={answerKey} />,
  );

  it("asks a yes or no as two buttons, not a dropdown", () => {
    const markup = ask("boolean", "over-18");
    expect(markup).toContain('role="radiogroup"');
    expect(markup.match(/type="radio"/g)).toHaveLength(2);
    expect(markup).not.toContain("<select");
  });

  it("asks a self-ID question as a dropdown of the wordings forms use, and race keeps its suggestions", () => {
    expect(ask("text", "gender", ["Male", "Female", "Decline to self-identify"])).toContain("<select");
    expect(ask("text", "race", ["Asian", "White"])).not.toContain("<select");
  });

  it("asks the profile's set answers as dropdowns too (2026-12-07)", () => {
    expect(ask("text", "lgbtq", ["Yes", "No", "I don't wish to answer"])).toContain("<select");
    expect(ask("text", "phone-type", ["Mobile", "Home", "Work"])).toContain("<select");
    expect(ask("text", "salary-currency", ["USD", "CAD"])).toContain("<select");
  });
});
