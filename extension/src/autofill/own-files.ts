import { useSyncExternalStore } from "react";
import type { ResumeFile } from "./types";

/** The file the BDE picked from their computer for a candidate's forms (Q5), and whether a pick is still being read. It
 * lives here, outside the panel, while the side panel is open: a panel rebuilt when the BDE switches tabs and back finds
 * it again, and every tab and job of that candidate uses it until they remove it (#148's review). Never saved, never
 * sent to BenchQ: it goes when the side panel closes or the BenchQ session ends. `swap`: the pick to put on the form in
 * place of the file BenchQ attached there, once read; `swapContext` identifies the panel that requested it. */
export type OwnFile = { file: ResumeFile | null; isReading: boolean; swap: number | null; swapContext: string | null };

type Held = OwnFile & { pick: number };

const NONE: Held = { file: null, isReading: false, swap: null, swapContext: null, pick: 0 };
const held = new Map<string, Held>();
const listeners = new Set<() => void>();
// Every pick and Remove takes the next number, for every candidate and across sessions, so a read still running for an
// earlier one can never pass for a later one's, even after the session's files were forgotten (#148's review).
let sequence = 0;

const heldFor = (candidateId: string) => held.get(candidateId) ?? NONE;

function put(candidateId: string, next: Held) {
  held.set(candidateId, next);
  listeners.forEach((listener) => listener());
}

/** The store's key for the cover letter the BDE picked from their computer for one job's form: by job, as a letter is
 * written for one. BenchQ is removing its cover letters (decided 2026-11-12), so none comes from it. The rest is as for
 * a résumé's file: never saved or sent, gone when the side panel closes or the session ends. */
export const letterKey = (applicationId: string) => `cover-letter:${applicationId}`;

/** A pick starts being read: nothing fills meanwhile. `swap`: BenchQ's file is on the form, and this one replaces it
 * once read. Each pick and each Remove counts, so the last one wins. */
export function startOwnFile(candidateId: string, swap = false, swapContext: string | null = null): number {
  sequence += 1;
  put(candidateId, { ...heldFor(candidateId), isReading: true, swap: swap ? sequence : null, swapContext, pick: sequence });
  return sequence;
}

/** A pick's read settled: its file, or none when it couldn't be read (the file before stays, and nothing is swapped).
 * False when a later pick or Remove came meanwhile: this one is dropped. */
export function finishOwnFile(candidateId: string, pick: number, file: ResumeFile | null): boolean {
  const now = heldFor(candidateId);
  if (now.pick !== pick) return false;
  put(candidateId, { file: file ?? now.file, isReading: false, swap: file ? now.swap : null, swapContext: now.swapContext, pick });
  return true;
}

/** The swap has reached the form. A panel rebuilt before then can still pick it up. */
export function settleSwap(candidateId: string, pick: number) {
  const now = heldFor(candidateId);
  if (now.swap === pick) put(candidateId, { ...now, swap: null, swapContext: null });
}

/** The BDE stops using their file for this candidate; a read still running for it is dropped. */
export function removeOwnFile(candidateId: string) {
  sequence += 1;
  put(candidateId, { ...NONE, pick: sequence });
}

/** The BenchQ session ended: no candidate's file stays. */
export function forgetOwnFiles() {
  held.clear();
  listeners.forEach((listener) => listener());
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/** The candidate's own file as it stands, kept current as picks are read and removed. */
export function useOwnFile(candidateId: string): OwnFile {
  return useSyncExternalStore(subscribe, () => heldFor(candidateId));
}
