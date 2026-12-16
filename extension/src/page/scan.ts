import { isClosedRedirect, isExpiredPosting, readJob } from "./job";
import type { FieldKind, FieldOption, FrameRead, FrameScan, PageSignals, ScannedField } from "../autofill/types";
import {
  ariaChecked, ariaLabelOf, cleanLabel, collapse, fieldClues, groupLabel, hasOptionalMark, hasRequiredMark, isAriaChoice, isChoiceVisible, isFileInput,
  isOn, isUploadShown, isVisible, optionLabel, PLACEHOLDER_OPTION, rawLabel, shownFileName, shownValue, textOf,
} from "./labels";
import { LEVER_LOCATION } from "./choice";
import { byId, hostOf, queryDeep } from "./shadow";

/** One field of a scan: what the panel sees, and the elements a later fill writes to. */
export type Entry = {
  field: ScannedField;
  controls: HTMLElement[];
  options: Map<string, HTMLElement>;
  optionValues?: Map<HTMLElement, string>;
  attachment?: { label: HTMLElement; filename: HTMLElement };
  labelNow?: () => string;
  filesAtScan?: File[];
};

const DOCUMENT_LABEL = /^(?:resume(?:\s*[/&]\s*cv| or cv)?|cv(?:\s*[/&]\s*resume)?|curriculum vitae|cover\s*letter)$/i;
const FILE_LABEL = /^[^<>\r\n]+\.(?:pdf|docx?|rtf|odt|txt)$/i;
const REMOVE_LABEL = /^(?:[×✕✖x]|remove\b.*|delete\b.*|clear\b.*)$/i;
const DOCUMENT_LABELS = "label, legend, [data-field-label]";
const LABELED_GROUP = "[role='group'][aria-labelledby]";
const REMOVE_BUTTONS = "button, [role='button']";
const attachmentLabel = (text: string) => cleanLabel(text).normalize("NFD").replace(/\p{Diacritic}/gu, "");

function attachmentControls(doc: Document) {
  const groups = new Map<HTMLElement, HTMLElement>();
  for (const group of queryDeep<HTMLElement>(doc, LABELED_GROUP)) {
    const ids = group.getAttribute("aria-labelledby")?.trim().split(/\s+/) ?? [];
    const [id] = ids;
    const label = ids.length === 1 && id ? byId(group, id) : null;
    if (label && group.contains(label)) groups.set(label, group);
  }
  const labels = new Set([...queryDeep<HTMLElement>(doc, DOCUMENT_LABELS), ...groups.keys()]);
  return [...labels].flatMap((label) => {
    if (!DOCUMENT_LABEL.test(attachmentLabel(textOf(label))) || !label.closest(FORM_AREA) || !isVisible(label)) return [];
    const group = groups.get(label);
    for (let box = group ?? label.parentElement, depth = 0; box && depth < 4; box = group ? null : box.parentElement, depth += 1) {
      const controls = Array.from(box.querySelectorAll("input, textarea, select"));
      const dormant = controls.length === 1 && isFileInput(controls[0]!) && !isVisible(controls[0]!) && !controls[0]!.files?.length
        ? controls[0] as HTMLInputElement : null;
      if (box.matches(FORM_AREA) || (controls.length > 0 && !dormant)
        || Array.from(box.querySelectorAll(DOCUMENT_LABELS)).some((other) => other !== label)) break;
      const buttons = Array.from(box.querySelectorAll<HTMLElement>(REMOVE_BUTTONS)).filter((button) =>
        isVisible(button) && !button.matches(":disabled, [aria-disabled='true'], [type='submit']")
        && REMOVE_LABEL.test(collapse(button.getAttribute("aria-label") || button.title || button.textContent || "")));
      if (buttons.length > 1) break;
      if (!buttons.length) continue;
      const remove = buttons[0]!;
      const filenames = Array.from(box.querySelectorAll<HTMLElement>("span, p, a, div")).filter((item) =>
        !item.contains(remove) && !remove.contains(item) && !item.contains(label) && isVisible(item)
        && FILE_LABEL.test(collapse(textOf(item)))
        && !Array.from(item.children).some((child) => FILE_LABEL.test(collapse(textOf(child)))));
      if (filenames.length === 1) return [{ label, remove, filename: filenames[0]!, dormant }];
      if (filenames.length > 1) break;
    }
    return [];
  });
}

/** A résumé or cover letter box showing a progress bar in place of its upload: Greenhouse leaves one at 0% when its
 * upload can't finish. It's still the form's upload, so it keeps its row rather than vanishing (2026-12-11). */
function uploadingControls(doc: Document) {
  return queryDeep<HTMLElement>(doc, LABELED_GROUP).flatMap((group) => {
    const label = byId(group, group.getAttribute("aria-labelledby")?.trim() ?? "");
    if (!label || !group.contains(label) || !DOCUMENT_LABEL.test(attachmentLabel(textOf(label))) || !label.closest(FORM_AREA)
      || !isVisible(label) || group.querySelector("input, textarea, select")) return [];
    const bar = Array.from(group.querySelectorAll<HTMLElement>("progress, [role='progressbar']")).find(isVisible);
    return bar ? [{ label, bar }] : [];
  });
}

