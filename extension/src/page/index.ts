import type { PageApi, WriteContext } from "../autofill/types";
import { createFiller } from "./fill";
import { addEntry } from "./entries";
import { isExpiredPosting, readJob, readJobForSave } from "./job";
import { readLinkedInDescription } from "./linkedin-description";
import { readFields, scanDocument, waitForQuiet, type Registry } from "./scan";

/** Injected into a connected tab's frames, in the extension's isolated world: the page's own scripts can't see it.
 * It runs again on every scan, so it installs itself once per build: a tab left open across an update still has the
 * old script in its world, and the panel can't read that one's answers. It must not import shared runtime code
 * (vite.config.ts). */
const scope = globalThis as typeof globalThis & { __benchqAutofill?: PageApi };

if (scope.__benchqAutofill?.version !== __PAGE_BUILD__) {
  let registry: Registry | null = null;
  let scans = 0;
  // This page load, as the panel remembers it: one closed and opened again on the same page takes up what it knew,
  // and a reload starts afresh.
  const loadId = globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random()}`;
  // What the panel knew of this page, by connection (use-autofill.ts `saveMemory`), in memory only: it goes with the page.
  const memories = new Map<string, unknown>();

  /** Whether the tab is still connected to the application, user and connection number a write was asked for, checked
   * right before the page changes (plan v4, PR 1). */
  const canWrite = async (context: WriteContext) => {
    const withinBudget = () => context.matchingUntil === undefined || context.matchingUntil > Date.now();
    if (!withinBudget()) return false;
    const allowed = await chrome.runtime.sendMessage({ type: "benchq-check-fill", ...context }).catch(() => false);
    return allowed === true && withinBudget();
  };

  scope.__benchqAutofill = {
    version: __PAGE_BUILD__,
    async scan() {
      await waitForQuiet(document);
      scans += 1;
      const result = scanDocument(document, scans, window === window.top);
      registry = result.registry;
      return { ...result.scan, loadId };
    },
    // A page with no form also says whether its job is over, for a notice an app draws after the scan (2026-12-08).
    read: () => (registry ? { ...readFields(document, registry),
      ...(window === window.top && registry.entries.size === 0 && isExpiredPosting(document) ? { hasExpiredNotice: true } : {}) } : null),
    readJob: () => readJob(document),
    readJobForSave: (force?: boolean) => readJobForSave(document, force === true),
    readLinkedInDescription: () => readLinkedInDescription(document),
    addEntry: async (kind, context) => (context && !await canWrite(context) ? false : addEntry(document, kind)),
    keepMemory: (key, memory) => { memories.set(key, memory); },
    recallMemory: (key) => memories.get(key) ?? null,
    ...createFiller(() => registry, canWrite),
  };
}
