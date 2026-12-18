// @vitest-environment jsdom
import { act, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getResumeAnswers, getResumeFile, routeQuestions, saveResumeAnswers } from "../api";
import { ROUTING_BUDGET_MS } from "./ai-step";
import { fakeChrome, type FakeChrome } from "../test/fake-chrome";
import { confirmationKey } from "./job-check";
import { addEntryIn, fileShownOnPage, fillChoice, fillField, flaggedFields, focusField, keepPageMemory, listChoices, probeChoices, readTab, recallPageMemory, rejectedFields, removeDetectedAttachment, removeFileOnPage, scanTab, takeBackField, undoCount, undoFills, type TabScan } from "./tab-bridge";
import type { AppliedForm, Connection, FieldKind, FillResult, PageSignals, ResumeFile, TabField } from "./types";
import { forgetOpenTabs, forgetTabs, useAutofill } from "./use-autofill";

vi.mock("../api", async (actual) => ({ ...await actual<typeof import("../api")>(), getResumeAnswers: vi.fn(), getResumeFile: vi.fn(), saveResumeAnswers: vi.fn(), routeQuestions: vi.fn() }));
vi.mock("./tab-bridge", () => ({
  scanTab: vi.fn(), readTab: vi.fn(), fillField: vi.fn(), fillChoice: vi.fn(), rejectedFields: vi.fn(), flaggedFields: vi.fn(), focusField: vi.fn(),
  undoFills: vi.fn(), undoCount: vi.fn(), takeBackField: vi.fn(), removeDetectedAttachment: vi.fn(), removeFileOnPage: vi.fn(), fileShownOnPage: vi.fn(),
  keepPageMemory: vi.fn(), recallPageMemory: vi.fn(), listChoices: vi.fn(), probeChoices: vi.fn(),
  addEntryIn: vi.fn(async () => false),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const connection: Connection = {
  tabId: 7, applicationId: "app-1", candidateId: "cand-1", userId: "user-1", confirmedHosts: [],
  job: { title: "Senior Java Developer", company: "Acme", url: "https://jobs.acme.test/1" },
};

/** The picked résumé's answers, as `GET …/resumes/{id}?autofill=true` sends them (docs/02 §8.1). */
const custom = (question: string, answer: unknown) => ({ question, answer, kind: "CUSTOM" });
const answers = [custom("Email", "priya@example.test"), custom("City", "Phoenix"), custom("Do you need sponsorship?", "Yes")];

const field = (id: string, label: string, kind: FieldKind = "text", current = ""): TabField => ({
  id, frameId: 0, pageUrl: "https://jobs.acme.test/1", kind, label, hints: "", autocomplete: "", required: false, current,
  options: [], maxLength: null, inAccountForm: false,
  ...(kind === "combobox" ? { choiceMode: "load-on-open" as const } : {}),
  clues: { name: "", id: "", placeholder: "", ariaLabel: "", nearbyText: "", sectionHeading: "", className: "", dataAttrs: "" },
});

const page = (fields: TabField[], signals: PageSignals | null = null): TabScan => ({
  fields, signals, scanIds: new Map([[0, 1]]), unreadableFrames: 0,
});

const onSite: PageSignals = { url: "https://jobs.acme.test/1", title: "Senior Java Developer at Acme", heading: "", siteName: "", posting: null };
const elsewhere: PageSignals = { url: "https://other.test/x", title: "Globex careers", heading: "Data Analyst", siteName: "", posting: null };

let fake: FakeChrome;
let root: Root;
let hook: ReturnType<typeof useAutofill>;
vi.spyOn(console, "error").mockImplementation(() => undefined);
const onSessionExpired = vi.fn();
const onAccessLost = vi.fn();

const report = (state: ReturnType<typeof useAutofill>) => { hook = state; };

/** A résumé id that stands for "the panel is still loading the résumés". */
const LOADING = "loading";

function Harness({ value, resumeId = "res-1", isHeld = false, pickedFile = null, coverLetterFile = null }: { value: Connection; resumeId?: string | null; isHeld?: boolean; pickedFile?: ResumeFile | null; coverLetterFile?: ResumeFile | null }) {
  const state = useAutofill({
    connection: value, firmId: "firm-1", resumeId: resumeId === LOADING ? undefined : resumeId, fileName: "Priya Shah - Java Developer", pickedFile, coverLetterFile, onSessionExpired, onAccessLost, isHeld,
  });
  useEffect(() => report(state));
  return null;
}

const wait = (ms: number) => act(async () => { await new Promise((resolve) => setTimeout(resolve, ms)); });

async function mount(value = connection, resumeId: string | null = "res-1") {
  root = createRoot(document.createElement("div"));
  await act(async () => { root.render(<Harness value={value} resumeId={resumeId} />); });
  await wait(5);
}

/** The BDE picks another résumé in the panel. */
async function pickResume(resumeId: string | null) {
  await act(async () => { root.render(<Harness value={connection} resumeId={resumeId} />); });
  await wait(5);
}

const run = (action: () => Promise<void>) => act(async () => { await action(); });

const statuses = () => hook.rows?.map(({ field: { id }, status }) => [id, status]);

it("discovers an unanswered searchable dropdown without typing or calling AI", async () => {
  const office = { ...field("office", "Which office would you join?", "combobox"), choiceMode: "search" as const };
  vi.mocked(scanTab).mockResolvedValue(page([office], onSite));
  vi.mocked(probeChoices).mockResolvedValue({ status: "open", options: [{ id: "1", label: "Boston" }, { id: "2", label: "Austin" }] });
  await mount();
  await run(() => hook.autofill("explicit-autofill"));
  await run(() => hook.autofill("explicit-autofill"));
  expect(probeChoices).toHaveBeenCalledExactlyOnceWith(7, 0, expect.objectContaining({ fieldId: "office", search: "" }));
  expect(fillChoice).not.toHaveBeenCalled();
  expect(routeQuestions).not.toHaveBeenCalled();
});

it("restores researched options when the same tab and résumé reopen and allows a different résumé to run", async () => {
  const office = field("office", "Which office would you join?", "combobox");
  vi.mocked(scanTab).mockResolvedValue({ ...page([office], onSite), loadId: "load-1" });
  vi.mocked(probeChoices).mockResolvedValue({ status: "open", options: [{ id: "a", label: "Austin" }] });
  await mount();
  expect(hook.hasOptionWork).toBe(true);
  await run(() => hook.autofill("explicit-autofill"));
  expect(hook.hasOptionWork).toBe(false);
  await act(async () => { root.unmount(); });
  forgetOpenTabs();
  await mount();
  expect(hook.hasOptionWork).toBe(false);
  expect(probeChoices).toHaveBeenCalledOnce();
  await pickResume("res-2");
  expect(hook.hasOptionWork).toBe(true);
  await act(async () => { root.unmount(); });
  forgetOpenTabs();
  vi.mocked(scanTab).mockResolvedValue({ ...page([office], onSite), loadId: "load-2" });
  await mount();
  expect(hook.hasOptionWork).toBe(true);
});

it.each(["select", "combobox"] as const)("answers a completed degree requirement through a %s with AI off", async (kind) => {
  const label = "Do you have a Bachelor's degree in computer science or a quant educational field?";
  const options = [{ id: "yes", label: "Yes" }, { id: "no", label: "No" }];
  const degree = { ...field("degree", label, kind), ...(kind === "combobox" ? { choiceMode: "search" as const } : { options }) };
  vi.mocked(getResumeAnswers).mockResolvedValue([{
    key: "education-history", question: "Education", kind: "FIXED",
    answer: [{ degree: "B.S.", field: "Computer Science", graduation_date: "2025" }],
  }]);
  vi.mocked(scanTab).mockResolvedValue(page([degree], onSite));
  vi.mocked(probeChoices).mockResolvedValue({ status: "open", options });
  await mount();
  expect(kind === "select" ? hook.fillCount === 1 : hook.hasOptionWork).toBe(true);
  await run(() => hook.autofill("explicit-autofill"));
  if (kind === "select") expect(fillField).toHaveBeenCalledWith(7, 0, expect.objectContaining({
    fieldId: "degree", write: { type: "option", optionId: "yes" },
  }));
  else {
    expect(probeChoices).toHaveBeenCalledOnce();
    expect(fillChoice).toHaveBeenCalledWith(7, 0, expect.objectContaining({ fieldId: "degree" }), "Yes", undefined, expect.any(Function), expect.objectContaining({ school: false }));
  }
  expect(routeQuestions).not.toHaveBeenCalled();
});

it.each([
  ["I am not a protected veteran", "I am not a protected veteran", ["I am a protected veteran", "I am not a protected veteran"]],
  ["Active reservist", "Active Reserve", ["Active Reserve", "Inactive Reserve", "Other Protected Veteran", "No military service"]],
] as const)("uses the opened Veteran dropdown's scope for %s without AI, picking the form's wording", async (_saved, expected, labels) => {
  const options = labels.map((label, id) => ({ label, id: String(id) }));
  vi.mocked(getResumeAnswers).mockResolvedValue([
    { key: "veteran-status", question: "What is your veteran status?", answer: "I am not a protected veteran", kind: "EDITED" },
    { key: null, question: "What is your military service status?", answer: "Active reservist", kind: "CUSTOM" },
  ]);
  vi.mocked(scanTab).mockResolvedValue(page([{ ...field("veteran", "Veteran", "combobox"), choiceMode: "search" }], onSite));
  vi.mocked(probeChoices).mockResolvedValue({ status: "open", options });
  await mount();
  expect(hook.fillCount).toBe(0);
  expect(hook.hasOptionWork).toBe(true);
  await run(() => hook.autofill("explicit-autofill"));
  expect(probeChoices).toHaveBeenCalledOnce();
  expect(fillChoice).toHaveBeenCalledWith(7, 0, expect.objectContaining({ fieldId: "veteran" }), expected, undefined, expect.any(Function), expect.objectContaining({ school: false }));
  expect(routeQuestions).not.toHaveBeenCalled();
});

it("matches the campaign-badge answer on the lazily loaded combined military dropdown", async () => {
  const label = "Are you a veteran/have you served in the military?";
  vi.mocked(getResumeAnswers).mockResolvedValue([{
    key: "veteran-status", question: "What is your veteran status?", kind: "EDITED",
    answer: "Active duty wartime or campaign badge veteran",
  }]);
  vi.mocked(scanTab).mockResolvedValue(page([{ ...field("service", label, "combobox"), choiceMode: "search" }], onSite));
  vi.mocked(probeChoices).mockResolvedValue({ status: "open", options: [
    { id: "v1", label: "Active Reserve" }, { id: "v2", label: "Other Protected Veteran" },
    { id: "v3", label: "Vietnam Veteran and Other Protected Veteran" }, { id: "v4", label: "No military service" },
  ] });
  await mount();
  expect(hook.hasOptionWork).toBe(true);
  await run(() => hook.autofill("explicit-autofill"));
  expect(fillChoice).toHaveBeenCalledWith(7, 0, expect.objectContaining({ fieldId: "service" }),
    "Other Protected Veteran", undefined, expect.any(Function), expect.objectContaining({ school: false }));
  expect(routeQuestions).not.toHaveBeenCalled();
});

it("keeps an answer worked out from a dropdown's options after the résumé goes on (2026-12-11)", async () => {
  const label = "Are you a veteran/have you served in the military?";
  vi.mocked(getResumeAnswers).mockResolvedValue([
    { key: "military-service", question: "What is your military service status?", kind: "EDITED", answer: "No military service" },
  ]);
  vi.mocked(scanTab).mockResolvedValue(page([
    field("r", "Resume/CV", "file"), { ...field("service", label, "combobox"), choiceMode: "search" },
  ], onSite));
  vi.mocked(getResumeFile).mockResolvedValue({ mimeType: "application/pdf", data: "JVBERi0=", source: "uploaded" });
  vi.mocked(probeChoices).mockResolvedValue({ status: "open", options: [
    { id: "c0", label: "Active Reserve" }, { id: "c1", label: "No military service" },
  ] });
  await mount();
  await run(() => hook.autofill("explicit-autofill"));
  expect(fillField).toHaveBeenCalledWith(7, 0, expect.objectContaining({ fieldId: "r" }));
  expect(fillChoice).toHaveBeenCalledExactlyOnceWith(7, 0, expect.objectContaining({ fieldId: "service" }),
    "No military service", undefined, expect.any(Function), expect.objectContaining({ school: false }));
});

beforeEach(() => {
  fake = fakeChrome();
  vi.stubGlobal("chrome", fake);
  vi.mocked(getResumeAnswers).mockResolvedValue(answers);
  vi.mocked(routeQuestions).mockReset();
  vi.mocked(getResumeFile).mockResolvedValue(null);
  vi.mocked(saveResumeAnswers).mockResolvedValue({});
  vi.mocked(scanTab).mockResolvedValue(page([field("a", "Email"), field("b", "City")], onSite));
  vi.mocked(addEntryIn).mockResolvedValue(false);
  vi.mocked(fillField).mockResolvedValue({ status: "filled", current: "" });
  vi.mocked(fillChoice).mockResolvedValue({ status: "filled", current: "" });
  forgetTabs();
  vi.mocked(rejectedFields).mockResolvedValue([]);
  vi.mocked(flaggedFields).mockResolvedValue([]);
  vi.mocked(focusField).mockResolvedValue(true);
  vi.mocked(undoCount).mockResolvedValue(0);
  vi.mocked(readTab).mockResolvedValue({ values: new Map(), moved: false });
  vi.mocked(removeFileOnPage).mockResolvedValue(false);
  vi.mocked(fileShownOnPage).mockResolvedValue(false);
  vi.mocked(listChoices).mockResolvedValue(null);
  vi.mocked(probeChoices).mockImplementation(async (...args) => {
    const labels = await listChoices(...args);
    return labels ? { status: "open", options: labels.map((label, i) => ({ id: String(i), label })) } : { status: "empty" };
  });
  // The page's own script holds the panel's memory of it, as a message to the page carries it.
  const pageMemory = new Map<string, unknown>();
  vi.mocked(keepPageMemory).mockImplementation(async (tabId, key, memory) => { pageMemory.set(`${tabId}|${key}`, JSON.parse(JSON.stringify(memory))); });
  vi.mocked(recallPageMemory).mockImplementation(async (tabId, key) => pageMemory.get(`${tabId}|${key}`) ?? null);
});

afterEach(async () => {
  await act(async () => { root.unmount(); });
  vi.clearAllMocks();
});

it("waits for slow employment blocks and fills each one before adding the next", async () => {
  const employers = ["First studio", "Second studio", "Third studio"];
  const values = ["First studio", "", ""];
  let blocks = 1;
  let readsBeforeGrowth = 0;
  vi.mocked(getResumeAnswers).mockResolvedValue([
    { key: "current-company", question: "Current company", answer: employers[0], kind: "FIXED" },
    { key: "work-history", question: "List your work history.", answer: employers.map(company => ({ company })), kind: "FIXED" },
  ]);
  vi.mocked(scanTab).mockImplementation(async () => {
    if (readsBeforeGrowth > 0 && --readsBeforeGrowth === 0) blocks += 1;
    return page([
      ...Array.from({ length: blocks }, (_, i) => field(String(i), "Company name", "text", values[i])),
      field("contact-employer", "May we contact your current employer?", "combobox", "No"),
    ], onSite);
  });
  vi.mocked(addEntryIn).mockImplementation(async (_tab, kind, _stop, _context, frame) => {
    expect([kind, frame]).toEqual(["work", 0]);
    expect(values[blocks - 1]).toBe(employers[blocks - 1]);
    readsBeforeGrowth = 2;
    return true;
  });
  vi.mocked(fillField).mockImplementation(async (_tab, _frame, { fieldId, write }) => {
    if (write.type === "text") values[Number(fieldId)] = write.value;
    return { status: "filled", current: values[Number(fieldId)]! };
  });
  await mount();
  await run(() => hook.autofill("explicit-autofill"));
  expect(addEntryIn).toHaveBeenCalledTimes(2);
  expect(values).toEqual(employers);
}, 12000);

describe("the AI step of an Autofill run (plan v4)", () => {
  const employer = { question: "Current company", answer: "Globex", kind: "EDITED", key: "current-company", built: null };

  it("uses one contextual batch: a checked suggestion fills on its own, a draft waits for the BDE (2026-12-10)", async () => {
    vi.mocked(getResumeAnswers).mockImplementation(async (_firm, _candidate, _resume, onSkills) => {
      onSkills?.([], { routing: true, drafts: true, contextual: true, context_revision: "fixture-1" });
      return [...answers, employer];
    });
    vi.mocked(scanTab).mockImplementation(async () => page([
      field("project", "Describe a recent engineering project", "textarea"),
      field("office", "Which office would you join?", "combobox", vi.mocked(fillChoice).mock.calls.length ? "Austin" : ""),
      field("existing", "Which working hours are suitable?", "text", "Already selected"),
      field("edited", "What kind of projects interest you?"),
    ], onSite));
    vi.mocked(fillChoice).mockResolvedValueOnce({ status: "filled", current: "Austin" });
    vi.mocked(readTab).mockResolvedValue({ values: new Map([
      ["0:project", ""], ["0:office", ""], ["0:existing", "Already selected"], ["0:edited", "Typed after scanning"],
    ]), moved: false });
    vi.mocked(listChoices).mockResolvedValue(["Boston", "Austin"]);
    vi.mocked(routeQuestions).mockResolvedValue({ mode: "on", matches: [], results: [
      { index: 0, status: "matched", reason: "contextual_review", retryable: false, resolution: "draft", answer: "I built a parser.", evidence_ids: ["e1"] },
      { index: 1, status: "matched", reason: "contextual_review", retryable: false, resolution: "suggestion", answer: "Austin", evidence_ids: ["e2"] },
    ] });
    await mount();
    await run(() => hook.autofill("explicit-autofill"));
    expect(routeQuestions).toHaveBeenCalledExactlyOnceWith("firm-1", "cand-1", "res-1", [
      expect.objectContaining({ label: "Describe a recent engineering project" }),
      expect.objectContaining({ label: "Which office would you join?", options: ["Boston", "Austin"] }),
    ], 3, expect.any(AbortSignal), "app-1");
    expect(fillChoice).toHaveBeenCalledOnce();
    expect(fillChoice).toHaveBeenCalledWith(7, 0, expect.objectContaining({ fieldId: "office" }), "Austin", undefined, expect.any(Function), expect.objectContaining({ school: false }));
    expect(hook.rows?.flatMap(row => row.contextualAnswer ? [row.contextualAnswer.answer] : [])).toEqual(["I built a parser."]);
    expect(fillField).not.toHaveBeenCalled();

    await act(async () => { hook.editContextualDraft(hook.rows![0]!, "I built and tested a parser."); });
    await act(async () => { root.unmount(); });
    await mount();
    expect(hook.rows?.flatMap(row => row.contextualAnswer ? [row.contextualAnswer.answer] : [])).toEqual(["I built and tested a parser."]);
    expect(routeQuestions).toHaveBeenCalledOnce();
    // Discard leaves the field to the BDE, and the question isn't asked again.
    await act(async () => { hook.discardContextualAnswer(hook.rows!.find(row => row.contextualAnswer)!); });
    expect(hook.rows?.some(row => row.contextualAnswer)).toBe(false);
    await run(() => hook.autofill("explicit-autofill"));
    expect(routeQuestions).toHaveBeenCalledOnce();
    expect(fillField).not.toHaveBeenCalled();
  });

  it("fills the saved answer the AI matches to a question the rules left empty", async () => {
    vi.mocked(getResumeAnswers).mockImplementation(async (_firm, _candidate, _resume, onSkills) => {
      onSkills?.([], { routing: true, drafts: false });
      return [...answers, employer];
    });
    vi.mocked(routeQuestions).mockResolvedValue({ mode: "on", matches: [{ index: 0, key: "current-company" }] });
    vi.mocked(scanTab).mockResolvedValue(page([field("w", "Where do you work these days?")], onSite));
    await mount();
    expect(hook.fillCount).toBe(0);
    expect(hook.hasRouteWork).toBe(true);
    await run(() => hook.autofill());
    expect(routeQuestions).not.toHaveBeenCalled();
    await run(() => hook.autofill("explicit-autofill"));
    expect(routeQuestions).toHaveBeenCalledOnce();
    expect(hook.hasRouteWork).toBe(false);
    expect(vi.mocked(routeQuestions).mock.calls[0]![3]).toEqual([{ label: "Where do you work these days?", kind: "text", options: [], section: "general" }]);
    expect(fillField).toHaveBeenCalledWith(7, 0, expect.objectContaining({ fieldId: "w", write: expect.objectContaining({ value: "Globex" }) }));
  });

  it.each(["hold", "deadline"] as const)("discards an AI response after a %s, and doesn't ask the question again (2026-12-10)", async (stop) => {
    vi.mocked(getResumeAnswers).mockImplementation(async (_firm, _candidate, _resume, onSkills) => {
      onSkills?.([], { routing: true, drafts: false });
      return [...answers, employer];
    });
    vi.mocked(scanTab).mockResolvedValue(page([field("w", "Where do you work these days?")], onSite));
    type Response = Awaited<ReturnType<typeof routeQuestions>>;
    let respond!: (response: Response) => void;
    vi.mocked(routeQuestions).mockReturnValueOnce(new Promise(resolve => { respond = resolve; }));
    await mount();
    vi.useFakeTimers();
    try {
      let running!: Promise<void>;
      await act(async () => { running = hook.autofill("explicit-autofill"); });
      expect(routeQuestions).toHaveBeenCalledOnce();
      if (stop === "hold") {
        await act(async () => { root.render(<Harness value={connection} isHeld />); });
        await act(async () => { root.render(<Harness value={connection} />); });
      } else {
        await act(async () => { await vi.advanceTimersByTimeAsync(ROUTING_BUDGET_MS); });
      }
      await act(async () => {
        respond({ mode: "on", matches: [{ index: 0, key: "current-company" }] });
        await vi.advanceTimersByTimeAsync(2000);
        await running;
      });
      expect(fillField).not.toHaveBeenCalled();
      expect(hook.hasRouteWork).toBe(false);
      expect(vi.mocked(routeQuestions).mock.calls[0]).toEqual(expect.arrayContaining([expect.objectContaining({ aborted: true })]));
    } finally {
      vi.useRealTimers();
    }
    await run(() => hook.autofill("explicit-autofill"));
    expect(routeQuestions).toHaveBeenCalledOnce();
  });

  it("waits for the deterministic write and skips AI when the form fills the outstanding field", async () => {
    vi.mocked(getResumeAnswers).mockImplementation(async (_firm, _candidate, _resume, onSkills) => {
      onSkills?.([], { routing: true, drafts: false });
      return [...answers, employer];
    });
    const pending = { ...field("w", "Where do you work these days?"), stableId: "employer" };
    const email = field("a", "Email");
    vi.mocked(scanTab).mockResolvedValue(page([email, pending], onSite));
    let finishWrite!: () => void;
    vi.mocked(fillField).mockImplementationOnce(() => new Promise(resolve => {
      finishWrite = () => resolve({ status: "filled", current: "priya@example.test" });
    }));
    vi.mocked(routeQuestions).mockResolvedValueOnce({ mode: "on", matches: [{ index: 0, key: "current-company" }] });
    await mount();
    let running!: Promise<void>;
    await act(async () => { running = hook.autofill("explicit-autofill"); });
    const calledDuringWrite = vi.mocked(routeQuestions).mock.calls.length;
    expect(fillField).toHaveBeenCalledOnce();
    vi.mocked(scanTab).mockResolvedValue(page([{ ...email, current: "priya@example.test" }, { ...pending, current: "Already filled" }], onSite));
    await act(async () => {
      finishWrite();
      await running;
    });
    expect(calledDuringWrite).toBe(0);
    expect(routeQuestions).not.toHaveBeenCalled();
    expect(fillField).toHaveBeenCalledOnce();
  });

  it("does not open another dropdown or send a request after Stop during an option probe", async () => {
    vi.mocked(getResumeAnswers).mockImplementation(async (_firm, _candidate, _resume, onSkills) => {
      onSkills?.([], { routing: true, drafts: false });
      return [...answers, employer];
    });
    vi.mocked(scanTab).mockResolvedValue(page([
      field("a", "What is your employment group these days?", "combobox"),
      field("b", "Which training group did you attend?", "combobox"),
    ], onSite));
    let finishProbe!: (options: string[]) => void;
    vi.mocked(listChoices).mockReturnValueOnce(new Promise(resolve => { finishProbe = resolve; }));
    await mount();
    let running!: Promise<void>;
    await act(async () => { running = hook.autofill("explicit-autofill"); });
    expect(listChoices).toHaveBeenCalledOnce();
    await act(async () => {
      hook.stopMatching?.();
      finishProbe(["First", "Second"]);
      await running;
    });
    expect(listChoices).toHaveBeenCalledOnce();
    expect(routeQuestions).not.toHaveBeenCalled();
    expect(hook.hasRouteWork).toBe(true);
  });

  it("asks a question that timed out once: no cooldown, and another press doesn't ask it again (2026-12-10)", async () => {
    vi.mocked(getResumeAnswers).mockImplementation(async (_firm, _candidate, _resume, onSkills) => {
      onSkills?.([], { routing: true, drafts: false });
      return [...answers, employer];
    });
    const unanswered = ["Where do you work these days?", "Which group do you work with?"];
    vi.mocked(scanTab).mockResolvedValue(page(unanswered.map((q, i) => field(String(i), q)), onSite));
    vi.mocked(routeQuestions).mockResolvedValueOnce({ mode: "on", matches: [], results: [
      { index: 0, status: "failed", reason: "provider_timeout", retryable: true, retry_after_seconds: 1 },
      { index: 1, status: "no_match", reason: "no_match", retryable: false },
    ] });
    await mount();
    await run(() => hook.autofill("explicit-autofill"));
    expect(hook.routeNotice).toBe("AI matching timed out.");
    expect(hook.hasRouteWork).toBe(false);
    await run(() => hook.autofill("explicit-autofill"));
    expect(routeQuestions).toHaveBeenCalledOnce();
    expect(hook.hasRouteWork).toBe(false);
  });

  it("opens a dropdown that hides its options and asks the AI with them (2026-12-08)", async () => {
    vi.mocked(getResumeAnswers).mockImplementation(async (_firm, _candidate, _resume, onSkills) => {
      onSkills?.([], { routing: true, drafts: false });
      return [...answers, employer];
    });
    const office = "Which office would you join?";
    vi.mocked(scanTab).mockResolvedValue(page([field("d", office, "combobox"), field("w", "Where do you work these days?")], onSite));
    vi.mocked(listChoices).mockResolvedValue(["Boston", "Austin"]);
    vi.mocked(routeQuestions).mockResolvedValue({ mode: "on", matches: [] });
    await mount();
    await run(() => hook.autofill("explicit-autofill"));
    expect(listChoices).toHaveBeenCalledOnce();
    expect(listChoices).toHaveBeenCalledWith(7, 0, expect.objectContaining({ fieldId: "d", search: "" }));
    expect(vi.mocked(routeQuestions).mock.calls[0]![3]).toEqual([
      { label: office, kind: "combobox", options: ["Boston", "Austin"], section: "general" },
      { label: "Where do you work these days?", kind: "text", options: [], section: "general" },
    ]);
  });

  it("reads every dropdown that hides its options before it fills anything, saying so (2026-12-10)", async () => {
    vi.mocked(scanTab).mockResolvedValue(page([field("a", "Email"), field("office", "Which office would you join?", "combobox")], onSite));
    let finishProbe!: (options: string[]) => void;
    vi.mocked(listChoices).mockReturnValueOnce(new Promise(resolve => { finishProbe = resolve; }));
    await mount();
    let running!: Promise<void>;
    await act(async () => { running = hook.autofill("explicit-autofill"); });
    expect(hook.step).toBe("Scanning fields…");
    expect(fillField).not.toHaveBeenCalled();
    await act(async () => {
      finishProbe(["Boston", "Austin"]);
      await running;
    });
    expect(vi.mocked(fillField).mock.calls.map(call => call[2].fieldId)).toEqual(["a"]);
    expect(vi.mocked(listChoices).mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(fillField).mock.invocationCallOrder[0]!);
    expect(hook.step).toBeNull();
  });

  it("reads each dropdown the rules leave open once, before any fill, and never opens one again (2026-12-10)", async () => {
    vi.mocked(getResumeAnswers).mockResolvedValue([...answers, custom("Which team would you join?", "Platform")]);
    const picked = () => vi.mocked(fillChoice).mock.calls.length > 0;
    vi.mocked(scanTab).mockImplementation(async () => page([
      field("team", "Which team would you join?", "combobox", picked() ? "Platform" : ""),
      field("squad", "Which squad within that team?", "combobox"),
      field("a", "Email", "text", picked() ? "priya@example.test" : ""),
      field("office", "Which office would you join?", "combobox"),
    ], onSite));
    vi.mocked(fillChoice).mockResolvedValue({ status: "filled", current: "Platform" });
    vi.mocked(listChoices).mockImplementation(async (_tab, _frame, request) =>
      request.fieldId === "squad" ? (picked() ? ["Payments", "Search"] : []) : ["Boston", "Austin"]);
    await mount();
    await run(() => hook.autofill("explicit-autofill"));
    const reads = (id: string) => vi.mocked(listChoices).mock.calls.filter(call => call[2].fieldId === id).length;
    expect([reads("team"), reads("squad"), reads("office")]).toEqual([0, 1, 1]);
    const lastRead = Math.max(...vi.mocked(listChoices).mock.invocationCallOrder);
    expect(lastRead).toBeLessThan(vi.mocked(fillChoice).mock.invocationCallOrder[0]!);
  });

  it("fills from a fresh look at the form after reading its dropdowns, so a dropdown drawn again doesn't stop the run (2026-12-10)", async () => {
    // Opening and closing a dropdown can draw the form again: a write against the look taken before that is stale.
    let look = 0;
    let lookAtRead = 0;
    vi.mocked(scanTab).mockImplementation(async () => {
      look += 1;
      return { ...page([field("a", "Email"), field("office", "Which office would you join?", "combobox")], onSite), scanIds: new Map([[0, look]]) };
    });
    vi.mocked(listChoices).mockImplementation(async (_tab, _frame, request) => {
      lookAtRead = request.scanId;
      return ["Boston", "Austin"];
    });
    vi.mocked(fillField).mockImplementation(async (_tab, _frame, request) =>
      request.scanId > lookAtRead ? { status: "filled", current: "priya@example.test" } : { status: "stale", current: "" });
    await mount();
    await run(() => hook.autofill("explicit-autofill"));
    expect(listChoices).toHaveBeenCalledOnce();
    expect(vi.mocked(fillField).mock.calls.map(call => call[2].fieldId)).toEqual(["a"]);
    expect(hook.outcome?.stopped).toBeFalsy();
  });

  it("looks again after a pass whose look missed, rather than stopping as if the form changed (2026-12-10)", async () => {
    let missNext = false;
    let looks = 0;
    vi.mocked(fillField).mockImplementation(async () => { missNext = true; return { status: "filled", current: "" }; });
    vi.mocked(scanTab).mockImplementation(async () => {
      looks += 1;
      if (missNext) {
        missNext = false;
        throw new Error("frame redrawn");
      }
      return { ...page([field("a", "Email"), field("b", "City")], onSite), scanIds: new Map([[0, looks]]) };
    });
    await mount();
    await run(() => hook.autofill());
    expect(vi.mocked(fillField).mock.calls.map(call => call[2].fieldId)).toEqual(["a", "b"]);
    expect(hook.outcome?.stopped).toBe(false);
  });

  it("goes back over no field after the AI's answers: each is written once, the AI asked once (2026-12-10)", async () => {
    vi.mocked(getResumeAnswers).mockImplementation(async (_firm, _candidate, _resume, onSkills) => {
      onSkills?.([], { routing: true, drafts: true, contextual: true, context_revision: "fixture-1" });
      return [...answers, employer];
    });
    vi.mocked(scanTab).mockResolvedValue(page([field("a", "Email"), field("office", "Which office would you join?", "combobox")], onSite));
    vi.mocked(readTab).mockResolvedValue({ values: new Map([["0:a", ""], ["0:office", ""]]), moved: false });
    vi.mocked(routeQuestions).mockResolvedValue({ mode: "on", matches: [], results: [
      { index: 0, status: "matched", reason: "contextual_review", retryable: false, resolution: "suggestion", answer: "Austin", evidence_ids: ["e2"] },
    ] });
    vi.mocked(fillChoice).mockResolvedValue({ status: "filled", current: "Austin" });
    // The office's answer empties Email: the page says so once the AI's answer is on.
    let isReset = false;
    vi.mocked(rejectedFields).mockImplementation(async (_tab, _frame, _scan, ids) => {
      if (isReset || !ids.includes("a") || vi.mocked(fillChoice).mock.calls.length === 0) return [];
      isReset = true;
      return ["a"];
    });
    await mount();
    const attempts = vi.mocked(fillField).mock.calls.length;
    await run(() => hook.autofill("explicit-autofill"));
    expect(vi.mocked(fillField).mock.calls.slice(attempts).map(call => call[2].fieldId)).toEqual(["a"]);
    expect(vi.mocked(fillChoice).mock.calls.map(call => call[2].fieldId)).toEqual(["office"]);
    expect(routeQuestions).toHaveBeenCalledOnce();
  });

  it.each([true, false])("writes an AI suggestion with no look first; one the page drew again meanwhile is written again at once (takes it: %s) (2026-12-10)", async (takesIt) => {
    vi.mocked(getResumeAnswers).mockImplementation(async (_firm, _candidate, _resume, onSkills) => {
      onSkills?.([], { routing: true, drafts: true, contextual: true, context_revision: "fixture-1" });
      return [...answers, employer];
    });
    let look = 0;
    let lookAtCall = 0;
    vi.mocked(scanTab).mockImplementation(async () => {
      look += 1;
      return { ...page([field("office", "Which office would you join?", "combobox")], onSite), scanIds: new Map([[0, look]]) };
    });
    vi.mocked(readTab).mockResolvedValue({ values: new Map([["0:office", ""]]), moved: false });
    vi.mocked(listChoices).mockResolvedValue(["Boston", "Austin"]);
    vi.mocked(routeQuestions).mockImplementation(async () => {
      lookAtCall = look;
      return { mode: "on", matches: [], results: [
        { index: 0, status: "matched", reason: "contextual_review", retryable: false, resolution: "suggestion", answer: "Austin", evidence_ids: ["e2"] },
      ] };
    });
    // The page drew the dropdown again while the AI answered: the write against the look from before comes back stale.
    vi.mocked(fillChoice).mockImplementation(async (_tab, _frame, request) =>
      takesIt && request.scanId > lookAtCall ? { status: "filled", current: "Austin" } : { status: "stale", current: "" });
    await mount();
    await run(() => hook.autofill("explicit-autofill"));
    const scans = vi.mocked(fillChoice).mock.calls.map(call => call[2].scanId);
    expect(scans).toEqual([lookAtCall, expect.any(Number)]);
    expect(scans[1]).toBeGreaterThan(lookAtCall);
    expect(routeQuestions).toHaveBeenCalledOnce();
    expect(hook.outcome).toMatchObject({ stopped: false });
    const office = hook.rows!.find(({ field }) => field.id === "office");
    // Taken: filled. Refused twice: the suggestion stays for Use suggestion, and Autofill doesn't come back for it.
    if (takesIt) expect(hook.outcome).toEqual({ filled: 1, handedBack: 0, stopped: false });
    else expect(office).toMatchObject({ status: "manual", contextualAnswer: { resolution: "suggestion", answer: "Austin" } });
    expect([hook.fillCount, hook.hasRouteWork]).toEqual([0, false]);
  });

  it("still fills what the rules answer after a stop while it reads the dropdowns, and asks no AI (2026-12-10)", async () => {
    vi.mocked(getResumeAnswers).mockImplementation(async (_firm, _candidate, _resume, onSkills) => {
      onSkills?.([], { routing: true, drafts: false });
      return [...answers, employer];
    });
    vi.mocked(scanTab).mockResolvedValue(page([
      field("a", "Email"),
      field("office", "Which office would you join?", "combobox"),
      field("group", "Which training group did you attend?", "combobox"),
    ], onSite));
    let finishProbe!: (options: string[]) => void;
    vi.mocked(listChoices).mockReturnValueOnce(new Promise(resolve => { finishProbe = resolve; }));
    await mount();
    let running!: Promise<void>;
    await act(async () => { running = hook.autofill("explicit-autofill"); });
    await act(async () => {
      hook.stopMatching?.();
      finishProbe(["Boston", "Austin"]);
      await running;
    });
    expect(listChoices).toHaveBeenCalledOnce();
    expect(vi.mocked(fillField).mock.calls.map(call => call[2].fieldId)).toEqual(["a"]);
    expect(routeQuestions).not.toHaveBeenCalled();
  });

  it("asks without options when the opened dropdown shows too many or none", async () => {
    vi.mocked(getResumeAnswers).mockImplementation(async (_firm, _candidate, _resume, onSkills) => {
      onSkills?.([], { routing: true, drafts: false });
      return [...answers, employer];
    });
    vi.mocked(scanTab).mockResolvedValue(page([field("c", "Which office would you join?", "combobox")], onSite));
    vi.mocked(listChoices).mockResolvedValue(Array.from({ length: 31 }, (_, i) => `Office ${i + 1}`));
    vi.mocked(routeQuestions).mockResolvedValue({ mode: "on", matches: [] });
    await mount();
    await run(() => hook.autofill("explicit-autofill"));
    expect(vi.mocked(routeQuestions).mock.calls[0]![3][0]!.options).toEqual([]);
  });

  it("uses the probed Yes and No options to resolve a comparison locally", async () => {
    vi.mocked(getResumeAnswers).mockImplementation(async (_firm, _candidate, _resume, onSkills) => {
      onSkills?.([], { routing: true, routing_version: 2, drafts: false });
      return [...answers, { question: "Years of experience", answer: 7, kind: "EDITED", key: "years-experience", built: null }];
    });
    const label = "Have you accumulated at least five years of professional work?";
    vi.mocked(scanTab).mockResolvedValue(page([field("y", label, "combobox")], onSite));
    vi.mocked(listChoices).mockResolvedValueOnce(["Yes", "No"]);
    vi.mocked(routeQuestions).mockResolvedValueOnce({ mode: "on", matches: [
      { index: 0, key: "years-experience", operation: "gte", threshold: 5, unit: "years" },
    ] });
    vi.mocked(fillChoice).mockResolvedValueOnce({ status: "filled", current: "Yes" });
    await mount();
    await run(() => hook.autofill("explicit-autofill"));
    expect(vi.mocked(routeQuestions).mock.calls[0]![3][0]!.options).toEqual(["Yes", "No"]);
    expect(fillChoice).toHaveBeenCalledWith(7, 0, expect.objectContaining({ fieldId: "y" }), "Yes", undefined, expect.any(Function), expect.objectContaining({ school: false }));
  });

  it("does not send existing suggestions from search controls and probes unclassified controls without typing", async () => {
    vi.mocked(getResumeAnswers).mockImplementation(async (_firm, _candidate, _resume, onSkills) => {
      onSkills?.([], { routing: true, drafts: false });
      return [...answers, employer];
    });
    const search = field("c", "Which campus did you attend?", "combobox");
    const unknown = field("u", "Which office would you join?", "combobox");
    vi.mocked(scanTab).mockResolvedValue(page([
      { ...search, choiceMode: "search", options: [{ id: "1", label: "Private suggestion" }],
        clues: { ...search.clues, sectionHeading: "Education", nearbyText: "Candidate-specific private text" } },
      { ...unknown, choiceMode: undefined },
    ], onSite));
    vi.mocked(routeQuestions).mockResolvedValueOnce({ mode: "on", matches: [] });
    await mount();
    await run(() => hook.autofill("explicit-autofill"));
    expect(listChoices).toHaveBeenCalledExactlyOnceWith(7, 0, expect.objectContaining({ fieldId: "u", search: "" }));
    expect(vi.mocked(routeQuestions).mock.calls[0]![3]).toEqual([
      { label: search.label, kind: "combobox", section: "education", options: [] },
      { label: unknown.label, kind: "combobox", section: "general", options: [] },
    ]);
  });

  it("doesn't offer the questions it asked again after another tab or the panel closing (2026-12-08)", async () => {
    vi.mocked(getResumeAnswers).mockImplementation(async (_firm, _candidate, _resume, onSkills) => {
      onSkills?.([], { routing: true, drafts: false });
      return [...answers, employer];
    });
    vi.mocked(scanTab).mockResolvedValue({ ...page([field("w", "Where do you work these days?")], onSite), loadId: "load-1" });
    vi.mocked(routeQuestions).mockResolvedValue({ mode: "on", matches: [],
      results: [{ index: 0, status: "no_match", reason: "no_match", retryable: false }] });
    await mount();
    await run(() => hook.autofill("explicit-autofill"));
    expect(hook.hasRouteWork).toBe(false);
    // Another tab picked, then this one again: the review mounts afresh on the same page.
    await act(async () => { root.unmount(); });
    await mount();
    expect(hook.hasRouteWork).toBe(false);
    // The panel closed and opened again: the page's own script kept it.
    await act(async () => { root.unmount(); });
    forgetOpenTabs();
    await mount();
    expect(hook.hasRouteWork).toBe(false);
    expect(routeQuestions).toHaveBeenCalledOnce();
  });

  it("makes one AI call per press: 25 questions at most in the older matching, the rest on the next press, none twice (2026-12-10)", async () => {
    vi.mocked(getResumeAnswers).mockImplementation(async (_firm, _candidate, _resume, onSkills) => {
      onSkills?.([], { routing: true, drafts: false });
      return [...answers, employer];
    });
    const asked = Array.from({ length: 60 }, (_, i) => `Zebra crossing number ${i + 1}`);
    vi.mocked(scanTab).mockResolvedValue(page(asked.map((q, i) => field(`z${i}`, q)), onSite));
    vi.mocked(routeQuestions).mockImplementation(async (_firm, _candidate, _resume, fields) => ({ mode: "on", matches: [],
      results: fields.map((_, index) => ({ index, status: "no_match" as const, reason: "no_match", retryable: false })) }));
    await mount();
    await run(() => hook.autofill("explicit-autofill"));
    expect(vi.mocked(routeQuestions).mock.calls.map(call => call[3].length)).toEqual([25]);
    expect(hook.routeNotice).toBe("");
    await run(() => hook.autofill("explicit-autofill"));
    const calls = vi.mocked(routeQuestions).mock.calls;
    expect(calls.map(call => call[3].length)).toEqual([25, 25]);
    expect(calls[1]![3][0]!.label).toBe(asked[25]);
  });

  it("asks nothing while the backend's switch is off", async () => {
    vi.mocked(getResumeAnswers).mockResolvedValue([...answers, employer]);
    vi.mocked(scanTab).mockResolvedValue(page([field("w", "Where do you work these days?")], onSite));
    await mount();
    await run(() => hook.autofill());
    expect(routeQuestions).not.toHaveBeenCalled();
    expect(fillField).not.toHaveBeenCalled();
  });
});

describe("retained values after switching applications", () => {
  const switched = { ...connection, generation: "b", previous: {
    applicationId: "app-old", candidateId: "cand-old", generation: "a", userId: connection.userId,
  } };
  const loadId = "same-form-load";

  it("leaves unowned values and voluntary self-ID for the BDE to review", async () => {
    const fields = [
      { ...field("recruiter", "Recruiter reference", "text", "Keep me"), stableId: "recruiter" },
      { ...field("veteran", "Veteran status", "select", "Not a veteran"), stableId: "veteran",
        options: [{ id: "o1", label: "Not a veteran" }, { id: "o2", label: "I am a veteran" }] },
    ];
    vi.mocked(scanTab).mockResolvedValue({ ...page(fields, onSite), loadId });
    await mount(switched);
    expect(hook.rows?.map(({ status, needsOwnershipCheck }) => [status, needsOwnershipCheck]))
      .toEqual([["kept", true], ["kept", true]]);
    await run(() => hook.autofill("explicit-autofill"));
    expect(fillField).not.toHaveBeenCalled();
    let complete = true;
    await run(async () => { ({ complete } = await hook.finalForm()); });
    expect(complete).toBe(false);
  });
});

describe("the résumé's file for the form (docs/02 §8.2)", () => {
  const DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
  const upload = (id = "r", accept = "") => ({ ...field(id, "Resume/CV", "file"), accept });
  const uploadRow = () => hook.rows!.find(({ field: { id } }) => id === "r");

  it.each([false, true])("replaces a pre-existing résumé only after a pick (hidden upload: %s)", async (hidden) => {
    const old = { ...upload(), current: "old.pdf", ...(hidden ? { isGone: true, isAttachmentChip: true } : {}) };
    const other = { ...field("cl", "Cover Letter", "file", "keep.pdf"), isGone: true, isAttachmentChip: true };
    const original = page([old, other], onSite);
    vi.mocked(scanTab).mockResolvedValue(original);
    vi.mocked(getResumeFile).mockResolvedValue({ mimeType: "application/pdf", data: "JVBERi0=", source: "uploaded" });
    await mount();
    await run(() => hook.autofill());
    expect(fillField).not.toHaveBeenCalled();
    expect(removeDetectedAttachment).not.toHaveBeenCalled();
    vi.mocked(removeDetectedAttachment).mockImplementation(async () => {
      vi.mocked(scanTab).mockResolvedValue(page([upload(), other], onSite));
      return true;
    });
    await run(() => hook.autofill(undefined, "resume"));
    if (hidden) expect(removeDetectedAttachment).toHaveBeenCalledExactlyOnceWith(7, 0, { scanId: 1, fieldId: "r", name: "old.pdf" });
    else expect(removeDetectedAttachment).not.toHaveBeenCalled();
    expect(fillField).toHaveBeenCalledExactlyOnceWith(7, 0, expect.objectContaining({
      fieldId: "r", current: hidden ? "" : "old.pdf", write: expect.objectContaining({ type: "file", name: "Priya Shah - Java Developer.pdf" }),
    }));
  });

  it("replaces a hidden cover letter without touching the résumé with the same filename", async () => {
    const resume = { ...upload(), current: "old.pdf", isGone: true, isAttachmentChip: true };
    const letter = field("cl", "Cover Letter", "file");
    vi.mocked(scanTab).mockResolvedValue(page([resume, { ...letter, current: "old.pdf", isGone: true, isAttachmentChip: true }], onSite));
    await mount();
    const file: ResumeFile = { mimeType: "application/pdf", data: "JVBERi0=", source: "picked", name: "new.pdf" };
    await act(async () => { root.render(<Harness value={connection} coverLetterFile={file} />); });
    await wait(5);
    vi.mocked(removeDetectedAttachment).mockImplementation(async () => {
      vi.mocked(scanTab).mockResolvedValue(page([resume, letter], onSite));
      return true;
    });
    await run(() => hook.autofill("cover-letter", "cover-letter"));
    expect(removeDetectedAttachment).toHaveBeenCalledExactlyOnceWith(7, 0, { scanId: 1, fieldId: "cl", name: "old.pdf" });
    expect(fillField).toHaveBeenCalledExactlyOnceWith(7, 0, expect.objectContaining({
      fieldId: "cl", write: expect.objectContaining({ type: "file", name: "new.pdf" }),
    }));
  });

  it("removes the original cover-letter chip after a replacement could not be applied", async () => {
    const resume = { ...upload(), current: "old.pdf", isGone: true, isAttachmentChip: true };
    const letter = field("cl", "Cover Letter", "file");
    const original = { ...letter, current: "old.pdf", isGone: true, isAttachmentChip: true };
    vi.mocked(scanTab).mockResolvedValue(page([resume, original], onSite));
    await mount();
    const file: ResumeFile = { mimeType: "application/pdf", data: "JVBERi0=", source: "picked", name: "new.pdf" };
    await act(async () => { root.render(<Harness value={connection} coverLetterFile={file} />); });
    await wait(5);
    vi.mocked(removeDetectedAttachment).mockResolvedValueOnce(false);
    await run(() => hook.autofill("cover-letter", "cover-letter"));
    expect(fillField).not.toHaveBeenCalled();
    vi.mocked(removeDetectedAttachment).mockImplementationOnce(async () => {
      vi.mocked(scanTab).mockResolvedValue(page([resume, letter], onSite));
      return true;
    });
    await run(async () => { await hook.removeCoverLetter(); });
    expect(vi.mocked(removeDetectedAttachment).mock.calls).toEqual([
      [7, 0, { scanId: 1, fieldId: "cl", name: "old.pdf" }],
      [7, 0, { scanId: 1, fieldId: "cl", name: "old.pdf" }],
    ]);
    expect(hook.rows?.find(({ field }) => field.id === "cl")?.field.current).toBe("");
    expect(hook.rows?.find(({ field }) => field.id === "r")?.field.current).toBe("old.pdf");
    expect(fillField).not.toHaveBeenCalled();
  });

  it("asks for Word when the form's résumé upload takes only Word (Q3)", async () => {
    vi.mocked(getResumeFile).mockImplementation(async (_firm, _candidate, _resume, format) => (format === "docx"
      ? { mimeType: DOCX, data: "d29yZA==", source: "generated" } : { mimeType: "application/pdf", data: "JVBERi0=", source: "generated" }));
    vi.mocked(scanTab).mockResolvedValue(page([upload("r", ".doc,.docx"), field("a", "Email")], onSite));
    await mount();
    expect(getResumeFile).toHaveBeenLastCalledWith("firm-1", "cand-1", "res-1", "docx");
    expect(uploadRow()).toMatchObject({ status: "ready", proposed: "Priya Shah - Java Developer.docx" });
    expect(hook.attachmentSource).toBe("generated");
    // Both kinds are kept: another look makes neither again.
    vi.mocked(getResumeFile).mockClear();
    await run(() => hook.rescan());
    expect(getResumeFile).not.toHaveBeenCalled();
    expect(uploadRow()).toMatchObject({ status: "ready", proposed: "Priya Shah - Java Developer.docx" });
  });

  it("keeps the PDF when the upload takes it", async () => {
    vi.mocked(getResumeFile).mockResolvedValue({ mimeType: "application/pdf", data: "JVBERi0=", source: "uploaded" });
    vi.mocked(scanTab).mockResolvedValue(page([upload("r", ".pdf,.docx"), field("a", "Email")], onSite));
    await mount();
    expect(getResumeFile).toHaveBeenCalledTimes(1);
    expect(getResumeFile).toHaveBeenCalledWith("firm-1", "cand-1", "res-1");
    expect(uploadRow()).toMatchObject({ status: "ready", proposed: "Priya Shah - Java Developer.pdf" });
    expect(hook.attachmentSource).toBe("uploaded");
  });

  it("asks for Word on a Word-only upload even when the PDF couldn't be made", async () => {
    vi.mocked(getResumeFile).mockImplementation(async (_firm, _candidate, _resume, format) => {
      if (format === "docx") return { mimeType: DOCX, data: "d29yZA==", source: "generated" };
      throw Object.assign(new Error("This résumé's file couldn't be made. Try again."), { status: 503 });
    });
    vi.mocked(scanTab).mockResolvedValue(page([upload("r", ".docx"), field("a", "Email")], onSite));
    await mount();
    expect(getResumeFile).toHaveBeenLastCalledWith("firm-1", "cand-1", "res-1", "docx");
    expect(uploadRow()).toMatchObject({ status: "ready", proposed: "Priya Shah - Java Developer.docx" });
    expect(hook.fileProblem).toBe(false);
  });

  it("keeps a file the upload won't take off the form: the BDE's own PDF on a Word-only upload", async () => {
    vi.mocked(scanTab).mockResolvedValue(page([upload("r", ".docx"), field("a", "Email")], onSite));
    const own: ResumeFile = { name: "mine.pdf", mimeType: "application/pdf", data: "JVBERi0=", source: "picked" };
    root = createRoot(document.createElement("div"));
    await act(async () => { root.render(<Harness value={connection} pickedFile={own} />); });
    await wait(5);
    expect(uploadRow()?.status).toBe("blocked");
    expect(hook.attachment).toBeNull();
    expect(hook.refusedAccept).toBe(".docx");
  });

  it("says when the file couldn't be made, and takes the BDE's own file in its place (Q5)", async () => {
    vi.mocked(getResumeFile).mockRejectedValue(Object.assign(new Error("This résumé's file couldn't be made. Try again."), { status: 503 }));
    vi.mocked(scanTab).mockResolvedValue(page([upload(), field("a", "Email")], onSite));
    await mount();
    expect(hook.fileProblem).toBe(true);
    expect(uploadRow()?.status).toBe("blocked");
    const own: ResumeFile = { name: "mine.docx", mimeType: DOCX, data: "d29yZA==", source: "picked" };
    await act(async () => { root.render(<Harness value={connection} pickedFile={own} />); });
    await wait(5);
    expect(hook.fileProblem).toBe(false);
    expect(uploadRow()).toMatchObject({ status: "ready", proposed: "Priya Shah - Java Developer.docx" });
    expect(hook.attachmentSource).toBe("picked");
  });
});

describe("going to a field", () => {
  it("asks the page for the row's field", async () => {
    await mount();
    vi.mocked(scanTab).mockClear();
    await run(() => hook.goToField(hook.rows![0]!));
    expect(focusField).toHaveBeenCalledWith(7, 0, { scanId: 1, fieldId: "a" });
    expect(scanTab).not.toHaveBeenCalled();
  });

  it("reviews the page again when it has moved on", async () => {
    vi.mocked(focusField).mockResolvedValue(false);
    await mount();
    vi.mocked(scanTab).mockClear();
    await run(() => hook.goToField(hook.rows![0]!));
    expect(scanTab).toHaveBeenCalledTimes(1);
  });

  it("does the same when the page can't be reached", async () => {
    vi.mocked(focusField).mockRejectedValue(new Error("tab closed"));
    await mount();
    vi.mocked(scanTab).mockClear();
    await run(() => hook.goToField(hook.rows![0]!));
    expect(scanTab).toHaveBeenCalledTimes(1);
  });
});

describe("the picked résumé", () => {
  it("waits while the résumés load", async () => {
    await mount(connection, LOADING);
    expect(scanTab).not.toHaveBeenCalled();
    expect(getResumeAnswers).not.toHaveBeenCalled();
    expect(hook.rows).toBeNull();
  });

  it("reviews the form with no answers when the candidate has no résumé", async () => {
    await mount(connection, null);
    expect(getResumeAnswers).not.toHaveBeenCalled();
    expect(statuses()).toEqual([["a", "manual"], ["b", "manual"]]);
    expect(hook.bankEmpty).toBe(true);
  });

  it("says which résumé the review answers from", async () => {
    await mount();
    expect(hook.answeredFrom).toBe("res-1");
  });

  it("answers \"How did you hear about us?\" with where BenchQ found the job, over the résumé's answer", async () => {
    vi.mocked(getResumeAnswers).mockResolvedValue([custom("How did you hear about us?", "A friend")]);
    vi.mocked(scanTab).mockResolvedValue(page([field("a", "How did you hear about us?")], onSite));
    await mount({ ...connection, job: { ...connection.job, source: "jobspy_linkedin" } });
    expect(hook.rows![0]).toMatchObject({ status: "ready", proposed: "LinkedIn" });
  });

  it("keeps the résumé's answer when the job's site isn't known", async () => {
    vi.mocked(getResumeAnswers).mockResolvedValue([custom("How did you hear about us?", "A friend")]);
    vi.mocked(scanTab).mockResolvedValue(page([field("a", "How did you hear about us?")], onSite));
    await mount();
    expect(hook.rows![0]).toMatchObject({ status: "ready", proposed: "A friend" });
  });

  it("refills BenchQ's own fills from another résumé, never what the BDE changed", async () => {
    await mount();
    vi.mocked(scanTab).mockResolvedValue(page([field("a", "Email", "text", "priya@example.test"), field("b", "City", "text", "Phoenix")]));
    await run(() => hook.autofill());
    expect(statuses()).toEqual([["a", "same"], ["b", "same"]]);
    vi.mocked(scanTab).mockResolvedValue(page([field("a", "Email", "text", "mine@example.test"), field("b", "City", "text", "Phoenix")]));
    await run(() => hook.rescan());
    vi.mocked(getResumeAnswers).mockResolvedValue([custom("Email", "work@example.test"), custom("City", "Dallas")]);
    await pickResume("res-2");
    expect(getResumeAnswers).toHaveBeenLastCalledWith("firm-1", "cand-1", "res-2", expect.any(Function));
    expect(hook.answeredFrom).toBe("res-2");
    expect(statuses()).toEqual([["a", "kept"], ["b", "ready"]]);
    expect(hook.rows![1]!.proposed).toBe("Dallas");
  });
});

describe("a suggestion the BDE picks", () => {
  it("fills the field with it, as BenchQ's own fill", async () => {
    vi.mocked(getResumeAnswers).mockResolvedValue([custom("Willing to work weekends?", "Yes")]);
    vi.mocked(scanTab).mockResolvedValue(page([field("a", "Are you available to work on weekends?")]));
    await mount();
    const row = hook.rows![0]!;
    expect(row.suggestions?.map(({ question }) => question)).toEqual(["Willing to work weekends?"]);
    await run(() => hook.fillWith(row, row.suggestions![0]!));
    expect(fillField).toHaveBeenCalledWith(7, 0, { scanId: 1, fieldId: "a", current: "", write: { type: "text", value: "Yes" }, runId: expect.any(String) });
  });
});

describe("scanning", () => {
  it("reviews the page when it opens", async () => {
    await mount();
    expect(scanTab).toHaveBeenCalledWith(7);
    expect(getResumeAnswers).toHaveBeenCalledWith("firm-1", "cand-1", "res-1", expect.any(Function));
    expect(statuses()).toEqual([["a", "ready"], ["b", "ready"]]);
    expect(hook.fillCount).toBe(2);
    expect(hook.scanning).toBe(false);
  });

  it("ends the session on a 401", async () => {
    vi.mocked(getResumeAnswers).mockRejectedValue(Object.assign(new Error("SESSION_EXPIRED"), { status: 401 }));
    await mount();
    expect(onSessionExpired).toHaveBeenCalled();
  });

  it("reports lost access on a 404", async () => {
    vi.mocked(getResumeAnswers).mockRejectedValue(Object.assign(new Error("Request failed"), { status: 404 }));
    await mount();
    expect(onAccessLost).toHaveBeenCalled();
  });

  it("offers a retry when the answers won't load", async () => {
    vi.mocked(getResumeAnswers).mockRejectedValue(Object.assign(new Error("Request failed"), { status: 500 }));
    await mount();
    expect(hook.error).toContain("Could not load");
    expect(hook.rows).toBeNull();
  });

  it("copes with an older backend's answer", async () => {
    vi.mocked(getResumeAnswers).mockResolvedValue(null);
    await mount();
    expect(hook.error).toContain("Could not load");
  });

  it("says why the page can't be read", async () => {
    vi.mocked(scanTab).mockRejectedValue(new Error("Cannot access contents of the page"));
    await mount();
    expect(hook.error).toContain("can't read this page");
    expect(hook.error).toContain("Cannot access contents of the page");
  });

  it("doesn't blame the page when its own review fails", async () => {
    const oldScript = field("a", "Favourite colour") as Partial<TabField>;
    delete oldScript.clues;
    vi.mocked(scanTab).mockResolvedValue(page([oldScript as TabField]));
    await mount();
    expect(hook.error).toContain("couldn't work out this form");
    expect(hook.error).not.toContain("can't read this page");
  });

  it("clears the error once a retry works", async () => {
    vi.mocked(scanTab).mockRejectedValueOnce(new Error("Cannot access"));
    await mount();
    expect(hook.error).not.toBe("");
    await run(() => hook.rescan());
    expect(hook.error).toBe("");
    expect(hook.rows).toHaveLength(2);
  });

  it("notes an empty bank and unreadable frames", async () => {
    vi.mocked(getResumeAnswers).mockResolvedValue([]);
    vi.mocked(scanTab).mockResolvedValue({ ...page([field("a", "Email")]), unreadableFrames: 2 });
    await mount();
    expect(hook.bankEmpty).toBe(true);
    expect(hook.unreadableFrames).toBe(2);
  });

  it("rescans on a single-page route change, once for a burst", async () => {
    await mount();
    vi.mocked(scanTab).mockClear();
    await act(async () => {
      fake.webNavigation.onHistoryStateUpdated.fire({ tabId: 7, frameId: 0 });
      fake.webNavigation.onHistoryStateUpdated.fire({ tabId: 7, frameId: 0 });
    });
    await wait(560);
    expect(scanTab).toHaveBeenCalledTimes(1);
  });

  it("ignores other tabs and inner frames", async () => {
    await mount();
    vi.mocked(scanTab).mockClear();
    await act(async () => {
      fake.webNavigation.onCompleted.fire({ tabId: 8, frameId: 0 });
      fake.webNavigation.onCompleted.fire({ tabId: 7, frameId: 2 });
    });
    await wait(560);
    expect(scanTab).not.toHaveBeenCalled();
  });

  it("stops listening when it closes", async () => {
    await mount();
    await act(async () => { root.unmount(); });
    expect(fake.webNavigation.onCompleted.listeners.size).toBe(0);
    await mount();
  });
});

describe("a résumé's answers that come back late", () => {
  /** A résumé's first school, and its schools in order: what "Add another" blocks fill from (#132). */
  const schooling = (first: string, second: string) => [
    { question: "What school did you attend?", key: "education-school", answer: first, kind: "FIXED" },
    { question: "Education", key: "education-history", answer: [{ school: first }, { school: second }], kind: "FIXED" },
  ];

  it("never pair the picked résumé's answers with another résumé's schools", async () => {
    let answerFirst: (entries: unknown[]) => void = () => undefined;
    vi.mocked(getResumeAnswers).mockImplementation((_firm, _candidate, resumeId) => resumeId === "res-1"
      ? new Promise((resolve) => { answerFirst = resolve; })
      : Promise.resolve(schooling("Beta University", "Beta College")));
    vi.mocked(scanTab).mockResolvedValue(page([field("s1", "School"), field("s2", "School")]));
    await mount();
    await pickResume("res-2");
    expect(hook.rows!.map((row) => row.proposed ?? null)).toEqual(["Beta University", "Beta College"]);
    await act(async () => { answerFirst(schooling("Alpha University", "Alpha College")); });
    await run(() => hook.rescan(undefined, true));
    expect(hook.rows!.map((row) => row.proposed ?? null)).toEqual(["Beta University", "Beta College"]);
  });
});

describe("the job check", () => {
  it("pauses Autofill on a page for another job", async () => {
    vi.mocked(scanTab).mockResolvedValue(page([field("a", "Email")], elsewhere));
    await mount();
    expect(hook.needsConfirmation).toBe(true);
    expect(hook.host).toBe("other.test");
    await run(() => hook.autofill());
    expect(fillField).not.toHaveBeenCalled();
  });

  it("lets the BDE carry on after confirming the job", async () => {
    vi.mocked(scanTab).mockResolvedValue(page([field("a", "Email")], elsewhere));
    await mount({ ...connection, confirmedHosts: [confirmationKey(elsewhere.url, "Data Analyst")] });
    expect(hook.needsConfirmation).toBe(false);
    expect(hook.confirmKey).toBe("other.test · Data Analyst");
    await run(() => hook.autofill());
    expect(fillField).toHaveBeenCalled();
  });

  it("asks again for another job on a site where the BDE confirmed one", async () => {
    vi.mocked(scanTab).mockResolvedValue(page([field("a", "Email")], elsewhere));
    await mount({ ...connection, confirmedHosts: [confirmationKey(elsewhere.url, "Product Manager")] });
    expect(hook.needsConfirmation).toBe(true);
    await run(() => hook.autofill());
    expect(fillField).not.toHaveBeenCalled();
  });
});

describe("autofill", () => {
  it("fills every ready field and reports it", async () => {
    await mount();
    await run(() => hook.autofill());
    expect(fillField).toHaveBeenCalledTimes(2);
    expect(fillField).toHaveBeenCalledWith(7, 0, { scanId: 1, fieldId: "a", current: "", write: { type: "text", value: "priya@example.test" },
      runId: expect.any(String), attempt: { run: expect.any(String), field: expect.any(String), step: 0 } });
    expect(hook.outcome).toEqual({ filled: 2, handedBack: 0, stopped: false });
    expect(hook.filling).toBe(false);
  });

  it("runs once when clicked twice", async () => {
    await mount();
    await run(async () => { await Promise.all([hook.autofill(), hook.autofill()]); });
    expect(fillField).toHaveBeenCalledTimes(2);
  });

  it.each([["Phoenix, AZ", "Phoenix, AZ"], ["Phoenix AZ 85001", "Phoenix, AZ"], ["Phoenix (Arizona)", "Phoenix, Arizona"]])(
    "searches on the city alone for %s", async (location, answer) => {
    vi.mocked(getResumeAnswers).mockResolvedValue([custom("Current location", location)]);
    vi.mocked(scanTab).mockResolvedValue(page([field("a", "Location (City)", "combobox")]));
    await mount();
    await run(() => hook.autofill());
    expect(fillChoice).toHaveBeenCalledWith(7, 0, { scanId: 1, fieldId: "a", current: "", search: "Phoenix", location: true,
      attempt: { run: expect.any(String), field: expect.any(String), step: 0 } }, answer, undefined, expect.any(Function), expect.objectContaining({ school: false }));
    expect(fillField).not.toHaveBeenCalled();
  });

  it("reports a field the form refused, and carries on", async () => {
    vi.mocked(fillField).mockResolvedValueOnce({ status: "failed", current: "" });
    await mount();
    await run(() => hook.autofill());
    expect(hook.outcome).toEqual({ filled: 1, handedBack: 1, stopped: false });
  });

  it("explains a dropdown with no matching option", async () => {
    vi.mocked(scanTab).mockResolvedValue(page([field("a", "Do you need sponsorship?", "combobox")]));
    vi.mocked(fillChoice).mockResolvedValue({ status: "no-match", current: "" });
    await mount();
    await run(() => hook.autofill());
    expect(hook.rows![0]!.reason).toContain("None of the form's options");
  });

  it("says which options fit when there are several", async () => {
    const reason = "This answer fits East Asian and South Asian. Pick the right one yourself.";
    vi.mocked(scanTab).mockResolvedValue(page([field("a", "Do you need sponsorship?", "combobox")]));
    vi.mocked(fillChoice).mockResolvedValue({ status: "no-match", current: "", reason });
    await mount();
    await run(() => hook.autofill());
    expect(hook.rows![0]).toMatchObject({ status: "manual", reason });
  });

  it("puts several picked answers on a mark-all-that-apply dropdown in one go (2026-12-10)", async () => {
    vi.mocked(scanTab).mockResolvedValue(page([field("g", "How would you describe your gender identity? (mark all that apply)", "combobox")]));
    vi.mocked(fillChoice).mockResolvedValue({ status: "filled", current: "Non-binary, Woman" });
    await mount();
    const question = hook.rows!.find(({ field: { id } }) => id === "g")!;
    expect(hook.keepsSeveral(question)).toBe(true);
    await run(() => hook.chooseSeveral(question, ["Non-binary", "Woman"]));
    const [, , request, answer] = vi.mocked(fillChoice).mock.calls.at(-1)!;
    expect(request).toMatchObject({ fieldId: "g", items: ["Non-binary", "Woman"] });
    expect(answer).toBe("Non-binary, Woman");
  });

  it("doesn't bring Autofill back for a dropdown it couldn't fill, which it tried once (2026-12-10)", async () => {
    vi.mocked(scanTab).mockResolvedValue(page([field("a", "Do you need sponsorship?", "combobox")]));
    vi.mocked(fillChoice).mockResolvedValue({ status: "no-match", current: "" });
    await mount();
    await run(() => hook.autofill("explicit-autofill"));
    expect(vi.mocked(fillChoice).mock.calls.filter(call => call[2].fieldId === "a")).toHaveLength(1);
    expect(hook.rows![0]).toMatchObject({ status: "manual" });
    expect([hook.fillCount, hook.hasOptionWork, hook.hasRouteWork]).toEqual([0, false, false]);
  });

  it("writes a field the page drew again under its write once more, at once, then fills the rest (2026-12-10)", async () => {
    vi.mocked(fillField).mockResolvedValueOnce({ status: "stale", current: "" });
    await mount();
    const attempts = vi.mocked(fillField).mock.calls.length;
    await run(() => hook.autofill());
    expect(vi.mocked(fillField).mock.calls.slice(attempts).map(call => call[2].fieldId)).toEqual(["a", "a", "b"]);
    expect(hook.outcome).toEqual({ filled: 2, handedBack: 0, stopped: false });
  });

  it("leaves a field the page won't take on either write for review, fills the rest and doesn't stop (2026-12-10)", async () => {
    vi.mocked(fillField).mockImplementation(async (_tab, _frame, request) =>
      request.fieldId === "a" ? { status: "changed", current: "" } : { status: "filled", current: "Phoenix" });
    await mount();
    const attempts = vi.mocked(fillField).mock.calls.length;
    await run(() => hook.autofill());
    expect(vi.mocked(fillField).mock.calls.slice(attempts).map(call => call[2].fieldId)).toEqual(["a", "a", "b"]);
    expect(hook.outcome).toEqual({ filled: 1, handedBack: 1, stopped: false });
    expect(hook.outcome?.reason).toBeUndefined();
    expect(hook.rows!.find(({ field }) => field.id === "a")).toMatchObject({ status: "manual" });
  });

  it("leaves a value someone put in the field during the run, rather than writing over it (2026-12-10)", async () => {
    vi.mocked(scanTab).mockImplementation(async () => page([
      field("a", "Email", "text", vi.mocked(fillField).mock.calls.length > 0 ? "typed@example.test" : ""), field("b", "City"),
    ], onSite));
    vi.mocked(fillField).mockResolvedValueOnce({ status: "changed", current: "typed@example.test" })
      .mockResolvedValue({ status: "filled", current: "Phoenix" });
    await mount();
    const attempts = vi.mocked(fillField).mock.calls.length;
    await run(() => hook.autofill());
    expect(vi.mocked(fillField).mock.calls.slice(attempts).map(call => call[2].fieldId)).toEqual(["a", "b"]);
    expect(hook.outcome).toEqual({ filled: 1, handedBack: 1, stopped: false });
  });

  it("picks a list's answer again by its wording when the page put in new options under the write (2026-12-10)", async () => {
    // Option ids restart with every look: the same options in another order are other ids.
    vi.mocked(scanTab).mockImplementation(async () => {
      const options = vi.mocked(fillField).mock.calls.length > 0
        ? [{ id: "o0", label: "Phoenix" }, { id: "o1", label: "Austin" }] : [{ id: "o0", label: "Austin" }, { id: "o1", label: "Phoenix" }];
      return page([{ ...field("b", "City", "select"), options }], onSite);
    });
    vi.mocked(fillField).mockResolvedValueOnce({ status: "stale", current: "" }).mockResolvedValue({ status: "filled", current: "Phoenix" });
    await mount();
    const attempts = vi.mocked(fillField).mock.calls.length;
    await run(() => hook.autofill());
    expect(vi.mocked(fillField).mock.calls.slice(attempts).map(call => call[2].write))
      .toEqual([{ type: "option", optionId: "o1" }, { type: "option", optionId: "o0" }]);
    expect(hook.outcome).toEqual({ filled: 1, handedBack: 0, stopped: false });
  });

  it("stops, saying BenchQ lost access, once the page can't be read mid-run, not a crash (2026-12-10)", async () => {
    vi.mocked(fillField).mockRejectedValue(new Error("Frame removed"));
    await mount();
    vi.mocked(scanTab).mockRejectedValue(new Error("No tab with id 7"));
    await run(() => hook.autofill());
    expect(hook.outcome).toMatchObject({ stopped: true, reason: "access" });
  });

  it("hands back a field the page emptied after a later answer, without writing it again (2026-12-10)", async () => {
    vi.mocked(rejectedFields).mockResolvedValueOnce(["a"]).mockResolvedValue([]);
    await mount();
    const attempts = vi.mocked(fillField).mock.calls.length;
    await run(() => hook.autofill());
    expect(vi.mocked(fillField).mock.calls.slice(attempts).map(call => call[2].fieldId)).toEqual(["a", "b"]);
    expect(hook.outcome).toEqual({ filled: 1, handedBack: 1, stopped: false });
    expect(hook.rows![0]).toMatchObject({ status: "manual", reason: "The page reset this value." });
  });

  it("catches a value the page reset once the run settled", async () => {
    vi.mocked(rejectedFields).mockResolvedValue(["a"]);
    await mount();
    await run(() => hook.autofill());
    expect(rejectedFields).toHaveBeenCalledWith(7, 0, 1, ["a", "b"]);
    expect(hook.outcome).toEqual({ filled: 1, handedBack: 1, stopped: false });
  });

  it("rescans afterwards to show what the page now holds", async () => {
    await mount();
    vi.mocked(scanTab).mockClear();
    await run(() => hook.autofill());
    expect(scanTab).toHaveBeenCalledTimes(1);
  });

  it("fills an existing select after its options load, then the question that selection reveals", async () => {
    const written = new Set<string>();
    vi.mocked(scanTab).mockImplementation(async () => page([
      field("a", "Email", "text", written.has("a") ? "priya@example.test" : ""),
      { ...field("b", "City", "select", written.has("b") ? "Phoenix" : ""),
        options: written.has("a") ? [{ id: "phoenix", label: "Phoenix" }] : [] },
      ...(written.has("b") ? [field("c", "Do you need sponsorship?", "text", written.has("c") ? "Yes" : "")] : []),
    ], onSite));
    vi.mocked(fillField).mockImplementation(async (_tab, _frame, { fieldId }) => {
      written.add(fieldId);
      return { status: "filled", current: "" };
    });
    await mount();
    expect(hook.fillCount).toBe(1);
    await run(() => hook.autofill());
    expect(vi.mocked(fillField).mock.calls.map(([, , req]) => req.fieldId)).toEqual(["a", "b", "c"]);
    expect(hook.outcome).toEqual({ filled: 3, handedBack: 0, stopped: false });
  });

  it("stops when a rescan between dependent questions detects another job", async () => {
    vi.mocked(scanTab).mockResolvedValue(page([field("a", "Email")], onSite));
    await mount();
    vi.mocked(scanTab).mockResolvedValue(page([field("b", "City")], elsewhere));
    await run(() => hook.autofill());
    expect(vi.mocked(fillField).mock.calls.map(([, , req]) => req.fieldId)).toEqual(["a"]);
    expect(hook.outcome?.stopped).toBe(true);
  });
});

describe("the refill loop", () => {
  it("doesn't offer a field again when the form reformats what was filled", async () => {
    await mount();
    vi.mocked(scanTab).mockResolvedValue(page([field("a", "Email", "text", "PRIYA@EXAMPLE.TEST"), field("b", "City", "text", "Phoenix, Arizona")]));
    await run(() => hook.autofill());
    expect(statuses()).toEqual([["a", "same"], ["b", "same"]]);
    expect(hook.fillCount).toBe(0);
    vi.mocked(fillField).mockClear();
    await run(() => hook.autofill());
    expect(fillField).not.toHaveBeenCalled();
  });

  it("leaves a value alone once the BDE has changed it", async () => {
    await mount();
    vi.mocked(scanTab).mockResolvedValue(page([field("a", "Email", "text", "PRIYA@EXAMPLE.TEST"), field("b", "City", "text", "Phoenix")]));
    await run(() => hook.autofill());
    vi.mocked(scanTab).mockResolvedValue(page([field("a", "Email", "text", "someone@else.test"), field("b", "City", "text", "Phoenix")]));
    await run(() => hook.rescan());
    expect(statuses()![0]).toEqual(["a", "kept"]);
    expect(hook.fillCount).toBe(0);
  });

  it("fills a field again once its saved answer changed, while it holds what BenchQ wrote (Q7)", async () => {
    await mount();
    vi.mocked(scanTab).mockResolvedValue(page([field("a", "Email", "text", "priya@example.test"), field("b", "City", "text", "Phoenix")]));
    await run(() => hook.autofill());
    expect(statuses()).toEqual([["a", "same"], ["b", "same"]]);
    vi.mocked(getResumeAnswers).mockResolvedValue([custom("Email", "priya@example.test"), custom("City", "Tempe"), custom("Do you need sponsorship?", "Yes")]);
    await run(() => hook.rescan());
    expect(statuses()).toEqual([["a", "same"], ["b", "ready"]]);
    expect(hook.fillCount).toBe(1);
  });

  it("leaves a changed answer's field alone once the BDE changed it", async () => {
    await mount();
    vi.mocked(scanTab).mockResolvedValue(page([field("a", "Email", "text", "priya@example.test"), field("b", "City", "text", "Phoenix")]));
    await run(() => hook.autofill());
    vi.mocked(scanTab).mockResolvedValue(page([field("a", "Email", "text", "priya@example.test"), field("b", "City", "text", "Mesa")]));
    await run(() => hook.rescan());
    vi.mocked(getResumeAnswers).mockResolvedValue([custom("Email", "priya@example.test"), custom("City", "Tempe"), custom("Do you need sponsorship?", "Yes")]);
    await run(() => hook.rescan());
    expect(statuses()![1]).toEqual(["b", "kept"]);
  });

  it("offers it again if the BDE empties it", async () => {
    await mount();
    vi.mocked(scanTab).mockResolvedValue(page([field("a", "Email", "text", "PRIYA@EXAMPLE.TEST"), field("b", "City")]));
    await run(() => hook.autofill());
    vi.mocked(scanTab).mockResolvedValue(page([field("a", "Email", "text", ""), field("b", "City")]));
    await run(() => hook.rescan());
    expect(statuses()![0]).toEqual(["a", "ready"]);
  });

  it("hands a field the page reset to another value to the BDE", async () => {
    vi.mocked(rejectedFields).mockResolvedValue(["a"]);
    await mount();
    vi.mocked(scanTab).mockResolvedValue(page([field("a", "Email", "text", "x"), field("b", "City")]));
    await run(() => hook.autofill());
    expect(hook.rows![0]).toMatchObject({ status: "manual", reason: "The page reset this value." });
  });

  it("hands a field the form flagged to the BDE", async () => {
    vi.mocked(flaggedFields).mockResolvedValue(["a"]);
    await mount();
    await run(() => hook.autofill());
    expect(flaggedFields).toHaveBeenCalledWith(7, 0, 1, ["a", "b"]);
    expect(hook.outcome).toEqual({ filled: 1, handedBack: 1, stopped: false });
    expect(hook.rows![0]).toMatchObject({ status: "manual", reason: "The form flagged this value." });
    expect(hook.rows![0]!.write).toBeUndefined();
  });

  it("counts a field once when the page reset it", async () => {
    vi.mocked(rejectedFields).mockResolvedValue(["a"]);
    await mount();
    await run(() => hook.autofill());
    expect(hook.rows![0]).toMatchObject({ status: "manual", reason: "The page reset this value." });
    expect(hook.outcome?.handedBack).toBe(1);
  });

  it("hands unverified fields back when their frame disappears during validation", async () => {
    vi.mocked(flaggedFields).mockRejectedValue(new Error("frame gone"));
    await mount();
    await run(() => hook.autofill());
    expect(hook.outcome).toEqual({ filled: 0, handedBack: 2, stopped: false });
    expect(hook.rows?.every(row => row.reason?.includes("verify"))).toBe(true);
  });

  const failOnce = () => vi.mocked(fillField).mockResolvedValueOnce({ status: "failed", current: "" });
  const scanned = (scanId: number): TabScan => ({ ...page([field("a", "Email"), field("b", "City")]), scanIds: new Map([[0, scanId]]) });

  it("hands a field it couldn't fill to the BDE", async () => {
    failOnce();
    await mount();
    await run(() => hook.autofill());
    expect(hook.rows![0]).toMatchObject({ status: "manual", reason: "The form didn't accept this value.", proposed: "priya@example.test" });
    expect(hook.rows![0]!.write).toBeUndefined();
    expect(hook.fillCount).toBe(0);
  });

  it("keeps it with the BDE through a rescan, an undo and a tab switch", async () => {
    failOnce();
    vi.mocked(undoFills).mockResolvedValue({ restored: 1, kept: 0, skipped: 0 });
    await mount();
    await run(() => hook.autofill());
    await run(() => hook.rescan());
    expect(hook.rows![0]!.status).toBe("manual");
    await run(() => hook.undo());
    expect(hook.rows![0]!.status).toBe("manual");
    await act(async () => { root.unmount(); });
    await mount();
    expect(hook.rows![0]!.status).toBe("manual");
  });

  it("offers it again once the page loads afresh", async () => {
    failOnce();
    vi.mocked(scanTab).mockResolvedValue(scanned(4));
    await mount();
    await run(() => hook.autofill());
    expect(hook.rows![0]!.status).toBe("manual");
    vi.mocked(scanTab).mockResolvedValue(scanned(1));
    await run(() => hook.rescan());
    expect(hook.rows![0]!.status).toBe("ready");
  });

  it("hands back a field that came back empty after filling", async () => {
    await mount();
    vi.mocked(scanTab).mockResolvedValue(page([field("a", "Email"), field("b", "City", "text", "Phoenix")]));
    await run(() => hook.autofill());
    expect(hook.rows![0]).toMatchObject({ status: "manual", reason: "The page reset this value." });
    expect(hook.rows![1]!.status).toBe("same");
  });
});

describe("undo", () => {
  it("reports what it restored and offers the fields again", async () => {
    vi.mocked(undoFills).mockResolvedValue({ restored: 2, kept: 0, skipped: 0 });
    await mount();
    vi.mocked(scanTab).mockResolvedValue(page([field("a", "Email", "text", "PRIYA@EXAMPLE.TEST"), field("b", "City")]));
    await run(() => hook.autofill());
    vi.mocked(scanTab).mockResolvedValue(page([field("a", "Email", "text", "PRIYA@EXAMPLE.TEST"), field("b", "City")]));
    await run(() => hook.undo());
    expect(hook.undoNote).toBe("Restored 2 fields.");
    expect(statuses()![0]).toEqual(["a", "ready"]);
  });

  it("says what it kept and couldn't clear", async () => {
    vi.mocked(undoFills).mockResolvedValue({ restored: 1, kept: 2, skipped: 1 });
    await mount();
    await run(() => hook.undo());
    expect(hook.undoNote).toBe("Restored 1 field. Kept 2 fields you changed. 1 field couldn't be restored. Check the form on the page.");
  });

  it("says when the page has moved on", async () => {
    vi.mocked(undoFills).mockRejectedValue(new Error("gone"));
    await mount();
    await run(() => hook.undo());
    expect(hook.undoNote).toContain("Could not undo");
  });
});

const typed = (...values: [string, string][]) => vi.mocked(readTab).mockResolvedValue({ values: new Map(values), moved: false });

async function finalForm() {
  let form: AppliedForm = { fields: [] };
  await run(async () => { form = (await hook.finalForm()).form; });
  return form;
}

describe("the list as it fills", () => {
  const paused = () => {
    let finish: (result: FillResult) => void = () => undefined;
    vi.mocked(fillField)
      .mockResolvedValueOnce({ status: "filled", current: "priya@example.test" })
      .mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    return (result: FillResult) => finish(result);
  };

  it("ticks each field as soon as it's filled, before the run ends", async () => {
    const finish = paused();
    await mount();
    let done = Promise.resolve();
    await act(async () => { done = hook.autofill(); });
    expect(hook.filling).toBe(true);
    expect(hook.rows![0]).toMatchObject({ status: "same", field: { current: "priya@example.test" } });
    expect(hook.rows![1]).toMatchObject({ status: "ready", field: { current: "" } });
    expect(hook.outcome).toBeNull();
    await act(async () => { finish({ status: "filled", current: "Phoenix" }); await done; });
    expect(hook.filling).toBe(false);
    expect(hook.outcome).toEqual({ filled: 2, handedBack: 0, stopped: false });
  });

  it("shows a field it couldn't fill as soon as it knows", async () => {
    vi.mocked(fillField).mockResolvedValueOnce({ status: "failed", current: "" });
    const blocked = new Promise<FillResult>(() => undefined);
    vi.mocked(fillField).mockReturnValueOnce(blocked);
    await mount();
    await act(async () => { void hook.autofill(); });
    expect(hook.rows![0]).toMatchObject({ status: "manual", reason: "The form didn't accept this value." });
    expect(hook.rows![0]!.write).toBeUndefined();
  });

  it("keeps filling the fields it set out to", async () => {
    await mount();
    await run(() => hook.autofill());
    expect(vi.mocked(fillField).mock.calls.map(([, , request]) => request.fieldId)).toEqual(["a", "b"]);
  });
});

describe("a run the panel leaves before it ends", () => {
  it("is queued for when the panel is back on the page, and isn't once a run has ended there", async () => {
    let release = () => undefined as void;
    vi.mocked(fillField).mockImplementationOnce(() => new Promise((resolve) => { release = () => resolve({ status: "filled", current: "priya@example.test" }); }));
    await mount();
    expect(hook.resumeQueued).toBe(false);
    let running: Promise<void> = Promise.resolve();
    await act(async () => { running = hook.autofill(); });
    await wait(5);
    // The BDE goes to another tab: this tab's panel goes, mid-run.
    await act(async () => { root.unmount(); });
    release();
    await running;
    await mount();
    expect(hook.resumeQueued).toBe(true);
    // The panel goes on with it, and this time it ends here: nothing is left queued.
    await run(() => hook.autofill());
    expect(hook.resumeQueued).toBe(false);
    await act(async () => { root.unmount(); });
    await mount();
    expect(hook.resumeQueued).toBe(false);
  });
});

describe("an answer the BDE picks in the panel", () => {
  it("goes on a question that shows its answers, a sensitive one too, as any fill does", async () => {
    const radios = { ...field("q", "Have you worked here before?", "radio"), options: [{ id: "y", label: "Yes" }, { id: "n", label: "No" }] };
    vi.mocked(scanTab).mockResolvedValue(page([radios, field("c", "Remember my username", "checkbox")], onSite));
    await mount();
    expect(hook.rows!.find((row) => row.field.id === "c")!.status).toBe("blocked");
    await run(() => hook.choose(hook.rows!.find((row) => row.field.id === "q")!, "No"));
    expect(vi.mocked(fillField).mock.calls.at(-1)![2]).toMatchObject({ fieldId: "q", write: { type: "option", optionId: "n" } });
    // Quietly, as a pick in a dropdown: no run, so the panel shows no Autofilling for it.
    expect(hook.outcome).toBeNull();
    expect(hook.run).toBeNull();
    await run(() => hook.choose(hook.rows!.find((row) => row.field.id === "c")!, "Yes"));
    expect(vi.mocked(fillField).mock.calls.at(-1)![2]).toMatchObject({ fieldId: "c", write: { type: "check", checked: true } });
  });
});

describe("following the form", () => {
  const fieldsWithNoAnswer = () => page([field("n", "Nickname"), field("a", "Email")]);

  it("ticks a field the BDE filled by hand", async () => {
    vi.mocked(scanTab).mockResolvedValue(fieldsWithNoAnswer());
    await mount();
    expect(hook.rows![0]).toMatchObject({ status: "manual", field: { current: "" } });
    typed(["0:n", "Pri"], ["0:a", ""]);
    await finalForm();
    expect(hook.rows![0]).toMatchObject({ status: "manual", field: { current: "Pri" } });
  });

  it("leaves what the BDE typed out of the next Autofill", async () => {
    await mount();
    typed(["0:a", "mine@example.test"], ["0:b", ""]);
    await finalForm();
    expect(statuses()).toEqual([["a", "kept"], ["b", "ready"]]);
    expect(hook.fillCount).toBe(1);
    await run(() => hook.autofill());
    expect(vi.mocked(fillField).mock.calls.map(([, , request]) => request.fieldId)).toEqual(["b"]);
  });

  it("remembers that through a tab switch", async () => {
    await mount();
    await act(async () => { root.unmount(); });
    vi.mocked(scanTab).mockResolvedValue(page([field("a", "Email", "text", "mine@example.test"), field("b", "City")]));
    await mount();
    expect(statuses()).toEqual([["a", "kept"], ["b", "ready"]]);
  });

  it("takes back a field it handed over once the BDE fills it", async () => {
    vi.mocked(fillField).mockResolvedValueOnce({ status: "failed", current: "" });
    await mount();
    await run(() => hook.autofill());
    expect(hook.rows![0]).toMatchObject({ status: "manual", reason: "The form didn't accept this value." });
    typed(["0:a", "mine@example.test"], ["0:b", ""]);
    await finalForm();
    expect(hook.rows![0]!.status).toBe("kept");
  });

  it("offers a field again when the BDE empties it", async () => {
    await mount();
    typed(["0:a", "mine@example.test"]);
    await finalForm();
    typed(["0:a", ""]);
    await finalForm();
    expect(statuses()![0]).toEqual(["a", "ready"]);
  });

  it("doesn't count what BenchQ wrote as the BDE's", async () => {
    await mount();
    vi.mocked(scanTab).mockResolvedValue(page([field("a", "Email", "text", "priya@example.test"), field("b", "City", "text", "Phoenix")]));
    await run(() => hook.autofill());
    vi.mocked(undoFills).mockResolvedValue({ restored: 2, kept: 0, skipped: 0 });
    vi.mocked(scanTab).mockResolvedValue(page([field("a", "Email", "text", "old@example.test"), field("b", "City")]));
    await run(() => hook.undo());
    expect(statuses()).toEqual([["a", "ready"], ["b", "ready"]]);
  });

  it("keeps no copy of a field it never fills", async () => {
    vi.mocked(scanTab).mockResolvedValue(page([field("s", "Social security number", "text", "123-45-6789"), field("a", "Email")]));
    await mount();
    typed(["0:s", "000-00-0000"], ["0:a", ""]);
    await finalForm();
    expect(statuses()).toEqual([["s", "blocked"], ["a", "ready"]]);
    expect(hook.rows![0]!.field.current).toBe("000-00-0000");
  });

  it("leaves the rows alone when nothing changed", async () => {
    await mount();
    const before = hook.rows;
    typed(["0:a", ""], ["0:b", ""]);
    await finalForm();
    expect(hook.rows).toBe(before);
  });

  it("scans by itself when the form changes shape, with the answers it already has", async () => {
    await mount();
    vi.mocked(scanTab).mockClear();
    vi.mocked(getResumeAnswers).mockClear();
    vi.mocked(scanTab).mockResolvedValue(page([field("a", "Email"), field("b", "City"), field("c", "Do you need sponsorship?")]));
    vi.mocked(readTab).mockResolvedValue({ values: new Map(), moved: true });
    await finalForm();
    expect(scanTab).toHaveBeenCalledTimes(1);
    expect(getResumeAnswers).not.toHaveBeenCalled();
    expect(hook.rows).toHaveLength(3);
  });

  it("copes with a page it can't reach", async () => {
    await mount();
    vi.mocked(readTab).mockRejectedValue(new Error("No tab"));
    await finalForm();
    expect(hook.error).toBe("");
    expect(hook.rows).toHaveLength(2);
  });

  it("waits for a run to finish", async () => {
    vi.mocked(fillField).mockReturnValue(new Promise(() => undefined));
    await mount();
    await act(async () => { void hook.autofill(); });
    vi.mocked(readTab).mockClear();
    await finalForm();
    expect(readTab).not.toHaveBeenCalled();
  });

  it("waits for a first scan that hasn't worked", async () => {
    vi.mocked(scanTab).mockRejectedValue(new Error("Cannot access"));
    await mount();
    await finalForm();
    expect(readTab).not.toHaveBeenCalled();
  });
});

describe("the next page of a form (07 Q4)", () => {
  // Other questions than the first page's: a field without an id of its own is known by its label.
  const nextPage = page([field("s", "Do you need sponsorship?"), field("e", "Nickname")]);
  /** The form moves on: its fields went and new ones came. */
  async function moveOn(next: TabScan) {
    vi.mocked(scanTab).mockResolvedValue(next);
    vi.mocked(readTab).mockResolvedValue({ values: new Map(), moved: true });
    await finalForm();
    vi.mocked(readTab).mockResolvedValue({ values: new Map(), moved: false });
  }
  const filledIds = () => vi.mocked(fillField).mock.calls.map(([, , request]) => request.fieldId);

  it("fills on its own once the BDE has run Autofill on this application, after the page goes still", async () => {
    await mount();
    await run(() => hook.autofill());
    expect(hook.isFollowingSteps).toBe(true);
    vi.mocked(fillField).mockClear();
    await moveOn(nextPage);
    await wait(50);
    expect(filledIds()).toEqual(["s"]);
  });

  it("waits for the BDE's first Autofill", async () => {
    await mount();
    expect(hook.isFollowingSteps).toBe(false);
    await moveOn(nextPage);
    await wait(50);
    expect(fillField).not.toHaveBeenCalled();
    expect(hook.rows!.map(({ field: { id } }) => id)).toEqual(["s", "e"]);
  });

  it("leaves a question an answer brought out to the next Autofill: that's not a new page", async () => {
    vi.mocked(scanTab).mockResolvedValue(page([field("a", "Email"), field("b", "City"), field("n", "Nickname")]));
    await mount();
    await run(() => hook.autofill());
    vi.mocked(fillField).mockClear();
    await moveOn(page([field("a", "Email", "text", "priya@example.test"), field("b", "City", "text", "Phoenix"), field("n", "Nickname"), field("s", "Do you need sponsorship?")]));
    await wait(50);
    expect(fillField).not.toHaveBeenCalled();
  });

  it("fills the next page of a job the BDE confirmed", async () => {
    vi.mocked(scanTab).mockResolvedValue(page([field("a", "Email"), field("b", "City")], elsewhere));
    await mount({ ...connection, confirmedHosts: [confirmationKey(elsewhere.url, "Data Analyst")] });
    await run(() => hook.autofill());
    vi.mocked(fillField).mockClear();
    await moveOn(page(nextPage.fields, elsewhere));
    await wait(50);
    expect(filledIds()).toEqual(["s"]);
  });

  it("waits for the BDE when the next page shows another job on a site where they confirmed one", async () => {
    vi.mocked(scanTab).mockResolvedValue(page([field("a", "Email"), field("b", "City")], elsewhere));
    await mount({ ...connection, confirmedHosts: [confirmationKey(elsewhere.url, "Data Analyst")] });
    await run(() => hook.autofill());
    vi.mocked(fillField).mockClear();
    await moveOn(page(nextPage.fields, { ...elsewhere, heading: "Product Manager" }));
    await wait(50);
    expect(fillField).not.toHaveBeenCalled();
    expect(hook.needsConfirmation).toBe(true);
  });

  it("stops after Undo, until the BDE runs Autofill again", async () => {
    vi.mocked(undoFills).mockResolvedValue({ restored: 2, kept: 0, skipped: 0 });
    await mount();
    await run(() => hook.autofill());
    await run(() => hook.undo());
    expect(hook.isFollowingSteps).toBe(false);
    vi.mocked(fillField).mockClear();
    await moveOn(nextPage);
    await wait(50);
    expect(fillField).not.toHaveBeenCalled();
  });
});

describe("the regular check", () => {
  const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

  async function mountWithFakeTimers() {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    root = createRoot(document.createElement("div"));
    await act(async () => { root.render(<Harness value={connection} />); });
    await advance(1);
  }

  afterEach(() => {
    vi.useRealTimers();
    delete (document as { visibilityState?: string }).visibilityState;
  });

  it("looks at the form every two seconds", async () => {
    await mountWithFakeTimers();
    expect(readTab).not.toHaveBeenCalled();
    await advance(2000);
    expect(readTab).toHaveBeenCalledTimes(1);
    expect(readTab).toHaveBeenCalledWith(7, expect.objectContaining({ unreadableFrames: 0 }));
    await advance(2000);
    expect(readTab).toHaveBeenCalledTimes(2);
  });

  it("shows what changed without being asked", async () => {
    await mountWithFakeTimers();
    typed(["0:a", "mine@example.test"], ["0:b", ""]);
    await advance(2000);
    expect(hook.rows![0]!.field.current).toBe("mine@example.test");
  });

  it("doesn't overlap: the next look waits for this one", async () => {
    await mountWithFakeTimers();
    vi.mocked(readTab).mockReturnValue(new Promise(() => undefined));
    await advance(10000);
    expect(readTab).toHaveBeenCalledTimes(1);
  });

  it("doesn't let a page that won't answer hold up Mark applied", async () => {
    await mountWithFakeTimers();
    vi.mocked(readTab).mockReturnValue(new Promise(() => undefined));
    let form: AppliedForm | null = null;
    void hook.finalForm().then((found) => { form = found.form; });
    await advance(3999);
    expect(form).toBeNull();
    await advance(1);
    expect(form).toEqual({ fields: [] });
  });

  it("rests while the panel can't be seen", async () => {
    await mountWithFakeTimers();
    Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
    await advance(6000);
    expect(readTab).not.toHaveBeenCalled();
    delete (document as { visibilityState?: string }).visibilityState;
    await advance(2000);
    expect(readTab).toHaveBeenCalledTimes(1);
  });

  it("stops when it closes", async () => {
    await mountWithFakeTimers();
    await act(async () => { root.unmount(); });
    await advance(6000);
    expect(readTab).not.toHaveBeenCalled();
    vi.useRealTimers();
    await mount();
  });
});

describe("the form for Mark applied", () => {
  it("says who filled what", async () => {
    vi.mocked(scanTab).mockResolvedValue(page([field("a", "Email"), field("n", "Nickname")]));
    await mount();
    vi.mocked(fillField).mockResolvedValue({ status: "filled", current: "priya@example.test" });
    vi.mocked(scanTab).mockResolvedValue(page([field("a", "Email", "text", "priya@example.test"), field("n", "Nickname")]));
    await run(() => hook.autofill());
    typed(["0:a", "priya@example.test"], ["0:n", "Pri"]);
    expect((await finalForm()).fields).toEqual([
      { label: "Email", value: "priya@example.test", required: false, source: "autofill" },
      { label: "Nickname", value: "Pri", required: false, source: "bde" },
    ]);
  });

  it("calls a fix to what BenchQ filled the BDE's", async () => {
    await mount();
    vi.mocked(scanTab).mockResolvedValue(page([field("a", "Email", "text", "priya@example.test"), field("b", "City", "text", "Phoenix")]));
    await run(() => hook.autofill());
    typed(["0:a", "priya@work.test"], ["0:b", "Phoenix"]);
    expect((await finalForm()).fields.map(({ value, source }) => [value, source])).toEqual([["priya@work.test", "bde"], ["Phoenix", "autofill"]]);
  });

  it("carries the form's required flag", async () => {
    vi.mocked(scanTab).mockResolvedValue(page([{ ...field("n", "Nickname", "text", "Pri"), required: true }]));
    await mount();
    expect((await finalForm()).fields[0]!.required).toBe(true);
  });

  it("requires a successful read with no outstanding required fields", async () => {
    vi.mocked(scanTab).mockResolvedValue(page([{ ...field("n", "Nickname"), required: true }]));
    await mount();
    let result: { form: AppliedForm; complete: boolean } = { form: { fields: [] }, complete: true };
    typed(["0:n", ""]);
    await run(async () => { result = await hook.finalForm(); });
    expect(result.complete).toBe(false);
    typed(["0:n", "Pri"]);
    await run(async () => { result = await hook.finalForm(); });
    expect(result.complete).toBe(true);
    vi.mocked(readTab).mockRejectedValue(new Error("page gone"));
    await run(async () => { result = await hook.finalForm(); });
    expect(result.complete).toBe(false);
  });

  it("does not mark an unreadable embedded form as complete from the empty outer page", async () => {
    vi.mocked(scanTab).mockResolvedValue({ ...page([]), unreadableFrames: 1 });
    await mount();
    await run(async () => { expect((await hook.finalForm()).complete).toBe(false); });
  });

  it("does not mark an unreadable application frame complete when the outer page has fields", async () => {
    vi.mocked(scanTab).mockResolvedValue({ ...page([field("outer", "Search")]), unreadableFrames: 1, unreadableApplicationFrames: 1 });
    await mount();
    await run(async () => { expect((await hook.finalForm()).complete).toBe(false); });
  });

  it("keeps every page of the form", async () => {
    vi.mocked(scanTab).mockResolvedValue(page([field("n", "Nickname", "text", "Pri")]));
    await mount();
    vi.mocked(scanTab).mockResolvedValue({ ...page([field("c", "Cover note", "text", "Hello")]), scanIds: new Map([[0, 2]]) });
    await run(() => hook.rescan());
    expect((await finalForm()).fields.map(({ label }) => label)).toEqual(["Nickname", "Cover note"]);
  });

  it("keeps it through a page load, a tab switch and a form that has gone", async () => {
    vi.mocked(scanTab).mockResolvedValue({ ...page([field("n", "Nickname", "text", "Pri")]), scanIds: new Map([[0, 3]]) });
    await mount();
    vi.mocked(scanTab).mockResolvedValue(page([]));
    await run(() => hook.rescan());
    await act(async () => { root.unmount(); });
    await mount();
    vi.mocked(readTab).mockRejectedValue(new Error("No tab"));
    expect((await finalForm()).fields.map(({ value }) => value)).toEqual(["Pri"]);
  });

  it("shares it between the tabs of one job", async () => {
    vi.mocked(scanTab).mockResolvedValue(page([field("n", "Nickname", "text", "Pri")]));
    await mount();
    await act(async () => { root.unmount(); });
    vi.mocked(scanTab).mockResolvedValue(page([field("c", "Cover note", "text", "Hello")]));
    await mount({ ...connection, tabId: 8 });
    expect((await finalForm()).fields.map(({ label }) => label)).toEqual(["Nickname", "Cover note"]);
  });

  it("keeps it apart from another job's", async () => {
    vi.mocked(scanTab).mockResolvedValue(page([field("n", "Nickname", "text", "Pri")]));
    await mount();
    await act(async () => { root.unmount(); });
    vi.mocked(scanTab).mockResolvedValue(page([]));
    await mount({ ...connection, applicationId: "app-2" });
    expect((await finalForm()).fields).toEqual([]);
  });

  // The panel holds while it asks whether the tab moved on to another job (PR #140, fifth review).
  const holdOn = async (isHeld: boolean) => {
    await act(async () => { root.render(<Harness value={connection} isHeld={isHeld} />); });
    await wait(5);
  };
  const otherJob = { ...page([field("s", "Salary expectation", "text", "90000")]), scanIds: new Map([[0, 2]]) };

  it("takes nothing from another job's page while held, and the job's own page once the tab is back", async () => {
    vi.mocked(scanTab).mockResolvedValue(page([field("n", "Nickname", "text", "Pri")]));
    await mount();
    await holdOn(true);
    vi.mocked(scanTab).mockResolvedValue(otherJob);
    await run(() => hook.rescan());
    // The look goes on while held (it's how the job is checked), but none of it goes into this application's form.
    expect(hook.rows?.map(({ field: { id } }) => id)).toEqual(["s"]);
    typed(["0:s", "95000"]);
    expect((await finalForm()).fields.map(({ label }) => label)).toEqual(["Nickname"]);
    vi.mocked(readTab).mockResolvedValue({ values: new Map(), moved: false });
    vi.mocked(scanTab).mockResolvedValue({ ...page([field("n", "Nickname", "text", "Priya")]), scanIds: new Map([[0, 3]]) });
    await holdOn(false);
    expect((await finalForm()).fields.map(({ label, value }) => [label, value])).toEqual([["Nickname", "Priya"]]);
  });

  it("takes in the page the BDE kept the tab connected on", async () => {
    vi.mocked(scanTab).mockResolvedValue(page([field("n", "Nickname", "text", "Pri")]));
    await mount();
    await holdOn(true);
    vi.mocked(scanTab).mockResolvedValue({ ...page([field("c", "Cover note", "text", "Hello")]), scanIds: new Map([[0, 2]]) });
    await run(() => hook.rescan());
    expect((await finalForm()).fields.map(({ label }) => label)).toEqual(["Nickname"]);
    await holdOn(false);
    expect((await finalForm()).fields.map(({ label }) => label)).toEqual(["Nickname", "Cover note"]);
  });

  it("keeps the rows from a held look out of the form, though the hold lifts, until a fresh look replaces them", async () => {
    vi.mocked(scanTab).mockResolvedValue(page([field("n", "Nickname", "text", "Pri")]));
    await mount();
    await holdOn(true);
    vi.mocked(scanTab).mockResolvedValue(otherJob);
    await run(() => hook.rescan());
    // The fresh look after the hold can't read the page, so the rows on show are still the other job's.
    vi.mocked(scanTab).mockRejectedValue(new Error("The frame went away"));
    await holdOn(false);
    typed(["0:s", "95000"]);
    expect((await finalForm()).fields.map(({ label }) => label)).toEqual(["Nickname"]);
  });

  it("takes in the latest change as it marks the job applied", async () => {
    vi.mocked(scanTab).mockResolvedValue(page([field("n", "Nickname", "text", "Pri")]));
    await mount();
    typed(["0:n", "Priya"]);
    expect((await finalForm()).fields.map(({ value }) => value)).toEqual(["Priya"]);
  });

  it("drops what the BDE emptied and what Undo took back", async () => {
    await mount();
    vi.mocked(scanTab).mockResolvedValue(page([field("a", "Email", "text", "priya@example.test"), field("b", "City", "text", "Phoenix")]));
    await run(() => hook.autofill());
    typed(["0:a", ""], ["0:b", "Phoenix"]);
    expect((await finalForm()).fields.map(({ label }) => label)).toEqual(["City"]);
    vi.mocked(undoFills).mockResolvedValue({ restored: 1, kept: 0, skipped: 0 });
    vi.mocked(scanTab).mockResolvedValue(page([field("a", "Email"), field("b", "City")]));
    await run(() => hook.undo());
    typed();
    expect((await finalForm()).fields).toEqual([]);
  });

  it("leaves out what must never be stored, and an upload is only its name", async () => {
    vi.mocked(scanTab).mockResolvedValue(page([
      field("s", "Social security number", "text", "123-45-6789"), field("d", "Date of birth", "date", "1990-01-01"),
      field("c", "Credit card number", "text", "4111111111111111"), field("x", "Passport number", "text", "X1234567"),
      field("g", "Gender", "text", "Female"), field("r", "Resume", "file", "priya.pdf"), field("n", "Nickname", "text", "Pri"),
    ]));
    await mount();
    // Gender is counted as a self-ID field with no answer (2026-12-13); its answer is never kept.
    expect((await finalForm()).fields.map(({ label, value }) => [label, value])).toEqual([["Self-identification", ""], ["Resume", "priya.pdf"], ["Nickname", "Pri"]]);
  });

  it("is empty when the form couldn't be read, so Mark applied still works", async () => {
    vi.mocked(scanTab).mockRejectedValue(new Error("Cannot access"));
    await mount();
    expect(await finalForm()).toEqual({ fields: [] });
  });

  it("goes with the rest at sign-out", async () => {
    vi.mocked(scanTab).mockResolvedValue(page([field("n", "Nickname", "text", "Pri")]));
    await mount();
    forgetTabs();
    vi.mocked(readTab).mockRejectedValue(new Error("No tab"));
    expect(await finalForm()).toEqual({ fields: [] });
  });
});

describe("the picked résumé's file (07 Q49–Q52)", () => {
  const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  const pdf = { mimeType: "application/pdf", data: "JVBERi0=" };
  const NAME = "Priya Shah - Java Developer.pdf";
  const upload = (current = "") => field("r", "Resume/CV", "file", current);

  afterEach(() => { vi.useRealTimers(); });

  it("puts the file on once a run, though the site draws a new upload once it has it", async () => {
    vi.mocked(getResumeFile).mockResolvedValue(pdf);
    // Each look is a fresh read of the page, as the tab gives it.
    let onPage = { upload: "r", email: "" };
    // A scan names each control by the element itself (`stableId`): a redrawn upload is a new one.
    vi.mocked(scanTab).mockImplementation(async () => page([{ ...field(onPage.upload, "Resume/CV", "file"), stableId: `el-${onPage.upload}` },
      { ...field("a", "Email", "text", onPage.email), stableId: "el-a" }], onSite));
    vi.mocked(fillField).mockImplementation(async (_tab, _frame, { write }) => {
      // The site takes the file, then draws a new, empty upload where the one BenchQ used was.
      if (write.type === "file") onPage = { ...onPage, upload: "r2" };
      if (write.type === "text") onPage = { ...onPage, email: write.value };
      return { status: "filled", current: write.type === "file" ? NAME : write.type === "text" ? write.value : "" };
    });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    root = createRoot(document.createElement("div"));
    await act(async () => { root.render(<Harness value={connection} />); });
    await advance(1);
    const running = hook.autofill();
    await advance(500 * 30);
    await act(async () => { await running; });
    expect(vi.mocked(fillField).mock.calls.filter(([, , request]) => request.write.type === "file")).toHaveLength(1);
    expect(hook.rows!.find((row) => row.field.id === "r2")?.reason).not.toBe("The page reset this value.");
  });

  it("knows its file is on the form when the site empties the upload and shows the file as a chip, never a reset", async () => {
    vi.mocked(getResumeFile).mockResolvedValue(pdf);
    vi.mocked(scanTab).mockResolvedValue(page([upload(), field("a", "Email")], onSite));
    vi.mocked(fillField).mockImplementation(async (_tab, _frame, { write }) => {
      if (write.type === "file") vi.mocked(fileShownOnPage).mockResolvedValue(true);
      return { status: "filled", current: write.type === "file" ? NAME : write.type === "text" ? write.value : "" };
    });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    root = createRoot(document.createElement("div"));
    await act(async () => { root.render(<Harness value={connection} />); });
    await advance(1);
    const running = hook.autofill();
    await advance(500 * 24);
    await act(async () => { await running; });
    const resume = hook.rows!.find((row) => row.field.id === "r")!;
    expect(resume).toMatchObject({ status: "same", field: { current: NAME } });
    expect(resume.reason).toBeUndefined();
  });

  it("knows its own file and answers when the panel opens again on the page, and forgets them after a reload", async () => {
    vi.mocked(getResumeFile).mockResolvedValue(pdf);
    let onPage = { r: "", a: "" };
    let loadId = "load-1";
    vi.mocked(scanTab).mockImplementation(async () => ({ ...page([upload(onPage.r), field("a", "Email", "text", onPage.a)], onSite), loadId }));
    vi.mocked(fillField).mockImplementation(async (_tab, _frame, { fieldId, write }) => {
      const value = write.type === "file" ? NAME : write.type === "text" ? write.value : "";
      onPage = { ...onPage, [fieldId]: value };
      return { status: "filled", current: value };
    });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const open = async () => {
      root = createRoot(document.createElement("div"));
      await act(async () => { root.render(<Harness value={connection} />); });
      await advance(1);
    };
    const close = async () => {
      await act(async () => { root.unmount(); });
      forgetOpenTabs();
    };
    await open();
    const running = hook.autofill();
    await advance(500 * 24);
    await act(async () => { await running; });
    expect(onPage).toEqual({ r: NAME, a: "priya@example.test" });
    expect(statuses()).toEqual([["r", "same"], ["a", "same"]]);
    // Closed and opened again on the same page: the file and the answer are still BenchQ's own, so nothing is offered
    // to replace, and the file shows as attached.
    await close();
    await open();
    expect(statuses()).toEqual([["r", "same"], ["a", "same"]]);
    expect(hook.fillCount).toBe(0);
    expect(hook.attachedFile).toBe(NAME);
    // The page held it, not Chrome storage: no answer goes there (PR #169's review).
    expect(recallPageMemory).toHaveBeenCalledWith(7, "user-1:app-1");
    expect(JSON.stringify([...fake.session])).not.toContain("priya@example.test");
    expect([...fake.session.keys()].filter((key) => key.startsWith("autofill-memory:"))).toEqual([]);
    // The page loads again: a new form, and what BenchQ knew of the old one is gone.
    await close();
    loadId = "load-2";
    onPage = { r: "", a: "" };
    await open();
    expect(statuses()).toEqual([["r", "ready"], ["a", "ready"]]);
  });

  it("goes on first, and the answers go on once the form is still, over what the site read from it", async () => {
    vi.mocked(getResumeFile).mockResolvedValue(pdf);
    vi.mocked(scanTab).mockResolvedValue(page([upload(), field("a", "Email")], onSite));
    vi.mocked(fillField).mockImplementation(async (_tab, _frame, { write }) => {
      // The site reads the file and fills the email itself, as Lever does.
      if (write.type === "file") vi.mocked(scanTab).mockResolvedValue(page([upload(NAME), field("a", "Email", "text", "site@parsed.test")], onSite));
      return { status: "filled", current: write.type === "file" ? NAME : write.type === "text" ? write.value : "" };
    });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    root = createRoot(document.createElement("div"));
    await act(async () => { root.render(<Harness value={connection} />); });
    await advance(1);
    expect(hook.attachment).toBe(NAME);
    expect(statuses()).toEqual([["r", "ready"], ["a", "ready"]]);
    const running = hook.autofill();
    await advance(500 * 24);
    await act(async () => { await running; });
    // Each fill carries its run's id; what matters here is what was written, in order.
    const calls = vi.mocked(fillField).mock.calls;
    const requests = calls.map(([, , { scanId, fieldId, current, write }]) => ({ scanId, fieldId, current, write }));
    expect(calls[0]?.[2].attempt?.run).toEqual(expect.any(String));
    expect(calls[1]?.[2].attempt?.run).toBe(calls[0]?.[2].attempt?.run);
    expect(requests).toEqual([
      { scanId: 1, fieldId: "r", current: "", write: { type: "file", name: NAME, ...pdf, id: "benchq:res-1:" } },
      { scanId: 1, fieldId: "a", current: "site@parsed.test", write: { type: "text", value: "priya@example.test" } },
    ]);
    const answered = vi.mocked(fillField).mock.invocationCallOrder[1]!;
    // Five looks at least (2 s), still for three, before the answers go on.
    expect(vi.mocked(readTab).mock.invocationCallOrder.filter((order) => order < answered).length).toBeGreaterThanOrEqual(5);
    expect(hook.outcome).toEqual({ filled: 2, handedBack: 0, stopped: false });
    // The panel keeps the attached file's name, for when the site swaps its input for a chip (07 Q53); Undo forgets it.
    expect(hook.attachedFile).toBe(NAME);
    vi.mocked(undoFills).mockResolvedValue({ restored: 2, kept: 0, skipped: 0 });
    await act(async () => { const undoing = hook.undo(); await vi.advanceTimersByTimeAsync(500 * 24); await undoing; });
    expect(hook.attachedFile).toBeNull();
  });

  it("writes nothing more once the tab moves on to another job while the file settles (PR #140, third review)", async () => {
    vi.mocked(getResumeFile).mockResolvedValue(pdf);
    vi.mocked(scanTab).mockResolvedValue(page([upload(), field("a", "Email")], onSite));
    vi.mocked(fillField).mockImplementation(async (_tab, _frame, { write }) =>
      ({ status: "filled", current: write.type === "file" ? NAME : write.type === "text" ? write.value : "" }));
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    root = createRoot(document.createElement("div"));
    await act(async () => { root.render(<Harness value={connection} />); });
    await advance(1);
    const running = hook.autofill();
    await advance(500);
    expect(vi.mocked(fillField).mock.calls.map(([, , { fieldId }]) => fieldId)).toEqual(["r"]);
    // The file went on and the form is settling: the panel now asks whether the tab moved on to another job.
    await act(async () => { root.render(<Harness value={connection} isHeld />); });
    await advance(500 * 24);
    await act(async () => { await running; });
    expect(vi.mocked(fillField).mock.calls.map(([, , { fieldId }]) => fieldId)).toEqual(["r"]);
    expect(hook.outcome).toMatchObject({ stopped: true });
  });

  it("goes on with the answers when the page swapped its upload out, and leaves that upload to the BDE", async () => {
    vi.mocked(getResumeFile).mockResolvedValue(pdf);
    vi.mocked(scanTab).mockResolvedValue(page([upload(), field("a", "Email")], onSite));
    vi.mocked(fillField).mockImplementation(async (_tab, _frame, { write }) =>
      (write.type === "file" ? { status: "stale", current: "" } : { status: "filled", current: write.type === "text" ? write.value : "" }));
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    root = createRoot(document.createElement("div"));
    await act(async () => { root.render(<Harness value={connection} />); });
    await advance(1);
    const running = hook.autofill();
    await advance(500 * 24);
    await act(async () => { await running; });
    expect(vi.mocked(fillField).mock.calls.map(([, , request]) => request.write.type)).toEqual(["file", "text"]);
    expect(hook.outcome).toEqual({ filled: 1, handedBack: 1, stopped: false });
    expect(hook.rows!.find(({ field: { id } }) => id === "r")).toMatchObject({ status: "manual", reason: "The page changed this upload, so change the file there." });
  });

  /** BenchQ attaches its own file; the site then shows `after` (the upload as the page now has it, or none). */
  async function attachBenchQFile(after: TabField[] = [upload(NAME), field("a", "Email", "text", "priya@example.test")]) {
    vi.mocked(getResumeFile).mockResolvedValue(pdf);
    vi.mocked(scanTab).mockResolvedValue(page([{ ...upload(), required: true, complete: false }, field("a", "Email", "text", "priya@example.test")], onSite));
    vi.mocked(fillField).mockImplementation(async (_tab, _frame, { write }) => {
      if (write.type === "file") vi.mocked(scanTab).mockResolvedValue(page(after, onSite));
      return { status: "filled", current: write.type === "file" ? NAME : "" };
    });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    root = createRoot(document.createElement("div"));
    await act(async () => { root.render(<Harness value={connection} />); });
    await advance(1);
    const running = hook.autofill();
    await advance(500 * 24);
    await act(async () => { await running; });
  }

  it("puts the BDE's own file on in place of BenchQ's, though both go by one name (#148)", async () => {
    await attachBenchQFile();
    expect(statuses()![0]).toEqual(["r", "same"]);
    const own: ResumeFile = { name: "mine.pdf", mimeType: "application/pdf", data: "b3du", source: "picked", id: "own:mine.pdf:3:1" };
    await act(async () => { root.render(<Harness value={connection} pickedFile={own} />); });
    await advance(1);
    expect(hook.rows!.find(({ field: { id } }) => id === "r")).toMatchObject({ status: "ready", proposed: NAME });
    expect(hook.reviewedFor?.fileId).toBe("own:mine.pdf:3:1");
  });

  it("forgets a file the site cleared once it seemed to take it (#148)", async () => {
    vi.mocked(rejectedFields).mockImplementation(async (_tab, _frame, _scan, ids) => ids.filter((id) => id === "r"));
    await attachBenchQFile([upload(), field("a", "Email", "text", "priya@example.test")]);
    expect(hook.attachedFile).toBeNull();
  });

  it("takes the file as on the form, once the site swapped its upload out, only while a chip names it (#148)", async () => {
    await attachBenchQFile([field("a", "Email", "text", "priya@example.test")]);
    expect(hook.attachedFile).toBe(NAME);
    expect(hook.attachedShown).toBe(false);
    vi.mocked(fileShownOnPage).mockResolvedValue(true);
    await act(async () => { const looking = hook.rescan(); await vi.advanceTimersByTimeAsync(10); await looking; });
    expect(fileShownOnPage).toHaveBeenLastCalledWith(7, NAME);
    expect(hook.attachedShown).toBe(true);
  });

  it("keeps the Resume/CV row, holding BenchQ's file, once the site takes the upload away and names the file instead", async () => {
    vi.mocked(fileShownOnPage).mockResolvedValue(true);
    // Reddit's Greenhouse form: once it has the file, the upload goes and only the file's name is left.
    await attachBenchQFile([field("a", "Email", "text", "priya@example.test")]);
    const resume = () => hook.rows!.find(({ field: { kind } }) => kind === "file");
    expect(hook.rows!.map(({ field: { id } }) => id)).toEqual(["r", "a"]);
    expect(resume()).toMatchObject({ status: "same", field: { id: "r", current: NAME, isGone: true, complete: true } });
    await run(async () => { expect((await hook.finalForm()).complete).toBe(true); });
    await act(async () => { const looking = hook.rescan(); await vi.advanceTimersByTimeAsync(10); await looking; });
    expect(resume()).toMatchObject({ status: "same", field: { current: NAME } });
    expect(resume()!.reason).toBeUndefined();
    expect(hook.attachedShown).toBe(true);
    // Never put on again: the upload it went to is gone.
    expect(vi.mocked(fillField).mock.calls.filter(([, , request]) => request.write.type === "file")).toHaveLength(1);
  });

  it("keeps the Resume/CV row while the form is still uploading BenchQ's file (Greenhouse, 2026-12-11)", async () => {
    const uploading = { ...upload(), required: true, complete: false, isGone: true, isUploading: true };
    vi.mocked(getResumeFile).mockResolvedValue(pdf);
    vi.mocked(scanTab).mockResolvedValue(page([{ ...upload(), required: true, complete: false }], onSite));
    vi.mocked(fillField).mockImplementation(async () => {
      vi.mocked(scanTab).mockResolvedValue(page([uploading], onSite));
      return { status: "failed", current: "", reason: "The form doesn't show this file. Check it's attached, or attach it again." };
    });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    root = createRoot(document.createElement("div"));
    await act(async () => { root.render(<Harness value={connection} />); });
    await advance(1);
    const running = hook.autofill();
    await advance(500 * 24);
    await act(async () => { await running; });
    await act(async () => { const looking = hook.rescan(); await vi.advanceTimersByTimeAsync(10); await looking; });
    expect(hook.rows!.find(({ field: { kind } }) => kind === "file")).toMatchObject({ status: "manual", field: { complete: false },
      reason: "The form hasn't finished uploading this file. Check it, or attach it again." });
    expect(fillField).toHaveBeenCalledTimes(1);
  });

  it("removes the old attachment and uses the restored input for the selected résumé version", async () => {
    const email = field("a", "Email", "text", "priya@example.test");
    vi.mocked(fileShownOnPage).mockResolvedValue(true);
    await attachBenchQFile([email]);
    const nextPdf = { ...pdf, data: "JVBERjI=" };
    vi.mocked(getResumeFile).mockResolvedValue(nextPdf);
    await act(async () => { root.render(<Harness value={connection} resumeId="res-2" />); });
    await advance(10);
    expect(hook).toMatchObject({ answeredFrom: "res-2", attachedShown: true, fillCount: 0 });
    vi.mocked(removeFileOnPage).mockImplementation(async () => {
      vi.mocked(scanTab).mockResolvedValue(page([{ ...upload(), id: "restored" }, email], onSite));
      return true;
    });
    const running = hook.autofill();
    await advance(500 * 30);
    await act(async () => { await running; });
    expect(removeFileOnPage).toHaveBeenCalledExactlyOnceWith(7, NAME);
    expect(fillField).toHaveBeenLastCalledWith(7, 0, expect.objectContaining({
      fieldId: "restored", write: { ...nextPdf, name: NAME, type: "file", id: "benchq:res-2:" },
    }));
  });

  it("keeps the old attachment if the selected résumé file could not load", async () => {
    vi.mocked(fileShownOnPage).mockResolvedValue(true);
    await attachBenchQFile([field("a", "Email", "text", "priya@example.test")]);
    vi.mocked(getResumeFile).mockRejectedValue(new Error("File unavailable"));
    await act(async () => { root.render(<Harness value={connection} resumeId="res-2" />); });
    await advance(10);
    expect(hook).toMatchObject({ answeredFrom: "res-2", attachedShown: true, fileProblem: true });
    const running = hook.autofill();
    await advance(500 * 30);
    await act(async () => { await running; });
    expect(removeFileOnPage).not.toHaveBeenCalled();
  });

  it("drops that row once the page no longer names the file", async () => {
    vi.mocked(fileShownOnPage).mockResolvedValue(true);
    await attachBenchQFile([field("a", "Email", "text", "priya@example.test")]);
    vi.mocked(fileShownOnPage).mockResolvedValue(false);
    await act(async () => { const looking = hook.rescan(); await vi.advanceTimersByTimeAsync(10); await looking; });
    expect(hook.rows!.map(({ field: { id } }) => id)).toEqual(["a"]);
    expect(hook.attachedShown).toBe(false);
  });

  it("leaves a file that was on the form before BenchQ looked", async () => {
    vi.mocked(getResumeFile).mockResolvedValue(pdf);
    vi.mocked(scanTab).mockResolvedValue(page([upload("mine.pdf"), field("a", "Email")], onSite));
    await mount();
    expect(statuses()).toEqual([["r", "kept"], ["a", "ready"]]);
    expect(hook.fillCount).toBe(1);
  });

  it("is the BDE's to attach when the résumé has none, and is fetched once per version", async () => {
    vi.mocked(scanTab).mockResolvedValue(page([upload(), field("a", "Email")], onSite));
    await mount();
    expect(statuses()).toEqual([["r", "blocked"], ["a", "ready"]]);
    expect(hook.attachment).toBeNull();
    await run(() => hook.rescan());
    expect(getResumeFile).toHaveBeenCalledTimes(1);
    expect(getResumeFile).toHaveBeenCalledWith("firm-1", "cand-1", "res-1");
  });
});

describe("keeping a typed answer for next time (07 Q58)", () => {
  const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  const WHY = "Why do you want to work here?";

  async function typeAnAnswer() {
    vi.mocked(scanTab).mockResolvedValue(page([field("w", WHY)], onSite));
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    root = createRoot(document.createElement("div"));
    await act(async () => { root.render(<Harness value={connection} />); });
    await advance(1);
    expect(hook.rows![0]!.saveOffer).toBeUndefined();
    typed(["0:w", "Payments."]);
    await advance(2000);
  }

  afterEach(() => { vi.useRealTimers(); });

  it("offers what the BDE typed, saves it to the picked résumé, and then says so", async () => {
    await typeAnAnswer();
    const row = hook.rows![0]!;
    expect(row.saveOffer).toEqual({ label: "Save for next time", change: { add: { [WHY]: "Payments." } } });
    vi.mocked(getResumeAnswers).mockResolvedValue([...answers, custom(WHY, "Payments.")]);
    vi.mocked(scanTab).mockResolvedValue(page([field("w", WHY, "text", "Payments.")], onSite));
    await act(async () => { expect(await hook.saveAnswer(row, true)).toBe(true); });
    expect(saveResumeAnswers).toHaveBeenCalledWith("firm-1", "cand-1", "res-1", { add: { [WHY]: "Payments." }, only_this: true });
    expect(hook.rows![0]!.saveOffer).toBe("saved");
  });

  it("saves nothing, and says why, when the answer changed in BenchQ meanwhile", async () => {
    vi.mocked(saveResumeAnswers).mockRejectedValue(Object.assign(new Error("Request failed (409)"), { status: 409 }));
    await typeAnAnswer();
    await act(async () => { expect(await hook.saveAnswer(hook.rows![0]!, false)).toBe(false); });
    expect(hook.error).toBe("This answer changed in BenchQ after the page loaded, so it wasn't saved. The new one is shown now.");
  });

  it("offers nothing for a value the form held before BenchQ looked", async () => {
    vi.mocked(scanTab).mockResolvedValue(page([field("w", WHY, "text", "Typed earlier.")], onSite));
    await mount();
    expect(hook.rows![0]!.saveOffer).toBeUndefined();
  });
});

describe("picking another résumé (07 Q24)", () => {
  type OnPage = { a: string; b: string };

  function formWith(onPage: OnPage) {
    vi.mocked(scanTab).mockImplementation(async () => page([field("a", "Email", "text", onPage.a), field("b", "City", "text", onPage.b)], onSite));
    vi.mocked(fillField).mockImplementation(async (_tab, _frame, { fieldId, write }) => {
      const value = write.type === "text" ? write.value : "";
      onPage[fieldId as keyof OnPage] = value;
      return { status: "filled", current: value };
    });
    vi.mocked(takeBackField).mockImplementation(async (_tab, _frame, { fieldId }) => {
      onPage[fieldId as keyof OnPage] = "";
      return true;
    });
  }

  it("reconsiders fields when the connected application changes, even with the same résumé id", async () => {
    const onPage = { source: "" };
    vi.mocked(scanTab).mockImplementation(async () => page([field("source", "How did you hear about us?", "text", onPage.source)], onSite));
    vi.mocked(fillField).mockImplementation(async (_tab, _frame, { write }) => {
      const value = write.type === "text" ? write.value : "";
      onPage.source = value;
      return { status: "filled", current: value };
    });
    const first = { ...connection, job: { ...connection.job, source: "linkedin_extension" } };
    await mount(first, "res-1");
    await run(() => hook.autofill());
    expect(onPage.source).toBe("LinkedIn");

    const next = { ...connection, applicationId: "app-2", job: { ...connection.job, source: "indeed" } };
    await act(async () => { root.render(<Harness value={next} resumeId="res-1" />); });
    await wait(5);
    expect(hook.reviewedFor).toEqual({ applicationId: "app-2", candidateId: "cand-1", resumeId: "res-1", fileId: null, letterFileId: null });
    expect(hook.rows![0]).toMatchObject({ status: "ready", proposed: "Indeed" });
    expect(hook.fillCount).toBe(1);
  });

  it("takes back what the old one filled that the new one doesn't answer, then fills from the new one", async () => {
    vi.mocked(getResumeAnswers).mockImplementation(async (_firm, _candidate, resumeId) =>
      (resumeId === "res-2" ? [custom("Email", "priya@new.test")] : answers));
    const onPage: OnPage = { a: "", b: "" };
    formWith(onPage);
    await mount();
    await run(() => hook.autofill());
    expect(onPage).toEqual({ a: "priya@example.test", b: "Phoenix" });
    await pickResume("res-2");
    expect(hook.staleCount).toBe(1);
    await run(() => hook.autofill());
    // No connection number on this test's connection, so no write context goes with it (plan v4, PR 1).
    expect(takeBackField).toHaveBeenCalledWith(7, 0, { scanId: 1, fieldId: "b" }, undefined);
    expect(onPage).toEqual({ a: "priya@new.test", b: "" });
    expect(hook.staleCount).toBe(0);
  });

  it("leaves a value the BDE changed after BenchQ filled it", async () => {
    vi.mocked(getResumeAnswers).mockImplementation(async (_firm, _candidate, resumeId) =>
      (resumeId === "res-2" ? [custom("Email", "priya@new.test")] : answers));
    const onPage: OnPage = { a: "", b: "" };
    formWith(onPage);
    await mount();
    await run(() => hook.autofill());
    onPage.b = "Tempe";
    await pickResume("res-2");
    expect(hook.staleCount).toBe(0);
    await run(() => hook.autofill());
    expect(takeBackField).not.toHaveBeenCalled();
    expect(onPage.b).toBe("Tempe");
  });
});

describe("a site BenchQ may not read yet", () => {
  const employer = "https://careers.employer.test/job/1";
  const onFrames = () => fake.webNavigation.getAllFrames.mockResolvedValue([
    { frameId: 0, url: employer }, { frameId: 5, url: "https://ads.tracker.test/frame" },
  ]);
  const allowed = new Set<string>();
  beforeEach(() => {
    allowed.clear();
    fake.permissions.contains.mockImplementation(async ({ origins }) => origins.every((origin) => allowed.has(origin)));
    fake.permissions.request.mockImplementation(async ({ origins }) => { origins.forEach((origin) => allowed.add(origin)); return true; });
  });

  it("asks about the page's own site only, and doesn't scan until it's allowed", async () => {
    onFrames();
    await mount();
    expect(hook.needsAccess).toEqual({ origins: ["https://careers.employer.test/*"], host: "careers.employer.test" });
    expect(scanTab).not.toHaveBeenCalled();
    expect(hook.error).toBe("");
    expect(fake.permissions.request).not.toHaveBeenCalled();
  });

  it("scans the page once the BDE allows it", async () => {
    onFrames();
    await mount();
    await run(() => hook.allowAccess());
    expect(fake.permissions.request).toHaveBeenCalledWith({ origins: ["https://careers.employer.test/*"] });
    expect(hook.needsAccess).toBeNull();
    expect(scanTab).toHaveBeenCalledTimes(1);
    expect(hook.rows).not.toBeNull();
  });

  it("says so, and scans nothing, when the BDE says no", async () => {
    onFrames();
    fake.permissions.request.mockResolvedValue(false);
    await mount();
    await run(() => hook.allowAccess());
    expect(hook.isAccessDenied).toBe(true);
    expect(hook.needsAccess).not.toBeNull();
    expect(scanTab).not.toHaveBeenCalled();
  });

  it("never asks about a site it is already allowed on, as for every site before", async () => {
    onFrames();
    allowed.add("https://careers.employer.test/*");
    await mount();
    expect(hook.needsAccess).toBeNull();
    expect(scanTab).toHaveBeenCalledTimes(1);
  });

  it("clears the last page's review when the tab moves to a site it may not read", async () => {
    await mount();
    expect(hook.rows).not.toBeNull();
    onFrames();
    await run(() => hook.rescan());
    expect(hook.needsAccess).not.toBeNull();
    expect(hook.rows).toBeNull();
    expect(hook.reviewedFor).toBeNull();
  });

  it("forgets a no when the tab moves to another site", async () => {
    onFrames();
    fake.permissions.request.mockResolvedValue(false);
    await mount();
    await run(() => hook.allowAccess());
    expect(hook.isAccessDenied).toBe(true);
    fake.webNavigation.getAllFrames.mockResolvedValue([{ frameId: 0, url: "https://jobs.other.test/2" }]);
    await run(() => hook.rescan());
    expect(hook.needsAccess?.host).toBe("jobs.other.test");
    expect(hook.isAccessDenied).toBe(false);
  });

  it("asks Chrome once when Allow is clicked twice", async () => {
    onFrames();
    let answer: (granted: boolean) => void = () => undefined;
    fake.permissions.request.mockImplementation(() => new Promise<boolean>((resolve) => { answer = resolve; }));
    await mount();
    await act(async () => { void hook.allowAccess(); void hook.allowAccess(); });
    expect(fake.permissions.request).toHaveBeenCalledTimes(1);
    expect(hook.isAsking).toBe(true);
    await act(async () => { answer(true); });
    await wait(5);
    expect(hook.isAsking).toBe(false);
  });

  it("clears the notice once allowed, even while the résumé was reloading, and scans when it arrives", async () => {
    onFrames();
    await mount();
    expect(hook.needsAccess).not.toBeNull();
    await pickResume(LOADING);
    await run(() => hook.allowAccess());
    expect(hook.needsAccess).toBeNull();
    vi.mocked(scanTab).mockClear();
    await pickResume("res-1");
    expect(scanTab).toHaveBeenCalled();
    expect(hook.rows).not.toBeNull();
  });

  it("keeps the notice of a newer site when an older site's prompt is answered", async () => {
    onFrames();
    let answer: (granted: boolean) => void = () => undefined;
    fake.permissions.request.mockImplementation(() => new Promise<boolean>((resolve) => { answer = resolve; }));
    await mount();
    await act(async () => { void hook.allowAccess(); });
    expect(hook.isAsking).toBe(true);
    // While Chrome asks about the first site, the tab moves to another one.
    fake.webNavigation.getAllFrames.mockResolvedValue([{ frameId: 0, url: "https://jobs.other.test/2" }]);
    await run(() => hook.rescan());
    expect(hook.needsAccess?.host).toBe("jobs.other.test");
    allowed.add("https://careers.employer.test/*");
    await act(async () => { answer(true); });
    await wait(5);
    expect(hook.needsAccess?.host).toBe("jobs.other.test");
    expect(hook.isAsking).toBe(false);
  });

  it("still records the last captured form when the tab ends on a site it may not read", async () => {
    vi.mocked(scanTab).mockResolvedValue(page([field("n", "Nickname"), field("a", "Email")]));
    await mount();
    typed(["0:n", "Pri"], ["0:a", ""]);
    await finalForm();
    // The application redirects to an unlisted confirmation site: the review is cleared, the form BenchQ saw is not.
    onFrames();
    await run(() => hook.rescan());
    expect(hook.needsAccess).not.toBeNull();
    expect(hook.rows).toBeNull();
    const form = await finalForm();
    expect(form.fields.map(({ label, value }) => [label, value])).toEqual([["Nickname", "Pri"]]);
  });

  it("doesn't mark a newer site denied when an older site's prompt is declined", async () => {
    onFrames();
    let answer: (granted: boolean) => void = () => undefined;
    fake.permissions.request.mockImplementation(() => new Promise<boolean>((resolve) => { answer = resolve; }));
    await mount();
    await act(async () => { void hook.allowAccess(); });
    fake.webNavigation.getAllFrames.mockResolvedValue([{ frameId: 0, url: "https://jobs.other.test/2" }]);
    await run(() => hook.rescan());
    await act(async () => { answer(false); });
    await wait(5);
    expect(hook.needsAccess?.host).toBe("jobs.other.test");
    expect(hook.isAccessDenied).toBe(false);
  });

  it("leaves a page that isn't https alone", async () => {
    fake.webNavigation.getAllFrames.mockResolvedValue([{ frameId: 0, url: "http://careers.employer.test/job" }]);
    await mount();
    expect(hook.needsAccess).toBeNull();
    expect(fake.permissions.contains).not.toHaveBeenCalled();
  });
});

describe("while the panel asks whether the tab moved to another job (PR #140, second review)", () => {
  it("fills nothing, and fills once the BDE keeps the tab", async () => {
    vi.mocked(scanTab).mockResolvedValue(page([field("a", "Email")]));
    root = createRoot(document.createElement("div"));
    await act(async () => { root.render(<Harness value={connection} isHeld />); });
    await wait(5);
    await run(() => hook.autofill());
    expect(fillField).not.toHaveBeenCalled();
    await act(async () => { root.render(<Harness value={connection} isHeld={false} />); });
    await wait(5);
    await run(() => hook.autofill());
    expect(fillField).toHaveBeenCalled();
  });

  it("hands a dropdown write the hold, which turns true when the tab moves on while its list opens (PR #140, fourth review)", async () => {
    vi.mocked(getResumeAnswers).mockResolvedValue([custom("Current location", "Phoenix, AZ")]);
    vi.mocked(scanTab).mockResolvedValue(page([field("a", "Location (City)", "combobox")]));
    let shouldStop: (() => boolean) | undefined;
    let openList: (() => void) | undefined;
    vi.mocked(fillChoice).mockImplementation(async (...args) => {
      shouldStop = args[5];
      await new Promise<void>((resolve) => { openList = resolve; });
      return shouldStop?.() ? { status: "stale", current: "" } : { status: "filled", current: "Phoenix" };
    });
    await mount();
    let running: Promise<void> | undefined;
    await act(async () => { running = hook.autofill(); });
    await wait(5);
    expect(shouldStop?.()).toBe(false);
    await act(async () => { root.render(<Harness value={connection} isHeld />); });
    expect(shouldStop?.()).toBe(true);
    await act(async () => {
      openList?.();
      await running;
    });
    expect(hook.outcome).toMatchObject({ filled: 0, stopped: true });
  });
});

describe("a field BenchQ couldn't fill (plan v4, PR 1)", () => {
  const FAILED = "The form didn't accept this value.";
  const email = () => ({ ...field("a", "Email"), stableId: "s-a" });
  const remembered = { loadId: "load-1", lastScan: 1, autoSteps: false, handedBack: [["0:s-a", FAILED]], handedOptions: [["0:s-a", ""]] };
  const rowA = () => hook.rows!.find((row) => row.field.id === "a")!;

  it("stays the BDE's while the panel's memory of the page comes back, however many looks start meanwhile", async () => {
    vi.mocked(scanTab).mockResolvedValue({ ...page([email()], onSite), loadId: "load-1" });
    let release: (memory: unknown) => void = () => undefined;
    vi.mocked(recallPageMemory).mockImplementation(() => new Promise((resolve) => { release = resolve; }));
    await mount();
    let second: Promise<void> = Promise.resolve();
    await act(async () => { second = hook.rescan(); });
    await act(async () => {
      release(remembered);
      await second;
    });
    await wait(5);
    expect(rowA()).toMatchObject({ status: "manual", reason: FAILED });
    expect(recallPageMemory).toHaveBeenCalledTimes(1);
  });

  it("stays the BDE's on later looks after a failed write", async () => {
    vi.mocked(scanTab).mockResolvedValue(page([field("a", "Email")], onSite));
    vi.mocked(fillField).mockResolvedValue({ status: "failed", current: "" });
    await mount();
    await run(() => hook.autofill());
    expect(rowA()).toMatchObject({ status: "manual" });
    await run(() => hook.rescan());
    expect(rowA().status).toBe("manual");
    expect(fillField).toHaveBeenCalledTimes(1);
  });

  it("is tried again once its options change", async () => {
    const select = { ...field("a", "Email", "select"), stableId: "s-a", options: [{ id: "o1", label: "priya@example.test" }] };
    vi.mocked(scanTab).mockResolvedValue({ ...page([select], onSite), loadId: "load-1" });
    await keepPageMemory(7, "user-1:app-1", remembered);
    await mount();
    expect(rowA()).toMatchObject({ status: "ready" });
  });
});
