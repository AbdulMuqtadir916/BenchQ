import type { Connection } from "./types";

export type PendingFill = {
  context: string;
  resumeId: string | null;
  isFileSwap?: boolean;
  isCoverLetterSwap?: boolean;
  isResumePick?: boolean;
  swap?: number;
};

/** Changing tabs rebuilds the panel. Keep explicit picks with the page that was picked for. */
export const pendingPicks = new Map<string, PendingFill>();
/** The pages whose last review left nothing to fill, by `fillContext`: changing tabs and back reads the page again, and
 * Autofill doesn't show meanwhile only to go once the review is back (2026-12-08). */
export const finishedPages = new Set<string>();
export const fillContext =({ userId, candidateId, applicationId, tabId }: Connection) =>
  JSON.stringify([userId, candidateId, applicationId, tabId]);
