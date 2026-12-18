import type { FieldClues } from "../autofill/types";
import { byId, hostOf } from "./shadow";

/** Reading what a form calls its fields. Everything here only reads: nothing is cloned, marked or moved. */

const SKIPPED_TAGS = new Set(["INPUT", "SELECT", "TEXTAREA", "BUTTON", "OPTION", "SCRIPT", "STYLE", "SVG", "NOSCRIPT",
  "TEMPLATE", "UL"]);
const CONTROLS = "input, select, textarea";
export const PLACEHOLDER_OPTION = /^(select|choose|please select|please choose|--|—|none selected)/i;
/** A dropdown's placeholder, which is never a question: "Select...", "Choose an option", "Please select", "-- Select --"
 * (2026-12-10). "Select your degree" is a question. */
const PLACEHOLDER_TEXT = /^[-–—\s]*(?:(?:please\s+)?(?:select|choose|pick)(?:\s+(?:one|an?\s+option|an?\s+answer|an?\s+item|from\s+the\s+list))?|none\s+selected)[\s.…:–—-]*$/i;
export const isPlaceholderText = (text: string) => PLACEHOLDER_TEXT.test(text.trim());
/** The parts of a custom dropdown that show its placeholder or its picked value inside its own box (React Select and the
 * like): their text is the dropdown's, never the question's. */
const WIDGET_TEXT = /placeholder|single-?value|multi-?value|selected-?value|value-?container|indicator/i;
/** A question's help text, drawn between the question and its control (Ashby's descriptions, 2026-12-11). */
const HELP_TEXT = /description|help-?text|hint/i;
const MAX_LABEL = 300;
/** A question may run longer than a label: Lever's immigration and office questions pass 300 characters, and one cut off
 * there read as "Unlabeled field" (Match Group, 2026-12-11). */
const MAX_QUESTION = 700;
/** An element's class, as text: an SVG's `className` is an object. */
const classOf = (element: Element) => element.getAttribute("class") ?? "";
const MAX_DEPTH = 4;
const MAX_HEADING_DEPTH = 6;
const MAX_DATA_ATTRS = 200;
const HEADINGS = "h1, h2, h3, h4, h5, h6, legend";
const UPLOAD_BUTTON = /^(attach|upload|browse|choose|select|add)( a| your)?( files?)?$/i;

export const collapse = (text: string) => text.replace(/\s+/g, " ").trim();

/** Status messages wait in the page with `display: none`, and a person never reads those as part of a label. */
function isShown(node: Node): boolean {
  if (node.nodeType !== Node.ELEMENT_NODE) return true;
  return (node as Element).ownerDocument.defaultView?.getComputedStyle(node as Element).display !== "none";
}

export function textOf(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? "";
  if (node.nodeType !== Node.ELEMENT_NODE) return "";
  const element = node as Element;
  if (SKIPPED_TAGS.has(element.tagName.toUpperCase()) || element.getAttribute("aria-hidden") === "true") return "";
  // A slot shows what it is handed, not its own fallback: SmartRecruiters writes its dropdown options so (2026-12-11).
  const slotted = element.tagName === "SLOT" ? (element as HTMLSlotElement).assignedNodes() : [];
  const nodes = (slotted.length ? slotted : Array.from(element.childNodes))
    .filter((node) => node.nodeType !== Node.COMMENT_NODE && isShown(node));
  // Text nodes side by side are one run of text: React writes "+1" as "+" and "1". Elements are separate words.
  const joint = (index: number) => (index > 0 && (nodes[index]!.nodeType !== Node.TEXT_NODE
    || nodes[index - 1]!.nodeType !== Node.TEXT_NODE) ? " " : "");
  return nodes.map((node, index) => joint(index) + textOf(node)).join("");
}

/** A question's own last word isn't a mark: "Is visa sponsorship required" asks whether it's required. */
const ASKS = /^(is|are|do|does|did|will|would|can|could|should|has|have|was|were)\b/i;

