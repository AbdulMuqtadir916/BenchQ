import type { PageApi } from "../autofill/types";
import { createFiller } from "./fill";
import { addEntry } from "./entries";
import { readJob, readJobForSave } from "./job";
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

  scope.__benchqAutofill = {
    version: __PAGE_BUILD__,
    async scan() {
      await waitForQuiet(document);
      scans += 1;
      const result = scanDocument(document, scans, window === window.top);
      registry = result.registry;
      return { ...result.scan, loadId };
    },
    read: () => (registry ? readFields(document, registry) : null),
    readJob: () => readJob(document),
    readJobForSave: () => readJobForSave(document),
    addEntry: (kind) => addEntry(document, kind),
    keepMemory: (key, memory) => { memories.set(key, memory); },
    recallMemory: (key) => memories.get(key) ?? null,
    ...createFiller(() => registry, async context => {
      const allowed = await chrome.runtime.sendMessage({ type: "benchq-check-fill", ...context }).catch(() => false);
      return allowed === true;
    }),
  };
}
