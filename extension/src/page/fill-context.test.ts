// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createFiller } from "./fill";
import { scanDocument } from "./scan";

/** P0 write cancellation (v5, 2026-12-08): a write after an awaited step asks again whether the connection still owns
 * it. A switch to another candidate during the settle pause stops the refit that would type the value again; what the
 * first write left is the switch cleanup's to clear on the next candidate's run. */

beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, "getClientRects").mockReturnValue([{}] as unknown as DOMRectList);
});

it("reads an open \"mark all that apply\" dropdown as one question, not a question per option (2026-12-10)", () => {
  document.body.innerHTML = `<form>
    <label id="gender">How would you describe your gender identity? (mark all that apply)</label>
    <div class="select__container"><div class="select__control"><div class="select__value-container">
      <div class="select__multi-value">Man</div>
      <input role="combobox" id="gender-input" aria-labelledby="gender" aria-expanded="true"></div></div>
      <div class="select__menu"><div class="select__menu-list">
        <div class="select__option"><label>Man<input type="checkbox" checked></label></div>
        <div class="select__option"><label>Non-binary<input type="checkbox"></label></div>
        <div class="select__option"><label>Woman<input type="checkbox"></label></div>
      </div></div></div>
    <label id="trans">Do you identify as transgender?</label>
    <input role="combobox" aria-labelledby="trans" aria-expanded="true" aria-controls="trans-list">
    <div id="trans-list"><label>Yes<input type="checkbox"></label><label>No<input type="checkbox"></label>
      <label>I don't wish to answer<input type="checkbox"></label></div>
    <label><input type="checkbox" id="agree"> I agree to the candidate privacy policy</label></form>`;
  const labels = scanDocument(document, 1, false).scan.fields.map(({ label }) => label);
  expect(labels).toEqual([
    "How would you describe your gender identity? (mark all that apply)",
    "Do you identify as transgender?",
    "I agree to the candidate privacy policy",
  ]);
});

it("leaves signatures and associated signing dates for the user while ticking a consent and filling ordinary fields", async () => {
  document.body.innerHTML = `<form><label><input type="checkbox" id="agree"> I agree to the candidate privacy policy</label>
    <label>Signature<input id="signature"></label><label>Date<input id="date"></label><label>First name<input id="name"></label></form>`;
  const { registry, scan } = scanDocument(document, 1, false);
  const filler = createFiller(() => registry);
  // A consent BenchQ agrees to (decided 2026-12-10).
  expect(await filler.fill({ scanId: 1, fieldId: scan.fields[0]!.id, current: "", write: { type: "check", checked: true } }))
    .toMatchObject({ status: "filled" });
  expect(document.querySelector<HTMLInputElement>("#agree")?.checked).toBe(true);
  for (const field of scan.fields.slice(1, 3)) {
    const result = await filler.fill({ scanId: 1, fieldId: field.id, current: "", write: { type: "text", value: "Fixture" } });
    expect(result.status).toBe("failed");
  }
  expect(document.querySelector<HTMLInputElement>("#signature")?.value).toBe("");
  expect(await filler.fill({ scanId: 1, fieldId: scan.fields[3]!.id, current: "", write: { type: "text", value: "Fixture" } }))
    .toMatchObject({ status: "filled" });
});

