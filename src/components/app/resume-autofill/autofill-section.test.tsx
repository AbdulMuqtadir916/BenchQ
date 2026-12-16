import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import type { AutofillEntry } from "@/lib/schemas/resume-autofill";
import { AutofillSectionCard } from "./autofill-section";
import { closeSections, discardUnsavedAnswers, openSection, useUnsavedAnswers } from "./use-unsaved-answers";

afterEach(() => closeSections());

vi.mock("./location-editor", () => ({
  LocationEditor: ({ onCancel }: { onCancel: () => void }) => (
    <form aria-label="Candidate location">
      <button type="button" onClick={onCancel}>Cancel location</button>
    </form>
  ),
}));

it("renders one location editor for any requested location row and shows all three answers when closed", () => {
  const entries: AutofillEntry[] = [
    { key: "address-city", question: "Which city do you live in?", answer: "Plano", kind: "FIXED", type: "text", also: [] },
    { key: "address-region", question: "Which state do you live in?", answer: "TX", kind: "FIXED", type: "text", also: [] },
    { key: "address-country", question: "Which country do you live in?", answer: "US", kind: "FIXED", type: "text", also: [] },
  ];
  const render = (openKey: string | null, isEditingSection = false) => renderToStaticMarkup(
    <AutofillSectionCard section={{ id: "location", title: "Location", entries }} entries={entries}
      canEdit isSaving={false} onSave={async () => true} onEditInBuilder={() => {}} openKey={openKey}
      onOpened={() => {}} onPickQuestion={() => {}} isEditingSection={isEditingSection} />,
  );
  const closed = render(null);
  expect(closed).not.toContain('aria-label="Candidate location"');
  for (const answer of [">Plano<", ">TX<", ">US<"]) expect(closed).toContain(answer);
  // One Edit section for the whole section, no pencil on each field (2026-12-10).
  expect(closed.match(/Edit section: Location/g)).toHaveLength(1);
  for (const entry of entries) {
    const markup = render(entry.key!);
    expect(markup.match(/aria-label="Candidate location"/g)).toHaveLength(1);
  }
  // Edit section opens the three as one location editor.
  const editing = render(null, true);
  expect(editing.match(/aria-label="Candidate location"/g)).toHaveLength(1);
  expect(editing).not.toContain("Edit section: Location");
});

it("opens every answer of a section at once, with the name and email shown but not editable, until Cancel", () => {
  const entries: AutofillEntry[] = [
    { key: "full-name", question: "What is your full name?", answer: "Ravi Teja", kind: "FIXED", type: "text", also: [] },
    { key: "email", question: "What is your email address?", answer: "ravi@example.test", kind: "FIXED", type: "text", also: [] },
    { key: "phone", question: "What is your phone number?", answer: "+1 555 0100", kind: "FIXED", type: "text", also: [] },
  ];
  const render = (isEditingSection: boolean) => renderToStaticMarkup(
    <AutofillSectionCard section={{ id: "contact", title: "Contact", entries }} entries={entries}
      canEdit isSaving={false} onSave={async () => true} onEditInBuilder={() => {}} openKey={null}
      onOpened={() => {}} onPickQuestion={() => {}} isEditingSection={isEditingSection} />,
  );
  expect(render(false)).not.toContain("managed by the candidate profile");
  const editing = render(true);
  expect(editing).toContain('aria-label="Answer to: What is your phone number?"');
  expect(editing).not.toContain('aria-label="Answer to: What is your full name?"');
  expect(editing.match(/disabled=""[^>]*value="(?:Ravi Teja|ravi@example.test)"|value="(?:Ravi Teja|ravi@example.test)"[^>]*disabled=""/g)).toHaveLength(2);
  expect(editing.match(/Name and email are managed by the candidate profile\./g)).toHaveLength(2);
  // No Cancel of each field's own: the footer's Cancel closes the section.
  expect(editing).not.toContain(">Cancel<");
  expect(render(false)).not.toContain('aria-label="Answer to: What is your phone number?"');
});

it("keeps which sections are open until the footer's Cancel", () => {
  openSection("contact");
  openSection("location");
  expect([...useUnsavedAnswers.getState().sections]).toEqual(["contact", "location"]);
  discardUnsavedAnswers();
  expect(useUnsavedAnswers.getState().sections.size).toBe(0);
});
