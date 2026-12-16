import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { answerChoices } from "@/lib/derive/autofill-fields";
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
  it("offers all nine employer choices on an existing military service answer", () => {
    const markup = renderToStaticMarkup(<AnswerEditor question="What is your military service status?" type="text"
      initial="Active Reserve" isSaving={false} isMultiline={false} onSave={() => {}} onCancel={() => {}} draftRow="military" />);
    for (const choice of ["Active Reserve", "Inactive Reserve", "Other Protected Veteran", "Retired", "Unspecified Veteran",
      "Vietnam Era Veteran", "Vietnam Veteran and Other Protected Veteran", "No military service", "wish to answer"]) {
      expect(markup).toContain(choice);
    }
  });
  const ask = (type: "boolean" | "text", answerKey: string) => renderToStaticMarkup(
    <AnswerEditor answerKey={answerKey} question="Question" type={type} initial={undefined} isMultiline={false}
      isSaving={false} onSave={() => {}} onCancel={() => {}} draftRow={answerKey} />,
  );

  it("offers protected-veteran answers for Veteran status and service statuses for Military service (2026-12-10)", () => {
    const veteran = ask("text", "veteran-status");
    expect(veteran).toContain("I am not a protected veteran");
    expect(veteran).not.toContain("Inactive Reserve");
    const military = ask("text", "military-service");
    expect(military).toContain("Inactive Reserve");
    expect(military).not.toContain("I am not a protected veteran");
  });

  it("offers an unanswered choice and both boolean values", () => {
    const markup = ask("boolean", "over-18");
    expect(markup).toContain("<select");
    expect(markup).toContain('<option value="" selected="">Select an option</option>');
    expect(markup).toContain('value="yes"');
    expect(markup).toContain('value="no"');
  });

  it("offers fixed self-ID answers without a default", () => {
    expect(ask("text", "gender")).toContain('value="Decline to self-identify"');
    // More than 25 choices: a searchable list, closed on "Select an option" (the race list grew on 2026-12-07).
    expect(ask("text", "race")).toMatch(/aria-haspopup="listbox"[^>]*>.*Select an option/);
  });

  it("offers the expanded choices under their existing questions", () => {
    expect(ask("text", "gender")).toContain('value="Genderqueer"');
    expect(answerChoices("race", "text")?.map(({ value }) => value)).toEqual(expect.arrayContaining(["West Asian", "Central Asian"]));
    expect(ask("text", "sexual-orientation")).toContain('value="Asexual"');
    const veteran = answerChoices("veteran-status", "text")?.map(({ value }) => value);
    expect(veteran).toContain("Disabled veteran");
    expect(veteran).not.toContain("Never served");
  });

  it("asks the profile's set answers as dropdowns too (2026-12-07)", () => {
    expect(ask("text", "lgbtq")).toContain("<select");
    expect(ask("text", "phone-type")).toContain("<select");
    expect(ask("text", "salary-currency")).toContain('aria-haspopup="listbox"');
    expect(ask("text", "nationality")).toContain('aria-haspopup="listbox"');
  });
});


it("shows shared country records with distinct sponsorship periods and unknown values", () => {
  const markup = renderToStaticMarkup(<AnswerEditor answerKey="country-rights" isMultiline={false} question="Work rights" type="entries"
    initial={[{country:"NL", authorized:true, now:false}, {country:"IN", citizen:true}]} isSaving={false}
    onSave={() => {}} onCancel={() => {}} draftRow="country-rights" />);
  for (const label of ["Netherlands", "India", "Needs sponsorship now", "Needs sponsorship in future", "Unanswered", "Shared across"])
    expect(markup).toContain(label);
  expect(markup.match(/Remove country/g)).toHaveLength(2);
});

it("locks only existing resume values and permits additional schools", () => {
  const markup = renderToStaticMarkup(<AnswerEditor answerKey="education-history" question="Education" type="entries"
    original={[{school:"First College"}]} initial={[{school:"First College",grade:"3.7"},{school:"Second College"}]}
    isSaving={false} isMultiline={false} onSave={() => {}} onCancel={() => {}} draftRow="education-history" />);
  expect(markup.match(/readonly/gi)).toHaveLength(1);
  expect(markup.match(/Remove education/g)).toHaveLength(1);
  expect(markup).toContain("Add education");
});
