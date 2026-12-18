// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import ReviewList from "./ReviewList";
import type { DraftGenerator } from "./DraftAnswer";
import type { BankEntry, ReviewRow, TabField } from "./types";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const saved: BankEntry = { id: "q1", question: "Race/Ethnicity", answer: "Asian", category: "OTHER" };

const row = (label: string, required: boolean, status: ReviewRow["status"] = "ready", extra: Partial<ReviewRow> = {}): ReviewRow => ({
  key: label, status, proposed: "Yes", field: { label, required, current: "" } as TabField, ...extra,
});

/** A field that holds a value. */
const holding = (label: string, required: boolean, current: string, status: ReviewRow["status"] = "same", extra: Partial<ReviewRow> = {}) =>
  row(label, required, status, { field: { label, required, current } as TabField, ...extra });

let root: Root | null = null;
let host: HTMLElement;
const onGoTo = vi.fn();

const render = (rows: ReviewRow[], isFilling = false) => act(() => {
  root!.render(<ReviewList rows={rows} isFilling={isFilling} onGoTo={onGoTo} />);
});

/** Renders the list with "Filled" opened, unless a test is about the fold itself. */
function show(rows: ReviewRow[], isFilling = false, isFilledOpen = true) {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  render(rows, isFilling);
  const toggle = host.querySelector<HTMLButtonElement>("[data-slot='review-filled-toggle']");
  if (isFilledOpen && toggle) act(() => { toggle.click(); });
}

const all = (selector: string) => [...host.querySelectorAll(selector)];
const labels = () => all("[data-slot='review-label']").map((label) => label.textContent);
const titles = () => all("h3").map((title) => title.textContent);
const ticks = () => all("[data-slot='review-tick']").map((tick) => tick.getAttribute("aria-label"));

afterEach(() => {
  act(() => { root?.unmount(); });
  root = null;
  host.remove();
  vi.clearAllMocks();
});

describe("the groups, as Simplify lists a filled form", () => {
  it("offers Replace only when the saved answer can actually replace the value", () => {
    show([]);
    const matching = holding("Start date month", true, "January");
    const kept = holding("Start date year", true, "2020", "kept", { proposed: undefined });
    const different = holding("Email", true, "old@example.test", "kept", {
      proposed: "saved@example.test", write: { type: "text", value: "saved@example.test" },
    });
    const replace = vi.fn();
    act(() => { root!.render(<ReviewList rows={[matching, kept, different]} isFilling={false} onGoTo={onGoTo} onReplace={replace} />); });
    const buttons = [...host.querySelectorAll("button")].filter(button => button.textContent === "Replace");
    expect(buttons.map(button => button.getAttribute("aria-label"))).toEqual(["Replace Email with the saved answer"]);
    expect(titles()).toContain("Required (2 of 2 filled)");
    act(() => { buttons[0]!.click(); });
    expect(replace).toHaveBeenCalledWith([different]);
  });

  it("list the required fields, then the optional ones, each in the form's order with how many are filled, with no pill", () => {
    show([holding("First name", true, "Priya"), row("Why us?", false, "manual"), row("Email", true), holding("LinkedIn", false, "https://x.test")], false, false);
    expect(titles()).toEqual(["Required (1 of 2 filled)", "Optional (1 of 2 filled)"]);
    expect(labels()).toEqual(["First name", "Email", "Why us?", "LinkedIn"]);
    expect(all("[data-slot='review-tick']").map((tick) => tick.getAttribute("aria-label"))).toEqual(["Filled", "Not filled", "Not filled", "Filled"]);
    expect(all("[data-slot='review-required']")).toEqual([]);
  });

  it("show the filled fields ticked in their section, with nothing to unfold", () => {
    show([holding("First name", true, "Priya"), row("Email", true), holding("LinkedIn", false, "https://x.test")], false, false);
    expect(labels()).toEqual(["First name", "Email", "LinkedIn"]);
    expect(host.querySelector("[data-slot='review-filled-toggle']")).toBeNull();
  });

  it("leave out a group with nothing in it", () => {
    show([row("Email", true)]);
    expect(titles()).toEqual(["Required (0 of 1 filled)"]);
  });

  it("have no checkboxes", () => {
    show([row("Email", true), row("Why us?", false, "manual")]);
    expect(host.querySelector("input")).toBeNull();
  });

  it("show a value from the page as plain text only, kept for screen readers", () => {
    show([holding("Name", true, "<img src=x onerror=alert(1)>")]);
    expect(host.querySelector("img")).toBeNull();
    const value = host.querySelector("[data-slot='review-value']")!;
    expect(value.textContent).toBe("<img src=x onerror=alert(1)>");
    // One line per field, as Simplify lists them: the value stays for screen readers and the row's hover.
    expect(value.className).toContain("sr-only");
  });
});

