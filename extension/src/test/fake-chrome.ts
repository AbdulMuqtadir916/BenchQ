import { vi } from "vitest";

type Listener = (...args: never[]) => unknown;

/** A `chrome.*` event a test can fire. */
export class FakeEvent {
  listeners = new Set<Listener>();
  addListener = (listener: Listener) => { this.listeners.add(listener); };
  removeListener = (listener: Listener) => { this.listeners.delete(listener); };
  fire(...args: unknown[]) {
    return [...this.listeners].map((listener) => (listener as (...values: unknown[]) => unknown)(...args));
  }
}

/** The parts of `chrome.*` the extension uses, with real session storage and tabs a test can open and close. */
export function fakeChrome() {
  const session = new Map<string, unknown>();
  const sync = new Map<string, unknown>();
  const tabs = new Set<number>();
  let nextTab = 100;

  return {
    session,
    sync,
    tabs_open: tabs,
    declarativeNetRequest: { updateSessionRules: vi.fn<(options: { removeRuleIds?: number[]; addRules?: unknown[] }) => Promise<void>>(async () => undefined) },
    runtime: {
      id: "extension-id", onInstalled: new FakeEvent(), onStartup: new FakeEvent(), onMessage: new FakeEvent(),
      sendMessage: vi.fn<(message: unknown) => Promise<unknown>>(async () => ({ ok: true })), reload: vi.fn(),
    },
    sidePanel: { setPanelBehavior: vi.fn(async () => undefined), open: vi.fn(async () => undefined) },
    commands: { onCommand: new FakeEvent(), getAll: vi.fn<() => Promise<Array<{ name: string; shortcut: string }>>>(async () => []) },
    tabs: {
      create: vi.fn(async () => {
        nextTab += 1;
        tabs.add(nextTab);
        return { id: nextTab, windowId: 1 };
      }),
      query: vi.fn(async () => [{ id: 7, windowId: 1, url: "https://jobs.example.test/" }]),
      getCurrent: vi.fn<() => Promise<{ id?: number } | undefined>>(async () => undefined),
      update: vi.fn(async (tabId: number) => {
        if (!tabs.has(tabId)) throw new Error("No tab with that id");
        return { id: tabId, windowId: 1 };
      }),
      remove: vi.fn(async () => undefined),
      onActivated: new FakeEvent(), onUpdated: new FakeEvent(), onRemoved: new FakeEvent(), onReplaced: new FakeEvent(),
    },
    // Every site is allowed unless a test says otherwise.
    permissions: {
      addHostAccessRequest: vi.fn(async () => undefined),
      onAdded: new FakeEvent(),
      contains: vi.fn<(permissions: { origins: string[] }) => Promise<boolean>>(async () => true),
      request: vi.fn<(permissions: { origins: string[] }) => Promise<boolean>>(async () => true),
    },
    windows: { getCurrent: vi.fn(async () => ({ id: 1 })), update: vi.fn(async () => undefined) },
    scripting: { executeScript: vi.fn(async (): Promise<unknown[]> => []) },
    storage: {
      session: {
        get: vi.fn(async (key: string | null) => (key === null
          ? Object.fromEntries(session)
          : session.has(key) ? { [key]: session.get(key) } : {})),
        set: vi.fn(async (items: Record<string, unknown>) => {
          Object.entries(items).forEach(([key, value]) => session.set(key, value));
        }),
        remove: vi.fn(async (keys: string | string[]) => {
          [keys].flat().forEach((key) => session.delete(key));
        }),
      },
      sync: {
        get: vi.fn(async (keys: string | string[] | null) => (keys === null
          ? Object.fromEntries(sync)
          : Object.fromEntries([keys].flat().filter((key) => sync.has(key)).map((key) => [key, sync.get(key)])))),
        set: vi.fn(async (items: Record<string, unknown>) => {
          Object.entries(items).forEach(([key, value]) => sync.set(key, value));
        }),
      },
      onChanged: new FakeEvent(),
    },
    webNavigation: {
      getAllFrames: vi.fn(async (): Promise<{ frameId: number; parentFrameId?: number; url: string }[] | null> => []),
      onCreatedNavigationTarget: new FakeEvent(), onCommitted: new FakeEvent(), onCompleted: new FakeEvent(),
      onHistoryStateUpdated: new FakeEvent(), onReferenceFragmentUpdated: new FakeEvent(),
    },
  };
}

export type FakeChrome = ReturnType<typeof fakeChrome>;
