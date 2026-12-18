import { agreeingOption } from "./form-defaults";
import { locationOption, LOCATION_NOT_FOUND, noticeOptionFor, optionFor, otherSchoolOption, pickOneReason, schoolOption, usStateCode } from "./options";
import { isJobLink } from "./job-link";
import { racePartsFor } from "./race";
import { canonical } from "./text";
import type {
  ChoiceList, ChoiceRequest, FieldOption, FieldTarget, FillRequest, FillResult, FrameRead, FrameScan, PageApi, PageJob, PageSignals, TabField,
  UndoResult,
 WriteContext,} from "./types";

/** The side panel's calls into a tab's page script. Each runs in the frames it names and returns their answers. */

const PAGE_SCRIPT = "page.js";
const STALE: FillResult = { status: "stale", current: "" };

export type TabScan = {
  fields: TabField[];
  scanIds: Map<number, number>;
  signals: PageSignals | null;
  unreadableFrames: number;
  unreadableApplicationFrames?: number;
  /** The top frame's page load (`FrameScan.loadId`), when it says. */
  loadId?: string | null;
};

/** Every field's value now, by `frameId:fieldId`. `moved`: the page no longer matches its last scan. */
export type TabRead = { values: Map<string, string>; moved: boolean; required?: Map<string, boolean>; hasExpiredNotice?: boolean };

type PageMethod = Exclude<keyof PageApi, "version">;

const MAIN_FRAME = 0;

/** Runs inside the page, from its source text alone, so it can't use anything from this module. A failure comes back
 * as a value, so the panel sees the reason whichever frame it came from. */
async function callPage(method: PageMethod, args: unknown[]) {
  const page = (globalThis as { __benchqAutofill?: Record<string, (...args: unknown[]) => unknown> }).__benchqAutofill;
  if (!page) return null;
  try {
    return await page[method]!(...args);
  } catch (error) {
    return { pageError: String(error) };
  }
}

const pageError = (result: unknown) => (result as { pageError?: string } | null | undefined)?.pageError;

/** Each frame's answer. A frame that fails is left out, unless it's the page itself. */
async function inFrames<T>(target: InjectionTarget, method: PageMethod, args: unknown[]) {
  const results = await chrome.scripting.executeScript({ target, func: callPage, args: [method, args] });
  const failed = results.find(({ frameId, result }) => frameId === MAIN_FRAME && pageError(result));
  if (failed) throw new Error(pageError(failed.result));
  return results.flatMap(({ frameId, result }) => (result === null || result === undefined || pageError(result)
    ? [] : [{ frameId, result: result as T }]));
}

/** Unreadable frames which could contain application fields. Measurement and challenge widgets aren't forms. */
async function unreadable(tabId: number, answers: { frameId: number }[]) {
  const frames = await chrome.webNavigation.getAllFrames({ tabId });
  const answered = new Set(answers.map(({ frameId }) => frameId));
  const missing = (frames ?? []).filter(({ frameId, url }) => /^https?:/.test(url) && !answered.has(frameId)).map(({ url }) => new URL(url))
    .filter(({ hostname, pathname }) => !/(?:^|\.)(?:googletagmanager\.com|google-analytics\.com|doubleclick\.net|hcaptcha\.com|recaptcha\.net)$/.test(hostname)
      && !(hostname === "www.google.com" && pathname.startsWith("/recaptcha/")) && hostname !== "challenges.cloudflare.com");
  return {
    unreadableFrames: missing.length,
    unreadableApplicationFrames: missing.filter(url => isJobLink(url.href) || /(?:^|\/)(?:apply|applications?)(?:[\/_-]|$)/i.test(url.pathname)).length,
  };
}

export async function scanTab(tabId: number): Promise<TabScan> {
  await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, files: [PAGE_SCRIPT] });
  const scans = await inFrames<FrameScan>({ tabId, allFrames: true }, "scan", []);
  return {
    fields: scans.flatMap(({ frameId, result }) => result.fields.map((field) => ({
      ...field, frameId, pageUrl: result.url, ...(field.isAttachmentChip || field.isUploading ? { isGone: true } : {}),
    }))),
    scanIds: new Map(scans.map(({ frameId, result }) => [frameId, result.scanId])),
    signals: scans.find(({ result }) => result.signals)?.result.signals ?? null,
    ...await unreadable(tabId, scans),
    loadId: scans.find(({ frameId }) => frameId === MAIN_FRAME)?.result.loadId ?? null,
  };
}

