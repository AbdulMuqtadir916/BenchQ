// @vitest-environment jsdom
import { act } from "react";
import { beforeEach, expect, it, vi } from "vitest";
import { connectionKey } from "./autofill/connection-store";
import { installDialog } from "./test/dialog";
import { fakeChrome, type FakeChrome } from "./test/fake-chrome";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
installDialog();

const job = {
  id: "app-1", candidate_id: "cand-1", status: "saved", title: "Java Developer", company: "Acme",
  url: "https://jobs.acme.test/1", location: "Dallas", employment_type: "full_time", work_mode: "remote", salary_min: 60, salary_max: 70,
};

const summary = { title: job.title, company: job.company, url: job.url, location: job.location };

const otherJob = { ...job, id: "app-2", candidate_id: "cand-2", title: "Data Engineer", url: "https://jobs.acme.test/2" };

/** Each candidate has one saved job. */
function reply(url: string) {
  if (url.includes("auth/me")) return { principal: { kind: "firm", role: "BDE", user_id: "user-1", firm_id: "firm-1" } };
  if (url.includes("/resumes/") && url.includes("autofill=true")) return { autofill: [] };
  if (url.endsWith("/resumes")) {
    const version = { id: "res-1", version: 1, name: "Base", title: "Java Developer", category: "BASE", job_id: null };
    return { bases: [{ id: "base-1", number: 1, is_active: true, archived_at: null, versions: [version] }], tailored: [] };
  }
  if (url.includes("/candidates")) return [{ id: "cand-1", full_name: "Aarav" }, { id: "cand-2", full_name: "Priya" }];
  if (url.includes("candidate-status")) return { status: "applied", status_revision: 1, status_transitions: [] };
  const owned = [job, otherJob].filter(({ candidate_id }) => url.includes(`candidate_id=${candidate_id}`));
  return { applications: url.includes("status=saved") ? owned : [] };
}

const respond = async (url: string) => ({ ok: true, status: 200, json: async () => reply(url) });

const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });

let fake: FakeChrome;

async function mount() {
  await act(async () => { await import("./main"); });
  await settle();
}

const buttons = () => [...document.querySelectorAll<HTMLElement>("[data-slot='autofill-actions'] button")];
const actionLabels = () => buttons().map(({ textContent }) => textContent);
const press = (name: string) => act(async () => {
  [...document.querySelectorAll<HTMLElement>("button")].find(({ textContent }) => textContent === name)!.click();
});
const picker = () => document.querySelector<HTMLButtonElement>("#candidate-select")!;
const candidateOptions = () => [...document.querySelectorAll<HTMLButtonElement>("#candidate-options [role='option']")];
const jobCards = () => [...document.querySelectorAll("[data-slot='job']")];

beforeEach(() => {
  fake = fakeChrome();
  fake.scripting.executeScript.mockImplementation(async (request?: { args?: unknown[] }) => {
    if (request?.args?.[0] === "scan") return [{ frameId: 0, result: { scanId: 1, fields: [], url: job.url, signals: null } }];
    if (request?.args?.[0] === "read") return [{ frameId: 0, result: { scanId: 1, values: {}, moved: false } }];
    return [];
  });
  vi.stubGlobal("chrome", fake);
  vi.stubGlobal("fetch", vi.fn(respond));
  vi.resetModules();
  localStorage.clear();
  document.body.innerHTML = `<div id="root"></div>`;
});

const opened = { type: "open-job", connection: { applicationId: "app-1", candidateId: "cand-1", userId: "user-1", job: summary } };

