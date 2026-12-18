import { describe, expect, it } from "vitest";
import type { AutofillEntry } from "../schemas/resume-autofill";
import { parseFieldDraft } from "./autofill-fields";
import { LOCATION_KEYS, locationChange, locationDraft, locationEntries, locationNeedsReview, locationOptions, updateLocation } from "./autofill-location";

describe("Autofill contact edits", () => {
  it.each([
    ["email", " recruiter@example.test ", "recruiter@example.test"],
    ["linkedin-url", "linkedin.com/in/Asha-Rao", "https://linkedin.com/in/Asha-Rao"],
    ["github-url", "github.com/Asha-Rao", "https://github.com/Asha-Rao"],
  ])("accepts and normalizes a %s answer", (key, draft, answer) => {
    expect(parseFieldDraft(draft, "text", key)).toEqual({ answer });
  });
  it.each([
    ["email", "first@example.test,second@example.test"],
    ["linkedin-url", "https://example.test/in/asha"],
    ["linkedin-url", "https://www.linkedin.com/search/results/people"],
    ["github-url", "https://github.com/asha/project"],
    ["github-url", "https://github.com/search?q=asha"],
  ])("refuses %s with unrelated text or an invalid URL", (key, draft) => {
    expect(parseFieldDraft(draft, "text", key)).toHaveProperty("error");
  });
});

describe("editing a location as one change", () => {
  const entries = locationEntries(LOCATION_KEYS.map((key, index): AutofillEntry => ({
    key, question: key, kind: "FIXED", type: "text", also: [], answer: ["US", "Texas", "Dallas"][index]!,
  })))!;
  const original = locationDraft(entries);

  it("retains the subdivision and city for an equivalent country spelling", () => {
    expect(updateLocation(original, "address-country", "United States")).toEqual({ ...original, "address-country": "United States" });
  });
  it("resets dependent inputs when the parent changes and guards all three answers in one save", () => {
    const moved = updateLocation(original, "address-country", "India", {
      US: { regions: { TX: "Texas" }, cities: { TX: ["Dallas"] } },
      IN: { regions: { TG: "Telangana" }, cities: { TG: ["Hyderabad"] } },
    });
    expect(moved).toEqual({ "address-country": "India", "address-region": "", "address-city": "" });
    expect(locationChange(entries, moved, true)).toHaveProperty("error");
    const complete = { ...moved, "address-region": "Telangana", "address-city": "Hyderabad" };
    expect(locationChange(entries, complete, true)).toMatchObject({ change: { edit: complete, answered: original, onlyThis: true } });
  });
  it("writes only a changed city but sends all three comparison values", () => {
    expect(locationChange(entries, { ...original, "address-city": "Plano" }, true)).toMatchObject({
      change: { edit: { "address-city": "Plano" }, built: original, answered: original, reset: [] },
    });
  });
  it("preserves the city on an equivalent subdivision or when reference data is missing", () => {
    const data = { US: { regions: { TX: "Texas" }, cities: { TX: ["Dallas"] } } };
    expect(updateLocation(original, "address-region", "TX", data)["address-city"]).toBe("Dallas");
    expect(updateLocation(original, "address-country", "India")["address-city"]).toBe("Dallas");
  });
  it("narrows the available cities to the selected region", () => {
    const data = { US: { regions: { TX: "Texas", OR: "Oregon" }, cities: { TX: ["Dallas"], OR: ["Portland"] } } };
    expect(locationOptions(data, original)).toEqual({ regions: ["Oregon", "Texas"], cities: ["Dallas"] });
    expect(locationOptions(data, { ...original, "address-region": "" }).cities).toEqual(["Dallas", "Portland"]);
  });
  it("preserves the city when it is listed in the new subdivision", () => {
    const data = { US: { regions: { TX: "Texas", OR: "Oregon" }, cities: { TX: ["Dallas"], OR: ["Dallas"] } } };
    expect(updateLocation(original, "address-region", "Oregon", data)["address-city"]).toBe("Dallas");
  });
  it("requires confirmation for an unlisted legacy city after its parent changes", () => {
    const legacy = { ...original, "address-city": "Legacy Township" };
    const moved = updateLocation(legacy, "address-region", "Oregon");
    expect(moved["address-city"]).toBe("Legacy Township");
    expect(locationNeedsReview(legacy, moved, {})).toBe(true);
    expect(locationNeedsReview(legacy, legacy, {})).toBe(false);
  });
  it("can save a city with no country or subdivision and clear a supported override", () => {
    const partial = {
      ...entries,
      "address-country": { ...entries["address-country"], answer: null },
      "address-region": { ...entries["address-region"], answer: null },
      "address-city": { ...entries["address-city"], kind: "EDITED" as const, built: null },
    };
    expect(locationChange(partial, { ...locationDraft(partial), "address-city": "Plano" }, true)).toMatchObject({
      change: { edit: { "address-city": "Plano" }, reset: [], locationGuard: true },
    });
    expect(locationChange(partial, { ...locationDraft(partial), "address-city": "" }, true)).toMatchObject({
      change: { edit: {}, reset: ["address-city"], locationGuard: true },
    });
  });
});
