// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { collapse, groupLabel, isPlaceholderText, rawLabel, shownValue, textOf } from "./labels";

describe("a labelled component holding several fields (CodeRabbit #129)", () => {
  it("names each field by its own words, and a lone field by the component's label", () => {
    document.body.innerHTML = `<form><label for="home">Home address</label><acme-address id="home"></acme-address>
      <label for="one">Phone</label><acme-phone id="one"></acme-phone></form>`;
    const several = document.querySelector("acme-address")!.attachShadow({ mode: "open" });
    several.innerHTML = `<div><span>City</span><input id="city"></div><div><span>ZIP code</span><input id="zip"></div>`;
    const lone = document.querySelector("acme-phone")!.attachShadow({ mode: "open" });
    lone.innerHTML = `<div><span>Number</span><input id="tel"></div>`;
    expect(rawLabel(several.getElementById("city")!)).toBe("City");
    expect(rawLabel(several.getElementById("zip")!)).toBe("ZIP code");
    expect(rawLabel(lone.getElementById("tel")!)).toBe("Phone");
  });
});

describe("a dropdown's placeholder is never its label (2026-12-10)", () => {
  it("names a React Select dropdown by the question before it, not its \"Select...\" or its picked value", () => {
    document.body.innerHTML = `
      <div class="field"><label>Are you legally authorized to work in the US?</label>
        <div class="select__container"><div class="select__control"><div class="select__value-container">
          <div class="select__placeholder">Select...</div>
          <div class="select__input-container"><input id="authorized" role="combobox"></div>
        </div></div></div></div>
      <div class="field"><label>Will you require sponsorship?</label>
        <div class="select__container"><div class="select__control"><div class="select__value-container">
          <div class="select__single-value">No</div>
          <div class="select__input-container"><input id="sponsorship" role="combobox"></div>
        </div></div></div></div>`;
    expect(rawLabel(document.getElementById("authorized")!)).toBe("Are you legally authorized to work in the US?");
    expect(rawLabel(document.getElementById("sponsorship")!)).toBe("Will you require sponsorship?");
  });

  it("takes no placeholder attribute that only says to pick", () => {
    document.body.innerHTML = `<input id="a" placeholder="Choose an option"><input id="b" placeholder="Your city">`;
    expect(rawLabel(document.getElementById("a")!)).toBe("");
    expect(rawLabel(document.getElementById("b")!)).toBe("Your city");
  });

  it.each(["Select...", "Choose an option", "Please select", "-- Select --", "Select one", "None selected"])("reads %s as a placeholder", (text) => {
    expect(isPlaceholderText(text)).toBe(true);
  });

  it.each(["Select your highest degree", "Choose your start date", "Selected skills"])("reads %s as a question", (text) => {
    expect(isPlaceholderText(text)).toBe(false);
  });
});

describe("a dropdown drawn as an empty button over its box (Duolingo's careers form, 2026-12-10)", () => {
  // The label names the group around the button; the picked value shows beside the button, under it.
  const form = (shown: string) => `
    <div class="form-group"><label for="question_1" id="question_1--label">Will you now, or in the future, require sponsorship?<span>*</span></label>
      <div id="question_1" role="group" aria-required="true"><div class="R5LVz"><div class="label">
        <span class="text">${shown}</span><svg><path d=""></path></svg>
        <button type="button" aria-haspopup="listbox" aria-controls="list-1" class="Ku9oD"></button>
      </div></div></div></div>`;

  it("keeps the question as its label once a value is picked, and reads that value", () => {
    document.body.innerHTML = form("Select...");
    const button = () => document.querySelector<HTMLElement>("button")!;
    expect(rawLabel(button())).toBe("Will you now, or in the future, require sponsorship? *");
    expect(shownValue(button())).toBe("");
    document.body.innerHTML = form("Yes");
    expect(rawLabel(button())).toBe("Will you now, or in the future, require sponsorship? *");
    expect(shownValue(button())).toBe("Yes");
  });

  it("doesn't read a question written beside an empty dropdown, not under it, as its value", () => {
    document.body.innerHTML = `<div class="row"><span class="q">Country</span><button type="button" aria-haspopup="listbox"></button></div>`;
    const button = document.querySelector<HTMLElement>("button")!;
    const box = (left: number, width: number) => () => ({ left, right: left + width, top: 0, bottom: 40, width, height: 40, x: left, y: 0, toJSON: () => ({}) });
    button.getBoundingClientRect = box(200, 200);
    document.querySelector<HTMLElement>(".q")!.getBoundingClientRect = box(0, 120);
    expect(shownValue(button)).toBe("");
    expect(rawLabel(button)).toBe("Country");
  });
});

describe("a question's help text between it and its control (Ashby's descriptions, 2026-12-11)", () => {
  const entry = (title: string) => `<form><div class="_fieldEntry ashby-application-form-field-entry">
    ${title}
    <div class="_description ashby-application-form-question-description"><p>We may provide immigration and sponsorship support.</p></div>
    <div class="_yesno"><button type="button" aria-pressed="false">Yes</button><button type="button" aria-pressed="false">No</button></div>
  </div></form>`;
  const buttons = () => Array.from(document.querySelectorAll("button"));

  it("names toggle buttons by the label above the description", () => {
    document.body.innerHTML = entry(`<label class="_required" for="gone">Will you now or in the future require sponsorship?</label>`);
    expect(groupLabel(buttons())).toBe("Will you now or in the future require sponsorship?");
  });

  it("keeps the description when only it asks the question", () => {
    document.body.innerHTML = entry(`<h3>Work eligibility</h3>`);
    expect(groupLabel(buttons())).toBe("We may provide immigration and sponsorship support.");
  });
});

it("reads what a slot shows, as in SmartRecruiters' dropdown options (2026-12-11)", () => {
  const host = document.createElement("div");
  host.innerHTML = "<span>Dallas, TX, US</span>";
  const root = host.attachShadow({ mode: "open" });
  root.innerHTML = '<div role="option"><slot></slot></div><div class="empty"><slot name="none">Nothing here</slot></div>';
  document.body.append(host);
  expect(collapse(textOf(root.querySelector("[role=option]")!))).toBe("Dallas, TX, US");
  expect(collapse(textOf(root.querySelector(".empty")!))).toBe("Nothing here");
  host.remove();
});