describe("a row", () => {
  it("ticks a filled field and shows what it holds", () => {
    show([holding("Email", true, "priya@example.test")]);
    expect(ticks()).toEqual(["Filled"]);
    expect(host.querySelector("[data-slot='review-tick']")?.getAttribute("data-filled")).toBe("true");
    expect(host.querySelector("[data-slot='review-tick'] svg")).not.toBeNull();
    expect(host.querySelector("[data-slot='review-value']")?.textContent).toBe("priya@example.test");
  });

  it("leaves a field with an answer waiting unticked, without the answer", () => {
    show([row("Email", true, "ready", { proposed: "priya@example.test", source: saved })]);
    expect(ticks()).toEqual(["Not filled"]);
    // The amber "!", never the tick.
    expect(host.querySelector("[data-slot='review-tick']")!.getAttribute("data-filled")).toBe("false");
    expect(host.querySelector("[data-slot='review-tick'] path")!.getAttribute("d")).not.toBe("M20 6 9 17l-5-5");
    expect(host.textContent).not.toContain("priya@example.test");
    expect(host.textContent).not.toContain("Asian");
  });

  it("gives the reason a field is the BDE's", () => {
    show([row("Resume", true, "blocked", { reason: "File upload" })]);
    expect(ticks()).toEqual(["Not filled"]);
    expect(host.querySelector("[data-slot='review-reason']")?.textContent).toBe("File upload");
  });

  it("ticks a field the BDE filled by hand, and drops the reason", () => {
    show([holding("Why us?", true, "Great team", "manual", { reason: "No answer in the bank." })]);
    expect(ticks()).toEqual(["Filled"]);
    expect(host.querySelector("[data-slot='review-value']")?.textContent).toBe("Great team");
    expect(host.querySelector("[data-slot='review-reason']")).toBeNull();
  });

  it("says a protected field is filled without showing its value", () => {
    show([holding("Social security number", true, "123-45-6789", "blocked", { reason: "Government or tax ID", isUnsaved: true })]);
    expect(ticks()).toEqual(["Filled"]);
    expect(host.textContent).not.toContain("123-45-6789");
  });

  it("still shows an EEO answer: it only stays out of what's saved", () => {
    show([holding("Gender", false, "Female", "same", { isUnsaved: true })]);
    expect(host.querySelector("[data-slot='review-value']")?.textContent).toBe("Female");
  });

  it("counts a box that should stay unchecked as done", () => {
    show([row("Text me updates", false, "same", { proposed: "Not checked" })]);
    expect(ticks()).toEqual(["Filled"]);
    expect(host.querySelector("[data-slot='review-value']")?.textContent).toBe("Not checked");
  });

  it("gives the BDE an answer that didn't fit", () => {
    show([row("Race", false, "manual", { proposed: "Asian", source: saved, reason: "Pick one yourself." })]);
    expect(host.querySelector("[data-slot='review-saved']")?.textContent).toBe("Saved: Asian");
    expect(host.querySelector("[data-slot='review-reason']")?.textContent).toBe("Pick one yourself.");
  });

  it("lists every saved answer when more than one fits", () => {
    show([row("City", false, "manual", { alternatives: ["Dallas", "Plano"] })]);
    expect(all("[data-slot='review-saved']").map(({ textContent }) => textContent)).toEqual(["Saved: Dallas", "Saved: Plano"]);
  });
});

