import { installAssistant } from "./assistant";
import { CONNECTION_PREFIX, RESUME_PICK_PREFIX, SOURCE_CANDIDATE_PREFIX, SOURCE_JOB_PREFIX, TAB_LAST_PREFIX, connectionKey, countConnectionWrite, sourceCandidateKey, sourceJobKey, tabLastKey } from "./autofill/connection-store";
import { hostOf, isConfirmedHost } from "./autofill/job-check";
import { PREVIEW_KEY, setupFrameRules } from "./frame-rules";
import type { Connection, NewConnection, PanelMessage, PanelReply, ShortcutCommand, ShortcutMessage } from "./autofill/types";

/** The one writer of tab connections. It keeps them in session storage, because Chrome can stop this worker at any
 * time, and every listener is registered at the top level so an event can wake it. */

const READ_ALL = null;

async function readConnection(tabId: number): Promise<Connection | undefined> {
  const key = connectionKey(tabId);
  return (await chrome.storage.session.get(key))[key] as Connection | undefined;
}

async function allConnections(): Promise<Connection[]> {
  // Session storage also keeps each source tab's BenchQ job (sourceJobKey): only the connections count here.
  return Object.entries(await chrome.storage.session.get(READ_ALL))
    .filter(([key]) => key.startsWith(CONNECTION_PREFIX)).map(([, value]) => value) as Connection[];
}

const saveConnection = (connection: Connection) => {
  countConnectionWrite(connection.tabId);
  return chrome.storage.session.set({ [connectionKey(connection.tabId)]: connection });
};

const removeConnection = (tabId: number) => {
  countConnectionWrite(tabId);
  return chrome.storage.session.remove(connectionKey(tabId));
};

/** The application a tab last served (ids only), kept past a disconnect: when the tab is connected to another
 * application, that one's panel knows the form may still hold the earlier candidate's answers (plan v4, PR 1). */
async function previousOn(tabId: number, applicationId: string): Promise<Connection["previous"]> {
  const key = tabLastKey(tabId);
  const current = await readConnection(tabId);
  const remembered = (await chrome.storage.session.get(key))[key] as { applicationId: string; candidateId: string } | undefined;
  const last = current ?? remembered;
  if (!last) return undefined;
  if (last.applicationId !== applicationId) return { applicationId: last.applicationId, candidateId: last.candidateId };
  return current?.previous;
}

const rememberOnTab = (connection: Connection) =>
  chrome.storage.session.set({ [tabLastKey(connection.tabId)]: { applicationId: connection.applicationId, candidateId: connection.candidateId } });

async function focusTab(tabId: number): Promise<boolean> {
  try {
    const tab = await chrome.tabs.update(tabId, { active: true });
    await chrome.windows.update(tab.windowId, { focused: true });
    return true;
  } catch {
    return false;
  }
}

async function openJob(connection: NewConnection): Promise<number | undefined> {
  const existing = (await allConnections()).find((item) =>
    item.applicationId === connection.applicationId && item.userId === connection.userId);
  if (existing) {
    if (await focusTab(existing.tabId)) return existing.tabId;
    await removeConnection(existing.tabId);
  }
  const tab = await chrome.tabs.create({ url: connection.job.url });
  if (tab.id !== undefined) {
    const saved: Connection = { ...connection, tabId: tab.id, generation: crypto.randomUUID(), confirmedHosts: [] };
    await saveConnection(saved);
    await rememberOnTab(saved);
  }
  return tab.id;
}

