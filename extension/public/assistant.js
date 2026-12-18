(() => {
  // A detector already on this page goes on, unless the extension was reloaded or updated under it (2026-12-10).
  if (globalThis.__benchqDetector?.() === true) return;
  const host = document.createElement("div");
  const shadow = host.attachShadow({ mode: "closed" });
  const button = document.createElement("button");
  button.title = "Open BenchQ Autofill Apply";
  button.setAttribute("aria-label", button.title);
  const logo = document.createElement("img");
  logo.src = chrome.runtime.getURL("icons/icon48.png");
  logo.alt = "";
  logo.width = logo.height = 28;
  button.append(logo);
  host.style.cssText = "position:fixed;top:clamp(16px,8vh,72px);right:12px;z-index:2147483647";
  button.style.cssText = "display:grid;place-items:center;width:44px;height:44px;box-sizing:border-box;background:#fff;padding:0;border:1px solid #d4d9e3;border-radius:12px;box-shadow:0 2px 8px #10182826;cursor:pointer";
  shadow.append(button);
  let timer, interval, relevant = false, revision = 0, stopped = false;
  const observer = new MutationObserver(schedule);
  // Once the extension is reloaded or updated, this copy can't reach it: every call throws "Extension context
  // invalidated". The copy takes its button off and stops; the extension puts in a new one (2026-12-10).
  function isAlive() {
    try { return Boolean(chrome.runtime?.id); } catch { return false; }
  }
  function stop() {
    stopped = true;
    clearTimeout(timer);
    clearInterval(interval);
    observer.disconnect();
    document.removeEventListener("visibilitychange", schedule);
    window.removeEventListener("focus", schedule);
    host.remove();
    if (globalThis.__benchqDetector === check) delete globalThis.__benchqDetector;
  }
  // Asks the extension; `fallback` when it doesn't answer. A sendMessage throws, rather than rejects, once the context is gone.
  async function ask(message, fallback) {
    if (!isAlive()) { stop(); return fallback; }
    try { return await chrome.runtime.sendMessage(message); } catch {
      if (!isAlive()) stop();
      return fallback;
    }
  }
  button.onclick = (event) => {
    if (event.isTrusted) void ask({ type: "assistant-open" }, false).then(opened => { if (opened) host.remove(); });
  };
  async function refresh() {
    const current = ++revision;
    if (!isAlive()) { stop(); return; }
    if (document.hidden) { host.remove(); return; }
    const job = globalThis.__benchqAutofill?.readJob();
    const application = document.querySelector("form") && /apply|application/i.test(location.pathname + " " + location.hash + " " + document.title)
      && document.querySelector("input[type=file], input[autocomplete=email], input[type=email]");
    relevant = Boolean(job?.isJobPage || application);
    button.title = job?.title ? `Review ${job.title} in BenchQ` : "Open BenchQ Autofill Apply";
    button.setAttribute("aria-label", button.title);
    if (!relevant) { host.remove(); return; }
    const visible = await ask({ type: "assistant-visible" }, true);
    if (stopped || current !== revision || document.hidden) return;
    if (visible) host.remove();
    else if (!host.isConnected) document.body?.append(host);
  }
  function schedule() {
    if (timer || stopped) return;
    timer = setTimeout(() => { timer = undefined; void refresh(); }, 400);
  }
  // Another copy of this script calls it: true while this one still reaches the extension.
  function check() {
    if (!isAlive()) { stop(); return false; }
    schedule();
    return true;
  }
  globalThis.__benchqDetector = check;
  observer.observe(document.documentElement, { childList: true, subtree: true });
  document.addEventListener("visibilitychange", schedule);
  window.addEventListener("focus", schedule);
  // Chrome also opens/closes the panel from its toolbar, independently of page navigation.
  interval = setInterval(async () => {
    if (!isAlive()) { stop(); return; }
    if (document.hidden || !relevant) return;
    const open = await ask({ type: "assistant-visible" }, true);
    if (stopped) return;
    if (open) host.remove();
    else if (!host.isConnected) schedule();
  }, 1500);
  schedule();
})();