export function hasRequiredMark(text: string): boolean {
  const label = collapse(text);
  return /[*✱∗]|\(required\)/i.test(label) || (!ASKS.test(label) && /\brequired\s*$/i.test(label));
}

export function hasOptionalMark(text: string): boolean {
  const label = collapse(text);
  return /\(optional\)/i.test(label) || (!ASKS.test(label) && /\boptional\s*$/i.test(label));
}

export function cleanLabel(text: string): string {
  const marked = collapse(text)
    .replace(/[*✱∗]/g, " ")
    .replace(/\((required|optional)\)/gi, " ");
  const label = ASKS.test(collapse(marked)) ? marked : marked.replace(/\b(required|optional)\s*$/i, " ");
  return collapse(label).replace(/[:\s]+$/, "");
}

function labelledBy(element: Element): string {
  const ids = element.getAttribute("aria-labelledby")?.split(/\s+/).filter(Boolean) ?? [];
  return ids.map((id) => {
    const target = byId(element, id);
    return target ? textOf(target) : "";
  }).join(" ");
}

/** A <label> can wrap a whole question: its wording, then the part holding the control, with the control's button and
 * status messages. The wording is whatever comes before that part. */
function wordingBefore(control: Element, label: Element): string {
  let level: Node | undefined = label;
  while (level && level !== control) {
    const children: Node[] = Array.from(level.childNodes);
    const branch: Node | undefined = children.find((child) => child.contains(control));
    const before = branch ? children.slice(0, children.indexOf(branch)) : [];
    const text = collapse(before.filter(isShown).map(textOf).join(" "));
    if (text) return text;
    level = branch;
  }
  return "";
}

function ownLabel(element: HTMLElement): string {
  const labelled = labelledBy(element);
  if (collapse(labelled)) return labelled;
  const labels = "labels" in element ? (element as HTMLInputElement).labels : null;
  // A checkbox's or radio's label comes after it.
  const wordingFirst = !/^(checkbox|radio)$/.test((element as HTMLInputElement).type);
  for (const label of Array.from(labels ?? [])) {
    const text = (wordingFirst && wordingBefore(element, label)) || textOf(label);
    if (collapse(text)) return text;
  }
  return element.getAttribute("aria-label") ?? "";
}

/** The text just before a control, for forms that don't use a <label>. It stops at another control, because text
 * past one belongs to that control. */
function nearbyText(element: Element): string {
  let node: Element | null = element;
  // A custom dropdown's input sits a few boxes deep inside its own (React Select: input, its container, the value
  // container, the control, the dropdown), so its question is further out (2026-12-10).
  const deepest = element.matches("[role='combobox'], [aria-autocomplete]") ? MAX_DEPTH + 3 : MAX_DEPTH;
  // A dropdown drawn as an empty button over its box shows its picked value beside the button, with nothing in its
  // class to say so (Duolingo's careers form: "Yes" became the question once picked, 2026-12-10).
  const picked = isDropdown(element) ? shownValue(element as HTMLElement) : "";
  // The help text met first: a <label> above it is the question; anything else leaves the help text as the words.
  let help = "";
  const words = (text: string) => (text.length <= MAX_LABEL || (text.length <= MAX_QUESTION && text.includes("?")) ? text : "");
  for (let depth = 0; node && depth < deepest && !node.matches("form, body"); depth += 1) {
    for (let previous = node.previousElementSibling; previous; previous = previous.previousElementSibling) {
      if (previous.matches(CONTROLS) || previous.querySelector(CONTROLS)) return words(help);
      const text = collapse(textOf(previous));
      // A dropdown's own placeholder or picked value sits just before its input: the question is further out.
      if (!text || isPlaceholderText(text) || WIDGET_TEXT.test(classOf(previous)) || (picked && text === picked)) continue;
      if (!help && HELP_TEXT.test(classOf(previous))) {
        help = text;
        continue;
      }
      if (!help) return words(text);
      const control = previous.matches("label") ? (previous as HTMLLabelElement).control : undefined;
      return words(control === null || (control && element.contains(control)) ? text : help);
    }
    node = node.parentElement;
  }
  return words(help);
}

