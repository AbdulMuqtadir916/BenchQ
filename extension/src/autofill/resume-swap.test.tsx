// @vitest-environment jsdom
import { act, cloneElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { getResumeAnswers, getResumeFile, getResumeListing, type ResumeVersion } from "../api";
import { createFiller } from "../page/fill";
import { readFields, scanDocument, type Registry } from "../page/scan";
import { fakeChrome } from "../test/fake-chrome";
import AutofillPanel from "./AutofillPanel";
import { finishOwnFile, startOwnFile } from "./own-files";
import { fillContext } from "./pending-fill";
import { forgetOpenTabs, forgetTabs } from "./use-autofill";

vi.mock("../api", async (actual) => ({
  ...await actual<typeof import("../api")>(), getResumeAnswers: vi.fn(), getResumeFile: vi.fn(), getResumeListing: vi.fn(),
}));

const connection = {
  tabId: 7, applicationId: "app", candidateId: "candidate", userId: "user", confirmedHosts: [],
  job: { title: "Analytics Engineer", company: "Example", url: "https://job-boards.greenhouse.io/example/jobs/123" },
};
const version = (id: string, title: string): ResumeVersion => ({ id, title, name: title, version: 1, category: "BASE", job_id: null });

class TestTransfer {
  files: File[] = [];
  items = { add: (file: File) => { this.files.push(file); } };
}

it("replaces both document chips through restored uploads and preserves the picked résumé across panel remounts", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("DataTransfer", TestTransfer);
  const rects = vi.spyOn(Element.prototype, "getClientRects").mockImplementation(function getClientRects(this: Element) {
    return (this.closest("[hidden]") ? [] : [{}]) as unknown as DOMRectList;
  });
  const chrome = fakeChrome();
  chrome.webNavigation.getAllFrames.mockResolvedValue([{ frameId: 0, url: connection.job.url }]);
  vi.stubGlobal("chrome", chrome);
  vi.mocked(getResumeListing).mockResolvedValue({ bases: [
    { id: "old-base", number: 1, is_active: true, archived_at: null, versions: [version("old", "Senior Analyst")] },
    { id: "new-base", number: 2, is_active: false, archived_at: null, versions: [version("new", "Analytics Engineer")] },
  ], tailored: [] });
  let finishAnswers!: () => void;
  const delayedAnswers = new Promise<void>((resolve) => { finishAnswers = resolve; });
  vi.mocked(getResumeAnswers).mockImplementation(async (_firm, _candidate, id) => {
    if (id === "new") await delayedAnswers;
    return [{ question: "Email", kind: "CUSTOM", answer: `${id}@example.test` }];
  });
  vi.mocked(getResumeFile).mockImplementation(async (_firm, _candidate, id) => ({ mimeType: "application/pdf", data: btoa(id), source: "generated" }));

  let registry: Registry | null = null;
  let scans = 0;
  // The page's script holds the panel's memory of it (page/index.ts), so a panel opened again takes it up.
  const memories = new Map<string, unknown>();
  vi.stubGlobal("__benchqAutofill", {
    ...createFiller(() => registry),
    keepMemory: (key: string, memory: unknown) => { memories.set(key, memory); },
    recallMemory: (key: string) => memories.get(key) ?? null,
    scan: () => {
      const result = scanDocument(document, ++scans, false);
      registry = result.registry;
      return { ...result.scan, url: connection.job.url, loadId: "form" };
    },
    read: () => registry && readFields(document, registry),
  });
  chrome.scripting.executeScript.mockImplementation(async (request?: { func?: (...args: unknown[]) => unknown; args?: unknown[] }) =>
    request?.func ? [{ frameId: 0, result: await request.func(...(request.args ?? [])) }] : []);

  // The panel and form have separate DOM trees in Chrome. The closed shadow keeps the scanner on the form here too.
  const panel = document.createElement("div");
  const shadow = panel.attachShadow({ mode: "closed" });
  const form = document.createElement("form");
  form.innerHTML = '<label for="first_name">First Name</label><input id="first_name" value="Jane"><label for="email">Email</label><input id="email" type="email">';
  for (const [id, label] of [["resume", "Resume/CV*"], ["cover_letter", "Cover Letter"]]) {
    form.insertAdjacentHTML("beforeend", `<div role="group" class="file-upload" aria-labelledby="upload-label-${id}"><div id="upload-label-${id}">${label}</div><div id="${id}-box" class="file-upload__wrapper"></div></div>`);
  }
  form.insertAdjacentHTML("beforeend", '<div id="other-file">unrelated.pdf</div>');
  document.body.append(panel, form);
  let root = createRoot(shadow);
  const resumeBox = form.querySelector("#resume-box")!;
  const coverLetterBox = form.querySelector("#cover_letter-box")!;
  const uploads: File[] = [];
  const removed: string[] = [];
  const showInput = (box: Element, id: string) => {
    box.innerHTML = `<div><div><button type="button" aria-label="Attach">Attach</button><label for="${id}">Attach</label><input id="${id}" type="file" accept=".pdf"></div></div>`;
    const input = box.querySelector("input")!;
    let fileList: File[] = [];
    Object.defineProperty(input, "files", { get: () => fileList, set: (files: File[]) => { fileList = files; } });
    input.addEventListener("change", () => {
      const file = fileList[0]!;
      uploads.push(file);
      // Greenhouse hides the upload while its request is in flight. The detached input still has its FileList.
      box.innerHTML = '<div role="progressbar"></div>';
      setTimeout(() => {
        box.innerHTML = '<div class="file-upload__filename"><svg aria-hidden="true"></svg><span></span><button type="button" aria-label="Remove file"><svg aria-hidden="true"></svg></button></div>';
        box.querySelector(".file-upload__filename span")!.textContent = file.name;
        box.querySelector("button")!.addEventListener("click", () => {
          removed.push(file.name);
          box.replaceChildren();
          setTimeout(() => showInput(box, id), 1_100);
        });
      }, 4_200);
    });
  };
  showInput(resumeBox, "resume");
  showInput(coverLetterBox, "cover_letter");

  const noop = () => {};
  const view = <AutofillPanel connection={connection} firmId="firm" candidateName="Jane Example"
    applying={false} isApplied={false} onDisconnect={noop} onCloseTab={noop} onSessionExpired={noop} onAccessLost={noop} />;
  const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  const click = (selector: string) => act(async () => {
    const button = shadow.querySelector<HTMLButtonElement>(selector);
    expect(button, selector).not.toBeNull();
    button!.click();
  });
  const pickLetter = async (name: string) => {
    const input = shadow.querySelector<HTMLInputElement>("[data-slot='cover-letter-input']")!;
    Object.defineProperty(input, "files", { value: [new File(["%PDF-1.7"], name)], configurable: true });
    await act(async () => { input.dispatchEvent(new Event("change", { bubbles: true })); });
    await advance(100);
  };
  try {
    await act(async () => { root.render(view); });
    await advance(100);
    await pickLetter("First cover letter.pdf");
    await click("[data-slot='autofill-run']");
    await advance(16_000);
    expect(resumeBox.textContent).toContain("Jane Example - Senior Analyst.pdf");
    expect(coverLetterBox.textContent).toContain("First cover letter.pdf");
    await click("[data-slot='fields-fold']");
    await click("[data-slot='resume-select']");
    const next = [...shadow.querySelectorAll<HTMLButtonElement>("[data-slot='resume-option']")].find(({ textContent }) => textContent?.includes("Analytics Engineer"))!;
    await act(async () => { next.click(); });
    await advance(100);
    expect(removed).toEqual([]);
    // Switching away before the new résumé's answers resolve must leave the replacement waiting for this tab.
    await act(async () => { root.unmount(); });
    root = createRoot(shadow);
    await act(async () => { root.render(view); });
    await act(async () => { finishAnswers(); });
    await advance(1_000);
    // The pick fills nothing and clears nothing (2026-12-10), even in a panel opened again meanwhile: Autofill comes
    // back, and its press swaps the résumé.
    expect(removed).toEqual([]);
    expect(form.querySelector<HTMLInputElement>("#email")?.value).toBe("old@example.test");
    await click("[data-slot='autofill-run']");
    for (let step = 0; step < 20; step += 1) await advance(1_000);
    expect(removed).toEqual(["Jane Example - Senior Analyst.pdf"]);
    expect(uploads.map(({ name }) => name)).toEqual(["Jane Example - Senior Analyst.pdf", "First cover letter.pdf", "Jane Example - Analytics Engineer.pdf"]);
    expect(resumeBox.textContent).toContain("Jane Example - Analytics Engineer.pdf");
    expect(form.querySelector<HTMLInputElement>("#first_name")?.value).toBe("Jane");
    expect(form.querySelector("#other-file")?.textContent).toBe("unrelated.pdf");
    expect(form.querySelector<HTMLInputElement>("#email")?.value).toBe("new@example.test");

    await pickLetter("Wrong format.docx");
    await advance(10_000);
    expect(coverLetterBox.textContent).toContain("First cover letter.pdf");
    expect(removed).toHaveLength(1);
    await pickLetter("New cover letter.pdf");
    await advance(10_000);
    expect(coverLetterBox.textContent).toContain("New cover letter.pdf");
    expect(removed).toEqual(["Jane Example - Senior Analyst.pdf", "First cover letter.pdf"]);
    expect(form.querySelector<HTMLInputElement>("#email")?.value).toBe("new@example.test");

    await act(async () => { root.unmount(); });
    forgetOpenTabs();
    root = createRoot(shadow);
    await act(async () => { root.render(view); });
    await advance(1_000);
    expect(shadow.querySelector("[data-slot='resume-picked']")?.textContent).toBe("Analytics Engineer");
    expect(shadow.querySelector("[data-slot='autofill-run']")).toBeNull();
    expect(uploads).toHaveLength(4);

    // The file can be shared by this candidate's panels, but the replacement request belongs only to job A.
    const local = startOwnFile(connection.candidateId, true, fillContext(connection));
    await act(async () => { root.unmount(); });
    root = createRoot(shadow);
    await act(async () => { root.render(cloneElement(view, { connection: { ...connection, tabId: 8, applicationId: "other-app" } })); });
    await act(async () => { finishOwnFile(connection.candidateId, local, { name: "Local.pdf", mimeType: "application/pdf", data: btoa("Local") }); });
    await advance(10_000);
    expect(uploads).toHaveLength(4);
    expect(resumeBox.textContent).toContain("Jane Example - Analytics Engineer.pdf");
  } finally {
    await act(async () => { root.unmount(); });
    panel.remove();
    form.remove();
    forgetTabs();
    rects.mockRestore();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});