/** Recheck the label, filename and control in their current field before an explicit replacement. */
export function currentAttachment(entry: Entry, name: string): HTMLElement | null {
  const [remove] = entry.controls;
  if (!remove || !entry.attachment) return null;
  const found = attachmentControls(remove.ownerDocument).find(({ label, remove: control, filename }) =>
    control === remove && label === entry.attachment!.label && attachmentLabel(textOf(label)) === attachmentLabel(entry.field.label)
    && collapse(textOf(filename)) === name);
  return found?.filename ?? null;
}

/** A dependent select can reuse its option nodes and change what those nodes mean. */
type Shape = { control: HTMLElement; detail?: string }[];

export type Registry = { scanId: number; entries: Map<string, Entry>; shape: Shape };

const IGNORED_TYPES = new Set(["hidden", "submit", "button", "reset", "image"]);
const INPUT_KINDS: Record<string, FieldKind> = {
  "": "text", text: "text", search: "text", email: "email", tel: "tel", url: "url", number: "number", month: "month", date: "date",
  password: "password", file: "file", radio: "radio", checkbox: "checkbox",
};
const QUIET_MS = 300;
const MAX_WAIT_MS = 2500;
// A challenge widget's frames hold its own controls, like hCaptcha's language menu, and nothing of the form.
const CAPTCHA_FRAME = /^https?:\/\/(?:[^/]+\.)?(?:hcaptcha\.com|recaptcha\.net|arkoselabs\.com|funcaptcha\.com)\/|^https?:\/\/(?:www\.)?google\.com\/recaptcha\/|^https?:\/\/challenges\.cloudflare\.com\//i;

type Choice = HTMLInputElement & { type: "radio" | "checkbox" };

/** Styled radios, checkboxes, switches and toggle buttons, which aren't <input>s. */
const ARIA_CHOICES = "[role='radio'], [role='checkbox'], [role='switch'], button[aria-pressed], [role='button'][aria-pressed]";
/** Where a form's questions sit: not a site's header, a menu, or a dropdown's list. */
const FORM_AREA = "form, [role='form'], main, [role='main'], [role='dialog'], [aria-modal='true']";
const NOT_A_QUESTION = "header, nav, footer, [role='banner'], [role='navigation'], [role='contentinfo'], [role='listbox'], [role='menu'], [role='tree'], [role='grid'], [role='tablist'], [role='toolbar']";

/** Styled choices that answer one question: a radio group, toggle buttons side by side, or checkboxes in one group. */
type AriaGroup = { aria: HTMLElement[]; kind: "radio" | "checkbox" };
type Slot = HTMLElement | HTMLInputElement[] | AriaGroup;

/** A control keeps its id for as long as the page does: a page load starts afresh, with its own prefix. */
const LOAD = Math.random().toString(36).slice(2, 8);
const stableIds = new WeakMap<Element, string>();
let nextStableId = 0;

function stableIdOf(element: Element): string {
  const found = stableIds.get(element);
  if (found) return found;
  nextStableId += 1;
  const id = `${LOAD}-${nextStableId}`;
  stableIds.set(element, id);
  return id;
}

const isInput = (element: Element): element is HTMLInputElement => element.tagName === "INPUT";
const isSelect = (element: Element): element is HTMLSelectElement => element.tagName === "SELECT";
const isChoice = (element: Element): element is Choice =>
  isInput(element) && (element.type === "radio" || element.type === "checkbox");

/** A form's fields often arrive after load, so a scan waits for the page to go quiet. */
export function waitForQuiet(doc: Document): Promise<void> {
  return new Promise((resolve) => {
    const observer = new MutationObserver(() => {
      clearTimeout(quiet);
      quiet = setTimeout(finish, QUIET_MS);
    });
    const finish = () => {
      clearTimeout(quiet);
      clearTimeout(limit);
      observer.disconnect();
      resolve();
    };
    let quiet = setTimeout(finish, QUIET_MS);
    const limit = setTimeout(finish, MAX_WAIT_MS);
    observer.observe(doc.documentElement, { childList: true, subtree: true });
  });
}

function isPlaceholder(option: HTMLOptionElement): boolean {
  return option.value === "" || PLACEHOLDER_OPTION.test(collapse(option.label));
}

export const availableOption = (option: HTMLOptionElement) =>
  !isPlaceholder(option) && !option.disabled && !option.closest("optgroup[disabled]");

function kindOf(element: HTMLElement): FieldKind {
  if (isAriaChoice(element)) return element.getAttribute("role") === "radio" ? "radio" : "checkbox";
  if (element.matches(LEVER_LOCATION)) return "combobox";
  if (element.getAttribute("role") === "combobox" || element.getAttribute("aria-haspopup") === "listbox") return "combobox";
  const custom = element.hasAttribute("aria-autocomplete") || element.hasAttribute("aria-haspopup")
    || (element as HTMLInputElement).readOnly === true;
  if (custom) return "custom";
  if (element.tagName === "TEXTAREA" || element.matches('[contenteditable="true"], [contenteditable="plaintext-only"]')) return "textarea";
  if (isSelect(element)) return element.multiple ? "custom" : "select";
  return isInput(element) ? INPUT_KINDS[element.type] ?? "custom" : "custom";
}

