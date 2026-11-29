// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { getResumeAnswers, getResumeFile, getResumeListing, type ResumeVersion } from "../api";
import { createFiller } from "../page/fill";
import { readFields, scanDocument, type Registry } from "../page/scan";
import { fakeChrome } from "../test/fake-chrome";
import AutofillPanel from "./AutofillPanel";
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

it("picks a new résumé, restores the site's upload, and replaces the attached file without changing other answers", async () => {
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
  vi.mocked(getResumeAnswers).mockImplementation(async (_firm, _candidate, id) => [
    { question: "Email", kind: "CUSTOM", answer: `${id}@example.test` },
  ]);
  vi.mocked(getResumeFile).mockImplementation(async (_firm, _candidate, id) => ({ mimeType: "application/pdf", data: btoa(id), source: "generated" }));

  let registry: Registry | null = null;
  let scans = 0;
  vi.stubGlobal("__benchqAutofill", {
    ...createFiller(() => registry),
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
  form.innerHTML = '<label for="first_name">First Name</label><input id="first_name" value="Jane"><label for="email">Email</label><input id="email" type="email"><div role="group" class="file-upload" aria-labelledby="upload-label-resume"><div id="upload-label-resume">Resume/CV*</div><div id="resume-box" class="file-upload__wrapper"></div></div><div id="cover-letter">unrelated.pdf</div>';
  document.body.append(panel, form);
  let root = createRoot(shadow);
  const box = form.querySelector("#resume-box")!;
  const uploads: File[] = [];
  const removed: string[] = [];
  const showInput = () => {
    box.innerHTML = '<div><div><button type="button" aria-label="Attach résumé">Attach</button><label for="resume">Attach</label><input id="resume" type="file" accept=".pdf" required></div></div>';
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
        box.querySelector("button")!.addEventListener("click", () => { removed.push(file.name); showInput(); });
      }, 4_200);
    });
  };
  showInput();

  const noop = () => {};
  const view = <AutofillPanel connection={connection} firmId="firm" candidateName="Jane Example"
    applying={false} isApplied={false} onDisconnect={noop} onSessionExpired={noop} onAccessLost={noop} />;
  const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  const click = (selector: string) => act(async () => {
    const button = shadow.querySelector<HTMLButtonElement>(selector);
    expect(button, selector).not.toBeNull();
    button!.click();
  });
  try {
    await act(async () => { root.render(view); });
    await advance(100);
    await click("[data-slot='autofill-run']");
    await advance(10_000);
    expect(box.textContent).toContain("Jane Example - Senior Analyst.pdf");
    await click("[data-slot='fields-fold']");
    await click("[data-slot='resume-select']");
    const next = [...shadow.querySelectorAll<HTMLButtonElement>("[data-slot='resume-option']")].find(({ textContent }) => textContent?.includes("Analytics Engineer"))!;
    await act(async () => { next.click(); });
    await advance(100);
    await advance(10_000);
    expect(removed).toEqual(["Jane Example - Senior Analyst.pdf"]);
    expect(uploads.map(({ name }) => name)).toEqual(["Jane Example - Senior Analyst.pdf", "Jane Example - Analytics Engineer.pdf"]);
    expect(box.textContent).toContain("Jane Example - Analytics Engineer.pdf");
    expect(form.querySelector<HTMLInputElement>("#first_name")?.value).toBe("Jane");
    expect(form.querySelector("#cover-letter")?.textContent).toBe("unrelated.pdf");
    expect(form.querySelector<HTMLInputElement>("#email")?.value).toBe("new@example.test");

    await act(async () => { root.unmount(); });
    forgetOpenTabs();
    root = createRoot(shadow);
    await act(async () => { root.render(view); });
    await advance(1_000);
    expect(shadow.querySelector("[data-slot='resume-picked']")?.textContent).toBe("Analytics Engineer");
    expect(shadow.querySelector("[data-slot='autofill-run']")).toBeNull();
    expect(uploads).toHaveLength(2);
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
