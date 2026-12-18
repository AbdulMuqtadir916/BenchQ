import { accepts } from "./accepts";
import type { ChoiceList, ChoiceRequest, FieldTarget, FieldWrite, FillRequest, FillResult, PickRequest, UndoResult, WriteAttempt, WriteContext } from "../autofill/types";
import { clearList, closeList, isMultiple, openList, pickOption, searchList } from "./choice";
import { fireEvents, pause, setText, focusArrives, typesOnlyWithFocus, typeOnAdp } from "./events";
import { ariaChecked, collapse, isAriaChoice, isOn, isVisible, optionLabel, textOf, uploadBoxes } from "./labels";
import { availableOption, currentAttachment, optionText, readCurrent, sameFieldLabel, type Entry, type Registry } from "./scan";

const SETTLE_MS = 80;
/** How long a site may take to show a file it took (sending it to its server first), looked at this often. */
const FILE_WAIT_MS = 3000;
const FILE_PROGRESS_WAIT_MS = 15_000;
const FILE_STEP_MS = 100;
/** A file BenchQ put on that no input holds and no chip names once the wait is over. */
const FILE_NOT_SHOWN = "The form doesn't show this file. Check it's attached, or attach it again.";
const STALE: FillResult = { status: "stale", current: "" };
const onPageOnly = (current: string): FillResult => ({ status: "failed", current, reason: "Complete this field directly on the employer’s form." });
const PHONE_LIKE = /^\+?[\d\s().-]{7,}$/;
// design.md's focus ring by value: our tokens don't exist on an employer's page.
const RING: Keyframe[] = [
  { outline: "2px solid #4264e9", outlineOffset: "3px" },
  { outline: "2px solid transparent", outlineOffset: "3px" },
];
const RING_MS = 1200;

type Control = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;

/** A field's whole state: its value, which of its choices are checked, what a custom dropdown shows, or an upload's
 * files. */
type Snapshot = { value: string } | { checked: boolean[] } | { choice: string; selections?: string[] } | { files: File[] };

type Filled = {
  scanId: number; entry: Entry; write: FieldWrite; before: Snapshot; after: Snapshot;
  context?: WriteContext; attachmentChip?: HTMLElement | null;
};
type StillCurrent = () => boolean | Promise<boolean>;

const ownedBy = ({ context: owner }: Filled, context?: WriteContext) => !context || (owner?.generation === context.generation
  && owner?.applicationId === context.applicationId && owner?.userId === context.userId);

function setChecked(input: HTMLInputElement, checked: boolean) {
  // An option of a list box that keeps several choices: selected or not, and its list says it changed.
  if (input.tagName === "OPTION") {
    const option = input as unknown as HTMLOptionElement;
    if (option.selected !== checked) {
      option.selected = checked;
      fireEvents(option.closest("select") ?? option);
    }
    return;
  }
  // A styled choice has no `checked` to set: a click is how a person turns it on or off.
  if (isAriaChoice(input)) {
    if (ariaChecked(input) !== checked) pickOption(input);
    return;
  }
  if (input.checked === checked) return;
  if (checked || input.type === "checkbox") {
    input.click();
    return;
  }
  input.checked = false;
  fireEvents(input);
}

/** An upload takes files only as a list the browser made: a DataTransfer's. Its change event is how the site sees it. */
function setFiles(input: HTMLInputElement, files: File[]) {
  const transfer = new DataTransfer();
  files.forEach((file) => transfer.items.add(file));
  input.files = transfer.files;
  fireEvents(input);
}

const fileOf = ({ name, mimeType, data }: FieldWrite & { type: "file" }) =>
  new File([Uint8Array.from(atob(data), (char) => char.charCodeAt(0))], name, { type: mimeType });

/** A site's words for an upload that didn't go through, beside the file's name. */
const UPLOAD_FAILED = /\b(could ?n[o']t|cannot|can't|failed|error|invalid|too (large|big)|not (supported|allowed)|unsupported|try again)\b/i;

/** Why a file wasn't written: the upload no longer takes its kind. */
const UPLOAD_REFUSES_KIND = "This upload doesn't take this kind of file.";

/** A control that takes a file off an upload, by its words or its label: "Remove", "Delete", an ×. */
const REMOVE_CONTROL = /\b(remove|delete|clear|discard)\b|^[×✕✖x]$/i;
const controlWords = (element: HTMLElement) =>
  collapse(`${element.getAttribute("aria-label") ?? ""} ${element.getAttribute("title") ?? ""} ${textOf(element)}`);

const ANY_FILE_NAME = /\S\.(?:pdf|docx?|rtf|odt|txt)\b/i;

/** A file name's letters and digits alone, for a name a site writes its own way: "Priya_Shah_-_Java_Developer.pdf" is
 * "Priya Shah - Java Developer.pdf". */
const lettersOf = (text: string) => text.normalize("NFKD").toLowerCase().replace(/[^a-z0-9]/g, "");
/** A name a chip cuts short: "Priya Shah - Java Dev….pdf". */
const CUT_SHORT = /^(.+?)\s*(?:…|\.{3})\s*(\.[a-z0-9]{2,5})?$/i;

/** Whether a chip's text names the file: whole (perhaps with its size or a "Remove" beside it), with its spaces and
 * dashes written another way, or cut short with an ellipsis. */
export function namesFile(text: string, name: string): boolean {
  if (text.includes(name)) return true;
  const wanted = lettersOf(name);
  if (wanted.length >= 6 && lettersOf(text).includes(wanted)) return true;
  const cut = CUT_SHORT.exec(text.trim());
  if (!cut) return false;
  const head = lettersOf(cut[1]!);
  return head.length >= 8 && wanted.startsWith(head) && (!cut[2] || name.toLowerCase().endsWith(cut[2].toLowerCase()));
}

/** Whether `box` shows a file other than `name`: then it's wider than that file's chip, and its controls may be
 * another file's. */
function showsOtherFile(box: HTMLElement, name: string): boolean {
  const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = collapse(node.textContent ?? "");
    if (ANY_FILE_NAME.test(text) && !namesFile(text, name)) return true;
  }
  return false;
}