/** Clicks the form's "Add another" for a kind of history entry (#132) in the frame that has one: whether one was found. */
export async function addEntryIn(tabId: number, kind: "education" | "work", shouldStop: ShouldStop = NEVER, context?: WriteContext, onlyFrame?: number): Promise<boolean> {
  const frames = (await chrome.webNavigation.getAllFrames({ tabId })) ?? [];
  for (const { frameId } of frames.length > 0 ? frames : [{ frameId: MAIN_FRAME }]) {
    if (onlyFrame !== undefined && frameId !== onlyFrame) continue;
    // Each frame's Add is a click on the page: asked again before each one (PR #140's review).
    if (shouldStop()) return false;
    const [found] = await inFrames<boolean>({ tabId, frameIds: [frameId] }, "addEntry", [kind, context]).catch(() => []);
    if (found?.result === true) return true;
  }
  return false;
}

/** The job shown in the tab's top page or a verified BenchQ preview frame. */
export async function readJobPage(tabId: number, frameId = MAIN_FRAME, force = false): Promise<PageJob | null> {
  const target = { tabId, frameIds: [frameId] };
  await chrome.scripting.executeScript({ target, files: [PAGE_SCRIPT] });
  const [found] = await inFrames<PageJob>(target, "readJobForSave", [force]);
  const page = found?.result ?? null;
  if (frameId !== MAIN_FRAME || !page?.jobFrame) return page;
  const framed = await readFramedJob(tabId, page.jobFrame).catch(() => null);
  if (framed?.isJobPage) return withFramedJob(page, framed);
  return framed?.isExpired ? { ...page, isExpired: true } : page;
}

/** The job in a careers page's frame (its Greenhouse embed), once that frame has loaded. */
async function readFramedJob(tabId: number, address: string): Promise<PageJob | null> {
  const wanted = new URL(address);
  const frames = (await chrome.webNavigation.getAllFrames({ tabId })) ?? [];
  const frame = frames.find(({ frameId, url }) => {
    if (frameId === MAIN_FRAME || !url.startsWith("https://")) return false;
    const link = new URL(url);
    return link.origin === wanted.origin && link.pathname === wanted.pathname;
  });
  if (!frame) return null;
  const target = { tabId, frameIds: [frame.frameId] };
  await chrome.scripting.executeScript({ target, files: [PAGE_SCRIPT] });
  const [read] = await inFrames<PageJob>(target, "readJobForSave", [true]);
  return read?.result ?? null;
}

/** A careers page's job read from its frame: the frame's title, place and facts, the longer of the two descriptions,
 * and the page's own link, codes, company and logo (the frame's host is the job board's, not the employer's). */
export function withFramedJob(page: PageJob, framed: PageJob): PageJob {
  // What a reading states, less the keys left out: the frame's own address is its embed form's, never the job's link.
  const stated = (job: PageJob, ...left: (keyof PageJob)[]) => Object.fromEntries(Object.entries(job).filter(([key, value]) =>
    !left.includes(key as keyof PageJob) && value !== null && value !== undefined && value !== ""
    && !(Array.isArray(value) && value.length === 0)));
  const logoUrl = page.logoUrl || framed.logoUrl;
  return {
    ...stated(page, "jobFrame"), ...stated(framed, "url", "postingUrl", "links", "jobFrame", "logoUrl", "company"), isJobPage: true,
    title: framed.title || page.title,
    company: page.company || framed.company,
    ...(logoUrl && { logoUrl }),
    description: framed.description.length >= page.description.length ? framed.description : page.description,
    location: framed.location ?? page.location,
    ids: [...new Set([...(page.ids ?? []), ...(framed.ids ?? [])])],
  } as PageJob;
}