async function handle(message: PanelMessage): Promise<PanelReply> {
  switch (message.type) {
    case "open-job":
      return { ok: true, tabId: await openJob(message.connection) };
    case "connect-tab": {
      // One tab per application: a tab connected to it before lets go.
      const before = (await allConnections()).filter((item) => item.applicationId === message.connection.applicationId
        && item.userId === message.connection.userId && item.tabId !== message.tabId);
      await chrome.storage.session.remove(before.map(({ tabId }) => connectionKey(tabId)));
      const previous = await previousOn(message.tabId, message.connection.applicationId);
      const saved: Connection = { ...message.connection, tabId: message.tabId, generation: crypto.randomUUID(),
        confirmedHosts: [], ...(previous ? { previous } : {}) };
      await saveConnection(saved);
      await rememberOnTab(saved);
      return { ok: true, tabId: message.tabId };
    }
    case "disconnect-tab":
      countConnectionWrite(message.tabId);
      await chrome.storage.session.remove([connectionKey(message.tabId), sourceCandidateKey(message.tabId), sourceJobKey(message.tabId)]);
      return { ok: true };
    case "disconnect-job": {
      const connected = (await allConnections()).filter(({ applicationId }) => applicationId === message.applicationId);
      await chrome.storage.session.remove(connected.map(({ tabId }) => connectionKey(tabId)));
      return { ok: true };
    }
    case "confirm-host": {
      const connection = await readConnection(message.tabId);
      if (connection) {
        await saveConnection({ ...connection, confirmedHosts: [...connection.confirmedHosts, message.host] });
      }
      return { ok: true };
    }
    case "clear-connections": {
      const keys = Object.keys(await chrome.storage.session.get(READ_ALL));
      await chrome.storage.session.remove(keys.filter(key =>
        [CONNECTION_PREFIX, RESUME_PICK_PREFIX, SOURCE_CANDIDATE_PREFIX, SOURCE_JOB_PREFIX, TAB_LAST_PREFIX].some(prefix => key.startsWith(prefix))));
      return { ok: true };
    }
  }
}

chrome.runtime.onInstalled.addListener(() => {
  void chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
  void setupFrameRules();
});

// LinkedIn postings inside BenchQ (frame-rules.ts): session rules go when the browser closes, so they're put back on
// every start, when the panel's switch changes, and whenever this worker wakes.
chrome.runtime.onStartup.addListener(() => void setupFrameRules());
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "sync" && PREVIEW_KEY in changes) void setupFrameRules();
});
void setupFrameRules();

// Only the panel changes connections. An injected frame can verify that its pending fill still has a connection.
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id) return false;
  if (sender.tab) {
    const request = message as { type?: string; generation?: string; applicationId?: string; userId?: string } | null;
    if (request?.type !== "benchq-check-fill" || sender.tab.id === undefined) return false;
    void readConnection(sender.tab.id).then(connection => sendResponse(Boolean(connection
      && connection.generation === request.generation && connection.applicationId === request.applicationId && connection.userId === request.userId)), () => sendResponse(false));
    return true;
  }
  handle(message as PanelMessage).then(sendResponse, () => sendResponse({ ok: false } satisfies PanelReply));
  return true;
});

chrome.tabs.onRemoved.addListener((tabId) => {
  void removeConnection(tabId);
  void chrome.storage.session.remove(tabLastKey(tabId));
});

const SHORTCUTS = new Set<string>(["run-autofill", "mark-applied"] satisfies ShortcutCommand[]);

// Send the key to the panel if it is there to receive it. Opening or focusing the panel could interrupt the form.
chrome.commands.onCommand.addListener((command, tab) => {
  if (!SHORTCUTS.has(command) || tab?.id === undefined) return;
  const message: ShortcutMessage = { type: "shortcut", command: command as ShortcutCommand, tabId: tab.id, windowId: tab.windowId };
  void chrome.runtime.sendMessage(message).catch(() => undefined);
});

chrome.tabs.onReplaced.addListener((addedTabId, removedTabId) => {
  void readConnection(removedTabId).then(async (connection) => {
    if (!connection) return;
    await removeConnection(removedTabId);
    await saveConnection({ ...connection, tabId: addedTabId });
  });
});

// An employer's Apply button that opens a new tab: the job's connection goes with it.
chrome.webNavigation.onCreatedNavigationTarget.addListener(({ sourceTabId, tabId }) => {
  void readConnection(sourceTabId).then((connection) => {
    if (connection) void saveConnection({ ...connection, tabId });
  });
});

// A BDE who types an address or opens a bookmark has reused the tab for something else. A link they followed stays
// connected: the job check looks at where it landed before anything is filled.
const REUSED_TAB = new Set(["typed", "auto_bookmark", "generated", "keyword", "keyword_generated", "start_page"]);

chrome.webNavigation.onCommitted.addListener(({ tabId, frameId, url, transitionType }) => {
  if (frameId !== 0 || !REUSED_TAB.has(transitionType)) return;
  void readConnection(tabId).then((connection) => {
    if (!connection) return;
    const host = hostOf(url);
    if (host !== hostOf(connection.job.url) && !isConfirmedHost(connection.confirmedHosts, host)) void removeConnection(tabId);
  });
});

installAssistant();