const isDropdown = (element: Element) => element.matches("[role='combobox'], [aria-haspopup='listbox']");
/** Everything a person fills in or opens: a box with another of these in it holds more than one field. */
const FILLABLE = "input:not([type='hidden']), select, textarea, button, [role='combobox'], [aria-haspopup], [contenteditable='true']";

/** A <label for> that names the box a control sits in rather than the control: Duolingo's careers form labels the group
 * around a dropdown's button (2026-12-10). Only a box holding just this one control counts. */
function boxLabel(element: Element): string {
  let node = element.parentElement;
  for (let depth = 0; node && depth < MAX_DEPTH && !node.matches("form, body"); depth += 1) {
    if (Array.from(node.querySelectorAll(FILLABLE)).some((other) => other !== element)) return "";
    const named = node.id ? (node.getRootNode() as ParentNode).querySelector(`label[for="${node.id.replace(/["\\]/g, "\\$&")}"]`) : null;
    if (named) return textOf(named);
    node = node.parentElement;
  }
  return "";
}

/** The words an empty dropdown button is laid over: the box it covers shows the picked value (Duolingo's careers form,
 * 2026-12-10). Words beside the button, not under it, are a question. A page not laid out (a test's) counts all. */
function coveredText(control: HTMLElement): string {
  const box = control.parentElement;
  if (!box || box.querySelector("label") || Array.from(box.querySelectorAll(FILLABLE)).some((other) => other !== control)) return "";
  const area = control.getBoundingClientRect();
  const isUnder = (element: Element) => {
    if (area.width === 0 && area.height === 0) return true;
    const { left, top, width, height } = element.getBoundingClientRect();
    const [x, y] = [left + width / 2, top + height / 2];
    return x >= area.left && x <= area.right && y >= area.top && y <= area.bottom;
  };
  return collapse(Array.from(box.children).filter((child) => child !== control && isUnder(child)).map(textOf).join(" "));
}

/** What an upload is for, when its own label doesn't say: the group around it, or a heading in the block that holds it. */
function uploadPurpose(input: Element): string {
  const group = input.closest("fieldset, [role='group']");
  const legend = group?.querySelector(":scope > legend");
  const named = collapse(legend ? textOf(legend) : group ? labelledBy(group) || group.getAttribute("aria-label") || "" : "");
  if (named) return named;
  let node = input.parentElement;
  for (let depth = 0; node && depth < MAX_DEPTH && !node.matches("form, body"); depth += 1) {
    const heading = node.querySelector(HEADINGS);
    if (heading) return collapse(textOf(heading));
    node = node.parentElement;
  }
  return "";
}

/** A component holding several fields (an address: street, city, ZIP), whose label names them all. */
function holdsSeveralFields(element: Element): boolean {
  const root = element.getRootNode();
  return root instanceof ShadowRoot && root.querySelectorAll("input, select, textarea").length > 1;
}

/** Text that may name a field: not a dropdown's placeholder. */
const unlessPlaceholder = (text: string | null) => (text && !isPlaceholderText(text) ? text : "");

export function rawLabel(element: HTMLElement): string {
  const own = unlessPlaceholder(collapse(ownLabel(element)));
  // An upload's own label is often just its button: "Attach".
  const isVague = (element as HTMLInputElement).type === "file" && (!own || UPLOAD_BUTTON.test(own));
  return (isVague && uploadPurpose(element))
    || own
    || unlessPlaceholder(collapse(boxLabel(element)))
    // A component holding several fields names them all: each field's own words come first there.
    || unlessPlaceholder(holdsSeveralFields(element) ? nearbyText(element) || hostLabel(element) : hostLabel(element) || nearbyText(element))
    || unlessPlaceholder(element.getAttribute("placeholder"))
    || unlessPlaceholder(element.getAttribute("title"))
    || "";
}