/** The elements whose text names a file the page took: the chips it shows for it (the name, perhaps with its size),
 * the name in one piece of text or split over a few inside one element. */
function chipsNamed(name: string): HTMLElement[] {
  const chips: HTMLElement[] = [];
  const fits = (text: string) => text.length <= name.length + 40 && namesFile(text, name);
  // The page's text, the open components' own (an upload drawn in a component shows its chip there) included.
  const look = (root: Node) => {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (node.nodeType === Node.ELEMENT_NODE) {
        const shadow = (node as Element).shadowRoot;
        if (shadow) look(shadow);
        continue;
      }
      const parent = node.parentElement;
      if (!parent || chips.includes(parent)) continue;
      if ((fits(collapse(node.textContent ?? "")) || fits(collapse(parent.textContent ?? ""))) && isVisible(parent)) chips.push(parent);
    }
  };
  if (document.body) look(document.body);
  return chips;
}

/** Which of `chips` shows the file BenchQ put on `uploads`: the one in the nearest box an upload sits in, the way the
 * scan reads an upload's file (07 Q53). Once the page has swapped those uploads out, the only chip with the name. A
 * name alone doesn't say whose file it is, so two chips that can't be told apart are both left. */
function ownChip(uploads: HTMLInputElement[], chips: HTMLElement[]): HTMLElement | null {
  const connected = uploads.filter((upload) => upload.isConnected);
  if (connected.length === 0) return chips.length === 1 ? chips[0]! : null;
  for (const upload of connected) {
    for (const box of uploadBoxes(upload)) {
      const inBox = chips.filter((chip) => box.contains(chip));
      if (inBox.length > 0) return inBox.length === 1 ? inBox[0]! : null;
    }
  }
  return null;
}

function checkTargets(entry: Entry, write: FieldWrite & { type: "check" }) {
  return write.optionIds?.map((id) => entry.options.get(id)) ?? [entry.controls[0]];
}

function apply(entry: Entry, write: FieldWrite) {
  const control = entry.controls[0] as Control;
  if (write.type === "text") setText(control as HTMLInputElement, write.value);
  else if (write.type === "file") setFiles(control as HTMLInputElement, [fileOf(write)]);
  else if (write.type === "check") {
    checkTargets(entry, write).forEach((target) => setChecked(target as HTMLInputElement, write.checked));
  } else if (write.type === "option") {
    const target = entry.options.get(write.optionId);
    if (target?.tagName === "OPTION") {
      (target as HTMLOptionElement).selected = true;
      fireEvents(control);
    } else if (target) setChecked(target as HTMLInputElement, true);
  }
}

/** Clicks again, on the native label it keeps inside, each styled box the write left unchanged: Workable's answer to
 * nothing else (2026-12-11). Only after the first click didn't take, so no box is turned back. */
function clickInnerLabels(entry: Entry, write: FieldWrite): boolean {
  const wanted: [Element | undefined, boolean][] = write.type === "check"
    ? checkTargets(entry, write).map((target) => [target, write.checked])
    : write.type === "option" ? [[entry.options.get(write.optionId), true]] : [];
  let clicked = false;
  for (const [target, on] of wanted) {
    if (!target || !isAriaChoice(target) || ariaChecked(target) === on) continue;
    const label = target.querySelector("input")?.closest("label");
    if (label && target.contains(label)) {
      label.click();
      clicked = true;
    }
  }
  return clicked;
}

/** A form's own mask can reformat a number or put a country code in front of it: it's the same number. */
function samePhone(shown: string, wanted: string, variants: string[] = []) {
  if (!PHONE_LIKE.test(shown)) return false;
  const digits = shown.replace(/\D/g, "");
  return [wanted, ...variants].some(way => {
    if (!PHONE_LIKE.test(way)) return false;
    const expected = way.replace(/\D/g, "");
    return digits === expected || (expected.length === 10 && shown.startsWith("+1") && digits === "1" + expected);
  });
}

/** A dropdown can show less than its option said: "+1" for "United States +1". */
function sameChoice(shown: string, label: string) {
  const clean = (value: string) => collapse(value.normalize("NFC")).toLowerCase();
  if (shown && clean(shown) === clean(label)) return true;
  return /^\+\d{1,4}$/.test(shown) && label.match(/\+\d+/g)?.includes(shown) === true;
}