export async function readLinkedInPreview(tabId: number, frameId: number): Promise<ReturnType<PageApi["readLinkedInDescription"]>> {
  const target = { tabId, frameIds: [frameId] };
  await chrome.scripting.executeScript({ target, files: [PAGE_SCRIPT] });
  const [found] = await inFrames<NonNullable<ReturnType<PageApi["readLinkedInDescription"]>>>(target, "readLinkedInDescription", []);
  return found?.result ?? null;
}

/** A light look at a scanned tab, between scans. A frame that came, went or scanned again means the form has moved on. */
export async function readTab(tabId: number, { scanIds, unreadableFrames, unreadableApplicationFrames }: Pick<TabScan, "scanIds" | "unreadableFrames" | "unreadableApplicationFrames">): Promise<TabRead> {
  const reads = await inFrames<FrameRead>({ tabId, allFrames: true }, "read", []);
  const missing = await unreadable(tabId, reads);
  const isScanned = ({ frameId, result }: { frameId: number; result: FrameRead }) => !result.moved && result.scanId === scanIds.get(frameId);
  return {
    values: new Map(reads.flatMap(({ frameId, result }) => Object.entries(result.values).map(([id, value]) => [`${frameId}:${id}`, value]))),
    required: new Map(reads.flatMap(({ frameId, result }) => Object.entries(result.required ?? {}).map(([id, complete]) => [`${frameId}:${id}`, complete]))),
    hasExpiredNotice: reads.some(({ frameId, result }) => frameId === MAIN_FRAME && result.hasExpiredNotice === true),
    moved: reads.length !== scanIds.size || !reads.every(isScanned) || missing.unreadableFrames !== unreadableFrames
      || missing.unreadableApplicationFrames !== (unreadableApplicationFrames ?? 0),
  };
}

export async function fillField(tabId: number, frameId: number, request: FillRequest): Promise<FillResult> {
  const [answer] = await inFrames<FillResult>({ tabId, frameIds: [frameId] }, "fill", [request]);
  return answer?.result ?? STALE;
}

/** The parts of an answer a dropdown that keeps several choices gets one by one: "South Asian, White". */
const PARTS = /\s*(?:[,;]|\band\b)\s*/;

type Target = { tabId: number; frameIds: number[] };

/** Asked before each later step of a write that takes several (open, search, pick; one frame after another): true stops
 * it there. The panel's hold, when the tab moved on to another job: a page that changes in place keeps its form and its
 * scan, so the page's own stale check doesn't catch it (PR #140's review). */
export type ShouldStop = () => boolean;
const NEVER: ShouldStop = () => false;

const askList = async (target: Target, method: "openChoices" | "searchChoices", request: ChoiceRequest) =>
  (await inFrames<ChoiceList>(target, method, [request]))[0]?.result;

/** A write stopped part way: an open list closes again, untouched, and the run treats it as a page that moved on. */
async function stopIn(target: Target, request: ChoiceRequest): Promise<FillResult> {
  await inFrames<boolean>(target, "closeChoices", [request]).catch(() => []);
  return STALE;
}

/** Picks the option with this wording: the list opens, or is searched for it when it shows only some options. */
async function pickByLabel(target: Target, request: ChoiceRequest, label: string, shouldStop: ShouldStop = NEVER): Promise<FillResult> {
  const list = await askList(target, "openChoices", request);
  if (!list || list.status === "stale") return STALE;
  if (list.status === "changed") return { status: "changed", current: "" };
  if (shouldStop()) return stopIn(target, request);
  let option = list.status === "open" ? list.options.find((item) => item.label === label) : undefined;
  if (!option && list.status === "open") {
    const searched = await askList(target, "searchChoices", { ...request, search: label });
    option = searched?.status === "open" ? searched.options.find((item) => item.label === label) : undefined;
  }
  if (!option) {
    await inFrames<boolean>(target, "closeChoices", [request]);
    return { status: "no-match", current: "" };
  }
  if (shouldStop()) return stopIn(target, request);
  const [picked] = await inFrames<FillResult>(target, "pickChoice", [{ ...request, optionId: option.id }]);
  return picked?.result ?? STALE;
}

/** A dropdown that keeps several choices gets each part of the answer, all of them or none: every part has to find its
 * option before anything is picked. */
