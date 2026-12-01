// @vitest-environment jsdom
import { act, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getResumeListing, type ResumeListing } from "../api";
import { fakeChrome } from "../test/fake-chrome";
import { useResumes } from "./use-resumes";

vi.mock("../api", async (actual) => ({ ...await actual<typeof import("../api")>(), getResumeListing: vi.fn() }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const listing: ResumeListing = {
  bases: [
    { id: "visible", number: 1, is_active: true, archived_at: null, versions: [
      { id: "visible-v1", version: 1, name: "Base", title: "Engineer", category: "BASE", job_id: null },
    ] },
    { id: "hidden", number: 2, is_active: false, archived_at: "2026-11-01T00:00:00Z", versions: [
      { id: "hidden-v1", version: 1, name: "Base", title: "Engineer", category: "BASE", job_id: null },
    ] },
    { id: "visible-2", number: 3, is_active: false, archived_at: null, versions: [
      { id: "visible-2-v1", version: 1, name: "Base", title: "Platform Engineer", category: "BASE", job_id: null },
    ] },
  ],
  tailored: [],
};

const onSessionExpired = vi.fn();
const onAccessLost = vi.fn();

type Options = Parameters<typeof useResumes>[0];
let root: Root | null = null;
let hook: ReturnType<typeof useResumes>;

function Harness(options: Options) {
  const state = useResumes({ ...options, onSessionExpired, onAccessLost });
  useEffect(() => { hook = state; });
  return null;
}

async function render(options: Options) {
  root = createRoot(document.createElement("div"));
  await act(async () => { root!.render(<Harness {...options} />); });
}

async function rerender(options: Options) {
  await act(async () => { root!.render(<Harness {...options} />); });
}

const options: Options = {
  firmId: "firm-1", userId: "user-1", candidateId: "candidate-1", applicationId: "application-1", applicationStatus: "loading",
  jobId: null, namedId: null, onSessionExpired, onAccessLost,
};

beforeEach(() => {
  vi.stubGlobal("chrome", fakeChrome());
  vi.mocked(getResumeListing).mockResolvedValue(listing);
});

afterEach(() => {
  act(() => { root?.unmount(); });
  root = null;
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe("the résumé selection waits for its linked application", () => {
  it("doesn't choose a base while application details are loading, then starts on the named hidden version", async () => {
    await render(options);
    expect(hook.resumes.status).toBe("loading");
    expect(getResumeListing).not.toHaveBeenCalled();

    await rerender({ ...options, applicationStatus: "ready", jobId: "job-1", namedId: "hidden-v1" });
    expect(getResumeListing).toHaveBeenCalledWith("firm-1", "candidate-1");
    expect(hook.resumes).toMatchObject({ status: "ready", picked: { id: "hidden-v1" } });
  });

  it("doesn't fall back to a resume when the linked application can't be found", async () => {
    await render({ ...options, applicationStatus: "unavailable" });
    expect(hook.resumes).toEqual({ status: "unavailable" });
    expect(getResumeListing).not.toHaveBeenCalled();
  });

  it("doesn't silently substitute another resume when the application's named version is missing", async () => {
    await render({ ...options, applicationStatus: "ready", namedId: "deleted-v1" });
    expect(hook.resumes).toEqual({ status: "missing" });
  });

  it("drops a manual choice when the connected application changes", async () => {
    await render({ ...options, applicationStatus: "ready", jobId: "job-1", namedId: null });
    expect(hook.resumes).toMatchObject({ status: "ready", picked: { id: "visible-v1" } });
    act(() => { hook.pick("visible-2-v1"); });
    expect(hook.resumes).toMatchObject({ status: "ready", picked: { id: "visible-2-v1" } });

    await rerender({ ...options, applicationId: "application-2", applicationStatus: "ready", jobId: "job-2", namedId: "hidden-v1" });
    expect(hook.resumes).toMatchObject({ status: "ready", picked: { id: "hidden-v1" } });
  });

  it("restores the selected version after the panel closes and the user visits another application", async () => {
    const ready = { ...options, applicationStatus: "ready" } as const;
    await render(ready);
    act(() => hook.pick("visible-2-v1"));
    await act(async () => { root!.unmount(); });

    await render({ ...ready, applicationId: "application-2" });
    expect(hook.resumes).toMatchObject({ status: "ready", picked: { id: "visible-v1" } });
    await rerender(ready);
    expect(hook.resumes).toMatchObject({ status: "ready", picked: { id: "visible-2-v1" } });

    await rerender({ ...ready, userId: "user-2" });
    expect(hook.resumes).toMatchObject({ status: "ready", picked: { id: "visible-v1" } });
  });
});

describe("reading the list again", () => {
  const settle = () => act(async () => { for (let tick = 0; tick < 10; tick += 1) await Promise.resolve(); });

  it("keeps the list on show while it's read again and through a read that fails, then shows what's new", async () => {
    await render({ ...options, applicationStatus: "ready", jobId: "job-1" });
    expect(hook.resumes).toMatchObject({ status: "ready", picked: { id: "visible-v1" } });
    expect(hook.source).toEqual({ resumeId: "visible-v1", baseId: "visible", label: "Base 1 (Active)" });
    vi.mocked(getResumeListing).mockRejectedValueOnce(Object.assign(new Error("BenchQ had a problem"), { status: 500 }));
    act(() => hook.refresh());
    await settle();
    expect(hook.resumes.status).toBe("ready");
    const version = { id: "t-v1", version: 1, name: "Base", title: null, category: "TAILORED", job_id: "job-1" };
    vi.mocked(getResumeListing).mockResolvedValueOnce({ ...listing, tailored: [{ base_resume_id: "visible", job_id: "job-1", versions: [version] }] });
    act(() => hook.refresh());
    await settle();
    expect(hook.resumes).toMatchObject({ status: "ready", choices: [{ id: "t-v1", isTailored: true }, { id: "visible-v1" }, { id: "visible-2-v1" }] });
    expect(getResumeListing).toHaveBeenCalledTimes(3);
  });
});

describe("the résumé in use across a refresh (PR #140 review)", () => {
  const settle = () => act(async () => { for (let tick = 0; tick < 10; tick += 1) await Promise.resolve(); });
  const version = { id: "t-v1", version: 1, name: "Base", title: null, category: "TAILORED", job_id: "job-1" };

  it("stays the one in use when a refresh brings a newer tailoring, which shows in the list", async () => {
    await render({ ...options, applicationStatus: "ready", jobId: "job-1" });
    expect(hook.resumes).toMatchObject({ status: "ready", picked: { id: "visible-v1" } });
    vi.mocked(getResumeListing).mockResolvedValueOnce({ ...listing, tailored: [{ base_resume_id: "visible", job_id: "job-1", versions: [version] }] });
    act(() => hook.refresh());
    await settle();
    expect(hook.resumes).toMatchObject({ status: "ready", picked: { id: "visible-v1" }, choices: [{ id: "t-v1" }, { id: "visible-v1" }, { id: "visible-2-v1" }] });
  });

  it("says a refresh failed, and that the next one worked", async () => {
    await render({ ...options, applicationStatus: "ready", jobId: "job-1" });
    expect(hook.refreshFailed).toBe(false);
    vi.mocked(getResumeListing).mockRejectedValueOnce(Object.assign(new Error("BenchQ had a problem"), { status: 500 }));
    act(() => hook.refresh());
    await settle();
    expect([hook.resumes.status, hook.refreshFailed]).toEqual(["ready", true]);
    act(() => hook.refresh());
    await settle();
    expect(hook.refreshFailed).toBe(false);
  });
});