function sameValue(entry: Entry, shown: string, write: FieldWrite & { type: "text" }) {
  const wanted = write.value.trim();
  if (shown.normalize("NFC") === wanted.normalize("NFC")) return true;
  const { kind, label, autocomplete } = entry.field;
  if (kind === "tel" || /\btel\b/.test(autocomplete) || /\b(?:phone|mobile|telephone|whatsapp)\b/i.test(label))
    return samePhone(shown, wanted, write.also);
  if (kind === "number") return shown !== "" && wanted !== "" && Number.isFinite(Number(shown)) && Number(shown) === Number(wanted);
  if (kind === "date" || /\bdate\b/i.test(label)) {
    const date = /^(\d{1,4})[./-](\d{1,2})[./-](\d{1,4})$/;
    const actual = date.exec(shown), expected = date.exec(wanted);
    return Boolean(actual && expected && actual.slice(1).every((part, i) => part === expected[i + 1]));
  }
  if (/\b(?:salary|rate|amount|compensation|pay)\b/i.test(label)) {
    const amount = /^[+-]?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/;
    return amount.test(shown) && amount.test(wanted) && shown.replace(/,/g, "") === wanted.replace(/,/g, "");
  }
  return /\b(?:state|province|country)\b/i.test(label) && /^[a-z]{2,3}$/i.test(wanted)
    && shown.toUpperCase() === wanted.toUpperCase();
}

/** A scan's native option must still belong to this select and carry the answer the panel reviewed. */
function currentOptions(entry: Entry, write: FieldWrite): boolean {
  const ids = write.type === "option" ? [write.optionId] : write.type === "check" ? write.optionIds : undefined;
  return !ids || ids.every(id => {
    const target = entry.options.get(id);
    if (!target?.isConnected || target.matches(":disabled, [aria-disabled='true']")) return false;
    const expectedLabel = entry.field.options.find(option => option.id === id)?.label;
    if (target instanceof HTMLInputElement) return expectedLabel === optionLabel(target);
    if (isAriaChoice(target)) return expectedLabel === (collapse(target.getAttribute("aria-label") ?? "") || collapse(target.textContent ?? ""));
    if (!(target instanceof HTMLOptionElement)) return false;
    const select = entry.controls[0]!.closest("select");
    return select !== null && target.closest("select") === select && availableOption(target)
      && entry.optionValues?.get(target) === target.value
      && expectedLabel === optionText(target);
  });
}

/** The form fails what the control holds: its own checks (a pattern or a type the value doesn't fit), or the page's,
 * which mark it invalid. */
const isInvalid = (entry: Entry) => {
  const control = entry.controls[0] as HTMLInputElement;
  return control.getAttribute("aria-invalid") === "true" || control.validity?.valid === false;
};

/** A value the form didn't take, or holds but fails, written again the other ways the panel sent with it (#148): only a
 * phone number's row sends them (with and without its code, spaced or not). The page never invents a way of its own,
 * as it can't tell a phone number from a salary: "85000.50" with its point taken out is another amount (#148's review).
 * The first the form takes and passes stays. With none, the value goes back as first written, for the form's verdict. */
async function refit(entry: Entry, write: FieldWrite & { type: "text" }, stillCurrent: StillCurrent): Promise<(FieldWrite & { type: "text" }) | null> {
  const retries = [...new Set(write.also ?? [])].filter((value) => value !== write.value);
  if (retries.length === 0) return write;
  const control = entry.controls[0] as HTMLInputElement;
  let seen = snapshot(entry);
  for (const value of retries) {
    if (!await stillCurrent() || !sameSnapshot(seen, snapshot(entry))) return null;
    setText(control, value);
    await pause(SETTLE_MS);
    seen = snapshot(entry);
    const retry = { ...write, value };
    if (accepted(entry, retry) && !isInvalid(entry)) return retry;
  }
  if (!await stillCurrent() || !sameSnapshot(seen, snapshot(entry))) return null;
  setText(control, write.value);
  await pause(SETTLE_MS);
  return write;
}

function accepted(entry: Entry, write: FieldWrite): boolean {
  const control = entry.controls[0] as HTMLInputElement;
  // A file the site took, then emptied its upload or swapped it for a chip: still on the form while a chip names it
  // (07 Q53).
  if (write.type === "file" && (!control.isConnected || control.files?.[0]?.name !== write.name)) return false;
  if (!entry.controls.every(control => control.isConnected) || !currentOptions(entry, write)) return false;
  if (write.type === "choice") {
    if (sameChoice(readCurrent(entry), write.value)) return true;
    const box = control.closest("[class*='__control'], [class*='-control']");
    const chips = box?.querySelectorAll("[class*='multi-value__label'], [class*='multiValueLabel']");
    return Boolean(chips && Array.from(chips).some(chip => sameChoice(collapse(textOf(chip)), write.value)));
  }
  if (write.type === "file") return control.files?.length === 1 && control.files[0]!.name === write.name;
  if (write.type === "text") {
    return sameValue(entry, readCurrent(entry).trim(), write);
  }
  if (write.type === "check") {
    return checkTargets(entry, write).every((target) => target !== undefined && isOn(target) === write.checked);
  }
  const target = entry.options.get(write.optionId);
  return target?.tagName === "OPTION" ? (target as HTMLOptionElement).selected : isOn(target);
}

/** The form's own verdict on a value: it marked the control invalid, or the browser's checks fail it. A form judges
 * radios and checkboxes as a group, so one control says nothing, and a custom dropdown's search box is empty once
 * picked, so only the form's mark counts there. */
function isFlagged({ controls, field }: Entry): boolean {
  if (field.kind === "radio" || field.kind === "checkbox") return false;
  const control = controls[0] as HTMLInputElement;
  if (control.getAttribute("aria-invalid") === "true") return true;
  return field.kind !== "combobox" && control.validity?.valid === false;
}

/** What the BDE can see of a control: a styled file upload hides its input inside whatever wraps it. */
function visiblePart(control: HTMLElement): HTMLElement {
  let element = control;
  while (!isVisible(element) && element.parentElement) element = element.parentElement;
  return element;
}

