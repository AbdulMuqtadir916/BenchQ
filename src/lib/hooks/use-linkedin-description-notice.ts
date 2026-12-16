"use client";

import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { z } from "zod";
import { describeError } from "@/lib/api/error-text";
import { jobsApi } from "@/lib/api/jobs";
import { queryKeys } from "@/lib/query/keys";
import type { Toast } from "@/lib/stores/toast-store";
import { useShowToast } from "@/lib/stores/toast-store";
import { useFirmId } from "@/lib/tenancy/firm-context";

/**
 * What the BenchQ Autofill Apply extension says about a LinkedIn preview's description (its `source-click.js`,
 * 2026-12-10): what its capture did, never words to show. Any script on the page could post the same, so it is only a
 * cue: a save is announced once BenchQ's own copy of the job has the description.
 */
const CaptureMessage = z.object({
  type: z.literal("benchq-linkedin-description"),
  postingId: z.string().min(1),
  outcome: z.enum(["saved", "unread", "failed"]),
  status: z.number().int().nullable(),
});
export type CaptureMessage = z.infer<typeof CaptureMessage>;

export const DESCRIPTION_SAVED = "Job description saved successfully.";
export const DESCRIPTION_NOT_SAVED = "BenchQ couldn't save the job description from LinkedIn. Copy it from LinkedIn and paste it into BenchQ.";
export const DESCRIPTION_NOT_READ = "BenchQ couldn't read the job description on LinkedIn. Sign in to LinkedIn in this browser, then open the job again.";
export const DESCRIPTION_NOT_YOURS = "Only this candidate's BDE can save the job description. Ask them to open the job.";

export type CaptureNotice = { message: string; tone: Toast["tone"]; reference: string | null };

/** The extension's word, when an event is one: posted by this page itself (its content script), for this posting. */
export function captureOf(event: { source: unknown; origin: string; data: unknown },
  page: { window: unknown; origin: string }, postingId: string): CaptureMessage | null {
  if (event.source !== page.window || event.origin !== page.origin) return null;
  const parsed = CaptureMessage.safeParse(event.data);
  return parsed.success && parsed.data.postingId === postingId ? parsed.data : null;
}

/** Screen words for a failure, through describeError (docs/02 §12). */
const failure = (message: string): CaptureNotice => ({ message: describeError(undefined, { fallback: message }).message, tone: "danger", reference: null });

/**
 * The toast for what the extension said: a save only once `readJob` (BenchQ's copy of the job, read again) has the
 * description; a page that gave none, or a refused save, as a failure. A status says which refusal, never its number.
 */
export async function captureNotice(capture: CaptureMessage, readJob: () => Promise<{ description?: string | null }>): Promise<CaptureNotice> {
  if (capture.outcome === "unread") return failure(DESCRIPTION_NOT_READ);
  if (capture.outcome === "failed") return failure(capture.status === 403 ? DESCRIPTION_NOT_YOURS : DESCRIPTION_NOT_SAVED);
  try {
    const job = await readJob();
    return job.description?.trim() ? { message: DESCRIPTION_SAVED, tone: "success", reference: null } : failure(DESCRIPTION_NOT_SAVED);
  } catch (error) {
    // BenchQ couldn't be asked: its own words for why (offline, busy), not a claim that the save failed.
    const text = describeError(error, { fallback: DESCRIPTION_NOT_SAVED });
    return { message: text.message, tone: "danger", reference: text.reference };
  }
}

/**
 * Shows, in BenchQ's toasts, what happened to the description of the LinkedIn job previewed here (2026-12-10): once
 * BenchQ confirms the save it says "Job description saved successfully." and the job's lists and pages read it again,
 * so the description shows wherever BenchQ shows one; a refused save or an unreadable page shows why.
 */
export function useLinkedInDescriptionNotice(postingId: string) {
  const firmId = useFirmId();
  const queryClient = useQueryClient();
  const show = useShowToast();
  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const capture = captureOf(event, { window, origin: window.location.origin }, postingId);
      if (!capture) return;
      const readJob = () => queryClient.fetchQuery({ queryKey: queryKeys.jobs.detail(firmId, postingId),
        queryFn: () => jobsApi.byId(firmId, postingId), staleTime: 0 });
      void captureNotice(capture, readJob).then((notice) => {
        if (notice.tone === "success") {
          void queryClient.invalidateQueries({ queryKey: queryKeys.jobs.all(firmId) });
          void queryClient.invalidateQueries({ queryKey: queryKeys.ledger.all(firmId) });
        }
        // At the top, so the BDE sees it beside the LinkedIn preview (2026-12-14).
        show(notice.message, { tone: notice.tone, reference: notice.reference, placement: "top" });
      });
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [firmId, postingId, queryClient, show]);
}
