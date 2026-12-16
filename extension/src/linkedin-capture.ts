import { BENCHQ_URL, getPreviewPosting, getSession, postingText, savePosting } from "./api";
import { readLinkedInPreview } from "./autofill/tab-bridge";
import { jobKeyOf } from "./autofill/job-link";
import { PREVIEW_KEY } from "./frame-rules";

function listingId(url: string | null) {
  const link = url && jobKeyOf(url);
  if (!link || link.site !== "linkedin.com" || !url?.startsWith("https://")) return null;
  const id = /^\/jobs\/view\/(\d+)$/.exec(link.path)?.[1];
  const selected = new URL(url).searchParams.get("currentJobId");
  return id && (!selected || selected === id) ? id : null;
}

// Shared by every capture started by this extension worker, including different candidates' copies of a listing.
const inFlight = new Set<string>();

/** The BenchQ preview's LinkedIn frame: its id while it shows `listing`; "moved" when BenchQ still shows the preview but
 * LinkedIn has taken that frame to another of its pages (its home page, a sign-in wall), so there's no description to
 * read there; null when this isn't BenchQ's preview of this posting. */
async function previewFrame(tabId: number, url: string, postingId: string, listing: string): Promise<number | "moved" | null> {
  const frames = await chrome.webNavigation.getAllFrames({ tabId });
  const top = frames?.find(frame => frame.frameId === 0);
  if (!top || new URL(top.url).origin !== BENCHQ_URL) return null;
  const linkedIn = (frames ?? []).filter(frame => frame.parentFrameId === 0 && jobKeyOf(frame.url)?.site === "linkedin.com");
  const previews = linkedIn.filter(frame => listingId(frame.url) === listing);
  if (previews.length > 1 || (previews.length === 0 && linkedIn.length !== 1)) return null;
  const [shown] = await chrome.scripting.executeScript({
    target: { tabId, frameIds: [0] },
    func: (id: string, href: string) => [...document.querySelectorAll<HTMLIFrameElement>("iframe[data-benchq-linkedin-preview]")]
      .some(frame => frame.dataset.benchqLinkedinPreview === id && frame.src === href),
    args: [postingId, url],
  });
  if (shown?.result !== true) return null;
  return previews.length === 1 ? previews[0]!.frameId : "moved";
}

/** What a capture did, for the BenchQ page that showed the preview (2026-12-10): it saved the description (BenchQ has
 * one now), or the preview's page gave none to save. Null when there was nothing to do: not this BDE's job, the
 * description already saved, the preview gone, or the setting off. A refused or failed save is thrown. */
export type CaptureOutcome = "saved" | "unread" | null;

export async function captureLinkedInDescription(tabId: number, url: string, postingId: string): Promise<CaptureOutcome> {
  const listing = listingId(url);
  if (!listing) return null;
  const settings = await chrome.storage.sync.get(PREVIEW_KEY);
  if (settings[PREVIEW_KEY] === false) return null;
  const { principal } = await getSession();
  if (principal.kind !== "firm" || principal.role !== "BDE" || !principal.firm_id) return null;
  const firmId = principal.firm_id;
  const key = JSON.stringify([firmId, listing]);
  if (inFlight.has(key)) return null;
  inFlight.add(key);
  try {
    // The fresh read belongs inside the guard. An earlier missing-description flag can be stale.
    if (await previewFrame(tabId, url, postingId, listing) === null) return null;
    const job = await getPreviewPosting(firmId, postingId);
    const candidateId = job.posting_candidate_id;
    if (!candidateId || job.source !== "linkedin" || job.has_job_description !== false || listingId(job.apply_url) !== listing) return null;
    for (const delay of [1500, 2500, 4000, 6000]) {
      await new Promise(resolve => setTimeout(resolve, delay));
      const frameId = await previewFrame(tabId, url, postingId, listing);
      if (frameId === null) return null;
      // LinkedIn may bring the preview back to the job; if it doesn't, the BenchQ page says it couldn't read it.
      if (frameId === "moved") continue;
      const page = await readLinkedInPreview(tabId, frameId).catch(() => null);
      if (!page || listingId(page.url) !== listing) continue;
      const text = postingText({ title: job.title ?? "", company: job.company ?? "", description: page.description });
      if (!text || text.length > 100_000) continue;
      if (await previewFrame(tabId, url, postingId, listing) !== frameId) return null;
      try {
        await savePosting(firmId, candidateId, postingId, text);
      } catch (error) {
        if ((error as { status?: number })?.status !== 409) throw error;
        // Another session may have saved it while this tab read the page.
        await getPreviewPosting(firmId, postingId);
      }
      return "saved";
    }
    // The preview stayed open, but LinkedIn's page gave no description (signed out of LinkedIn, or its page changed).
    return "unread";
  } finally {
    inFlight.delete(key);
  }
}