it("shows who's signed in in the settings drawer, with the preview and theme, and signs out from it", async () => {
  fake.commands.getAll.mockResolvedValue([{ name: "run-autofill", shortcut: "Alt+Shift+J" }, { name: "mark-applied", shortcut: "" }]);
  await mount();
  expect(document.body.textContent).not.toContain("· BDE ·");
  await act(async () => { document.querySelector<HTMLElement>("[data-slot='settings-open']")!.click(); });
  const drawer = document.querySelector<HTMLDialogElement>("dialog[data-slot='settings']")!;
  expect(drawer.hasAttribute("open")).toBe(true);
  expect(drawer.querySelector("[data-slot='settings-user']")!.textContent).toContain("BDE");
  expect([...drawer.querySelectorAll("[role='switch']")].map((toggle) => toggle.getAttribute("aria-label"))).toEqual(["LinkedIn posting preview", "Dark mode"]);
  const shortcuts = drawer.querySelector("[aria-labelledby='shortcut-settings-title']")!;
  expect(shortcuts.textContent).toContain("Alt + Shift + J");
  expect(shortcuts.textContent).toContain("Not assigned");
  expect(shortcuts.textContent).not.toContain("Suggested");
  expect(drawer.querySelector("[aria-label='Dark mode']")!.compareDocumentPosition(shortcuts) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  await press("Manage shortcuts in Chrome");
  expect(fake.tabs.create).toHaveBeenCalledWith({ url: "chrome://extensions/shortcuts" });
  await act(async () => { drawer.querySelector<HTMLElement>("[data-slot='sign-out']")!.click(); });
  await settle();
  const signOutCall = vi.mocked(fetch).mock.calls.find(([url]) => String(url).endsWith("/api/auth/sign-out"));
  expect((signOutCall?.[1] as RequestInit | undefined)?.method).toBe("POST");
  expect(document.body.textContent).toContain("Sign in to BenchQ");
});

it("distinguishes a shortcut lookup in progress from a failed lookup", async () => {
  let rejectLookup!: (error: Error) => void;
  fake.commands.getAll.mockImplementation(() => new Promise((_resolve, reject) => { rejectLookup = reject; }));
  await mount();
  await act(async () => { document.querySelector<HTMLElement>("[data-slot='settings-open']")!.click(); });
  const shortcuts = document.querySelector("[aria-labelledby='shortcut-settings-title']")!;
  expect(shortcuts.textContent).toContain("Loading shortcuts…");
  expect(shortcuts.textContent).not.toContain("Not assigned");
  await act(async () => { rejectLookup(new Error("Chrome couldn’t list commands")); });
  expect(shortcuts.textContent).toContain("Couldn’t read shortcuts from Chrome.");
  expect(shortcuts.textContent).not.toContain("Not assigned");
});

it("keeps the session visible and reports a failed sign out", async () => {
  vi.mocked(fetch).mockImplementation(async (url) => String(url).endsWith("/api/auth/sign-out")
    ? { ok: false, status: 503, json: async () => ({}) } as Response : respond(String(url)) as Promise<Response>);
  await mount();
  await act(async () => { document.querySelector<HTMLElement>("[data-slot='settings-open']")!.click(); });
  await act(async () => { document.querySelector<HTMLElement>("[data-slot='sign-out']")!.click(); });
  expect(document.querySelector("[data-slot='error']")?.textContent).toBe("Could not sign out. Try again.");
  expect(document.querySelector("[data-slot='settings-open']")).not.toBeNull();
});

it("says on each job card what the job states: its type, how it's done and its pay", async () => {
  await mount();
  expect(jobCards().map((card) => [...card.querySelectorAll("[data-slot='job-badges'] li")].map(({ textContent }) => textContent)))
    .toEqual([["Full-time", "Remote", "$60–$70/hr"]]);
});

it("opens and connects a job from Open job", async () => {
  await mount();
  await act(async () => { document.querySelector<HTMLElement>("[data-slot='job'] .bq-secondary")!.click(); });
  expect(fake.runtime.sendMessage).toHaveBeenCalledWith(opened);
});

it("does the same from the job's title, with no separate step to select it", async () => {
  await mount();
  await act(async () => { document.querySelector<HTMLElement>("[data-slot='job-select']")!.click(); });
  expect(fake.runtime.sendMessage).toHaveBeenCalledWith(opened);
  expect(document.body.textContent).not.toContain("Selected job");
});

it("marks a job applied only from the job itself, not from the list", async () => {
  await mount();
  expect(jobCards().map((card) => [...card.querySelectorAll("button")].map(({ textContent }) => textContent))).toEqual([["Java Developer", "Open job"]]);
});

it("says when a job couldn't be opened", async () => {
  await mount();
  fake.runtime.sendMessage.mockRejectedValueOnce(new Error("Worker gone"));
  await act(async () => { document.querySelector<HTMLElement>("[data-slot='job-select']")!.click(); });
  expect(document.querySelector("[data-slot='error']")?.textContent).toContain("Could not open this job");
});

const connectTab = (tabId = 7, { id, candidate_id }: typeof job = job) => fake.session.set(connectionKey(tabId), {
  tabId, applicationId: id, candidateId: candidate_id, userId: "user-1", confirmedHosts: [], job: summary,
});

const endConnection = (tabId = 7) => act(async () => {
  fake.session.delete(connectionKey(tabId));
  fake.storage.onChanged.fire({ [connectionKey(tabId)]: {} }, "session");
});

const switchToTab = (id: number) => act(async () => {
  fake.tabs.query.mockResolvedValue([{ id, windowId: 1, url: "https://jobs.acme.test/" }]);
  fake.tabs.onActivated.fire({ windowId: 1 });
  await new Promise((resolve) => setTimeout(resolve, 20));
});

const markApplied = async () => {
  await press("Mark applied");
  // The dialog's own Mark applied, beside the one that opened it.
  await act(async () => { document.querySelector<HTMLButtonElement>("[data-slot='mark-applied-confirm']")!.click(); });
  await settle();
};

it("opens an applied job's own details page from Applied, not its posting's site, and comes back (2026-12-10)", async () => {
  const applied = { ...job, id: "app-9", status: "applied", job_id: "post-1", status_transitions: [{ from: "saved", to: "applied" }] };
  const posting = { id: "post-1", source: "extension", job_id: "h", title: job.title, company: job.company, location: "Austin, TX",
    description: "Build the payments API.", apply_url: job.url };
  vi.stubGlobal("fetch", vi.fn(async (url: string) => ({ ok: true, status: 200, json: async () => (url.includes("/job-postings/post-1") ? posting
    : url.includes("status=applied") && url.includes("candidate_id=cand-1") ? { applications: [applied] } : reply(url)) })));
  await mount();
  await act(async () => { document.getElementById("job-tab-applied")!.click(); });
  expect(document.querySelector(`[data-slot='job'] a[href='${job.url}']`)).toBeNull();
  await act(async () => { document.querySelector<HTMLButtonElement>("[data-slot='job-details']")!.click(); });
  await settle();
  expect(document.querySelector("[data-slot='applied-job-details']")?.textContent).toContain("Build the payments API.");
  expect(document.activeElement?.getAttribute("data-slot")).toBe("job-details-back");
  await press("Back to Applied");
  await settle();
  expect(document.querySelector("[data-slot='applied-job-details']")).toBeNull();
  expect(jobCards()).toHaveLength(1);
  expect(document.activeElement?.getAttribute("data-slot")).toBe("job-details");
});

it("moves between Saved and Applied the way the website's tabs do", async () => {
  await mount();
  const tab = (name: string) => document.getElementById(`job-tab-${name}`)!;
  const press = (name: string, key: string) => act(async () => {
    tab(name).dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
  });
  expect(document.querySelector("[role='tablist']")?.getAttribute("role")).toBe("tablist");
  expect(tab("saved").getAttribute("aria-selected")).toBe("true");
  expect(tab("applied").tabIndex).toBe(-1);

  await press("saved", "ArrowRight");
  expect(tab("applied").getAttribute("aria-selected")).toBe("true");
  expect(tab("applied").tabIndex).toBe(0);
  expect(document.activeElement).toBe(tab("applied"));
  expect(document.querySelector("[role='tabpanel']")?.getAttribute("aria-labelledby")).toBe("job-tab-applied");
  expect(document.querySelector("[data-slot='empty']")?.textContent).toContain("No applied jobs");

  await press("applied", "ArrowRight");
  expect(tab("saved").getAttribute("aria-selected")).toBe("true");
  await press("saved", "End");
  expect(tab("applied").getAttribute("aria-selected")).toBe("true");
  await press("applied", "Home");
  expect(tab("saved").getAttribute("aria-selected")).toBe("true");
  await press("saved", "Tab");
  expect(tab("saved").getAttribute("aria-selected")).toBe("true");
});

it("shows only the linked job on a connected tab: no list, no tabs, no accordion", async () => {
  connectTab();
  await mount();
  expect(document.querySelector("[data-slot='panel-view']")?.classList.contains("overflow-clip")).toBe(true);
  expect(document.querySelector("#autofill-title")?.textContent).toBe("Java Developer");
  expect(document.querySelector("[role='tablist']:not([data-slot='job-views'])")).toBeNull();
  expect(document.querySelector("[data-slot='job']")).toBeNull();
  expect(document.querySelector("details")).toBeNull();
});

it("shows the list and tabs when no job is linked", async () => {
  await mount();
  expect(document.querySelector("[data-slot='panel-view']")?.classList.contains("overflow-y-auto")).toBe(true);
  expect(document.querySelector("[data-slot='autofill']")).toBeNull();
  expect(document.querySelector("[role='tablist']")).not.toBeNull();
  expect(jobCards()).toHaveLength(1);
});

it("shows a badge for every candidate and lets the BDE switch candidates from the keyboard", async () => {
  await mount();
  const key = (target: HTMLElement, key: string) => act(async () => {
    target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
  });
  await key(picker(), "ArrowDown");
  const [first, second] = candidateOptions();
  expect([first, second].map((option) => option!.querySelector("[data-slot='candidate-badge']")?.textContent)).toEqual(["A", "P"]);
  expect(document.activeElement).toBe(first);
  await key(first!, "ArrowDown");
  expect(document.activeElement).toBe(second);
  await key(second!, "Escape");
  expect(candidateOptions()).toHaveLength(0);
  expect(document.activeElement).toBe(picker());
  await act(async () => { picker().click(); });
  await act(async () => { candidateOptions()[1]!.click(); });
  expect(picker().value).toBe("cand-2");
  expect(jobCards()[0]!.textContent).toContain("Data Engineer");
});

it("hides the dropdown and who's signed in while a job is linked: the job's card says whose job it is", async () => {
  connectTab();
  await mount();
  expect(document.querySelector("#candidate-select")).toBeNull();
  expect(document.body.textContent).not.toContain("· BDE ·");
  await endConnection();
  expect(picker().value).toBe("cand-1");
  expect(picker().disabled).toBe(false);
});

it("moves the dropdown to the linked job's candidate", async () => {
  connectTab();
  localStorage.setItem("benchq-selected-candidate", "cand-2");
  await mount();
  await settle();
  expect(actionLabels()).toContain("Mark applied");
  await endConnection();
  expect(picker().value).toBe("cand-1");
});

it("follows the BDE between tabs, and stays on that candidate on a tab with no job", async () => {
  connectTab(8, otherJob);
  await mount();
  expect(picker().value).toBe("cand-1");
  expect(picker().disabled).toBe(false);

  await switchToTab(8);
  expect(document.querySelector("#candidate-select")).toBeNull();
  expect(actionLabels()).toContain("Mark applied");

  await switchToTab(7);
  expect(picker().value).toBe("cand-2");
  expect(picker().disabled).toBe(false);
  expect(jobCards().map((card) => card.querySelector("[data-slot='job-select']")?.textContent)).toEqual(["Data Engineer"]);
});

it("starts the panel afresh when its tab is connected to another job, so nothing of the last one's run carries over", async () => {
  connectTab();
  await mount();
  const before = document.querySelector("[data-slot='autofill']");
  expect(before).not.toBeNull();
  await act(async () => {
    connectTab(7, otherJob);
    fake.storage.onChanged.fire({ [connectionKey(7)]: {} }, "session");
  });
  await settle();
  const after = document.querySelector("[data-slot='autofill']");
  expect(after).not.toBeNull();
  expect(after).not.toBe(before);
});

it("gives the list back when the card is closed, with the job still saved and the dropdown free", async () => {
  connectTab();
  await mount();
  await act(async () => { document.querySelector<HTMLElement>("[aria-label='Disconnect this tab from the job']")!.click(); });
  expect(fake.runtime.sendMessage).toHaveBeenCalledWith({ type: "disconnect-tab", tabId: 7 });
  // Disconnect closes the job's tab too (2026-12-08).
  expect(fake.tabs.remove).toHaveBeenCalledWith(7);
  await endConnection();
  expect(document.querySelector("[data-slot='autofill']")).toBeNull();
  expect(jobCards()).toHaveLength(1);
  expect(document.getElementById("job-tab-saved")?.textContent).toContain("1");
  expect(picker().value).toBe("cand-1");
  expect(picker().disabled).toBe(false);
});

it("goes by the latest load when an earlier one answers late", async () => {
  await mount();
  let release = () => undefined as void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    if (url.includes("candidate_id=cand-2")) await gate;
    return respond(url);
  }));
  await act(async () => { picker().click(); });
  await act(async () => { candidateOptions().find(({ value }) => value === "cand-2")!.click(); });
  await act(async () => {
    connectTab();
    fake.storage.onChanged.fire({ [connectionKey(7)]: {} }, "session");
  });
  await settle();
  expect(actionLabels()).toContain("Mark applied");
  await act(async () => { release(); });
  await settle();
  expect(actionLabels()).toContain("Mark applied");
  await endConnection();
  expect(picker().value).toBe("cand-1");
});

