import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";

// @vitest-environment jsdom
const source = readFileSync("public/assistant.js", "utf8");

/** The detector run on a job page, with Chrome's runtime and the page's timers in the test's hands. */
function detector(overrides: Record<string, unknown> = {}) {
  const runtime: { id?: string; getURL: (path: string) => string; sendMessage: (message: unknown) => Promise<unknown> } = {
    id: "extension-id", getURL: (path: string) => `chrome-extension://extension-id/${path}`, sendMessage: vi.fn().mockResolvedValue(false),
  };
  const observers: Array<{ disconnect: ReturnType<typeof vi.fn> }> = [];
  const ticks: Array<() => Promise<void>> = [];
  const waits: Array<() => void> = [];
  const context: Record<string, unknown> = {
    chrome: { runtime },
    document: {
      hidden: false, title: "Apply", documentElement: {}, body: { append: vi.fn() },
      createElement: (tag: string) => document.createElement(tag), querySelector: () => null,
      addEventListener: vi.fn(), removeEventListener: vi.fn(),
    },
    window: { addEventListener: vi.fn(), removeEventListener: vi.fn() },
    location: new URL("https://jobs.example.org/jobs/42"),
    __benchqAutofill: { readJob: () => ({ isJobPage: true, title: "Engineer" }) },
    MutationObserver: class { disconnect = vi.fn(); observe = vi.fn(); constructor() { observers.push(this); } },
    setTimeout: (run: () => void) => { waits.push(run); return waits.length; },
    clearTimeout: vi.fn(),
    setInterval: (run: () => Promise<void>) => { ticks.push(run); return 99; },
    clearInterval: vi.fn(),
    ...overrides,
  };
  runInNewContext(source, context);
  return { context, runtime, observers, ticks, waits, inject: () => runInNewContext(source, context) };
}

describe("the job page detector after the extension is reloaded (2026-12-10)", () => {
  it("stops quietly once its context is gone, rather than throwing on every tick", async () => {
    const { context, runtime, observers, ticks, waits } = detector();
    waits.shift()!();
    await vi.waitFor(() => expect(runtime.sendMessage).toHaveBeenCalledWith({ type: "assistant-visible" }));
    // Chrome takes the id away and throws from sendMessage, not a rejection.
    runtime.id = undefined;
    runtime.sendMessage = vi.fn(() => { throw new Error("Extension context invalidated."); });
    await expect(ticks[0]!()).resolves.toBeUndefined();
    expect(runtime.sendMessage).not.toHaveBeenCalled();
    expect(context.clearInterval).toHaveBeenCalledWith(99);
    expect(observers[0]!.disconnect).toHaveBeenCalled();
    expect(context.__benchqDetector).toBeUndefined();
  });

  it("doesn't let a sendMessage that throws escape a tick while the extension is still there", async () => {
    const { runtime, ticks, waits } = detector();
    waits.shift()!();
    await vi.waitFor(() => expect(runtime.sendMessage).toHaveBeenCalled());
    runtime.sendMessage = vi.fn(() => { throw new Error("Could not establish connection."); });
    await expect(ticks[0]!()).resolves.toBeUndefined();
  });

  it("shows its button on an application form at an #apply link, as on an /apply one (2026-12-10)", async () => {
    const append = vi.fn();
    const pageAt = (url: string) => detector({
      location: new URL(url),
      __benchqAutofill: { readJob: () => ({ isJobPage: false, title: "" }) },
      document: {
        hidden: false, title: "Sr UX Designer", documentElement: {}, body: { append },
        createElement: (tag: string) => document.createElement(tag), querySelector: (selector: string) => (/form|input/.test(selector) ? {} : null),
        addEventListener: vi.fn(), removeEventListener: vi.fn(),
      },
    });
    const refreshed = async (url: string) => {
      const { waits } = pageAt(url);
      waits.at(-1)!();
      await new Promise((resolve) => setTimeout(resolve, 0));
    };
    await refreshed("https://www.tanla.com/careers/sr-uxdesigner");
    expect(append).not.toHaveBeenCalled();
    await refreshed("https://www.tanla.com/careers/sr-uxdesigner#apply");
    expect(append).toHaveBeenCalledOnce();
  });

  it("lets a copy injected after the reload take over, and keeps a live one rather than adding a second", () => {
    const { context, runtime, observers, inject } = detector();
    inject();
    expect(observers).toHaveLength(1);
    runtime.id = undefined;
    inject();
    expect(observers).toHaveLength(2);
    expect(observers[0]!.disconnect).toHaveBeenCalled();
    expect(typeof context.__benchqDetector).toBe("function");
  });
});