/** A field inside a component whose question sits on the component: the component's own label (its aria label, an
 * element naming it with `for`, its `label` or `accessible-name`), else the text before it; then the component around
 * that one. Empty for a field that isn't inside a component. */
function hostLabel(element: Element): string {
  const host = hostOf(element);
  if (!host) return "";
  const named = host.id ? (host.getRootNode() as ParentNode).querySelector(`[for="${host.id.replace(/["\\]/g, "\\$&")}"]`) : null;
  return collapse(ownLabel(host)) || (named ? collapse(textOf(named)) : "")
    || collapse(host.getAttribute("label") ?? host.getAttribute("accessible-name") ?? "") || nearbyText(host) || hostLabel(host);
}

/** The nearest heading or legend above a field: the section it sits in. */
export function sectionHeading(element: Element): string {
  let node: Element | null = element;
  for (let depth = 0; node && depth < MAX_HEADING_DEPTH && !node.matches("body"); depth += 1) {
    for (let previous = node.previousElementSibling; previous; previous = previous.previousElementSibling) {
      const heading = previous.matches(HEADINGS) ? previous : previous.querySelector(HEADINGS);
      if (heading) return collapse(textOf(heading));
    }
    node = node.parentElement;
  }
  return "";
}

/** Everything else a field says about itself, for the engine. */
export function fieldClues(element: HTMLElement): FieldClues {
  const dataAttrs = Array.from(element.attributes)
    .filter(({ name }) => name.startsWith("data-"))
    .map(({ name, value }) => `${name} ${value}`).join(" ");
  return {
    name: element.getAttribute("name") ?? "", id: element.id, placeholder: element.getAttribute("placeholder") ?? "",
    ariaLabel: element.getAttribute("aria-label") ?? "", nearbyText: nearbyText(element),
    sectionHeading: sectionHeading(element), className: element.getAttribute("class") ?? "",
    dataAttrs: dataAttrs.slice(0, MAX_DATA_ATTRS),
  };
}

function commonAncestor(elements: Element[]): Element {
  let ancestor = elements[0]!.parentElement ?? elements[0]!;
  while (!elements.every((element) => ancestor.contains(element)) && ancestor.parentElement) {
    ancestor = ancestor.parentElement;
  }
  return ancestor;
}

/** A styled control that isn't an <input>: a `role="radio"`, `"checkbox"` or `"switch"`, or a toggle button. */
export const isAriaChoice = (element: Element) => element.tagName !== "INPUT"
  && (/^(radio|checkbox|switch)$/.test(element.getAttribute("role") ?? "") || element.hasAttribute("aria-pressed"));

export const ariaChecked = (element: Element) =>
  ["aria-checked", "aria-pressed", "aria-selected"].some((name) => element.getAttribute(name) === "true");

/** Whether a box, a radio, a styled one, or an option of a list box that keeps several choices is on. */
export function isOn(element: Element | undefined): boolean {
  if (element === undefined) return false;
  if (element.tagName === "OPTION") return (element as HTMLOptionElement).selected;
  return isAriaChoice(element) ? ariaChecked(element) : (element as HTMLInputElement).checked === true;
}

/** What a styled choice says: its own label, its words, else the text beside it. */
export function ariaLabelOf(element: HTMLElement): string {
  const named = collapse(labelledBy(element)) || collapse(element.getAttribute("aria-label") ?? "");
  const own = collapse(element.textContent ?? "");
  const beside = element.nextElementSibling ? collapse(textOf(element.nextElementSibling)) : "";
  return named || own || beside || nearbyText(element) || hostLabel(element);
}