/** A sign-in or sign-up form, whose email is the BDE's account, never the candidate's: a form the field sits in, out
 * through the components around it, that holds a password field anywhere, a component's own too (the PR 129 review,
 * finding 2: `closest` and `querySelector` stop at a component's edge). */
function accountForm(element: HTMLElement): boolean {
  for (let node: Element | null = element; node; node = node.parentElement ?? hostOf(node)) {
    if (node.tagName !== "FORM") continue;
    // Each form is searched once a scan, not once per field: a large form was searched again for every field
    // (PR #140's review).
    let hasPassword = formsWithPassword.get(node);
    if (hasPassword === undefined) {
      hasPassword = queryDeep(node, "input[type='password']").length > 0;
      formsWithPassword.set(node, hasPassword);
    }
    if (hasPassword) return true;
  }
  return false;
}

/** Whether each form holds a password field, for the scan running now: set anew by every scan, since a form can gain
 * one later (a sign-up step). */
let formsWithPassword = new WeakMap<Element, boolean>();

/** What the BDE reads on the form comes first: a label saying "(optional)" beats whatever its markup says. */
function isRequired(elements: HTMLElement[], label: string): boolean {
  if (hasOptionalMark(label)) return false;
  return hasRequiredMark(label) || elements.some((element) => (element as HTMLInputElement).required === true
    || element.closest("[aria-required='true']") !== null || hasStyledStar(element));
}

/** A question whose asterisk only its style draws: Ashby's titles show "*" with `::after`, and its radio and Yes/No
 * groups carry no required attribute (2026-12-14). The title is the one label or legend nearest above the control: a
 * label of no control, or the control's own (never an option's label in a group). Two titles at that level is
 * another question's, so nothing is assumed. */
function hasStyledStar(element: HTMLElement): boolean {
  const isOption = element instanceof HTMLInputElement && (element.type === "radio" || element.type === "checkbox");
  let node: HTMLElement | null = element.parentElement;
  for (let depth = 0; node && depth < 6; depth += 1, node = node.parentElement) {
    const titles = Array.from(node.children).filter((child) => {
      if (child.tagName === "LEGEND") return true;
      if (child.tagName !== "LABEL") return false;
      const control = (child as HTMLLabelElement).control;
      return !control || (!isOption && control === element);
    });
    if (titles.length > 1) return false;
    if (titles.length === 1) return ["::after", "::before"].some((pseudo) => /[*✱∗]/.test(pseudoContent(titles[0]!, pseudo)));
  }
  return false;
}

function pseudoContent(element: Element, pseudo: string): string {
  try {
    return getComputedStyle(element, pseudo).content ?? "";
  } catch {
    return "";
  }
}

function common(element: HTMLElement, id: string, kind: FieldKind, label: string): ScannedField {
  let choiceMode: ScannedField["choiceMode"];
  if (kind === "combobox") {
    const autocomplete = element.getAttribute("aria-autocomplete") ?? "";
    if (element.matches(LEVER_LOCATION) || element.isContentEditable || /^(inline|list|both)$/.test(autocomplete)
      || isInput(element) && !element.readOnly && element.getAttribute("aria-readonly") !== "true") {
      choiceMode = "search";
    } else if (isInput(element) || element.tagName === "BUTTON" || autocomplete === "none"
      || element.getAttribute("aria-readonly") === "true" || element.getAttribute("role") === "combobox" && element.hasAttribute("aria-expanded")) {
      choiceMode = "load-on-open";
    }
  }
  return {
    id, kind, label: cleanLabel(label), required: isRequired([element], label), current: "", options: [],
    ...(choiceMode ? { choiceMode } : {}),
    hints: collapse(`${element.getAttribute("name") ?? ""} ${element.id}`), clues: fieldClues(element),
    autocomplete: element.getAttribute("autocomplete") ?? "",
    maxLength: null, inAccountForm: accountForm(element),
    ...(kind === "file" ? { accept: element.getAttribute("accept") ?? "" } : {}),
  };
}

/** What a field holds now, as the review list shows it. A password is never read, and an upload is its file name. */
export function readCurrent(entry: Entry): string {
  const [control] = entry.controls;
  if (!control) return "";
  if (entry.field.kind === "password") return "";
  if (entry.attachment) {
    const { filename } = entry.attachment;
    return control.isConnected && filename.isConnected && isVisible(control) && isVisible(filename) ? collapse(textOf(filename)) : "";
  }
  if (entry.field.kind === "file") {
    const input = control as HTMLInputElement;
    return Array.from(input.files ?? [], ({ name }) => name).join(", ") || shownFileName(input);
  }
  if (entry.field.kind === "combobox") return shownValue(control);
  if (isSelect(control)) {
    const selected = control.selectedOptions[0];
    if (!selected || isPlaceholder(selected)) return "";
    return optionText(selected);
  }
  if (entry.field.options.length > 0) {
    return entry.field.options
      .filter(({ id }) => isOn(entry.options.get(id)))
      .map(({ label }) => label).join(", ");
  }
  if (isAriaChoice(control)) return ariaChecked(control) ? "Checked" : "";
  if (isChoice(control)) return control.checked ? "Checked" : "";
  if (isInput(control) || control.tagName === "TEXTAREA") return (control as HTMLInputElement).value;
  return collapse(textOf(control));
}

