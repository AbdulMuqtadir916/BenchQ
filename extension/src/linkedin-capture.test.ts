import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BENCHQ_URL, getPreviewPosting, getSession, savePosting } from "./api";
import { readLinkedInPreview } from "./autofill/tab-bridge";
import { captureLinkedInDescription } from "./linkedin-capture";
import { fakeChrome } from "./test/fake-chrome";

vi.mock("./api", async importOriginal => ({
  ...await importOriginal<typeof import("./api")>(),
  getPreviewPosting: vi.fn(), getSession: vi.fn(), savePosting: vi.fn(),
}));
vi.mock("./autofill/tab-bridge", () => ({ readLinkedInPreview: vi.fn() }));

const url = "https://www.linkedin.com/jobs/view/123";
const page = { url,
  description: "Build and operate distributed services and improve their reliability." };
const posting = { source: "linkedin", title: "Engineer", company: "Example", apply_url: url, posting_candidate_id: "candidate-a", has_job_description: false };
const top = { frameId: 0, url: BENCHQ_URL + "/firm/jobs" };
const preview = { frameId: 8, parentFrameId: 0, url };
const capture = () => captureLinkedInDescription(1, url, "posting-a");

describe("automatic LinkedIn description capture", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.useFakeTimers();
    const chrome = fakeChrome();
    chrome.webNavigation.getAllFrames.mockResolvedValue([top, preview]);
    chrome.scripting.executeScript.mockResolvedValue([{ frameId: 0, result: true }]);
    vi.stubGlobal("chrome", chrome);
    vi.mocked(getSession).mockResolvedValue({ principal: { kind: "firm", role: "BDE", user_id: "user", firm_id: "firm" } });
    vi.mocked(getPreviewPosting).mockResolvedValue(posting);
    vi.mocked(readLinkedInPreview).mockResolvedValue(page);
    vi.mocked(savePosting).mockResolvedValue({ has_job_description: true });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("shares a guard across tabs and candidate copies and rechecks after a prior capture", async () => {
    const first = capture();
    expect(await captureLinkedInDescription(2, url, "posting-b")).toBeNull();
    await vi.runAllTimersAsync();
    expect(await first).toBe("saved");
    expect(savePosting).toHaveBeenCalledExactlyOnceWith("firm", "candidate-a", "posting-a", expect.stringContaining(page.description));
    vi.mocked(getPreviewPosting).mockResolvedValue({ ...posting, has_job_description: true });
    await captureLinkedInDescription(2, url, "posting-b");
    expect(getPreviewPosting).toHaveBeenLastCalledWith("firm", "posting-b");
    expect(readLinkedInPreview).toHaveBeenCalledExactlyOnceWith(1, 8);
    expect(savePosting).toHaveBeenCalledTimes(1);
  });

  it("says when LinkedIn's page gave no description to save, and lets a refused save be seen (2026-12-10)", async () => {
    vi.mocked(readLinkedInPreview).mockResolvedValue({ url, description: "" });
    const unread = capture();
    await vi.runAllTimersAsync();
    expect(await unread).toBe("unread");
    expect(savePosting).not.toHaveBeenCalled();
    vi.mocked(readLinkedInPreview).mockResolvedValue(page);
    vi.mocked(savePosting).mockRejectedValue(Object.assign(new Error("No."), { status: 422 }));
    const refused = capture().catch((error: unknown) => error);
    await vi.runAllTimersAsync();
    expect(await refused).toMatchObject({ status: 422 });
  });

  it.each([
    { has_job_description: undefined }, { has_job_description: true }, { source: "direct" }, { posting_candidate_id: undefined },
  ])("skips an ineligible saved job %j", async change => {
    vi.mocked(getPreviewPosting).mockResolvedValue({ ...posting, ...change });
    expect(await capture()).toBeNull();
    expect(readLinkedInPreview).not.toHaveBeenCalled();
    expect(savePosting).not.toHaveBeenCalled();
  });

  it.each([
    { ...page, url: "https://www.linkedin.com/login" },
    { ...page, description: " " },
    { ...page, url: "https://www.linkedin.com/jobs/view/456" },
    null,
  ])("skips an unusable page %j and releases the guard", async found => {
    vi.mocked(readLinkedInPreview).mockResolvedValue(found);
    const failed = capture();
    await vi.runAllTimersAsync();
    await failed;
    expect(savePosting).not.toHaveBeenCalled();
    vi.mocked(readLinkedInPreview).mockResolvedValue(page);
    const later = capture();
    await vi.runAllTimersAsync();
    await later;
    expect(savePosting).toHaveBeenCalledTimes(1);
  });

  it("says it couldn't read the description when LinkedIn takes the preview to another page (2026-12-11)", async () => {
    vi.mocked(chrome.webNavigation.getAllFrames).mockResolvedValue([top, { ...preview, url: "https://www.linkedin.com/" }]);
    const moved = capture();
    await vi.runAllTimersAsync();
    expect(await moved).toBe("unread");
    expect(readLinkedInPreview).not.toHaveBeenCalled();
    expect(savePosting).not.toHaveBeenCalled();
  });

  it("skips a rejected page read", async () => {
    vi.mocked(readLinkedInPreview).mockRejectedValue(new Error("Could not read page"));
    const attempt = capture();
    await vi.runAllTimersAsync();
    await attempt;
    expect(savePosting).not.toHaveBeenCalled();
  });

  it("does not capture from a standalone LinkedIn tab or a nested frame", async () => {
    vi.mocked(chrome.webNavigation.getAllFrames).mockResolvedValueOnce([{ frameId: 0, url }])
      .mockResolvedValueOnce([top, { ...preview, parentFrameId: 17 }]);
    await capture();
    await capture();
    expect(getPreviewPosting).not.toHaveBeenCalled();
    expect(savePosting).not.toHaveBeenCalled();
  });

  it("skips capture when Posting preview is disabled", async () => {
    await chrome.storage.sync.set({ previewUnblock: false });
    await capture();
    expect(getPreviewPosting).not.toHaveBeenCalled();
  });

  it("rechecks that the preview still shows the same posting immediately before saving", async () => {
    vi.mocked(chrome.scripting.executeScript)
      .mockResolvedValueOnce([{ frameId: 0, result: true }])
      .mockResolvedValueOnce([{ frameId: 0, result: true }])
      .mockResolvedValueOnce([{ frameId: 0, result: false }]);
    const attempt = capture();
    await vi.runAllTimersAsync();
    await attempt;
    expect(savePosting).not.toHaveBeenCalled();
  });

  it("refreshes the saved job after a conflict without another PUT", async () => {
    vi.mocked(savePosting).mockRejectedValue({ status: 409 });
    const attempt = capture();
    await vi.runAllTimersAsync();
    await attempt;
    expect(savePosting).toHaveBeenCalledTimes(1);
    expect(getPreviewPosting).toHaveBeenCalledTimes(2);
  });
});
