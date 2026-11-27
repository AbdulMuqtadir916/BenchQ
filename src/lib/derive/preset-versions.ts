import type { AiPresetVersion } from "@/lib/schemas/ai-presets";

/** One line of a prompt's change between two versions. */
export interface DiffLine {
  kind: "same" | "added" | "removed";
  text: string;
}

/** What one version changed from the one before it: its model, its effort and each prompt it rewrote. */
export interface VersionChanges {
  model: { from: string; to: string } | null;
  effort: { from: string; to: string } | null;
  prompts: { name: string; lines: DiffLine[] }[];
  unchanged: string[];
}

/** The line-by-line difference of two texts (their longest common run of lines kept, the rest added or removed). */
export function lineDiff(before: string, after: string): DiffLine[] {
  const a = before ? before.split("\n") : [];       // an empty text has no lines, not one empty line
  const b = after ? after.split("\n") : [];
  // longest[i][j]: the most lines a[i..] and b[j..] have in common, in order.
  const longest = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      longest[i][j] = a[i] === b[j] ? longest[i + 1][j + 1] + 1 : Math.max(longest[i + 1][j], longest[i][j + 1]);
    }
  }
  const lines: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      lines.push({ kind: "same", text: a[i] });
      i++;
      j++;
    } else if (longest[i + 1][j] >= longest[i][j + 1]) {
      lines.push({ kind: "removed", text: a[i++] });
    } else {
      lines.push({ kind: "added", text: b[j++] });
    }
  }
  while (i < a.length) lines.push({ kind: "removed", text: a[i++] });
  while (j < b.length) lines.push({ kind: "added", text: b[j++] });
  return lines;
}

/** The changed lines with up to `context` unchanged lines around each change; a longer unchanged run is one gap. */
export function withContext(lines: DiffLine[], context = 1): (DiffLine | { kind: "gap"; count: number })[] {
  const isNear = lines.map((_, index) =>
    lines.slice(Math.max(0, index - context), index + context + 1).some((line) => line.kind !== "same"));
  const out: (DiffLine | { kind: "gap"; count: number })[] = [];
  lines.forEach((line, index) => {
    if (isNear[index]) {
      out.push(line);
      return;
    }
    const last = out[out.length - 1];
    if (last?.kind === "gap") last.count += 1;
    else out.push({ kind: "gap", count: 1 });
  });
  return out;
}

/** What `version` changed from `previous`; every prompt counts as new when there is no previous version. */
export function versionChanges(version: AiPresetVersion, previous: AiPresetVersion | null): VersionChanges {
  const names = [...new Set([...Object.keys(previous?.prompts ?? {}), ...Object.keys(version.prompts)])];
  const changes: VersionChanges = { model: null, effort: null, prompts: [], unchanged: [] };
  if (previous && previous.modelId !== version.modelId) changes.model = { from: previous.modelId, to: version.modelId };
  if (previous && previous.effort !== version.effort) changes.effort = { from: previous.effort, to: version.effort };
  for (const name of names) {
    const before = previous?.prompts[name] ?? "";
    const after = version.prompts[name] ?? "";
    if (previous && before === after) changes.unchanged.push(name);
    else changes.prompts.push({ name, lines: lineDiff(before, after) });
  }
  return changes;
}

/** Whether two versions run the same setup: going back to one the same as the newest would save nothing new. */
export function isSameSetup(a: AiPresetVersion, b: AiPresetVersion): boolean {
  const names = new Set([...Object.keys(a.prompts), ...Object.keys(b.prompts)]);
  return a.modelId === b.modelId && a.effort === b.effort && [...names].every((name) => a.prompts[name] === b.prompts[name]);
}