function selectionChips(control: HTMLElement): HTMLElement[] {
  const box = control.closest("[class*='__control'], [class*='-control']");
  return [...(box?.querySelectorAll<HTMLElement>("[class*='multi-value__label'], [class*='multiValueLabel']") ?? [])];
}

function choiceSnapshot(entry: Entry, choice = readCurrent(entry)) {
  const chips = selectionChips(entry.controls[0]!);
  return { choice, ...(chips.length || isMultiple(entry.controls[0]!) ? { selections: chips.map(chip => collapse(textOf(chip))) } : {}) };
}

function snapshot(entry: Entry): Snapshot {
  if (entry.field.kind === "combobox") return choiceSnapshot(entry);
  if (entry.controls[0]!.tagName === "OPTION") return { checked: entry.controls.map((option) => isOn(option)) };
  if (isAriaChoice(entry.controls[0]!)) return { checked: entry.controls.map(ariaChecked) };
  const inputs = entry.controls as HTMLInputElement[];
  const first = inputs[0]!;
  if (first.type === "radio" || first.type === "checkbox") return { checked: inputs.map((input) => input.checked) };
  if (first.type === "file") return { files: Array.from(first.files ?? []) };
  return { value: first.hasAttribute("contenteditable") ? (first.textContent ?? "") : first.value };
}

function restore(entry: Entry, saved: { value: string } | { checked: boolean[] } | { files: File[] }) {
  const inputs = entry.controls as HTMLInputElement[];
  if ("files" in saved) {
    setFiles(inputs[0]!, saved.files);
    return;
  }
  if ("checked" in saved) {
    // Unchecking first: a radio's click unchecks its group, and a checked one must end up checked.
    inputs.forEach((input, index) => { if (!saved.checked[index]) setChecked(input, false); });
    inputs.forEach((input, index) => { if (saved.checked[index]) setChecked(input, true); });
    return;
  }
  const control = inputs[0]! as Control;
  if (control.tagName === "SELECT") {
    control.value = saved.value;
    fireEvents(control);
  } else setText(control as HTMLInputElement, saved.value);
}

/** Picks the dropdown's earlier option again, or empties it if it had none. Some dropdowns can't be emptied. */
async function restoreChoice(entry: Entry, label: string, stillCurrent: StillCurrent): Promise<boolean> {
  const control = entry.controls[0]!;
  if (!label) {
    clearList(control);
    await pause(SETTLE_MS);
    return readCurrent(entry) === "";
  }
  const options = (await openList(control, "", stillCurrent)).filter(element => sameChoice(label, collapse(textOf(element))));
  if (!await stillCurrent()) return false;
  if (options.length !== 1) {
    closeList(control);
    return false;
  }
  pickOption(options[0]!);
  await pause(SETTLE_MS);
  return sameChoice(readCurrent(entry), label);
}

/** Restore a chip list by removing only the added selections. Unknown widgets remain for human review. */
async function restoreSelections(entry: Entry, before: Extract<Snapshot, { choice: string }>, stillCurrent: StillCurrent): Promise<boolean> {
  const original = before.selections ?? [];
  const control = entry.controls[0]!;
  let current = choiceSnapshot(entry);
  if (current.choice && !current.selections?.length) return false;
  const initial = current.selections ?? [];
  if (new Set(initial).size !== initial.length || !original.every(value => initial.includes(value))) return false;
  for (const value of initial.filter(item => !original.includes(item))) {
    if (!await stillCurrent() || !sameSnapshot(choiceSnapshot(entry), current)) return false;
    const chip = selectionChips(control).find(element => collapse(textOf(element)) === value);
    const remove = chip?.parentElement?.querySelector<HTMLElement>("[class*='multi-value__remove'], [class*='multiValueRemove']");
    if (!remove || !isVisible(remove)) return false;
    clickWithoutSubmitting(remove);
    await pause(SETTLE_MS);
    const after = choiceSnapshot(entry);
    const expected = current.selections?.filter(item => item !== value) ?? [];
    if (!sameList(after.selections ?? [], expected)) return false;
    current = after;
  }
  return sameList(current.selections ?? [], original) && current.choice === before.choice;
}

const sameList = (left: string[], right: string[]) => left.length === right.length && left.every((value, index) => value === right[index]);

/** How long a fill waits for the BDE to click ADP's form. */
const FOCUS_WAIT_MS = 30_000;
const CLICK_THE_FORM = "ADP takes typing only on its own page: click the form, then Autofill again.";

/** Takes a field back to what it held, whether for undo or after a fill that didn't take. A styled radio can't be
 * turned off by a click, so whether it went back is checked. */
async function putBack(entry: Entry, before: Snapshot, run?: string, stillCurrent: StillCurrent = () => true): Promise<boolean> {
  const current = snapshot(entry);
  if (!await stillCurrent() || !sameSnapshot(snapshot(entry), current)) return false;
  if ("choice" in before) return before.selections ? restoreSelections(entry, before, stillCurrent) : restoreChoice(entry, before.choice, stillCurrent);
  // ADP drops a value set without typing: the old one is typed back once its page has the focus, and only a field that
  // holds it again counts as put back (CodeRabbit's review of cf130dea).
  const control = entry.controls[0] as HTMLInputElement;
  if ("value" in before && typesOnlyWithFocus(control)) {
    const url = control.ownerDocument.URL;
    if (!(await focusArrives(control.ownerDocument, FOCUS_WAIT_MS, run))) return false;
    if (!await stillCurrent() || !control.isConnected || control.ownerDocument.URL !== url || !sameSnapshot(snapshot(entry), current)) return false;
    typeOnAdp(control, before.value);
    await pause(SETTLE_MS);
    return control.value === before.value;
  }
  restore(entry, before);
  if (isAriaChoice(entry.controls[0]!)) await pause(SETTLE_MS);
  return sameSnapshot(snapshot(entry), before);
}

