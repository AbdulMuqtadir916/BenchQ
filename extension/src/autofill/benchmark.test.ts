import { expect, it } from "vitest";
import { answersFromResume } from "./resume-answers";
import { buildReview } from "./review";
import type { TabField } from "./types";

function field(label: string, props: Partial<TabField> = {}): TabField {
  return { id: "f0", frameId: 0, pageUrl: "https://jobs.example.test/", kind: "text", label,
    hints: "", autocomplete: "", required: false, current: "", options: [], maxLength: null,
    inAccountForm: false, clues: { name: "", id: "", placeholder: "", ariaLabel: "", nearbyText: "",
      sectionHeading: "", className: "", dataAttrs: "" }, ...props };
}

// origin/main c15556a0 passed 6/9. The two time-specific Yes cases and grouped list were wrong writes.
const combined = "Will you now or in the future require visa sponsorship?";
const now = "Do you currently require visa sponsorship?";
const future = "Will you require visa sponsorship in the future?";
it.each([
  [combined, true, "Yes"], [combined, false, "No"], [now, false, "No"], [future, false, "No"],
  [now, true, null], [future, true, null], [now, null, null], [future, null, null],
] as const)("sponsorship scope for %s with combined answer %s", (label, answer, expected) => {
  const bank = answersFromResume([{ key: "visa-sponsorship", question: combined, answer }]);
  const [row] = buildReview([field(label)], bank);
  expect(row?.write ?? null).toEqual(expected === null ? null : { type: "text", value: expected });
});

it("keeps each saved list item intact when matching a group of checkboxes", () => {
  const question = "Which departments do you prefer?";
  const bank = answersFromResume([{ question, answer: ["Research and Development", "Sales"] }]);
  const options = ["Research", "Development", "Research and Development", "Sales"].map(label => ({ id: label, label }));
  const [row] = buildReview([field(question, { kind: "checkbox", options })], bank);
  expect(row?.write).toEqual({ type: "check", checked: true, optionIds: ["Research and Development", "Sales"] });
});