function requiredComplete(entry: Entry, current: string): boolean {
  const invalid = entry.controls.some(control => control.matches(":invalid, [aria-invalid='true']")
    || control.closest("[aria-invalid='true']") !== null);
  if (invalid) return false;
  // The site may mark a password required only via ARIA. Only its presence leaves this frame.
  if (entry.field.kind === "password") return (entry.controls[0] as HTMLInputElement).value.length > 0;
  return Boolean(current.trim());
}

/** A list of dialling codes ("+91", "+1-684"): the phone's country code, whatever the list is labelled. */
function isDialCodeList(element: Element): element is HTMLSelectElement {
  if (!isSelect(element)) return false;
  const codes = Array.from(element.options, ({ label }) => label.trim()).filter(Boolean);
  // Digits, joined as lists write them: "+1-684", Puerto Rico's "+1-787, 1-939", "+1-809 and 1-829".
  return codes.length >= 10 && codes.every((code) => /^\+\d(?:[\d\s,+/-]|\band\b)*$/.test(code));
}

/** A dialling-code list select2 draws its own box over (Keka, 2026-12-11): a change on the list updates the box. */
const isDrawnOver = (element: Element) => element.classList.contains("select2-hidden-accessible") && isDialCodeList(element);

/** What a `<select>` option reads as. "+1" is both Canada and the United States in a dialling-code list, so those say
 * their country too, from the option's title. */
export function optionText(option: HTMLOptionElement): string {
  const label = collapse(option.label);
  const select = option.title ? option.closest("select") : null;
  if (!select || !isDialCodeList(select)) return label;
  const isShared = Array.from(select.options).some((other) => other !== option && collapse(other.label) === label);
  return isShared ? `${label} ${collapse(option.title)}` : label;
}

/** A phone number's own "Country" dropdown holds a dialling code, not where the candidate lives. */
function labelOf(element: HTMLElement): string {
  if (isAriaChoice(element)) return ariaLabelOf(element);
  const label = rawLabel(element);
  if (isDialCodeList(element) && !/\bcode\b/i.test(label)) return "Phone country code";
  const legend = element.closest("fieldset")?.querySelector(":scope > legend");
  return legend && /^country\b/i.test(label) && /\bphone\b/i.test(textOf(legend)) ? "Phone country code" : label;
}

export function sameFieldLabel(entry: Entry): boolean {
  const label = entry.labelNow ? entry.labelNow() : labelOf(entry.controls[0]!);
  return cleanLabel(label) === entry.field.label;
}

function singleEntry(element: HTMLElement, id: string): Entry {
  const kind = kindOf(element);
  const labelNow = isFileInput(element) ? () => uploadTitle(element) : undefined;
  const field = common(element, id, kind, labelNow ? labelNow() : labelOf(element));
  const options: Entry["options"] = new Map();
  if (isSelect(element) && kind === "select") {
    Array.from(element.options).filter(availableOption).forEach((option) => {
      const optionId = `o${option.index}`;
      options.set(optionId, option);
      field.options.push({ id: optionId, label: optionText(option) });
    });
  }
  const limit = (element as HTMLInputElement).maxLength;
  if (typeof limit === "number" && limit > 0) field.maxLength = limit;
  return { field, controls: [element], options, ...(labelNow ? { labelNow } : {}), ...(isSelect(element) ? { optionValues: nativeValues(element) } : {}) };
}

/** An upload labelled only by a sentence of help reads as its own button says (Keka's "Upload resume", 2026-12-11). */
/** An upload's label without its own controls' words, which some forms put inside it ("Resume Replace file" on Workable,
 * 2026-12-12): never empty, so a label that is only those words stays as it is. */
export function cleanUploadLabel(label: string): string {
  // Only words at the end, after the label's own: "Choose a file to upload" stays as it is.
  let cleaned = label;
  for (let pass = 0; pass < 3; pass++) {
    cleaned = cleaned.replace(/\s+(?:(?:replace|change|remove|delete|choose|select|browse for|browse)\s+(?:a |your |the )?files?|no files? (?:chosen|selected)|drop (?:a |your )?files? here|or drag and drop)\s*$/i, "");
  }
  return collapse(cleaned) || label;
}

function uploadTitle(input: HTMLInputElement): string {
  const label = cleanUploadLabel(labelOf(input));
  if (label.length <= 60) return label;
  const action = Array.from(input.parentElement?.querySelectorAll("a, button, [role='button']") ?? [])
    .map((control) => collapse(textOf(control)))
    .find((text) => text.length <= 40 && /\b(?:resume|r\u00e9sum\u00e9|cv|cover letter)\b/i.test(text));
  return action ?? label;
}

