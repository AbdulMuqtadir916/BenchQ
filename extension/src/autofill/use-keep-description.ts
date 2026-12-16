import { useEffect, useRef } from "react";
import { getCandidateJob, postingText, savePosting, type Application } from "../api";
import { plainText } from "./AddJobCard";
import { readJobPage } from "./tab-bridge";
import type { JobSummary } from "./types";
import { isThisJob } from "./use-page-job";
import { forgetPosting } from "./use-posting";

/** Each saved job, at each page link, this panel session has tried: one save at most, never one per render. */
const tried = new Set<string>();
/** Saved jobs BenchQ holds a description for, as this panel session found or saved it: not read again. */
const described = new Set<string>();

/** How long the tab's page settles before it is read: pages that draw their job after they load (ms). */
export const KEEP_DESCRIPTION_SETTLE_MS = 2000;

/** Forget what this panel session tried, when the panel closes or the BDE signs out. */
export function forgetKeptDescriptions() {
  tried.clear();
  described.clear();
}

type Options = {
  firmId: string | null;
  userId: string;
  candidateId: string;
  /** The saved job's posting (`Application.job_id`), or null while it isn't known. */
  postingId: string | null;
  tabId: number;
  tabUrl: string | null | undefined;
  job: JobSummary;
  details: Application | null;
  /** The tab still shows this job's page or its form (not one it moved on to). */
  isOnJob: boolean;
  /** BenchQ now holds the description: what the panel read of its posting is out of date. */
  onSaved: () => void;
};

/**
 * Keeps the description the panel reads on the job's page when BenchQ's saved job has none (2026-12-10, the user's
 * item 5), so tailoring has it next time: a job found by search, LinkedIn's above all, can come without one. Only for
 * this job's own page (`isThisJob`), once per saved job and page link, through the website's paste endpoint
 * (`savePosting`), which refuses a job that already has a description (409): a description BenchQ holds is never
 * overwritten. A refusal (not the candidate's BDE, text that doesn't name the job) or a failure stays quiet: the BDE
 * can still paste the posting on the website.
 */
export function useKeepDescription({ firmId, userId, candidateId, postingId, tabId, tabUrl, job, details, isOnJob, onSaved }: Options) {
  // The latest job and callback, without a new attempt each time the panel hands new objects.
  const latest = useRef({ job, details, onSaved });
  useEffect(() => { latest.current = { job, details, onSaved }; });
  useEffect(() => {
    if (!firmId || !postingId || !isOnJob || !tabUrl) return;
    const posting = JSON.stringify([firmId, candidateId, postingId]);
    const key = JSON.stringify([posting, tabUrl]);
    if (described.has(posting) || tried.has(key)) return;
    let isCurrent = true;
    let isDone = false;
    const timer = window.setTimeout(() => {
      tried.add(key);
      void (async () => {
        const stored = await getCandidateJob(firmId, candidateId, postingId);
        if (stored.description?.trim()) {
          described.add(posting);
          return;
        }
        if (!isCurrent) return;
        const page = await readJobPage(tabId);
        const { job: connected, details: listed } = latest.current;
        if (!isCurrent || !page?.isJobPage || !isThisJob(page, connected, listed)) return;
        const text = postingText({ title: stored.title || connected.title || "", company: stored.company || connected.company || "",
          description: plainText(page.description ?? "") });
        if (!text || text.length > 100_000) return;
        await savePosting(firmId, candidateId, postingId, text);
        described.add(posting);
        // What the panel read of the posting has no description: its next look reads the saved one.
        forgetPosting(firmId, userId, candidateId, postingId);
        if (isCurrent) latest.current.onSaved();
      })().catch((error: unknown) => {
        // Another session saved one meanwhile: BenchQ holds a description now.
        if ((error as { status?: number })?.status === 409) described.add(posting);
      }).finally(() => { isDone = true; });
    }, KEEP_DESCRIPTION_SETTLE_MS);
    return () => {
      isCurrent = false;
      window.clearTimeout(timer);
      // Cut short (the panel closed, the tab moved on): this link gets another try when the panel shows it again.
      if (!isDone) tried.delete(key);
    };
  }, [firmId, userId, candidateId, postingId, tabId, tabUrl, isOnJob]);
}
