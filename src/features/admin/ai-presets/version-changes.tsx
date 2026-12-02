import { versionChanges, withContext, type DiffLine } from "@/lib/derive/preset-versions";
import { cn } from "@/lib/cn";
import type { AiPresetVersion, AiPromptSpec } from "@/lib/schemas/ai-presets";

const MARK: Record<DiffLine["kind"], { sign: string; said: string; className: string }> = {
  added: { sign: "+", said: "Added: ", className: "bg-[var(--color-success-bg)] text-[var(--color-success-fg)]" },
  removed: { sign: "−", said: "Removed: ", className: "bg-[var(--color-danger-bg)] text-[var(--color-danger-fg)]" },
  same: { sign: " ", said: "", className: "text-[var(--color-text-2)]" },
};

const effortLabel = (effort: string) => effort || "Off";

/** What one version changed from the one before it: model, effort, and each rewritten prompt line by line. The +/−
 * signs and the screen-reader words carry the meaning, so the colours are never the only cue. */
export function VersionChanges({ version, previous, specs }: { version: AiPresetVersion; previous: AiPresetVersion | null; specs: AiPromptSpec[] }) {
  const changes = versionChanges(version, previous);
  const label = (name: string) => specs.find((spec) => spec.name === name)?.label ?? name;
  const isSame = previous !== null && !changes.model && !changes.effort && changes.prompts.length === 0;

  return (
    <div className="space-y-3">
      <p className="text-label text-[var(--color-text-2)]">{previous ? `Changes from v${previous.version}` : "The first version: its prompts in full"}</p>
      {changes.model ? (
        <p className="text-sm text-[var(--color-text)]">Model: <span className="font-mono">{changes.model.from}</span> → <span className="font-mono">{changes.model.to}</span></p>
      ) : null}
      {changes.effort ? (
        <p className="text-sm text-[var(--color-text)]">Reasoning effort: {effortLabel(changes.effort.from)} → {effortLabel(changes.effort.to)}</p>
      ) : null}
      {isSame ? <p className="text-sm text-[var(--color-text-2)]">No change: the same setup, saved again.</p> : null}
      {changes.prompts.map((prompt) => (
        <div key={prompt.name} className="space-y-1">
          <p className="text-body-strong text-[var(--color-text)]">{label(prompt.name)}</p>
          <pre
            tabIndex={0}
            aria-label={previous ? `Changes to ${label(prompt.name)}` : label(prompt.name)}
            className="max-h-72 overflow-auto rounded-[var(--radius-md)] bg-[var(--color-surface-2)] p-2 font-mono text-caption"
          >
            {previous ? withContext(prompt.lines).map((line, index) => line.kind === "gap" ? (
              <span key={index} className="block text-[var(--color-text-3)]">{`… ${line.count} unchanged line${line.count === 1 ? "" : "s"}`}</span>
            ) : (
              <span key={index} className={cn("block whitespace-pre-wrap", MARK[line.kind].className)}>
                <span className="sr-only">{MARK[line.kind].said}</span>
                <span aria-hidden>{MARK[line.kind].sign} </span>
                {line.text}
              </span>
            )) : <span className="block whitespace-pre-wrap text-[var(--color-text-2)]">{version.prompts[prompt.name]}</span>}
          </pre>
        </div>
      ))}
      {changes.unchanged.length ? (
        <p className="text-caption text-[var(--color-text-3)]">Unchanged: {changes.unchanged.map(label).join(", ")}</p>
      ) : null}
    </div>
  );
}
