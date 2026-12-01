import { describe, expect, it } from "vitest";
import type { AiPresetVersion } from "@/lib/schemas/ai-presets";
import { isSameSetup, lineDiff, versionChanges, withContext } from "./preset-versions";

const version = (n: number, prompts: Record<string, string>, modelId = "openai/gpt-6-luna", effort = ""): AiPresetVersion =>
  ({ version: n, modelId, effort, prompts, createdAt: "2026-11-27T10:00:00Z" });

describe("a preset's version history", () => {
  it("diffs a prompt line by line, keeping the lines both versions share", () => {
    expect(lineDiff("Length: 2 pages.\nDates copied.", "Length: 4 pages.\nDates copied.")).toEqual([
      { kind: "removed", text: "Length: 2 pages." },
      { kind: "added", text: "Length: 4 pages." },
      { kind: "same", text: "Dates copied." },
    ]);
    expect(lineDiff("a\nb", "a\nb\nc")).toEqual([
      { kind: "same", text: "a" }, { kind: "same", text: "b" }, { kind: "added", text: "c" },
    ]);
  });

  it("shows a change with a line of context and folds a long unchanged run into one gap", () => {
    const shown = withContext(lineDiff("1\n2\n3\n4\n5\n6", "1\n2\n3\n4\n5\nsix"));
    expect(shown).toEqual([{ kind: "gap", count: 4 }, { kind: "same", text: "5" }, { kind: "removed", text: "6" }, { kind: "added", text: "six" }]);
  });

  it("names what a version changed: the model, the effort and only the prompts it rewrote", () => {
    const changes = versionChanges(version(2, { cv_rules: "8 bullets", review: "same" }, "openai/gpt-6-luna-pro", "high"),
      version(1, { cv_rules: "6 bullets", review: "same" }));
    expect(changes.model).toEqual({ from: "openai/gpt-6-luna", to: "openai/gpt-6-luna-pro" });
    expect(changes.effort).toEqual({ from: "", to: "high" });
    expect(changes.prompts.map((p) => p.name)).toEqual(["cv_rules"]);
    expect(changes.unchanged).toEqual(["review"]);
  });

  it("treats every prompt of the first version as new", () => {
    const changes = versionChanges(version(1, { cv_rules: "rules" }), null);
    expect(changes.prompts).toEqual([{ name: "cv_rules", lines: [{ kind: "added", text: "rules" }] }]);
    expect(changes.model).toBeNull();
  });

  it("knows when going back would save nothing new", () => {
    expect(isSameSetup(version(2, { a: "x" }), version(5, { a: "x" }))).toBe(true);
    expect(isSameSetup(version(2, { a: "x" }), version(5, { a: "y" }))).toBe(false);
    expect(isSameSetup(version(2, { a: "x" }), version(5, { a: "x" }, "other/model"))).toBe(false);
  });
});