/** A radio or checkbox group's question: its legend or group label, else the text before the group. */
export function groupLabel(inputs: HTMLElement[]): string {
  const group = inputs[0]!.closest("fieldset, [role='radiogroup'], [role='group']");
  if (group && inputs.every((input) => group.contains(input))) {
    // Its legend, or a label of its own that names no control (Ashby puts the question in one above the boxes).
    const legend = Array.from(group.children).find((child) => child.tagName === "LEGEND"
      || (child.tagName === "LABEL" && !(child as HTMLLabelElement).control));
    const named = legend ? textOf(legend) : labelledBy(group) || group.getAttribute("aria-label") || "";
    if (collapse(named)) return named;
    const before = nearbyText(group);
    if (before) return before;
  }
  return nearbyText(commonAncestor(inputs)) || hostLabel(inputs[0]!);
}

/** The text right beside a box comes first: a label can wrap a question or a long description as well as the option. */
export function optionLabel(input: HTMLInputElement): string {
  const beside = input.nextElementSibling ? collapse(textOf(input.nextElementSibling)) : "";
  const after = input.nextSibling ? collapse(textOf(input.nextSibling)) : "";
  return beside || collapse(ownLabel(input)) || after || input.value;
}

/** What a custom dropdown shows. Its value sits beside the input, which only holds search text. */
export function shownValue(control: HTMLElement): string {
  const plain = (text: string) => (PLACEHOLDER_OPTION.test(text) ? "" : text);
  if (control.tagName !== "INPUT") {
    // A button that keeps its placeholder beside the pick ("Select answer" | "No", Carvana's): the pick (2026-12-14).
    const picked = Array.from(control.querySelectorAll<HTMLElement>("[class*='value' i], [id$='selected' i], [class*='selected' i]"))
      .map((part) => collapse(textOf(part))).find((text) => text && !PLACEHOLDER_OPTION.test(text));
    if (picked) return picked;
    const own = collapse(textOf(control));
    return plain(own || (isDropdown(control) ? coveredText(control) : ""));
  }
  const typed = (control as HTMLInputElement).value.trim();
  if (typed) return typed;
  const box = control.closest("[class*='__control'], [class*='-control']");
  return box && !box.querySelector("[class*='placeholder']") ? plain(collapse(textOf(box))) : "";
}

export function isVisible(element: Element): boolean {
  if (element.getClientRects().length === 0) return false;
  const style = element.ownerDocument.defaultView?.getComputedStyle(element);
  return Boolean(style) && style?.visibility !== "hidden" && style?.display !== "none";
}

/** Styled radios and checkboxes often hide the input and show its label. */
export function isChoiceVisible(input: HTMLInputElement): boolean {
  return isVisible(input) || Array.from(input.labels ?? []).some(isVisible);
}

export const isFileInput = (element: Element): element is HTMLInputElement =>
  element.tagName === "INPUT" && (element as HTMLInputElement).type === "file";

/** The boxes an upload sits in, nearest first: its button, drop zone and chip live there. */
export function* uploadBoxes(input: HTMLInputElement) {
  let box = input.parentElement;
  for (let depth = 0; box && depth < 3; depth += 1, box = box.parentElement) yield box;
}

/** A styled upload hides its file input behind a button or a drop zone (07 Q53): the upload is on the form while the
 * input's label, or a box it sits in, shows. */
export function isUploadShown(input: HTMLInputElement): boolean {
  return Array.from(input.labels ?? []).some(isVisible) || [...uploadBoxes(input)].some(isVisible);
}

/** A file name as an upload's chip shows it: a name before the extension, so "Accepted: .pdf" isn't one. */
const FILE_NAME = /\S\.(?:pdf|docx?|rtf|odt|txt)$/i;

/** The file an upload shows when the page keeps it beside an emptied input, as a chip after the upload (07 Q53). */
export function shownFileName(input: HTMLInputElement): string {
  for (const box of uploadBoxes(input)) {
    // A box with another upload in it shows that one's chip: Ashby's empty cover letter read as holding the résumé (2026-12-11).
    if (Array.from(box.querySelectorAll("input[type=file]")).some((other) => other !== input)) break;
    const walker = box.ownerDocument.createTreeWalker(box, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const text = collapse(node.textContent ?? "");
      if (text.length <= 255 && FILE_NAME.test(text)) return text;
    }
  }
  return "";
}
