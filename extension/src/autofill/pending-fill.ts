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
export const fillContext = ({ userId, candidateId, applicationId, tabId }: Connection) =>
  JSON.stringify([userId, candidateId, applicationId, tabId]);