/** File identity is observable on a native input. A same-name replacement is not a file BenchQ owns. */
const sameSnapshot = (left: Snapshot, right: Snapshot) => "files" in left || "files" in right
  ? "files" in left && "files" in right && left.files.length === right.files.length && left.files.every((file, i) => file === right.files[i])
  : JSON.stringify(left) === JSON.stringify(right);

function listed(entry: Entry, found: HTMLElement[]): ChoiceList {
  entry.options = new Map(found.map((element, index) => [`c${index}`, element]));
  if (found.length === 0) return { status: "empty" };
  const options = found.map((element, index) => ({ id: `c${index}`, label: collapse(textOf(element)) }));
  return isMultiple(entry.controls[0]!) ? { status: "open", options, multiple: true } : { status: "open", options };
}

/** Writes one field at a time for the panel. Prior values stay here in the page, so undo ends with the page and
 * nothing the BDE typed leaves it. */
function clickWithoutSubmitting(control: HTMLElement) {
  const form = control instanceof HTMLButtonElement ? control.form : null;
  const preventSubmit = (event: Event) => event.preventDefault();
  form?.addEventListener("submit", preventSubmit, true);
  try {
    control.click();
  } finally {
    form?.removeEventListener("submit", preventSubmit, true);
  }
}

export function createFiller(registry: () => Registry | null, canWrite: (context: WriteContext) => Promise<boolean> = async () => true) {
  let filled: Filled[] = [];
  // Keep recent runs across rescans. A value of -1 means a mutation is in flight or its readback failed.
  const attempted = new Map<string, Map<string, number>>();
  const beginWrite = (attempt?: WriteAttempt): boolean => {
    if (!attempt) return true;
    let fields = attempted.get(attempt.run);
    if (!fields) {
      fields = new Map();
      attempted.set(attempt.run, fields);
      if (attempted.size > 8) attempted.delete(attempted.keys().next().value!);
    }
    if ((fields.get(attempt.field) ?? 0) !== attempt.step) return false;
    fields.set(attempt.field, -1);
    return true;
  };
  const alreadyAttempted = (current: string): FillResult => ({
    status: "failed", current, reason: "BenchQ already attempted this field in this Autofill run.",
  });
  // A search box may temporarily show our query instead of its saved selection.
  const menus = new WeakMap<Entry, { current: string; shown: string; labels: Map<string, string>; matchingId?: string; routingProbe?: boolean }>();

  function fileChip(entry: Entry, name: string) {
    return ownChip([entry.controls[0] as HTMLInputElement],
      chipsNamed(name).filter(chip => !UPLOAD_FAILED.test(textOf(chip).split(name).join(" "))));
  }

  function ownedChip(item: Filled): HTMLElement | null {
    if (item.write.type !== "file" || !item.attachmentChip) return null;
    return fileChip(item.entry, item.write.name) === item.attachmentChip ? item.attachmentChip : null;
  }

  async function removeChip(chip: HTMLElement, name: string): Promise<boolean> {
    for (let box: HTMLElement | null = chip, depth = 0; box && depth < 4; depth += 1, box = box.parentElement) {
      if (showsOtherFile(box, name)) break;
      const controls = Array.from(box.querySelectorAll<HTMLElement>("button, a, [role='button']"))
        .filter(element => isVisible(element) && !element.matches(":disabled") && REMOVE_CONTROL.test(controlWords(element)));
      if (controls.length > 1) return false;
      if (controls.length === 0) continue;
      clickWithoutSubmitting(controls[0]!);
      for (let waited = 0; waited < FILE_WAIT_MS; waited += FILE_STEP_MS) {
        if (!chip.isConnected || !isVisible(chip) || !namesFile(textOf(chip), name)) return true;
        await pause(FILE_STEP_MS);
      }
      return false;
    }
    return false;
  }

  function liveEntry(scanId: number, fieldId: string): Entry | null {
    const scan = registry();
    const entry = scan?.scanId === scanId ? scan.entries.get(fieldId) : undefined;
    return entry && entry.controls.every(control => control.isConnected && !control.matches(":disabled, [aria-disabled='true']"))
      && sameFieldLabel(entry) ? entry : null;
  }

  async function listChoices({ scanId, fieldId, current, search, searchFirst, routingProbe, context }: ChoiceRequest, opening: boolean): Promise<ChoiceList> {
    if (context && !await canWrite(context)) return { status: "stale" };
    const entry = liveEntry(scanId, fieldId);
    if (!entry) return { status: "stale" };
    if (entry.field.requiresOnPage) return { status: "changed" };
    const before = readCurrent(entry);
    const previous = menus.get(entry);
    if (opening ? before !== current : !previous || previous.current !== current || before !== previous.shown
      || previous.matchingId !== context?.matchingId) return { status: "changed" };
    const control = entry.controls[0]!;
    if (routingProbe && (previous || control.getAttribute("aria-expanded") === "true")) return { status: "changed" };
    const root = control.getRootNode();
    const previousFocus = routingProbe && (root instanceof Document || root instanceof ShadowRoot) ? root.activeElement : undefined;
    const menu = { current, shown: before, labels: new Map<string, string>(), matchingId: context?.matchingId, routingProbe };
    menus.set(entry, menu);
    const stillLive = () => liveEntry(scanId, fieldId) === entry && menus.get(entry) === menu;
    try {
      const found = opening
        ? await openList(control, search, async () => (!context || await canWrite(context)) && stillLive() && readCurrent(entry) === before, routingProbe)
        : await searchList(control, search, searchFirst);
      if (!stillLive()) return { status: "stale" };
      menu.shown = readCurrent(entry);
      if (menu.shown !== before && !(control instanceof HTMLInputElement && search && control.value === search)) {
        if (!routingProbe) menus.delete(entry);
        return { status: "changed" };
      }
      const list = listed(entry, found);
      if (list.status === "open") menu.labels = new Map(list.options.map(option => [option.id, option.label]));
      return list;
    } finally {
      // A menu can invalidate the scan it came from. Close the control we actually opened, even after a rescan.
      if (routingProbe && menus.get(entry) === menu) {
        menus.delete(entry);
        if (control.isConnected) {
          closeList(control, Boolean(search && control instanceof HTMLInputElement && control.value === search));
          if ((root instanceof Document || root instanceof ShadowRoot) && root.activeElement === control) {
            if (previousFocus instanceof HTMLElement && previousFocus.isConnected && previousFocus !== control.ownerDocument.body) {
              previousFocus.focus({ preventScroll: true });
            } else control.blur();
          }
        }
      }
    }
  }

  return {
    async fill({ scanId, fieldId, write, current, runId, context, attempt }: FillRequest): Promise<FillResult> {
      const entry = liveEntry(scanId, fieldId);
      if (entry?.attachment) return STALE;
      if (!entry) return STALE;
      const present = readCurrent(entry);
      if (entry.field.requiresOnPage) return onPageOnly(present);
      if (present !== current) return { status: "changed", current: present };
      // ADP keeps only what is typed while its page has the focus, which a click on BenchQ's panel takes. The fill waits
      // for the BDE's click on the form, inside this fill, so what it types is checked, kept for Undo or taken back here.
      const control = entry.controls[0]!;
      if (write.type === "text" && typesOnlyWithFocus(control)) {
        const url = control.ownerDocument.URL;
        if (!(await focusArrives(control.ownerDocument, FOCUS_WAIT_MS, runId))) {
          return { status: "failed", current: present, reason: CLICK_THE_FORM };
        }
        if (url !== control.ownerDocument.URL) return STALE;
      }
      if (context && !await canWrite(context)) return STALE;
      // The wait can outlast its scan: a disconnect, another candidate or a rescan replaces it, and nothing is written
      // then (Abdul's review of cf130dea).
      if (liveEntry(scanId, fieldId) !== entry) return STALE;
      if (readCurrent(entry) !== present) return { status: "changed", current: readCurrent(entry) };
      if (!currentOptions(entry, write)) return STALE;
      // The page can change what an upload takes after the scan: a file it won't take now isn't written.
      if (write.type === "file" && !accepts((entry.controls[0] as HTMLInputElement).accept, write.mimeType, write.name)) {
        return { status: "failed", current: present, reason: UPLOAD_REFUSES_KIND };
      }
      const before = snapshot(entry);
      const existingChip = write.type === "file" ? fileChip(entry, write.name) : null;
      const uploadGroup = write.type === "file" ? control.closest("[role='group'], fieldset") : null;
      const uploadScope = uploadGroup?.querySelectorAll("input[type='file']").length === 1 ? uploadGroup : null;
      if (!beginWrite(attempt)) return alreadyAttempted(present);
      apply(entry, write);
      await pause(SETTLE_MS);
      if (clickInnerLabels(entry, write)) await pause(SETTLE_MS);
      const stillLive = () => liveEntry(scanId, fieldId) === entry;
      const stillCurrent = async () => (!context || await canWrite(context)) && stillLive();
      // A file is on the form while an input holds it or a chip names it (07 Q53). Many sites empty their upload, or
      // draw a new one, as they take the file, and send it to their server before they show it: its chip is waited
      // for, and a file never seen isn't taken back (the site may still have it). An upload that kept another file
      // didn't take this one, and gets its own back.
      if (write.type === "file") {
        const control = entry.controls[0] as HTMLInputElement;
        const held = () => control.files?.[0]?.name ?? "";
        const isShown = () => {
          // Greenhouse detaches the input during its upload request. Its old FileList is not evidence of an attachment.
          if (control.isConnected && held() === write.name) return true;
          const chip = fileChip(entry, write.name);
          return chip !== null && chip !== existingChip;
        };
        const isUploading = () => Boolean(uploadScope?.isConnected &&
          [...uploadScope.querySelectorAll("progress, [role='progressbar']")].some(isVisible));
        if (control.isConnected && held() && held() !== write.name && !isShown()) {
          await putBack(entry, before, runId, stillCurrent);
          return { status: "failed", current: readCurrent(entry) };
        }
        for (let waited = 0; !isShown() && (waited < FILE_WAIT_MS || (waited < FILE_PROGRESS_WAIT_MS && isUploading())); waited += FILE_STEP_MS) {
          await pause(FILE_STEP_MS);
        }
        if (!isShown()) return { status: "failed", current: readCurrent(entry), reason: FILE_NOT_SHOWN };
        filled.push({ scanId, entry, write, before, after: snapshot(entry), context, attachmentChip: fileChip(entry, write.name) });
        return { status: "filled", current: write.name };
      }
      if (!stillLive() || !currentOptions(entry, write)) return STALE;
      const isRefused = write.type === "text" && (!accepted(entry, write) || isInvalid(entry));
      const written = write.type === "text" && isRefused && !attempt ? await refit(entry, write, stillCurrent) : write;
      if (!written || !await stillCurrent()) return STALE;
      if (!accepted(entry, written) || (attempt && isRefused)) {
        await putBack(entry, before, runId, stillCurrent);
        return { status: "failed", current: readCurrent(entry) };
      }
      filled.push({ scanId, entry, write: written, before, after: snapshot(entry), context });
      return { status: "filled", current: readCurrent(entry) };
    },

    /** Opens a custom dropdown and lists what it offers, for the panel to match the answer against. */
    openChoices(request: ChoiceRequest): Promise<ChoiceList> {
      return listChoices(request, true);
    },

    searchChoices(request: ChoiceRequest): Promise<ChoiceList> {
      return listChoices(request, false);
    },

    async pickChoice({ scanId, fieldId, optionId, current, context, attempt }: PickRequest): Promise<FillResult> {
      if (context && !await canWrite(context)) return STALE;
      const entry = liveEntry(scanId, fieldId);
      if (entry?.field.requiresOnPage) return onPageOnly(readCurrent(entry));
      const option = entry?.options.get(optionId);
      const menu = entry && menus.get(entry);
      if (!entry || !menu || menu.matchingId !== context?.matchingId
        || !option?.isConnected || !isVisible(option) || option.matches(":disabled, [aria-disabled='true']")) return STALE;
      if (current !== menu.current || readCurrent(entry) !== menu.shown) return { status: "changed", current: readCurrent(entry) };
      const label = collapse(textOf(option));
      if (label !== menu.labels.get(optionId)) return STALE;
      const before = choiceSnapshot(entry, current);
      const write: FieldWrite = { type: "choice", value: label };
      if (!beginWrite(attempt)) {
        menus.delete(entry);
        closeList(entry.controls[0]!, menu.shown !== current);
        return alreadyAttempted(current);
      }
      menus.delete(entry);
      pickOption(option);
      await pause(SETTLE_MS);
      const stillCurrent = async () => (!context || await canWrite(context)) && liveEntry(scanId, fieldId) === entry;
      if (!await stillCurrent()) return STALE;
      // An ignored click can leave exactly the searched-for label in the search box.
      const control = entry.controls[0]!;
      const stillSearching = control instanceof HTMLInputElement && control.value !== "" && control.value === menu.shown
        && option.isConnected && isVisible(option) && control.getAttribute("aria-expanded") !== "false";
      if (stillSearching || !accepted(entry, write)) {
        closeList(entry.controls[0]!);
        if (!sameSnapshot(snapshot(entry), before)) await putBack(entry, before, undefined, stillCurrent);
        return { status: "failed", current: readCurrent(entry) };
      }
      filled.push({ scanId, entry, write, before, after: snapshot(entry), context });
      if (attempt) attempted.get(attempt.run)?.set(attempt.field, attempt.step + 1);
      return { status: "filled", current: readCurrent(entry) };
    },

    async closeChoices({ scanId, fieldId, routingProbe, context }: ChoiceRequest) {
      // Even after Stop, the opener may close its own menu while this application is still connected.
      if (context && !await canWrite(context.matchingId
        ? { generation: context.generation, applicationId: context.applicationId, userId: context.userId } : context)) return false;
      const entry = liveEntry(scanId, fieldId);
      const menu = entry && menus.get(entry);
      if (entry && menu && menu.matchingId === context?.matchingId && Boolean(menu.routingProbe) === Boolean(routingProbe)) {
        menus.delete(entry);
        closeList(entry.controls[0]!, readCurrent(entry) === menu.shown && menu.shown !== menu.current);
      }
      return true;
    },

    async rollbackChoices({ scanId, fieldId, context, current, picked }: ChoiceRequest & { picked: number }): Promise<boolean> {
      if (context && !await canWrite(context)) return false;
      const entry = liveEntry(scanId, fieldId);
      if (!entry || picked < 1) return false;
      const picks = filled.filter(item => ownedBy(item, context) && item.entry === entry && item.write.type === "choice").slice(-picked);
      const first = picks[0];
      const last = picks.at(-1);
      if (picks.length !== picked || !first || !last || !("choice" in first.before) || first.before.choice !== current
        || !sameSnapshot(snapshot(entry), last.after)) return false;
      const stillCurrent = async () => (!context || await canWrite(context)) && liveEntry(scanId, fieldId) === entry;
      const restored = await putBack(entry, first.before, undefined, stillCurrent);
      if (restored) filled = filled.filter(item => !picks.includes(item));
      return restored;
    },

    /** A check once the whole run has settled: some pages reset a field when a later one changes. Only this run's
     * fills count: field ids restart with every scan, and an older fill may be one the BDE has since edited. */
    rejected(scanId: number, fieldIds: string[]): string[] {
      const wanted = new Set(fieldIds);
      const late = filled.filter(({ scanId: id, entry, write }) => id === scanId && wanted.has(entry.field.id)
        && (write.type === "file" ? !fileChip(entry, write.name) && !accepted(entry, write) : !accepted(entry, write)));
      filled = filled.filter((item) => !late.includes(item));
      return late.map(({ entry }) => entry.field.id);
    },

    /** Fields the form flagged once the run settled. Their values go back, so nothing it refused stays on the form. */
    async flagged(scanId: number, fieldIds: string[], context?: WriteContext): Promise<string[]> {
      const wanted = new Set(fieldIds);
      const found = filled.filter(item => ownedBy(item, context)).filter(({ scanId: id, entry, write }) => id === scanId && wanted.has(entry.field.id)
        && isFlagged(entry) && !(write.type === "file" && fileChip(entry, write.name)));
      filled = filled.filter((item) => !found.includes(item));
      for (const { entry, before, after } of found) {
        const stillCurrent = async () => (!context || await canWrite(context)) && liveEntry(scanId, entry.field.id) === entry;
        if (sameSnapshot(snapshot(entry), after)) await putBack(entry, before, undefined, stillCurrent);
      }
      return found.map(({ entry }) => entry.field.id);
    },

    /** Brings a field into view for a row the BDE clicked. The ring is an animation, so nothing stays on the form. */
    focusField({ scanId, fieldId }: FieldTarget): boolean {
      const entry = liveEntry(scanId, fieldId);
      if (!entry) return false;
      const control = entry.controls[0]!;
      const target = visiblePart(control);
      target.scrollIntoView({ block: "center" });
      target.animate(RING, RING_MS);
      control.focus({ preventScroll: true });
      return true;
    },

    /** Whether the page shows the chip of a file this frame attached as `name`: the site took it and shows it in place of
     * its upload (07 Q53). Its chip, beside the upload it went to (as removeFile finds it), never a message that merely
     * names it ("Could not upload …"). */
    showsFile(name: string): boolean {
      return filled.some(item => item.write.type === "file" && item.write.name === name && ownedChip(item) !== null);
    },

    async removeFile(name: string, context?: WriteContext): Promise<boolean> {
      if (context && !await canWrite(context)) return false;
      const matching = filled.filter(item => ownedBy(item, context) && item.write.type === "file" && item.write.name === name);
      const chips = new Set(matching.map(ownedChip).filter((chip): chip is HTMLElement => chip !== null));
      const [chip] = chips;
      if (chips.size > 1) return false;
      if (chip) {
        if (!await removeChip(chip, name)) return false;
      } else {
        const last = matching.at(-1);
        if (!last || !last.entry.controls[0]!.isConnected || !sameSnapshot(snapshot(last.entry), last.after)
          || !("files" in last.after) || last.after.files.length === 0) return false;
        if (!await putBack(last.entry, last.before, undefined, () => !context || canWrite(context))
          || !sameSnapshot(snapshot(last.entry), last.before)) return false;
      }
      filled = filled.filter(item => !matching.includes(item));
      return true;
    },

    async removeAttachment({ scanId, fieldId, name, context }: FieldTarget & { name: string; context?: WriteContext }): Promise<boolean> {
      if (context && !await canWrite(context)) return false;
      const entry = liveEntry(scanId, fieldId);
      const input = entry?.controls[0];
      if (entry && input instanceof HTMLInputElement && input.type === "file") {
        if (input.files?.length !== 1 || input.files[0]?.name !== name || input.files[0] !== entry.filesAtScan?.[0]) return false;
        input.value = "";
        fireEvents(input);
        await pause(SETTLE_MS);
        return input.isConnected && readCurrent(entry) === "";
      }
      const filename = entry && currentAttachment(entry, name);
      if (!entry || !filename) return false;
      const control = entry.controls[0]!;
      clickWithoutSubmitting(control);
      for (let waited = 0; waited < FILE_WAIT_MS; waited += FILE_STEP_MS) {
        if (!filename.isConnected || !isVisible(filename) || readCurrent(entry) !== name) return true;
        await pause(FILE_STEP_MS);
      }
      return false;
    },

    /** Takes back BenchQ's fills of one field, as Undo would, while it still holds what BenchQ last put there: another
     * résumé picked later doesn't answer it, and its value mustn't stay behind. False when the BDE has changed it since,
     * or BenchQ never filled it. */
    async takeBack({ scanId, fieldId, context }: FieldTarget & { context?: WriteContext }): Promise<boolean> {
      if (context && !await canWrite(context)) return false;
      const entry = liveEntry(scanId, fieldId);
      if (!entry) return false;
      const mine = filled.filter((item) => ownedBy(item, context) && item.entry.controls[0] === entry.controls[0]);
      const [first] = mine;
      if (!first || !sameSnapshot(snapshot(entry), mine.at(-1)!.after)) return false;
      const restored = await putBack(entry, first.before, undefined, async () =>
        (!context || await canWrite(context)) && liveEntry(scanId, fieldId) === entry);
      if (restored) filled = filled.filter((item) => !mine.includes(item));
      return restored;
    },

    async undo(context?: WriteContext): Promise<UndoResult> {
      const result: UndoResult = { restored: 0, kept: 0, skipped: 0 };
      if (context && !await canWrite(context)) return result;
      // One undo stops waiting for ADP's form once nobody clicks it, as one Autofill run does.
      const run = `undo-${Date.now()}`;
      for (const item of [...filled].reverse()) {
        if (!ownedBy(item, context)) continue;
        if (context && !await canWrite(context)) break;
        const { entry, write, before, after } = item;
        const untouched = entry.controls.every((control) => control.isConnected) && sameSnapshot(snapshot(entry), after);
        const chip = write.type === "file" && ownedChip(item);
        if (chip && write.type === "file" && (untouched || !entry.controls[0]!.isConnected)) {
          const removed = await removeChip(chip, write.name);
          if (removed && "files" in before && before.files.length === 0) result.restored += 1;
          else result.skipped += 1;
          filled = filled.filter(other => other !== item);
          continue;
        }
        if (!untouched) result.kept += 1;
        else if (await putBack(entry, before, run, async () =>
          (!context || await canWrite(context)) && sameFieldLabel(entry))) result.restored += 1;
        else result.skipped += 1;
        filled = filled.filter(other => other !== item);
      }
      return result;
    },

    undoCount: () => filled.length,
  };
}