const nativeValues = (select: HTMLSelectElement) => new Map(Array.from(select.options, option => [option, option.value] as const));

function groupEntry(inputs: HTMLInputElement[], id: string): Entry {
  const first = inputs[0]!;
  const label = groupLabel(inputs);
  const field = common(first, id, first.type === "radio" ? "radio" : "checkbox", label);
  field.required = isRequired(inputs, label);
  const options: Entry["options"] = new Map();
  const list: FieldOption[] = inputs.map((input, index) => {
    const optionId = `o${index}`;
    options.set(optionId, input);
    return { id: optionId, label: optionLabel(input) };
  });
  field.options = list;
  return { field, controls: inputs, options, labelNow: () => groupLabel(inputs) };
}

/** A list box that keeps several choices, read like a group of checkboxes: its options are the boxes. */
function multiSelectEntry(select: HTMLSelectElement, id: string): Entry {
  const field = common(select, id, "checkbox", labelOf(select));
  const choices = Array.from(select.options).filter(availableOption);
  const options: Entry["options"] = new Map();
  field.options = choices.map((option, index) => {
    options.set(`o${index}`, option);
    return { id: `o${index}`, label: collapse(option.label) };
  });
  return { field, controls: choices.length > 0 ? choices : [select], options, optionValues: nativeValues(select),
    labelNow: () => labelOf(select) };
}

/** A styled group's question and its options, which are its choices' own words. */
function ariaGroupEntry({ aria, kind }: AriaGroup, id: string): Entry {
  const label = groupLabel(aria);
  const field = common(aria[0]!, id, kind, label);
  // The input toggle buttons keep their answer in can be all that says the question is required.
  const answer = answerInputOf(aria[0]!);
  field.required = isRequired(answer ? [...aria, answer] : aria, label);
  const options: Entry["options"] = new Map();
  field.options = aria.map((element, index) => {
    options.set(`o${index}`, element);
    return { id: `o${index}`, label: collapse(element.getAttribute("aria-label") ?? "") || collapse(element.textContent ?? "") };
  });
  return { field, controls: aria, options, labelNow: () => groupLabel(aria) };
}

/** A styled choice that's part of a form: shown, enabled, and not a control inside a menu or a site's header. One
 * that wraps a real input is that input's look, and the input stands for it. Toggle buttons that keep their answer in
 * an input beside them are a form's question wherever they are: Ashby's Yes/No has no <form> around it. */
function isAriaQuestion(element: HTMLElement): boolean {
  // A styled box can keep a native input of its own that people can't reach, as Workable's radios do (2026-12-11).
  const own = Array.from(element.querySelectorAll<HTMLElement>("input, select, textarea"));
  return isVisible(element) && element.getAttribute("aria-disabled") !== "true"
    && own.every((input) => isInput(input) && input.getAttribute("aria-hidden") === "true" && isOutOfReach(input))
    && (closestThrough(element, FORM_AREA) !== null || answerInputOf(element) !== null) && closestThrough(element, NOT_A_QUESTION) === null;
}

/** An input people don't use themselves: hidden, or taken out of the tab order for the page's script to keep. */
const isOutOfReach = (input: HTMLInputElement) => input.type === "hidden" || input.tabIndex < 0;

/** Toggle buttons side by side: the element they share, or null for a toggle that stands alone. */
function toggleRowOf(element: Element): HTMLElement | null {
  const row = element.hasAttribute("aria-pressed") ? element.parentElement : null;
  return row && row.querySelectorAll(":scope > [aria-pressed]").length > 1 ? row : null;
}

/** The input toggle buttons keep their answer in: one beside them that people can't reach themselves (Ashby's Yes/No
 * keeps it in a checkbox with tabindex -1). A box people can tab to is a question of its own, even beside toggles. */
function answerInputOf(toggle: Element): HTMLInputElement | null {
  const row = toggleRowOf(toggle);
  return (row ? Array.from(row.children).filter(isInput) : []).find(isOutOfReach) ?? null;
}

/** That input: the buttons are the question, so it isn't one of its own. */
function isToggleAnswer(input: HTMLInputElement): boolean {
  const toggle = input.parentElement?.querySelector(":scope > [aria-pressed]");
  return Boolean(toggle && answerInputOf(toggle) === input);
}

/** `closest()` through the components an element sits in: a choice inside a component under a form is in that form,
 * and one inside a component in a menu is in that menu. */
function closestThrough(element: Element, selector: string): Element | null {
  for (let at: Element | null = element; at; at = hostOf(at)) {
    const found = at.closest(selector);
    if (found) return found;
  }
  return null;
}

/** The group a styled choice answers with: its radio group, the toggle buttons beside it, or the checkboxes in its
 * group. Null when it stands alone. */
