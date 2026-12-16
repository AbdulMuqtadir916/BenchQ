import { describe, expect, it } from "vitest";
import { appliedForm, rememberRows } from "./form-memory";
import type { AppliedField, ReviewRow, TabField } from "./types";

/** Signatures stay out of the saved form (docs/02 `form_data`; v5 §1, decided 2026-12-08), whoever typed them. */

const clues = { name: "", id: "", placeholder: "", ariaLabel: "", nearbyText: "", sectionHeading: "", className: "", dataAttrs: "" };
const field = (label: string, current: string): TabField => ({
  id: label, frameId: 0, pageUrl: "https://jobs.example.test/apply", kind: "text", label, hints: "", autocomplete: "",
  required: false, current, options: [], maxLength: null, inAccountForm: false, clues,
});
const row = (label: string, current: string): ReviewRow => ({ key: label, status: "manual", reason: "", field: field(label, current) });

describe("signatures in the saved form", () => {
  it("drops a signature and initials, filled or typed, and keeps the rest", () => {
    const form = new Map<string, AppliedField>();
    const rows = [row("First name", "Test"), row("Signature", "Test Candidate"), row("Initials", "TC"), row("Date signed", "12/08/2026")];
    // The signature was filled by BenchQ; the initials were typed by the BDE.
    rememberRows(form, rows, new Map([["Signature", "Test Candidate"]]));
    expect(appliedForm(form).fields.map(({ label }) => label)).toEqual(["First name", "Date signed"]);
  });
});