async function pickEach(target: Target, request: ChoiceRequest, options: FieldOption[], parts: string[], shouldStop: ShouldStop = NEVER): Promise<FillResult> {
  const labels: string[] = [];
  for (const part of parts) {
    if (shouldStop()) return stopIn(target, request);
    let shown = options;
    let optionId = optionFor(part, shown);
    if (!optionId) {
      const searched = await askList(target, "searchChoices", { ...request, search: part });
      shown = searched?.status === "open" ? searched.options : [];
      optionId = optionFor(part, shown);
    }
    const label = shown.find(({ id }) => id === optionId)?.label;
    if (!label) {
      await inFrames<boolean>(target, "closeChoices", [request]);
      return { status: "no-match", current: "" };
    }
    labels.push(label);
  }
  await inFrames<boolean>(target, "closeChoices", [request]);
  let result: FillResult = { status: "filled", current: request.current };
  let picked = 0;
  const rollback = async (failure: FillResult) => {
    if (!picked || shouldStop()) return failure;
    const [rolledBack] = await inFrames<boolean>(target, "rollbackChoices", [{ ...request, picked }]);
    return rolledBack?.result ? failure
      : { status: "failed", current: failure.current, reason: "The form kept part of this answer. Check its selections." } satisfies FillResult;
  };
  for (const label of labels) {
    if (shouldStop()) return rollback(STALE);
    const attempt = request.attempt && { ...request.attempt, step: picked };
    result = await pickByLabel(target, { ...request, current: result.current, ...(attempt ? { attempt } : {}) }, label, shouldStop);
    if (result.status !== "filled") return rollback(result);
    picked++;
  }
  return result;
}

/** A dropdown's options as it shows them, for the BDE to choose from in the panel. The list closes again untouched. */
export async function probeChoices(tabId: number, frameId: number, request: ChoiceRequest): Promise<ChoiceList | null> {
  const target = { tabId, frameIds: [frameId] };
  try {
    return await askList(target, "openChoices", request);
  } finally {
    await inFrames<boolean>(target, "closeChoices", [request]);
  }
}

export async function listChoices(tabId: number, frameId: number, request: ChoiceRequest): Promise<string[] | null> {
  const list = await probeChoices(tabId, frameId, request);
  return list?.status === "open" ? list.options.map(({ label }) => label) : null;
}

/** Picks the option the BDE chose in the panel, by its wording. */
export const chooseChoice = (tabId: number, frameId: number, request: ChoiceRequest, label: string, shouldStop: ShouldStop = NEVER) =>
  pickByLabel({ tabId, frameIds: [frameId] }, request, label, shouldStop);

/** A custom dropdown: open it, match the answer against what it offers, then pick. The matching runs here because the
 * page script can't share code with the panel. A list can show only some of its options, like a lookup's suggestions
 * or a long list's first page, so an answer not on show gets one search, in a dropdown that takes typing. `also` are
 * other wordings of the answer, tried in turn. A dropdown that keeps several choices gets each part of the answer. An
 * answer with no clear option closes the list again, untouched. */
/** What a list's catch-all is searched by, in order, when the answer isn't on it. */
const OTHER_SEARCHES = ["Other", "Not listed"];

