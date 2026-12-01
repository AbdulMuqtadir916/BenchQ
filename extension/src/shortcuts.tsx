import { useEffect, useState } from "react";
import type { ShortcutCommand } from "./autofill/types";

type Shortcuts = Record<ShortcutCommand, string>;
type ShortcutLookup = { status: "loading" | "error" } | { status: "ready"; keys: Shortcuts };

const SHORTCUT_SETTINGS_URL = "chrome://extensions/shortcuts";

export function useShortcuts() {
  const [result, setResult] = useState<ShortcutLookup>({ status: "loading" });
  useEffect(() => {
    let live = true;
    let latest = 0;
    const read = async () => {
      const attempt = ++latest;
      try {
        const commands = await (typeof chrome === "undefined" ? undefined : chrome.commands?.getAll?.());
        if (!live || attempt !== latest) return;
        setResult(commands ? { status: "ready", keys: {
          "run-autofill": commands.find(({ name }) => name === "run-autofill")?.shortcut ?? "",
          "mark-applied": commands.find(({ name }) => name === "mark-applied")?.shortcut ?? "",
        } } : { status: "error" });
      } catch {
        if (live && attempt === latest) setResult({ status: "error" });
      }
    };
    void read();
    window.addEventListener("focus", read);
    return () => { live = false; window.removeEventListener("focus", read); };
  }, []);
  return result;
}

export function ShortcutKeys({ keys }: { keys: string }) {
  return <kbd className="inline-block shrink-0 rounded-[var(--radius-sm)] border border-[var(--color-border)] bg-[var(--color-surface-2)] px-1.5 text-mono-sm text-[var(--color-text-2)]">
    {keys.replace(/\+/g, " + ")}
  </kbd>;
}

export function ShortcutSettingsButton({ label }: { label: string }) {
  const [openFailed, setOpenFailed] = useState(false);
  return <>
    <button type="button" className="w-fit text-caption font-[650] text-[var(--color-primary)] hover:underline" onClick={() => {
      setOpenFailed(false);
      void chrome.tabs.create({ url: SHORTCUT_SETTINGS_URL }).catch(() => setOpenFailed(true));
    }}>{label}</button>
    {openFailed && <p role="status" className="text-caption text-[var(--color-text-3)]">Open {SHORTCUT_SETTINGS_URL} in Chrome.</p>}
  </>;
}