describe("file uploads", () => {
  const upload = (label: string, required: boolean, current = "") =>
    holding(label, required, current, "blocked", { reason: "File upload", field: { label, required, current, kind: "file" } as TabField });

  it("sit with the form's other fields, in its order, as Simplify lists them", () => {
    show([row("Email", true), upload("Resume/CV", true), row("LinkedIn", false), upload("Cover Letter", false, "letter.pdf")]);
    expect(titles()).toEqual(["Required (0 of 2 filled)", "Optional (1 of 2 filled)"]);
    expect(labels()).toEqual(["Email", "Resume/CV", "LinkedIn", "Cover Letter"]);
  });

  it("count with the other fields", () => {
    show([upload("Resume/CV", true), holding("Email", true, "a@example.test")]);
    expect(titles()).toEqual(["Required (1 of 2 filled)"]);
  });

  it("show no section when the form has none", () => {
    show([row("Email", true)]);
    expect(titles()).toEqual(["Required (0 of 1 filled)"]);
  });

  it("show the BDE what's needed, without repeating that it's an upload", () => {
    show([upload("Resume/CV", true), upload("Cover Letter", false)]);
    // The amber "!" (drawn, so it has no text) marks a field that still needs the BDE.
    expect(all("[data-slot='review-row']").map(({ textContent }) => textContent)).toEqual(["Resume/CVRequired", "Cover Letter"]);
    expect(all("[data-slot='review-tick']").map((tick) => tick.getAttribute("aria-label"))).toEqual(["Not filled", "Not filled"]);
  });

  it("say it in the row when the form is still taking the file (2026-12-11)", () => {
    const stuck = holding("Resume/CV", true, "", "manual", { reason: "The form hasn't finished uploading this file.",
      field: { label: "Resume/CV", required: true, current: "", kind: "file", isUploading: true } as TabField });
    show([stuck]);
    expect(all("[data-slot='review-row']")[0]!.textContent).toBe("Resume/CVThe form hasn't finished uploading this file.");
  });

  it("tick and show the file's name once it's attached", () => {
    show([upload("Resume/CV", true, "priya-resume.pdf")]);
    expect(ticks()).toEqual(["Filled"]);
    expect(host.querySelector("[data-slot='review-value']")?.textContent).toBe("priya-resume.pdf");
    expect(host.querySelector("[data-slot='review-reason']")).toBeNull();
  });

  it("go to the field on the form", () => {
    const resume = upload("Resume/CV", true);
    show([resume]);
    act(() => { host.querySelector<HTMLElement>("[data-slot='review-jump']")!.click(); });
    expect(onGoTo).toHaveBeenCalledWith(resume);
  });
});

describe("going to a field", () => {
  const jump = () => host.querySelector<HTMLElement>("[data-slot='review-jump']")!;

  it.each([["ready"], ["manual"], ["blocked"], ["same"]] as const)("goes from a %s row", (status) => {
    const email = row("Email", true, status);
    show([email]);
    act(() => { jump().click(); });
    expect(onGoTo).toHaveBeenCalledWith(email);
  });

  it("works from the keyboard", () => {
    const email = row("Email", true);
    show([email]);
    expect(jump().tabIndex).toBe(0);
    act(() => { jump().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); });
    act(() => { jump().dispatchEvent(new KeyboardEvent("keydown", { key: " ", bubbles: true })); });
    expect(onGoTo).toHaveBeenCalledTimes(2);
  });

  it("waits while a fill is running", () => {
    show([row("Email", true)], true);
    act(() => { jump().click(); });
    expect(onGoTo).not.toHaveBeenCalled();
    expect(jump().tabIndex).toBe(-1);
  });

  it("doesn't jump when the BDE is selecting text to copy", () => {
    show([row("Email", true, "manual", { source: saved })]);
    getSelection()!.selectAllChildren(host.querySelector("[data-slot='review-saved']")!);
    act(() => { jump().click(); });
    expect(onGoTo).not.toHaveBeenCalled();
    getSelection()!.removeAllRanges();
  });
});

