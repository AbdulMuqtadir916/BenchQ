import { beforeEach, describe, expect, it, vi } from "vitest";
import { discardUnsavedAnswers, hasUnsavedAnswers, saveUnsavedAnswers, setEditorActions, useUnsavedAnswers } from "./use-unsaved-answers";

/** CodeRabbit on c47b6cf: switching from the Autofill tab, or closing the studio, dropped an answer being written
 * without asking. The studio asks while any editor holds one; this pins when that is. */
describe("unsaved Autofill answers", () => {
  beforeEach(() => useUnsavedAnswers.setState({ editors: new Map() }));

  it("count while any editor holds one, and stop once each is saved, cancelled or closed", () => {
    const { mark } = useUnsavedAnswers.getState();
    expect(hasUnsavedAnswers()).toBe(false);
    mark("salary", true);
    mark("new-question", true);
    expect(hasUnsavedAnswers()).toBe(true);
    mark("salary", false);
    expect(hasUnsavedAnswers()).toBe(true);
    mark("new-question", false);
    expect(hasUnsavedAnswers()).toBe(false);
  });

  it("don't count an editor twice, or one that never held an answer", () => {
    const { mark } = useUnsavedAnswers.getState();
    mark("salary", true);
    mark("salary", true);
    mark("location", false);
    expect(useUnsavedAnswers.getState().editors.size).toBe(1);
  });
});

describe("the footer's Save changes and Cancel (2026-12-08)", () => {
  beforeEach(() => useUnsavedAnswers.setState({ editors: new Map() }));

  it("save each editor holding an answer one after another, and drop them all", async () => {
    const order: string[] = [];
    const slow = { save: vi.fn(() => new Promise<void>((resolve) => setTimeout(() => { order.push("salary"); resolve(); }, 5))), cancel: vi.fn() };
    const quick = { save: vi.fn(async () => { order.push("city"); }), cancel: vi.fn() };
    const idle = { save: vi.fn(), cancel: vi.fn() };
    setEditorActions("salary", slow);
    setEditorActions("city", quick);
    setEditorActions("location", idle);
    const { mark } = useUnsavedAnswers.getState();
    mark("salary", true);
    mark("city", true);
    await saveUnsavedAnswers();
    expect(order).toEqual(["salary", "city"]);
    expect(idle.save).not.toHaveBeenCalled();
    discardUnsavedAnswers();
    expect(slow.cancel).toHaveBeenCalledTimes(1);
    expect(quick.cancel).toHaveBeenCalledTimes(1);
    expect(idle.cancel).not.toHaveBeenCalled();
    for (const editor of ["salary", "city", "location"]) setEditorActions(editor, null);
  });
});
