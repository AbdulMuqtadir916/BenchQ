import { pause, typeSearch } from "./events";
import { collapse, isVisible, textOf } from "./labels";
import { byId } from "./shadow";

/** Dropdowns built from <div>s, like Greenhouse's. Their options don't exist until the list opens, so this runs at fill
 * time, never during a scan, which only reads. */

export const LEVER_LOCATION = '[data-qa="structured-contact-location-question"] input.location-input';

const OPTION = "[role='option'], [class*='__option']";
const CLEAR_BUTTON = "[class*='clear-indicator'], [aria-label*='clear' i]";
const STEP_MS = 40;
const OPEN_WAIT_MS = 700;
const SEARCH_WAIT_MS = 5000;


function press(control: HTMLElement, key: string, keyCode: number) {
  control.dispatchEvent(new KeyboardEvent("keydown", {
    key, code: key, keyCode, which: keyCode, bubbles: true, cancelable: true, composed: true,
  }));
}

function clickLike(element: HTMLElement) {
  for (const type of ["mousedown", "mouseup", "click"]) {
    element.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, composed: true, button: 0 }));
  }
}

function controlBox(control: HTMLElement): HTMLElement {
  return control.closest<HTMLElement>("[class*='__control'], [class*='-control']") ?? control;
}

/** The open list's options: the list the control names, else the menu rendered beside it. */
function optionElements(control: HTMLElement): HTMLElement[] {
  const listId = control.getAttribute("aria-controls") ?? control.getAttribute("aria-owns");
  const list = listId ? byId(control, listId) : null;
  const scope = list ?? controlBox(control).parentElement ?? control.ownerDocument;
  return Array.from(scope.querySelectorAll<HTMLElement>(control.matches(LEVER_LOCATION) ? ".dropdown-location" : OPTION))
    .filter(option => isVisible(option) && !option.matches(":disabled, [aria-disabled='true']"));
}

function optionsBusy(control: HTMLElement): boolean {
  const listId = control.getAttribute("aria-controls") ?? control.getAttribute("aria-owns");
  return control.getAttribute("aria-busy") === "true" || Boolean(listId && byId(control, listId)?.getAttribute("aria-busy") === "true");
}

async function waitForOptions(control: HTMLElement, limitMs: number, waitUntilLoaded = false): Promise<HTMLElement[]> {
  for (let waited = 0; waited < limitMs; waited += STEP_MS) {
    const found = optionElements(control);
    if (found.length > 0 && (!waitUntilLoaded || !optionsBusy(control))) return found;
    await pause(STEP_MS);
  }
  return [];
}

// An option that shows its words through a slot has no textContent of its own (SmartRecruiters, 2026-12-11).
const wordsOf = (option: HTMLElement) => option.textContent?.trim() || collapse(textOf(option));
const listText = (options: HTMLElement[]) => options.map(wordsOf).join("|");

/** Types into the list's search box. A lookup answers slowly, and until it does the list on show is the old one. */
export async function searchList(control: HTMLElement, search: string, freshOnly = false): Promise<HTMLElement[]> {
  // A dropdown you can't type into has no search.
  if (control.tagName !== "INPUT" || !search || (control as HTMLInputElement).readOnly) return [];
  const before = listText(optionElements(control));
  typeSearch(control as HTMLInputElement, search);
  if (control.matches(LEVER_LOCATION)) press(control, search.slice(-1), 0);
  for (let waited = 0; waited < SEARCH_WAIT_MS; waited += STEP_MS) {
    const found = optionElements(control);
    if (found.length > 0 && listText(found) !== before && (!freshOnly || !optionsBusy(control))) return found;
    if (found.length && (freshOnly ? !optionsBusy(control) : control.getAttribute("aria-busy") !== "true")
      && found.some(option => wordsOf(option).toLowerCase() === search.trim().toLowerCase())) return found;
    await pause(STEP_MS);
  }
  return freshOnly ? [] : optionElements(control);
}

/** Opens the list and returns its options. The keyboard works even while the side panel has focus, so it goes first.
 * A list that opens empty is a search box, like a city lookup: typing `search` is what brings its options. */
export async function openList(control: HTMLElement, search: string, stillCurrent: () => boolean | Promise<boolean> = () => true,
  waitUntilLoaded = false): Promise<HTMLElement[]> {
  if (!await stillCurrent()) return [];
  control.focus({ preventScroll: true });
  if (control.matches(LEVER_LOCATION)) return searchList(control, search);
  const attempts = [() => press(control, "ArrowDown", 40), () => clickLike(controlBox(control))];
  for (const attempt of attempts) {
    if (!await stillCurrent()) return [];
    attempt();
    const found = await waitForOptions(control, OPEN_WAIT_MS, waitUntilLoaded);
    if (found.length > 0) return found;
    if (control.getAttribute("aria-expanded") === "true") break;
  }
  return await stillCurrent() ? searchList(control, search) : [];
}

export function closeList(control: HTMLElement, clearSearch = true) {
  if (clearSearch && control.tagName === "INPUT" && (control as HTMLInputElement).value) typeSearch(control as HTMLInputElement, "");
  press(control, "Escape", 27);
  if (control.matches(LEVER_LOCATION)) control.blur();
  // Some menus close only when they lose focus, and a page behind the side panel has none to lose (2026-12-11): once
  // the page has drawn after Escape, one still open is told it did. Escape goes first, so a menu that picks its
  // highlighted option on blur is closed before any blur.
  const loseFocus = () => {
    if (control.getAttribute("aria-expanded") !== "true") return;
    control.dispatchEvent(new FocusEvent("blur", { composed: true }));
    control.dispatchEvent(new FocusEvent("focusout", { bubbles: true, composed: true }));
  };
  queueMicrotask(() => {
    if (control.getAttribute("aria-expanded") !== "true") return;
    // Workable's menus close from the search box in their popup, and from nothing sent to the control (2026-12-11).
    const search = popupSearch(control);
    if (!search) return loseFocus();
    press(search, "Escape", 27);
    queueMicrotask(loseFocus);
  });
}

/** The search box in a list's own popup, if it has one. */
function popupSearch(control: HTMLElement): HTMLElement | null {
  const listId = control.getAttribute("aria-controls") ?? control.getAttribute("aria-owns");
  const popup = listId ? byId(control, listId)?.parentElement : null;
  const search = popup?.querySelector<HTMLElement>("input[type='search'], input[placeholder^='Search' i]") ?? null;
  return search === control ? null : search;
}

/** Empties a dropdown the way a person would: with its own clear button, else Backspace in its search box. */
export function clearList(control: HTMLElement) {
  const button = controlBox(control).querySelector<HTMLElement>(CLEAR_BUTTON);
  if (button) clickLike(button);
  else press(control, "Backspace", 8);
}

export const pickOption = clickLike;

/** Whether a dropdown keeps several choices: its list says so, or it shows its picks as chips. */
export function isMultiple(control: HTMLElement): boolean {
  const listId = control.getAttribute("aria-controls") ?? control.getAttribute("aria-owns");
  const list = listId ? byId(control, listId) : null;
  return list?.getAttribute("aria-multiselectable") === "true" || control.getAttribute("aria-multiselectable") === "true"
    || controlBox(control).querySelector("[class*='--is-multi'], [class*='multi-value'], [class*='multiValue']") !== null;
}