describe("a dropdown Autofill found no clear option in", () => {
  it("lists its options in the panel when asked, and picks the one chosen there", async () => {
    const onListOptions = vi.fn(async () => ["East Asian", "South Asian"]);
    const onChoose = vi.fn();
    const dropdown = row("Race", true, "manual", { canChoose: true, reason: "None of the form's options clearly match this answer.", field: { label: "Race", required: true, current: "", kind: "combobox" } as TabField });
    show([]);
    act(() => { root!.render(<ReviewList rows={[dropdown]} isFilling={false} onGoTo={onGoTo} onListOptions={onListOptions} onChoose={onChoose} />); });
    expect(host.querySelector("[data-slot='choice-list']")).toBeNull();
    await act(async () => { host.querySelector<HTMLButtonElement>("[data-slot='choice-open']")!.click(); });
    expect(onListOptions).toHaveBeenCalledWith(dropdown);
    const choices = [...host.querySelectorAll<HTMLButtonElement>("[data-slot='choice-list'] button")];
    expect(choices.map(({ textContent }) => textContent)).toEqual(["East Asian", "South Asian"]);
    act(() => { choices[1]!.click(); });
    expect(onChoose).toHaveBeenCalledWith(dropdown, "South Asian");
  });

  it("offers nothing on a row Autofill didn't open", () => {
    show([row("Race", true, "manual", { reason: "No answer in the bank." })]);
    expect(host.querySelector("[data-slot='choice-open']")).toBeNull();
  });
});

describe("suggestions", () => {
  const weekends: BankEntry = { id: "w", question: "Willing to work weekends?", answer: "Yes", category: "OTHER" };
  const unmatched = row("Can you support Saturday/Sunday shifts?", true, "manual", { reason: "No answer in the bank.", suggestions: [weekends] });
  const onSuggest = vi.fn();
  const showWith = (rows: ReviewRow[], isFilling = false) => {
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    act(() => { root!.render(<ReviewList rows={rows} isFilling={isFilling} onGoTo={onGoTo} onSuggest={onSuggest} />); });
  };

  it("offers saved answers for a question nothing matched, each with what it was saved for and Use", () => {
    showWith([unmatched]);
    const box = host.querySelector("[data-slot='review-suggestions']")!;
    expect(box.textContent).toContain("Saved answers that might fit");
    expect(box.textContent).toContain("No saved answer matched this question.");
    expect(box.querySelector("[data-slot='suggestion-answer']")!.textContent).toBe("Yes");
    expect(box.querySelector("[data-slot='suggestion-question']")!.textContent).toBe("Saved for “Willing to work weekends?”");
    const use = box.querySelector<HTMLButtonElement>("[data-slot='suggestion-use']")!;
    expect(use.textContent).toBe("Use");
    act(() => { use.click(); });
    expect(onSuggest).toHaveBeenCalledWith(unmatched, weekends);
  });

  it("waits while a run fills the form", () => {
    showWith([unmatched], true);
    expect(host.querySelector<HTMLButtonElement>("[data-slot='suggestion-use']")!.disabled).toBe(true);
  });

  it("goes once the field is filled", () => {
    showWith([{ ...unmatched, field: { ...unmatched.field, current: "Yes" } }]);
    expect(host.querySelector("[data-slot='review-suggestions']")).toBeNull();
  });
});

