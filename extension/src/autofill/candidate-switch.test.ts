import { describe, expect, it } from "vitest";
import { afterSwitch, clearWrite } from "./candidate-switch";
import type { ReviewRow, TabField } from "./types";

/** Another candidate's values on a switched tab (decided 2026-12-07): replaced, cleared, or held for the BDE. */
let next = 0;
const clues = { name: "", id: "", placeholder: "", ariaLabel: "", nearbyText: "", sectionHeading: "", className: "", dataAttrs: "" };
const field = (label: string, overrides: Partial<TabField> = {}): TabField => ({
  id: `f${next++}`, frameId: 0, pageUrl: "https://jobs.example.test/apply", kind: "text", label, hints: "", autocomplete: "",
  required: false, current: "old value", options: [], maxLength: null, inAccountForm: false, clues, ...overrides,
});
const options = (...labels: string[]) => labels.map((label, index) => ({ id: `o${index}`, label }));
const row = (asked: TabField, overrides: Partial<ReviewRow> = {}) => ({ key: asked.id, field: asked, status: "manual", reason: "No saved answer.", ...overrides }) as ReviewRow;

describe("another candidate's values after a switch (2026-12-07)", () => {
  it("empties what a script can", () => {
    expect(clearWrite(field("Middle name"))).toEqual({ type: "text", value: "" });
    expect(clearWrite(field("Notes", { kind: "textarea" }))).toEqual({ type: "text", value: "" });
    expect(clearWrite(field("Text me updates", { kind: "checkbox" }))).toEqual({ type: "check", checked: false });
    expect(clearWrite(field("Country", { kind: "select", options: options("Select...", "United States", "Canada") }))).toEqual({ type: "option", optionId: "o0" });
  });

  it("can't empty a radio, a file, a custom dropdown or a list with no empty option", () => {
    expect(clearWrite(field("Gender", { kind: "radio", options: options("Male", "Female") }))).toBeNull();
    expect(clearWrite(field("Resume", { kind: "file" }))).toBeNull();
    expect(clearWrite(field("School", { kind: "combobox" }))).toBeNull();
    expect(clearWrite(field("Country", { kind: "select", options: options("United States", "Canada") }))).toBeNull();
  });

  it("keeps this candidate's own answer, clears the rest, and holds what can't be cleared", () => {
    const answered = row(field("Email"), { status: "ready", proposed: "b@example.test", write: { type: "text", value: "b@example.test" } });
    expect(afterSwitch(answered)).toBe(answered);
    expect(afterSwitch(row(field("Middle name")))).toMatchObject({ status: "ready", proposed: "", isCleared: true, write: { type: "text", value: "" } });
    expect(afterSwitch(row(field("Gender", { kind: "radio", options: options("Male", "Female") })))).toMatchObject({ status: "kept", needsOwnershipCheck: true });
  });
});