it("leaves out a candidate the BDE can no longer reach", async () => {
  connectTab(7, { ...job, candidate_id: "cand-gone" });
  await mount();
  await endConnection();
  expect(picker().value).toBe("cand-1");
  await act(async () => { picker().click(); });
  expect(candidateOptions().map(({ value }) => value)).not.toContain("cand-gone");
});

it("offers Mark applied in the panel of a connected tab", async () => {
  connectTab();
  await mount();
  expect(actionLabels()).toContain("Mark applied");
});

it("asks before marking applied", async () => {
  connectTab();
  await mount();
  await press("Mark applied");
  expect(actionLabels()).toEqual(["Mark applied", "Cancel", "Mark applied"]);
  expect(document.querySelector("dialog[data-slot='autofill-confirm']")?.hasAttribute("open")).toBe(true);
  const patches = () => vi.mocked(fetch).mock.calls.filter(([url]) => String(url).includes("candidate-status"));
  expect(patches()).toEqual([]);
  await press("Cancel");
  expect(patches()).toEqual([]);
  expect(actionLabels()).toEqual(["Mark applied"]);
});

it("sends the form with the status, and only once confirmed", async () => {
  connectTab();
  await mount();
  await markApplied();
  const [, init] = vi.mocked(fetch).mock.calls.find(([url]) => String(url).includes("candidate-status"))!;
  expect(init?.method).toBe("PATCH");
  expect(JSON.parse(String(init?.body))).toMatchObject({ status: "applied", expected_revision: 0, form_data: { fields: [] }, resume_id: "res-1" });
});

it("keeps the Applied confirmation available after disconnecting the job", async () => {
  connectTab();
  await mount();
  await markApplied();
  expect(fake.runtime.sendMessage).toHaveBeenCalledWith({ type: "disconnect-job", applicationId: "app-1" });
  await endConnection();
  expect(document.querySelector("[data-slot='applied-page']")?.textContent).toContain("Great job!");
  await press("Back to jobs");
  expect(document.querySelector("[data-slot='applied-page']")).toBeNull();
});

it("leaves the connection alone when marking applied fails", async () => {
  connectTab();
  await mount();
  vi.stubGlobal("fetch", vi.fn(async () => ({ ok: false, status: 409, json: async () => ({}) })));
  await markApplied();
  expect(fake.runtime.sendMessage).not.toHaveBeenCalledWith({ type: "disconnect-job", applicationId: "app-1" });
  expect(document.querySelector("[data-slot='error']")?.textContent).toContain("Could not update this application");
  expect(actionLabels()).toEqual(["Mark applied"]);
});
