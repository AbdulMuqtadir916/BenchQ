let panelWindow: number | undefined;

export function isVisiblePanelInWindow(windowId: number | undefined) {
  return windowId !== undefined && panelWindow === windowId && document.visibilityState === "visible";
}

/** The panel's answer to "is BenchQ open in this window?", which the job page's launcher asks (assistant.ts,
 * `assistant-visible`). Chrome's getContexts reports a side panel's window as -1, so the panel answers for itself. A
 * panel in another window stays silent: the first answer wins, so a "no" from it could hide this window's own panel. */
export function answerPanelWindow() {
  panelWindow = undefined;
  let isKnown = false;
  // index.html opened as a tab is not the side panel.
  const known = Promise.all([chrome.windows.getCurrent(), chrome.tabs.getCurrent()])
    .then(([window, tab]) => { panelWindow = tab ? undefined : window.id; }, () => undefined)
    .then(() => { isKnown = true; });
  chrome.runtime.onMessage.addListener((message: unknown, sender, respond) => {
    if (sender.id !== chrome.runtime.id || sender.tab || !message || typeof message !== "object") return false;
    const query = message as { type?: unknown; windowId?: unknown };
    if (query.type !== "panel-window") return false;
    if (isKnown) {
      if (query.windowId === panelWindow) respond(true);
      return false;
    }
    // Asked while still finding its window, as it opens: the panel in that window answers once it knows. Another
    // window's panel stays silent here too (the first answer wins), and Chrome closes a channel nobody answers.
    void known.then(() => { if (query.windowId === panelWindow) respond(true); });
    return true;
  });
}