function ariaGroupOf(element: HTMLElement): { key: Element; kind: AriaGroup["kind"] } | null {
  if (element.getAttribute("role") === "radio") return { key: element.closest("[role='radiogroup']") ?? element.parentElement ?? element, kind: "radio" };
  if (element.hasAttribute("aria-pressed")) {
    const parent = element.parentElement;
    const toggles = parent ? Array.from(parent.children).filter((child) => child.hasAttribute("aria-pressed")) : [];
    return parent && toggles.length > 1 ? { key: parent, kind: "radio" } : null;
  }
  const group = element.closest("[role='group']");
  return group && group.querySelectorAll("[role='checkbox']").length > 1 ? { key: group, kind: "checkbox" } : null;
}

/** The fieldset whose checkboxes are one question's options though each has a name of its own, the option's words
 * (Ashby's "select all that apply"). Null for any other box: boxes named otherwise ("terms", "news") stay apart. */
function optionSet(element: HTMLInputElement): HTMLFieldSetElement | null {
  if (element.type !== "checkbox") return null;
  const set = element.closest("fieldset");
  if (!set) return null;
  const boxes = Array.from(set.querySelectorAll<HTMLInputElement>("input[type='checkbox']")).filter(box => box.closest("fieldset") === set);
  const legend = collapse(set.querySelector(":scope > legend")?.textContent ?? "");
  if (boxes.length > 1 && /\b(select|check|choose) all (?:that apply|applicable)\b|\bwhich shifts\b/i.test(legend)
    && boxes.every(box => box.form === element.form && optionLabel(box))) return set;
  const isNamedForItself = (box: HTMLInputElement) => Boolean(box.name) && collapse(box.name).toLowerCase() === optionLabel(box).toLowerCase();
  return boxes.length > 1 && boxes.every(isNamedForItself) ? set : null;
}

/** Words that ask for the résumé, as documents.ts reads an upload: page.js has to stand alone, so it keeps its own. */
const RESUME_WORDS = /\b(?:resume|cv|curriculum vitae)\b/;

/** Whether an upload asks for the résumé: its label, name or id says so ("Resume/CV", "_systemfield_resume"). */
const isResumeUpload = (input: HTMLInputElement) => RESUME_WORDS.test(`${labelOf(input)} ${input.name} ${input.id}`
  .replace(/([a-z])([A-Z])/g, "$1 $2").normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " "));

/** A site's own "Autofill from resume" box (Ashby's) reads a résumé to fill the form itself. On a form with a résumé
 * upload of its own, the box isn't the application's résumé: it's left out, so the résumé is attached once. A form's
 * only résumé upload stays, whatever its label says. */
function withoutResumeReader(slots: Slot[]): Slot[] {
  const uploads = slots.filter((slot): slot is HTMLInputElement => !Array.isArray(slot) && !("aria" in slot) && isFileInput(slot));
  const readers = new Set<Slot>(uploads.filter((upload) => /\bauto-?fill\b/i.test(labelOf(upload))));
  return readers.size > 0 && uploads.some((upload) => !readers.has(upload) && isResumeUpload(upload))
    ? slots.filter((slot) => !readers.has(slot)) : slots;
}

/** A dropdown's list, open on the page: the boxes a "mark all that apply" menu shows beside its options are that
 * dropdown's answers, never questions of their own (2026-12-10). Found by role, by React Select's class names (its
 * `prefix__menu` and `prefix__menu-list`, or Emotion's `css-…-menu`), or as the list an open dropdown says it controls. */
const DROPDOWN_LIST = "[role='listbox'], [role='menu'], [role='option'], [role='menuitemcheckbox'], [role='menuitemradio']";
const DROPDOWN_LIST_CLASS = /^(?:[\w-]+__menu(?:-list)?|css-[a-z0-9]+-(?:menu|MenuList))$/i;

/** The lists open dropdowns control, by id. */
function openListIds(doc: Document): Set<string> {
  const ids = new Set<string>();
  for (const owner of queryDeep<HTMLElement>(doc, "[aria-expanded='true'][aria-controls], [aria-expanded='true'][aria-owns]")) {
    for (const id of `${owner.getAttribute("aria-controls") ?? ""} ${owner.getAttribute("aria-owns") ?? ""}`.split(/\s+/)) {
      if (id) ids.add(id);
    }
  }
  return ids;
}

function isInDropdownList(element: Element, openLists: ReadonlySet<string>): boolean {
  if (closestThrough(element, DROPDOWN_LIST)) return true;
  for (let at = element.parentElement; at; at = at.parentElement) {
    if ((at.id && openLists.has(at.id)) || Array.from(at.classList).some((name) => DROPDOWN_LIST_CLASS.test(name))) return true;
  }
  return false;
}