describe("a long saved answer and a long dropdown (07 Q54)", () => {
  it("shows a long answer on four lines until Show all, wrapping instead of running off the panel", () => {
    const long: BankEntry = { id: "l", question: "Why do you want to work here?", answer: "Because ".repeat(40).trim(), category: "OTHER" };
    const unmatched = row("Why us?", false, "manual", { reason: "No answer in the bank.", suggestions: [long] });
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    act(() => { root!.render(<ReviewList rows={[unmatched]} isFilling={false} onGoTo={onGoTo} onSuggest={vi.fn()} />); });
    const answer = host.querySelector("[data-slot='suggestion-answer']")!;
    expect(answer.className).toContain("wrap-anywhere");
    expect(answer.className).toContain("line-clamp-4");
    const more = [...host.querySelectorAll<HTMLButtonElement>("button")].find(({ textContent }) => textContent === "Show all")!;
    act(() => { more.click(); });
    expect(answer.className).not.toContain("line-clamp-4");
    expect(more.textContent).toBe("Show less");
  });

  it("offers a yes-or-no question's answers as buttons, a sensitive one's too, but never a CAPTCHA's", () => {
    const onChoose = vi.fn();
    const radios = row("Are you willing to relocate?", true, "manual", { field: { label: "Are you willing to relocate?", required: true, current: "", kind: "radio", options: [{ id: "y", label: "Yes" }, { id: "n", label: "No" }] } as TabField });
    const consent = row("I agree to the privacy policy", true, "blocked", { reason: "Consent or legal statement", field: { label: "I agree to the privacy policy", required: true, current: "", kind: "checkbox", options: [] } as unknown as TabField });
    const captcha = row("I am not a robot", true, "blocked", { reason: "CAPTCHA", field: { label: "I am not a robot", required: true, current: "", kind: "checkbox", options: [] } as unknown as TabField });
    show([]);
    act(() => { root!.render(<ReviewList rows={[radios, consent, captcha]} isFilling={false} onGoTo={onGoTo} onListOptions={vi.fn()} onChoose={onChoose} />); });
    const groups = [...host.querySelectorAll("[data-slot='choice-list']")];
    expect(groups.map((group) => [...group.querySelectorAll("button")].map(({ textContent }) => textContent))).toEqual([["Yes", "No"], ["Yes", "No"]]);
    act(() => { groups[0]!.querySelector<HTMLButtonElement>("button")!.click(); });
    expect(onChoose).toHaveBeenCalledWith(radios, "Yes");
    act(() => { groups[1]!.querySelectorAll<HTMLButtonElement>("button")[0]!.click(); });
    expect(onChoose).toHaveBeenCalledWith(consent, "Yes");
  });

  it("answers a yes-or-no question from its own answers, never saved answers to other questions", () => {
    const saved = [{ id: "s1", question: "Do you have a Bachelor's degree?", answer: "Yes", category: "OTHER" }];
    const radios = row("Do you have a Master's degree?", true, "manual", { suggestions: saved,
      field: { label: "Do you have a Master's degree?", required: true, current: "", kind: "radio", options: [{ id: "y", label: "Yes" }, { id: "n", label: "No" }] } as TabField });
    const text = row("Why this company?", true, "manual", { suggestions: saved });
    show([]);
    act(() => { root!.render(<ReviewList rows={[radios, text]} isFilling={false} onGoTo={onGoTo} onListOptions={vi.fn()} onChoose={vi.fn()} onSuggest={vi.fn()} />); });
    const rowsShown = [...host.querySelectorAll("[data-slot='review-row']")];
    expect(rowsShown[0]!.querySelector("[data-slot='choice-list']")).not.toBeNull();
    expect(rowsShown[0]!.querySelector("[data-slot='review-suggestions']")).toBeNull();
    expect(rowsShown[1]!.querySelector("[data-slot='review-suggestions']")).not.toBeNull();
  });

  it("reads a Yes-or-No dropdown's answers from the page when asked, then offers them as buttons", async () => {
    const onListOptions = vi.fn(async () => ["Yes", "No"]);
    const onChoose = vi.fn();
    const dropdown = row("3+ years of experience with large-scale ETL systems", true, "manual", { reason: "No answer in the bank.",
      field: { label: "3+ years of experience with large-scale ETL systems", required: true, current: "", kind: "combobox", options: [] } as unknown as TabField });
    show([]);
    act(() => { root!.render(<ReviewList rows={[dropdown]} isFilling={false} onGoTo={onGoTo} onListOptions={onListOptions} onChoose={onChoose} />); });
    await act(async () => { host.querySelector<HTMLButtonElement>("[data-slot='choice-open']")!.click(); });
    const answers = [...host.querySelectorAll<HTMLButtonElement>("[data-slot='choice-answer']")];
    expect(answers.map(({ textContent }) => textContent)).toEqual(["Yes", "No"]);
    act(() => { answers[0]!.click(); });
    expect(onChoose).toHaveBeenCalledWith(dropdown, "Yes");
  });

  it("shows a question of three short answers in the picker, not as buttons: only Yes or No gets two buttons (2026-12-10)", async () => {
    const onListOptions = vi.fn(async () => ["Full-time", "Part-time", "Contract"]);
    const dropdown = row("Employment type", true, "manual", { reason: "No answer in the bank.",
      field: { label: "Employment type", required: true, current: "", kind: "combobox", options: [] } as unknown as TabField });
    show([]);
    act(() => { root!.render(<ReviewList rows={[dropdown]} isFilling={false} onGoTo={onGoTo} onListOptions={onListOptions} onChoose={vi.fn()} />); });
    await act(async () => { host.querySelector<HTMLButtonElement>("[data-slot='choice-open']")!.click(); });
    expect(host.querySelectorAll("[data-slot='choice-answer']")).toHaveLength(0);
  });

  it("opens a long select's own options in the panel, with no look at the page", async () => {
    const onListOptions = vi.fn();
    const states = ["Texas", "Utah", "Ohio", "Iowa", "Idaho"].map((label, index) => ({ id: `s${index}`, label }));
    const select = row("State", true, "manual", { field: { label: "State", required: true, current: "", kind: "select", options: states } as TabField });
    show([]);
    act(() => { root!.render(<ReviewList rows={[select]} isFilling={false} onGoTo={onGoTo} onListOptions={onListOptions} onChoose={vi.fn()} />); });
    await act(async () => { host.querySelector<HTMLButtonElement>("[data-slot='choice-open']")!.click(); });
    expect(onListOptions).not.toHaveBeenCalled();
    expect([...host.querySelectorAll("[data-slot='choice-list'] button")].map(({ textContent }) => textContent)).toEqual(["Texas", "Utah", "Ohio", "Iowa", "Idaho"]);
  });

  it("searches a long list, takes the one match on Enter, and closes on Esc back to its button", async () => {
    const options = [...Array.from({ length: 10 }, (_, index) => `Option ${index + 1}`), "Texas"];
    const onChoose = vi.fn();
    const dropdown = row("State", true, "manual", { canChoose: true, field: { label: "State", required: true, current: "", kind: "combobox" } as TabField });
    show([]);
    act(() => { root!.render(<ReviewList rows={[dropdown]} isFilling={false} onGoTo={onGoTo} onListOptions={async () => options} onChoose={onChoose} />); });
    await act(async () => { host.querySelector<HTMLButtonElement>("[data-slot='choice-open']")!.click(); });
    const search = host.querySelector<HTMLInputElement>("[data-slot='choice-search']")!;
    expect(document.activeElement).toBe(search);
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(search, "tex");
      search.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect([...host.querySelectorAll("[data-slot='choice-list'] button")].map(({ textContent }) => textContent)).toEqual(["Texas"]);
    act(() => { search.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); });
    expect(onChoose).toHaveBeenCalledWith(dropdown, "Texas");
    await act(async () => { host.querySelector<HTMLButtonElement>("[data-slot='choice-open']")!.click(); });
    act(() => { host.querySelector("[data-slot='choice-list'] button")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
    expect(host.querySelector("[data-slot='choice-list']")).toBeNull();
    expect(document.activeElement).toBe(host.querySelector("[data-slot='choice-open']"));
  });

  it("lists every option in a list that scrolls inside its card (2026-12-10)", async () => {
    const options = Array.from({ length: 19 }, (_, index) => `Option ${index + 1}`);
    const dropdown = row("Country", true, "manual", { canChoose: true, field: { label: "Country", required: true, current: "", kind: "combobox" } as TabField });
    show([]);
    act(() => { root!.render(<ReviewList rows={[dropdown]} isFilling={false} onGoTo={onGoTo} onListOptions={async () => options} onChoose={vi.fn()} />); });
    await act(async () => { host.querySelector<HTMLButtonElement>("[data-slot='choice-open']")!.click(); });
    expect(host.querySelectorAll("[data-slot='choice-list'] button")).toHaveLength(19);
    expect(host.querySelector("[data-slot='choice-list']")!.className).toContain("overflow-y-auto");
    expect(host.querySelector("[data-slot='choice-all']")).toBeNull();
  });

  it("lets the BDE tick several options of a mark-all-that-apply question, then puts them on together (2026-12-10)", async () => {
    const onChoose = vi.fn();
    const onChooseSeveral = vi.fn();
    const label = "How would you describe your gender identity? (mark all that apply)";
    const dropdown = row(label, false, "manual", { canChoose: true, field: { label, required: false, current: "", kind: "combobox" } as TabField });
    show([]);
    act(() => {
      root!.render(<ReviewList rows={[dropdown]} isFilling={false} onGoTo={onGoTo} onListOptions={async () => ["Man", "Non-binary", "Woman", "I prefer not to answer"]}
        onChoose={onChoose} keepsSeveral={() => true} onChooseSeveral={onChooseSeveral} />);
    });
    expect(host.querySelector("[data-slot='choice-open']")!.textContent).toContain("Choose all that apply");
    await act(async () => { host.querySelector<HTMLButtonElement>("[data-slot='choice-open']")!.click(); });
    const option = (name: string) => [...host.querySelectorAll<HTMLButtonElement>("[data-slot='choice-list'] button")].find(({ textContent }) => textContent === name)!;
    const apply = () => host.querySelector<HTMLButtonElement>("[data-slot='choice-apply']")!;
    expect(apply()).toBeNull();
    act(() => { option("Non-binary").click(); });
    expect(apply().textContent).toBe("Use this one");
    act(() => { option("Woman").click(); });
    expect(option("Woman").getAttribute("aria-pressed")).toBe("true");
    expect(apply().textContent).toBe("Use these 2");
    act(() => { apply().click(); });
    expect(onChooseSeveral).toHaveBeenCalledWith(dropdown, ["Non-binary", "Woman"]);
    expect(onChoose).not.toHaveBeenCalled();
  });
});

describe("an AI draft (2026-12-10)", () => {
  it("shows the draft in the panel's text area, counts it against the form's limit, and puts Apply draft last", () => {
    const label = "Why do you want to work here?";
    const drafted = { ...row(label, false, "manual", { field: { label, required: true, current: "", kind: "textarea", maxLength: 500 } as TabField }),
      contextualAnswer: { resolution: "draft" as const, answer: "I build payment systems.", evidence_ids: ["e1"] } };
    show([]);
    act(() => {
      root!.render(<ReviewList rows={[drafted]} isFilling={false} onGoTo={onGoTo} onApplyContextualAnswer={vi.fn()}
        onDiscardContextualAnswer={vi.fn()} onEditContextualDraft={vi.fn()} />);
    });
    const box = host.querySelector<HTMLTextAreaElement>(`textarea[aria-label="AI draft for ${label}"]`)!;
    expect(box.className).toContain("border-[var(--color-border-strong)]");
    expect(box.maxLength).toBe(500);
    expect(host.querySelector("[data-slot='draft-tag']")!.textContent).toBe("AI draft");
    expect(host.querySelector("[data-slot='draft-count']")!.textContent).toBe("24 / 500");
    expect([...host.querySelectorAll("[data-slot='draft-actions'] button")].map(({ textContent }) => textContent)).toEqual(["Discard", "Apply draft"]);
  });
});

describe("keeping a typed answer (07 Q58)", () => {
  const offer = { label: "Save for next time", change: { add: { "Why us?": "Payments." } } };
  const renderWith = (rows: ReviewRow[], onSave = vi.fn().mockResolvedValue(true)) => {
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    act(() => { root!.render(<ReviewList rows={rows} isFilling={false} onGoTo={onGoTo} onSave={onSave} />); });
    return onSave;
  };

  it("lists what the BDE typed first, each with its button and Only this résumé", async () => {
    const typedRow = holding("Why us?", false, "Payments.", "same", { saveOffer: offer });
    const onSave = renderWith([row("Email", true), typedRow]);
    expect(titles()).toEqual(["Save for next time (1)", "Required (0 of 1 filled)"]);
    const box = host.querySelector<HTMLInputElement>("[data-slot='review-save'] input")!;
    act(() => { box.click(); });
    await act(async () => { host.querySelector<HTMLButtonElement>("[data-slot='review-save'] button")!.click(); });
    expect(onSave).toHaveBeenCalledWith(typedRow, true);
  });

  it("keeps a saved answer in sight, saying so (CodeRabbit #129)", () => {
    renderWith([holding("Why us?", false, "Payments.", "same", { saveOffer: "saved" })]);
    expect(titles()).toEqual(["Save for next time (1)"]);
    expect(host.querySelector("[data-slot='review-saved-note']")!.textContent).toBe("Saved for next time");
    expect(host.querySelector("[data-slot='review-save']")).toBeNull();
  });
});

describe("after a run", () => {
  it("offers no Go to first field: each row takes the BDE to its field", () => {
    show([row("Website", false, "manual"), row("Phone", true, "manual")]);
    expect(host.querySelector("[data-slot='review-needed-first']")).toBeNull();
    expect(all("button").map(({ textContent }) => textContent)).not.toContain("Go to first field");
  });
});

describe("a form default (plan v4, PR 10)", () => {
  it("says Default, and a saved answer's row doesn't", () => {
    show([holding("Signature", true, "Priya Sharma", "same", { proposed: "Priya Sharma", isDefault: true }), holding("Email", true, "p@example.test")]);
    expect(all("[data-slot='review-default']").map((tag) => tag.textContent)).toEqual(["Default"]);
  });
});

describe("a field BenchQ couldn't fill (plan v4, PR 1)", () => {
  it("shows the failure and leaves the field for the user", () => {
    const failed = row("Email", true, "manual", { reason: "The form didn't accept this value." });
    show([failed]);
    expect(host.textContent).toContain("The form didn't accept this value.");
    expect(host.querySelector("[data-slot='review-retry']")).toBeNull();
  });
});

describe("Draft with AI (plan v4)", () => {
  const question = "Why do you want to work here?";
  const ask = (current = "") => row(question, false, "manual", {
    reason: "No answer in the bank.", field: { label: question, required: false, current, kind: "textarea" } as TabField,
  });
  const showWithDraft = (rows: ReviewRow[], onDraft: DraftGenerator, draftCompany?: string) => {
    show([]);
    act(() => { root!.render(<ReviewList rows={rows} isFilling={false} onGoTo={onGoTo} onDraft={onDraft} draftCompany={draftCompany} />); });
  };

  it("shows the draft in the panel, and nothing goes onto the form", async () => {
    const onDraft = vi.fn<DraftGenerator>()
      .mockResolvedValueOnce({ draft: "I developed payment services.", evidence: [{ id: "e1", source: "resume_role", text: "Developed payment services." }] })
      .mockResolvedValueOnce({ draft: null, status: "insufficient_evidence" });
    showWithDraft([ask()], onDraft);
    const button = host.querySelector<HTMLButtonElement>("[data-slot='review-draft'] button")!;
    expect(button.textContent).toBe("Draft with AI");
    expect(onDraft).not.toHaveBeenCalled();
    await act(async () => { button.click(); });
    expect(onDraft).toHaveBeenCalledWith(expect.objectContaining({ field: expect.objectContaining({ label: question }) }), expect.any(AbortSignal));
    const editor = host.querySelector<HTMLTextAreaElement>("[data-slot='review-draft'] textarea")!;
    expect(editor.value).toBe("I developed payment services.");
    expect(host.querySelector("details")?.textContent).toContain("Developed payment services.");
    await act(async () => { button.click(); });
    expect(editor.value).toBe("I developed payment services.");
    expect(host.querySelector('[role="status"]')?.textContent).toContain("enough relevant information");
  });

  it("uses the BenchQ application's company for an abbreviated interest question", () => {
    const short = ask();
    short.field.label = "Why Acme?";
    showWithDraft([short], vi.fn(async () => null), "Acme");
    expect(host.querySelector("[data-slot='review-draft']")).not.toBeNull();
  });

  it("isn't offered once the field holds an answer", () => {
    showWithDraft([ask("Because")], vi.fn(async () => null));
    expect(host.querySelector("[data-slot='review-draft']")).toBeNull();
  });
});
