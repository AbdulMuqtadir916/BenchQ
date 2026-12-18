// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getCandidateJob, savePosting, type BenchqJob } from "../api";
import { readJobPage } from "./tab-bridge";
import type { JobSummary, PageJob } from "./types";
import { forgetKeptDescriptions, KEEP_DESCRIPTION_SETTLE_MS, useKeepDescription } from "./use-keep-description";

vi.mock("./tab-bridge", () => ({ readJobPage: vi.fn() }));
vi.mock("../api", async (actual) => ({ ...await actual<typeof import("../api")>(), getCandidateJob: vi.fn(), savePosting: vi.fn() }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const job: JobSummary = { title: "Senior QA Engineer", company: "Acme Bank", url: "https://www.linkedin.com/jobs/view/4012345678" };
const stored: BenchqJob = { id: "post-1", title: job.title, company: job.company, location: "Atlanta, GA", description: null, url: job.url };
const description = "<p>Test the payments API.</p><ul><li>Five years of Selenium and Playwright</li><li>CI with GitHub Actions</li></ul>";
const page: PageJob = { title: job.title!, company: job.company!, location: "Atlanta, GA", url: job.url, isJobPage: true, description };

let root: Root | null = null;
const onSaved = vi.fn();

function Keeper(props: { tabUrl?: string; isOnJob?: boolean; postingId?: string | null }) {
  useKeepDescription({ firmId: "firm-1", userId: "user-1", candidateId: "cand-1", postingId: props.postingId === undefined ? "post-1" : props.postingId,
    tabId: 7, tabUrl: props.tabUrl ?? job.url, job, details: null, isOnJob: props.isOnJob ?? true, onSaved });
  return null;
}

const show = (props: Parameters<typeof Keeper>[0] = {}) => act(async () => {
  root ??= createRoot(document.body.appendChild(document.createElement("div")));
  root.render(<Keeper {...props} />);
});
const settle = () => act(async () => { await vi.advanceTimersByTimeAsync(KEEP_DESCRIPTION_SETTLE_MS + 50); });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  vi.mocked(getCandidateJob).mockResolvedValue(stored);
  vi.mocked(readJobPage).mockResolvedValue(page);
  vi.mocked(savePosting).mockResolvedValue({});
});

afterEach(async () => {
  await act(async () => { root?.unmount(); });
  root = null;
  forgetKeptDescriptions();
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe("keeping the description the panel reads for a saved job BenchQ holds none for (2026-12-10)", () => {
  it("saves the job's page's description as text, once per link, and says BenchQ holds it now", async () => {
    await show();
    expect(getCandidateJob).not.toHaveBeenCalled();
    await settle();
    expect(getCandidateJob).toHaveBeenCalledWith("firm-1", "cand-1", "post-1");
    expect(readJobPage).toHaveBeenCalledWith(7);
    expect(savePosting).toHaveBeenCalledOnce();
    const [firm, candidate, posting, text] = vi.mocked(savePosting).mock.calls[0]!;
    expect([firm, candidate, posting]).toEqual(["firm-1", "cand-1", "post-1"]);
    // Its HTML read as text, and the job named, as the website's paste endpoint takes it.
    expect(text).toBe("Senior QA Engineer\nAcme Bank\n\nTest the payments API.\nFive years of Selenium and Playwright\nCI with GitHub Actions");
    expect(onSaved).toHaveBeenCalledOnce();
    // Saved: the same job at its form's link isn't read or saved again.
    await show({ tabUrl: `${job.url}/apply` });
    await settle();
    expect(getCandidateJob).toHaveBeenCalledOnce();
    expect(savePosting).toHaveBeenCalledOnce();
  });

  it("never overwrites: a job BenchQ holds a description for is read once and left as it is", async () => {
    vi.mocked(getCandidateJob).mockResolvedValue({ ...stored, description: "BenchQ's own description of the job." });
    await show();
    await settle();
    expect(readJobPage).not.toHaveBeenCalled();
    expect(savePosting).not.toHaveBeenCalled();
    await show({ tabUrl: "https://careers.acmebank.example/jobs/77" });
    await settle();
    expect(getCandidateJob).toHaveBeenCalledOnce();
  });

  it("saves nothing from another job's page, a page with too little text, or a tab that moved on", async () => {
    vi.mocked(readJobPage).mockResolvedValueOnce({ ...page, title: "Product Designer", company: "Globex", url: "https://globex.example/jobs/9" });
    await show();
    await settle();
    vi.mocked(readJobPage).mockResolvedValueOnce({ ...page, description: "<p>Apply now.</p>" });
    await show({ tabUrl: `${job.url}?ref=2` });
    await settle();
    await show({ tabUrl: `${job.url}?ref=3`, isOnJob: false });
    await settle();
    await show({ tabUrl: `${job.url}?ref=4`, postingId: null });
    await settle();
    expect(readJobPage).toHaveBeenCalledTimes(2);
    expect(savePosting).not.toHaveBeenCalled();
    expect(onSaved).not.toHaveBeenCalled();
  });

  it("stays quiet when BenchQ refuses, and takes a 409 as a description saved meanwhile", async () => {
    vi.mocked(savePosting).mockRejectedValueOnce(Object.assign(new Error("Only this candidate's BDE adds a job's posting."), { status: 403 }));
    await show();
    await settle();
    expect(onSaved).not.toHaveBeenCalled();
    vi.mocked(savePosting).mockRejectedValueOnce(Object.assign(new Error("This job already has its posting."), { status: 409 }));
    await show({ tabUrl: `${job.url}?ref=2` });
    await settle();
    await show({ tabUrl: `${job.url}?ref=3` });
    await settle();
    expect(savePosting).toHaveBeenCalledTimes(2);
    expect(getCandidateJob).toHaveBeenCalledTimes(2);
  });

  it("tries the link again when the panel closed before it finished", async () => {
    let finish!: (job: BenchqJob) => void;
    vi.mocked(getCandidateJob).mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    await show();
    await settle();
    await act(async () => { root?.unmount(); });
    root = null;
    await act(async () => { finish(stored); });
    expect(savePosting).not.toHaveBeenCalled();
    await show();
    await settle();
    expect(savePosting).toHaveBeenCalledOnce();
  });
});