/** The form's controls in page order, radios and same-named checkboxes gathered where the first of them stands. */
function collectSlots(doc: Document): Slot[] {
  const slots: Slot[] = [];
  const openLists = openListIds(doc);
  const groups = new Map<string, HTMLInputElement[]>();
  const ariaGroups = new Map<Element, AriaGroup>();
  // Each form by itself, one in a component too (doc.forms lists only the page's own).
  const formIds = new Map<HTMLFormElement, number>();
  const formOf = (form: HTMLFormElement | null) => {
    if (!form) return -1;
    if (!formIds.has(form)) formIds.set(form, formIds.size);
    return formIds.get(form)!;
  };
  // Radios of one name in two components are two groups: a component's names are its own.
  const trees = new Map<Node, number>();
  const treeOf = (element: Element) => {
    const tree = element.getRootNode();
    if (tree === doc) return "";
    if (!trees.has(tree)) trees.set(tree, trees.size);
    return `${trees.get(tree)}/`;
  };
  const sets = new Map<Element, number>();
  const setOf = (element: HTMLInputElement) => {
    const set = optionSet(element);
    if (!set) return null;
    if (!sets.has(set)) sets.set(set, sets.size);
    return `set:${sets.get(set)}`;
  };
  for (const element of queryDeep<HTMLElement>(doc, `input, textarea, select, [contenteditable="true"], [contenteditable="plaintext-only"], ${ARIA_CHOICES}`)) {
    if (element.hasAttribute("contenteditable") && (element.parentElement?.closest("[contenteditable]") || !isVisible(element))) continue;
    if (isAriaChoice(element)) {
      if (!isAriaQuestion(element)) continue;
      const grouping = ariaGroupOf(element);
      const found = grouping && ariaGroups.get(grouping.key);
      if (found) found.aria.push(element);
      else if (grouping) {
        const fresh = { aria: [element], kind: grouping.kind };
        ariaGroups.set(grouping.key, fresh);
        slots.push(fresh);
      } else slots.push(element);
      continue;
    }
    if (isInput(element) && IGNORED_TYPES.has(element.type)) continue;
    // A control hidden from people is the page's own plumbing, like the input a custom dropdown keeps beside it.
    if (element.matches(":disabled") || (element.getAttribute("aria-hidden") === "true" && !isDrawnOver(element))) continue;
    if (isChoice(element)) {
      if (!isChoiceVisible(element) || isToggleAnswer(element) || isInDropdownList(element, openLists)) continue;
      if (!element.name) {
        // A box with its own value but no name is an option of the group around it, like Lever's "Custom" pronoun.
        const value = element.getAttribute("value");
        if (!value || value === "on") slots.push(element);
        continue;
      }
      const key = setOf(element) ?? `${treeOf(element)}${formOf(element.form)}:${element.type}:${element.name}`;
      const group = groups.get(key);
      if (group) group.push(element);
      else {
        const fresh = [element];
        groups.set(key, fresh);
        slots.push(fresh);
      }
    } else if (isVisible(element) || (isFileInput(element) && isUploadShown(element))) slots.push(element);
  }
  return withoutResumeReader(slots);
}

/** Dropdowns built from <div>s or buttons, which `input, textarea, select` can't find. */
function customControls(doc: Document): HTMLElement[] {
  return queryDeep<HTMLElement>(doc, "[role='combobox'], [aria-haspopup='listbox']").filter((element) =>
    !element.matches("input, select, textarea") && !element.querySelector("input, select, textarea") && isVisible(element));
}

/** What a scan reads: the form's controls, then its dropdowns built from other elements. */
function formControls(doc: Document) {
  if (CAPTCHA_FRAME.test(doc.URL)) return { slots: [], custom: [] };
  const slots = collectSlots(doc);
  // A dropdown component whose own input the scan already has (inside its shadow root) is that input: one field. One
  // whose input is hidden or left out stays the field.
  const controls = slots.flat().flatMap((slot) => (slot instanceof Node ? [slot] : slot.aria));
  const custom = customControls(doc).filter((host) => !host.shadowRoot || !controls.some((control) => host.shadowRoot!.contains(control)))
    // select2's box is the list it's drawn over, already read.
    .filter((host) => !slots.includes(host.closest(".select2-container")?.previousElementSibling as HTMLElement));
  return { slots, custom };
}

function shapeOf(doc: Document): Shape {
  const { slots, custom } = formControls(doc);
  const shape: Shape = [];
  for (const slot of slots) {
    const group = Array.isArray(slot) ? slot : "aria" in slot ? slot.aria : [slot];
    for (const control of group) {
      shape.push({ control, detail: `${labelOf(control)}:${group.length}:${control.matches("[required]") || Boolean(control.closest("[aria-required='true']"))}` });
      if (isSelect(control)) for (const option of Array.from(control.options)) {
        shape.push({ control: option, detail: JSON.stringify([option.label, option.value, availableOption(option)]) });
      }
    }
  }
  return [...shape, ...custom.map(control => ({ control, detail: String(Boolean(control.closest("[aria-required='true']"))) })),
    ...attachmentControls(doc).map(({ remove, filename }) => ({ control: remove, detail: collapse(textOf(filename)) }))];
}

const sameShape = (left: Shape, right: Shape) => left.length === right.length
  && left.every(({ control, detail }, index) => control === right[index]!.control && detail === right[index]!.detail);

/** The panel's regular look at a scanned form: what each field holds now, and whether it takes a new scan to see the
 * rest, because fields came or went or a dropdown got new options. */