export async function fillChoice(tabId: number, frameId: number, request: ChoiceRequest, answer: string, also: string[] = [], shouldStop: ShouldStop = NEVER, pick: { agree?: boolean; days?: number; school?: boolean; binaryOnly?: boolean; region?: string } = {}): Promise<FillResult> {
  const target = { tabId, frameIds: [frameId] };
  const ask = (method: "openChoices" | "searchChoices") => askList(target, method, request);
  let locationReason = LOCATION_NOT_FOUND;
  const option = (wording: string, options: FieldOption[]) => {
    if (pick.binaryOnly) {
      const matches = options.filter(({ label }) => label.trim().toLowerCase() === wording.trim().toLowerCase());
      return matches.length === 1 ? matches[0]!.id : null;
    }
    if (!request.location) return optionFor(wording, options);
    const result = locationOption(wording, options);
    locationReason = result.reason;
    return result.id;
  };
  // With no wording matching: a consent's list may word its yes its own way ("Acknowledge/Confirm"), and a notice period
  // in days goes in the list's bucket for them (2026-12-14).
  const fits = (list?: ChoiceList) => (list?.status === "open"
    ? [answer, ...also].map((wording) => option(wording, list.options)).find(Boolean)
      ?? (pick.agree ? agreeingOption(list.options)?.id : null)
      ?? (pick.days !== undefined ? noticeOptionFor(pick.days, list.options)?.id : null) ?? null : null);
  const list = request.searchFirst
    ? await askList(target, "openChoices", { ...request, search: "" })
    : await ask("openChoices");
  if (!list || list.status === "stale") return STALE;
  if (list.status === "changed") return { status: "changed", current: "" };
  if (shouldStop()) return stopIn(target, request);
  if (pick.school) {
    const allowedOther = also.some(wording => /^(?:other|not listed)$/i.test(wording));
    const searches = [...new Set([request.search, request.searchHint].filter((value): value is string => Boolean(value)))];
    let optionId = list.status === "open" ? schoolOption(answer, list.options) : null;
    for (const search of [...searches, ...(allowedOther ? ["Other", "Not listed"] : [])]) {
      if (optionId) break;
      if (shouldStop()) return stopIn(target, request);
      const found = await askList(target, "searchChoices", { ...request, search });
      if (!found || found.status === "stale") return STALE;
      if (found.status === "changed") return { status: "changed", current: "" };
      if (found.status === "open") {
        optionId = schoolOption(answer, found.options)
          ?? (searches.includes(search) ? null : otherSchoolOption(found.options));
      }
    }
    if (!optionId) {
      await inFrames<boolean>(target, "closeChoices", [request]);
      return { status: "no-match", current: "", reason: "The form doesn’t list a clear match for this school." };
    }
    if (shouldStop()) return stopIn(target, request);
    const [picked] = await inFrames<FillResult>(target, "pickChoice", [{ ...request, optionId }]);
    return picked?.result ?? STALE;
  }
  if (list.status === "open" && list.multiple && !request.location) {
    const parts = (request.items ?? racePartsFor(answer, list.options) ?? answer.split(PARTS)).map((part) => part.trim()).filter(Boolean);
    if (parts.length > 1) return pickEach(target, request, list.options, parts, shouldStop);
  }
  // A notice period's bucket or a consent's own yes is worded nothing like the answer, so typing the answer would hide
  // it: the list as it opened is looked at first (Sumo Logic's "Immediate joiner | 30 days", 2026-12-14).
  const wordedApart = pick.days !== undefined || Boolean(pick.agree);
  let optionId = request.searchFirst
    ? (wordedApart ? fits(list) : null) ?? fits(await ask("searchChoices"))
    : fits(list) ?? (list.status === "open" ? fits(await ask("searchChoices")) : null);
  if (!optionId && request.searchHint && request.searchHint !== request.search) {
    if (shouldStop()) return stopIn(target, request);
    // Search by a distinctive word, but still match each returned option against the full saved answer.
    optionId = fits(await askList(target, "searchChoices", { ...request, search: request.searchHint }));
  }
  if (!optionId && request.location && pick.region && locationReason === LOCATION_NOT_FOUND) {
    if (shouldStop()) return stopIn(target, request);
    const found = await askList(target, "searchChoices", { ...request, search: pick.region });
    if (!found || found.status === "stale") return STALE;
    if (found.status === "changed") return { status: "changed", current: "" };
    const code = usStateCode(pick.region);
    const matches = found.status === "open" && code
      ? found.options.filter(({ label }) => usStateCode(canonical(label)) === code)
      : [];
    if (matches.length === 1) optionId = matches[0]!.id;
  }
  // A school, field of study or source the list doesn't have takes its "Other" when the answer allows one: a searched
  // list shows only what matches what's typed, so it's searched for (2026-12-14).
  for (const search of request.location ? [] : OTHER_SEARCHES.filter((word) => also.some((wording) => wording.trim().toLowerCase() === word.toLowerCase()))) {
    if (optionId) break;
    if (shouldStop()) return stopIn(target, request);
    optionId = fits(await askList(target, "searchChoices", { ...request, search }));
  }
  if (!optionId) {
    await inFrames<boolean>(target, "closeChoices", [request]);
    const reason = request.location ? locationReason : list.status === "open" ? pickOneReason(answer, list.options) : null;
    return reason ? { status: "no-match", current: "", reason } : { status: "no-match", current: "" };
  }
  if (shouldStop()) return stopIn(target, request);
  const [picked] = await inFrames<FillResult>(target, "pickChoice", [{ ...request, optionId }]);
  return picked?.result ?? STALE;
}