afterEach(() => {
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

it("recognizes searches and waits for load-on-open options before the routing probe reads them", async () => {
  document.body.innerHTML = `
    <input role="combobox" aria-label="Current city" aria-autocomplete="list">
    <button type="button" role="combobox" aria-label="Highest degree" aria-expanded="false" aria-controls="degrees"></button>
    <div id="degrees" role="listbox"></div>`;
  const { fields } = scanDocument(document, 1, true).scan;
  const lookup = fields.find(field => field.label === "Current city");
  const degree = fields.find(field => field.label === "Highest degree");
  expect(lookup?.choiceMode).toBe("search");
  expect(degree?.choiceMode).toBe("load-on-open");
  const button = document.querySelector("button")!;
  const list = document.querySelector("#degrees")!;
  button.addEventListener("keydown", () => {
    button.setAttribute("aria-expanded", "true");
    list.setAttribute("aria-busy", "true");
    list.innerHTML = '<div role="option">Partial</div>';
    setTimeout(() => {
      list.innerHTML = '<div role="option">Bachelor\'s</div><div role="option">Master\'s</div>';
      list.setAttribute("aria-busy", "false");
    }, 60);
  });
  const { registry, scan } = scanDocument(document, 2, true);
  const field = scan.fields.find(item => item.label === "Highest degree")!;
  const prior = document.querySelector("input")!;
  prior.focus();
  const filler = createFiller(() => registry);
  const request = {
    scanId: 2, fieldId: field.id, current: field.current, search: "", routingProbe: true,
  };
  const result = await filler.openChoices(request);
  expect(result).toMatchObject({ status: "open", options: [{ label: "Bachelor's" }, { label: "Master's" }] });
  await filler.closeChoices(request);
  expect(document.activeElement).toBe(prior);
});

it("closes the probe's menu even when opening it invalidates the scan", async () => {
  document.body.innerHTML = `<button type="button" role="combobox" aria-label="Highest degree" aria-expanded="false" aria-controls="options"></button>
    <div id="options" role="listbox"></div>`;
  const control = document.querySelector("button")!;
  const options = document.querySelector("#options")!;
  const first = scanDocument(document, 1, true);
  let registry = first.registry;
  control.addEventListener("keydown", (event) => {
    if (event.key === "ArrowDown") {
      control.setAttribute("aria-expanded", "true");
      options.innerHTML = '<div role="option">Bachelor\'s</div>';
      registry = scanDocument(document, 2, true).registry;
    }
    if (event.key === "Escape") {
      control.setAttribute("aria-expanded", "false");
      options.replaceChildren();
    }
  });
  const filler = createFiller(() => registry);
  const field = first.scan.fields[0]!;
  const request = { scanId: 1, fieldId: field.id, current: field.current, search: "", routingProbe: true };
  expect((await filler.openChoices(request)).status).toBe("stale");
  await filler.closeChoices(request);
  expect(control.getAttribute("aria-expanded")).toBe("false");
  expect(options.children).toHaveLength(0);
});

function phone() {
  document.body.innerHTML = `<input id="a" type="tel" aria-label="Phone number">`;
  const input = document.getElementById("a") as HTMLInputElement;
  // The site takes only the digits with the code, so the first way is refused and the refit tries the others.
  input.addEventListener("input", () => input.setAttribute("aria-invalid", String(!/^\d{12}$/.test(input.value))));
  const registry = scanDocument(document, 1, true).registry;
  return { registry, fieldId: [...registry.entries.keys()][0]!, input };
}

const ways = { type: "text" as const, value: "98765 43210", also: ["9876543210", "919876543210"] };
const context = { generation: "g-a", applicationId: "app-1", userId: "user-1" };

it("does not type the value again once the connection changed during the settle pause", async () => {
  const { registry, fieldId, input } = phone();
  const mayWrite = vi.fn(async () => true).mockResolvedValueOnce(true).mockResolvedValue(false);
  const result = await createFiller(() => registry, mayWrite).fill({ scanId: 1, fieldId, current: "", write: ways, context });
  expect(result.status).toBe("stale");
  expect(mayWrite).toHaveBeenCalledTimes(2);
  expect(input.value).toBe("98765 43210");
});

it("still refits while the connection owns the write", async () => {
  const { registry, fieldId, input } = phone();
  const mayWrite = vi.fn(async () => true);
  const result = await createFiller(() => registry, mayWrite).fill({ scanId: 1, fieldId, current: "", write: ways, context });
  expect(result).toEqual({ status: "filled", current: "919876543210" });
  expect(input.value).toBe("919876543210");
});

it("writes at most one phone format per automatic run, even after a new scan", async () => {
  const { registry, fieldId, input } = phone();
  let current = registry;
  const typed: string[] = [];
  input.addEventListener("input", () => { if (input.value) typed.push(input.value); });
  const filler = createFiller(() => current);
  const attempt = { run: "automatic-1", field: "phone", step: 0 };
  expect(await filler.fill({ scanId: 1, fieldId, current: "", write: ways, context, attempt })).toMatchObject({ status: "failed" });
  current = scanDocument(document, 2, true).registry;
  const replacementId = [...current.entries.keys()][0]!;
  const valid = { type: "text" as const, value: "919876543210" };
  const request = { scanId: 2, fieldId: replacementId, current: input.value, write: valid, context };
  expect(await filler.fill({ ...request, attempt })).toMatchObject({ status: "failed" });
  expect(typed).toEqual([ways.value]);
  expect(await filler.fill({ ...request, attempt: { ...attempt, run: "automatic-2" } })).toMatchObject({ status: "filled" });
});

it("stops a second alternate format after ownership changes during the first alternate", async () => {
  const { registry, fieldId, input } = phone();
  let generation = context.generation;
  input.addEventListener("input", () => { if (input.value === ways.also[0]) generation = "g-b"; });
  const result = await createFiller(() => registry, async owner => owner.generation === generation)
    .fill({ scanId: 1, fieldId, current: "", write: ways, context });
  expect(result.status).toBe("stale");
  expect(input.value).toBe(ways.also[0]);
});

it("leaves a reused control empty when its live question changes after scanning", async () => {
  const { registry, fieldId, input } = phone();
  input.setAttribute("aria-label", "Expected salary");
  const result = await createFiller(() => registry).fill({ scanId: 1, fieldId, current: "", write: ways, context });
  expect(result.status).toBe("stale");
  expect(input.value).toBe("");
});

it("does not undo a previous connection's fill using the current generation", async () => {
  const { registry, fieldId, input } = phone();
  let generation = context.generation;
  const filler = createFiller(() => registry, async owner => owner.generation === generation);
  expect((await filler.fill({ scanId: 1, fieldId, current: "", write: ways, context })).status).toBe("filled");
  generation = "g-b";
  expect((await filler.undo({ ...context, generation })).restored).toBe(0);
  expect(input.value).toBe(ways.also[1]);
});

it("restores a multiselect's original chip after part of a fill", async () => {
  document.body.innerHTML = `<div class="select__control">
    <div><span class="select__multi-value__label">Existing</span></div>
    <input role="combobox" aria-label="Skills" aria-controls="options" aria-multiselectable="true">
  </div><div id="options" role="listbox"><div role="option">Added</div></div>`;
  const box = document.querySelector(".select__control")!;
  const option = document.querySelector<HTMLElement>("[role='option']")!;
  option.addEventListener("click", () => {
    const added = document.createElement("div");
    added.innerHTML = `<span class="select__multi-value__label">Added</span><button class="select__multi-value__remove" type="button"></button>`;
    added.querySelector("button")!.addEventListener("click", () => added.remove());
    box.prepend(added);
    option.style.display = "none";
  });
  const { registry, scan } = scanDocument(document, 1, true);
  const [field] = scan.fields;
  const filler = createFiller(() => registry, async () => true);
  const request = { scanId: 1, fieldId: field!.id, current: field!.current, search: "", context };
  expect((await filler.openChoices(request)).status).toBe("open");
  expect((await filler.pickChoice({ ...request, optionId: "c0" })).status).toBe("filled");
  expect(await filler.rollbackChoices({ ...request, picked: 1 })).toBe(true);
  expect([...box.querySelectorAll("span")].map(span => span.textContent)).toEqual(["Existing"]);
});

it("does not detach a same-name native file that replaced the scanned file", async () => {
  document.body.innerHTML = `<input type="file" aria-label="Resume">`;
  const input = document.querySelector("input")!;
  let files = [new File(["original"], "resume.pdf")];
  Object.defineProperty(input, "files", { get: () => files });
  const { registry, scan } = scanDocument(document, 1, true);
  files = [new File(["different"], "resume.pdf")];
  const changed = vi.fn();
  input.addEventListener("change", changed);
  expect(await createFiller(() => registry).removeAttachment({
    scanId: 1, fieldId: scan.fields[0]!.id, name: "resume.pdf",
  })).toBe(false);
  expect(changed).not.toHaveBeenCalled();
});