export function readFields(doc: Document, { scanId, entries, shape }: Registry): FrameRead {
  const values = Object.fromEntries(Array.from(entries, ([id, entry]) => [id, readCurrent(entry)]));
  const required: Record<string, boolean> = {};
  for (const [id, entry] of entries) {
    if (entry.field.required) required[id] = requiredComplete(entry, values[id]!);
  }
  // Only a form with required fields says how far each is: the read stays as it was for any other.
  return { scanId, values, ...(Object.keys(required).length > 0 ? { required } : {}), moved: !sameShape(shape, shapeOf(doc)) };
}

function pageSignals(doc: Document): PageSignals {
  const meta = (property: string) => doc.querySelector(`meta[property='${property}']`)?.getAttribute("content") ?? "";
  const heading = doc.querySelector("h1");
  const job = readJob(doc);
  return {
    url: doc.URL,
    title: collapse(`${doc.title} ${meta("og:title")}`),
    heading: heading ? collapse(textOf(heading)).slice(0, 200) : "",
    siteName: meta("og:site_name"),
    posting: job.isJobPage && job.title ? { title: job.title, company: job.company } : null,
    hasExpiredNotice: isExpiredPosting(doc),
    isClosedRedirect: isClosedRedirect(doc.URL),
  };
}

export function scanDocument(doc: Document, scanId: number, isTop: boolean): { registry: Registry; scan: FrameScan } {
  formsWithPassword = new WeakMap();
  const entries = new Map<string, Entry>();
  const add = (build: (id: string) => Entry) => {
    const id = `f${entries.size}`;
    const entry = build(id);
    entry.field.current = readCurrent(entry);
    if (entry.field.required) entry.field.complete = requiredComplete(entry, entry.field.current);
    const control = entry.controls[0]!;
    if (isInput(control) && control.type === "file") entry.filesAtScan = Array.from(control.files ?? []);
    const form = (control as HTMLInputElement).form ?? closestThrough(control, "form, [role='form']");
    if (form && /newsletter|subscribe/i.test([form.id, form.getAttribute("name"), form.getAttribute("aria-label")].join(" "))) return;
    if (form) entry.field.formId = stableIdOf(form);
    const tracked = (globalThis as { __benchqDraftEdits?: WeakSet<Element> }).__benchqDraftEdits;
    if (entry.field.current && isInput(control) && (control.matches(":autofill") || (tracked && !tracked.has(control)))) {
      entry.field.prefilledIdentity = true;
    }
    entry.field.stableId = stableIdOf(control);
    entries.set(id, entry);
  };
  const { slots, custom } = formControls(doc);
  const attachments = attachmentControls(doc);
  const dormantUploads = new Set(attachments.flatMap(({ dormant }) => dormant ? [dormant] : []));
  for (const slot of slots) {
    if (slot instanceof HTMLInputElement && dormantUploads.has(slot)) continue;
    if (!Array.isArray(slot) && "aria" in slot) add((id) => ariaGroupEntry(slot, id));
    else if (!Array.isArray(slot) && isSelect(slot) && slot.multiple) add((id) => multiSelectEntry(slot, id));
    else if (!Array.isArray(slot)) add((id) => singleEntry(slot, id));
    else if (slot.length > 1 || slot[0]!.type === "radio") add((id) => groupEntry(slot, id));
    else add((id) => singleEntry(slot[0]!, id));
  }
  for (const control of custom) add((id) => singleEntry(control, id));
  for (const { remove, label, filename, dormant } of attachments) {
    add((id) => ({
      field: { ...common(remove, id, "file", textOf(label)), accept: dormant?.accept, isAttachmentChip: true },
      controls: [remove], options: new Map(), attachment: { label, filename }, labelNow: () => textOf(label),
    }));
  }
  for (const { label, bar } of uploadingControls(doc)) {
    add((id) => ({
      field: { ...common(bar, id, "file", textOf(label)), isUploading: true },
      controls: [bar], options: new Map(), labelNow: () => textOf(label),
    }));
  }
  const fields = Array.from(entries.values(), ({ field }) => field);
  const signatures = fields.map(({ label, hints }) => /\b(?:signature|e[\s-]?sign\w*|sign here|sign (?:your|with your) (?:full )?name|initials|initial here|initial below|please initial)\b/i.test(`${label} ${hints}`));
  fields.forEach((field, i) => {
    const text = `${field.label} ${field.hints}`;
    const dateBySignature = /^(?:date|today['’]?s date|date today|current date)\s*[*:]?$/i.test(field.label.trim()) && [i - 1, i + 1].some(index =>
      signatures[index] && fields[index]?.formId === field.formId);
    // A signature, initials and the signing date are the BDE's to complete on the form; a consent BenchQ agrees to
    // (decided 2026-12-10).
    if (signatures[i] || dateBySignature || /\b(?:date signed|signing date|signature date|date of signature)\b/i.test(text)) {
      field.requiresOnPage = true;
    }
  });
  const registry = { scanId, entries, shape: shapeOf(doc) };
  return { registry, scan: { scanId, url: doc.URL, fields, signals: isTop ? pageSignals(doc) : null } };
}