export async function rejectedFields(tabId: number, frameId: number, scanId: number, fieldIds: string[]): Promise<string[] | null> {
  const [answer] = await inFrames<string[]>({ tabId, frameIds: [frameId] }, "rejected", [scanId, fieldIds]);
  return answer?.result ?? null;
}

export async function flaggedFields(tabId: number, frameId: number, scanId: number, fieldIds: string[], context?: WriteContext): Promise<string[] | null> {
  const [answer] = await inFrames<string[]>({ tabId, frameIds: [frameId] }, "flagged", context ? [scanId, fieldIds, context] : [scanId, fieldIds]);
  return answer?.result ?? null;
}

export async function focusField(tabId: number, frameId: number, target: FieldTarget): Promise<boolean> {
  const [answer] = await inFrames<boolean>({ tabId, frameIds: [frameId] }, "focusField", [target]);
  return answer?.result ?? false;
}

/** Takes back BenchQ's fill of one field while the BDE hasn't changed it: true when it went back. */
export async function takeBackField(tabId: number, frameId: number, target: FieldTarget, context?: WriteContext): Promise<boolean> {
  const [answer] = await inFrames<boolean>({ tabId, frameIds: [frameId] }, "takeBack", [context ? { ...target, context } : target]);
  return answer?.result ?? false;
}

/** Takes a file BenchQ attached off the page by its name: each frame removes it only if it attached it there, beside the
 * upload it went to. True when one was removed. */
export async function removeFileOnPage(tabId: number, name: string, context?: WriteContext): Promise<boolean> {
  const answers = await inFrames<boolean>({ tabId, allFrames: true }, "removeFile", context ? [name, context] : [name]);
  return answers.some(({ result }) => result);
}

export async function removeDetectedAttachment(tabId: number, frameId: number, target: FieldTarget & { name: string; context?: WriteContext }): Promise<boolean> {
  const [answer] = await inFrames<boolean>({ tabId, frameIds: [frameId] }, "removeAttachment", [target]);
  return answer?.result ?? false;
}

/** Whether any frame shows a chip naming `name`: the file the site took, in place of its upload (07 Q53). */
export async function fileShownOnPage(tabId: number, name: string): Promise<boolean> {
  const answers = await inFrames<boolean>({ tabId, allFrames: true }, "showsFile", [name]);
  return answers.some(({ result }) => result);
}

export async function undoFills(tabId: number, context?: WriteContext): Promise<UndoResult> {
  const answers = await inFrames<UndoResult>({ tabId, allFrames: true }, "undo", context ? [context] : []);
  return answers.reduce((total, { result }) => ({
    restored: total.restored + result.restored, kept: total.kept + result.kept, skipped: total.skipped + result.skipped,
  }), { restored: 0, kept: 0, skipped: 0 });
}

/** Hands the panel's memory of the tab's page to BenchQ's script in its top frame, which holds it in memory for this
 * page load only: never Chrome storage, as it holds the form's answers (PR #169's review). */
export async function keepPageMemory(tabId: number, key: string, memory: unknown): Promise<void> {
  await inFrames({ tabId, frameIds: [MAIN_FRAME] }, "keepMemory", [key, memory]);
}

/** The memory the tab's page holds for `key` (`keepPageMemory`), or null. */
export async function recallPageMemory(tabId: number, key: string): Promise<unknown> {
  const [found] = await inFrames<unknown>({ tabId, frameIds: [MAIN_FRAME] }, "recallMemory", [key]);
  return found?.result ?? null;
}

export async function undoCount(tabId: number): Promise<number> {
  const answers = await inFrames<number>({ tabId, allFrames: true }, "undoCount", []);
  return answers.reduce((total, { result }) => total + result, 0);
}
