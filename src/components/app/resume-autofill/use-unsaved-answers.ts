"use client";

import { useEffect, useId, useMemo } from "react";
import { create } from "zustand";

/** The Autofill tab's answers being written and not saved yet, by editor, with the row each is on. Each lives in its
 * editor, not in the studio's document, so the studio asks here before it leaves the tab (another tab, Close, Save):
 * leaving drops them. A filter or a search keeps their rows in view, so neither closes an editor. */
interface UnsavedAnswers {
  editors: ReadonlyMap<string, string>;
  /** The sections open for editing (Edit section, 2026-12-10): the footer's Save changes and Cancel close them. */
  sections: ReadonlySet<string>;
  saving: boolean;
  mark: (editor: string, isUnsaved: boolean, row?: string) => void;
}

export const useUnsavedAnswers = create<UnsavedAnswers>((set) => ({
  editors: new Map(),
  sections: new Set(),
  saving: false,
  mark: (editor, isUnsaved, row = editor) => set((state) => {
    if (isUnsaved ? state.editors.get(editor) === row : !state.editors.has(editor)) return state;
    const editors = new Map(state.editors);
    if (isUnsaved) editors.set(editor, row);
    else editors.delete(editor);
    return { editors };
  }),
}));

/** What the footer's Save changes and Cancel tell an open editor (2026-12-08). */
export type EditorActions = { save: () => Promise<unknown> | boolean | void; cancel: () => void };

/** Each open editor's actions, by editor. Kept out of the store: they change on every render of their editor, and
 * nothing renders from them. */
const editorActions = new Map<string, EditorActions>();

/** Sets an editor's actions, or with null drops them. */
export function setEditorActions(editor: string, actions: EditorActions | null) {
  if (actions) editorActions.set(editor, actions);
  else editorActions.delete(editor);
}

/** Whether the footer's Save changes is running: each answer's save then leaves its notice to the footer's one. */
export const isSavingAllAnswers = () => useUnsavedAnswers.getState().saving;
export const useSavingAutofill = () => useUnsavedAnswers(state => state.saving);

/** Saves the answer each open editor holds, one after another, so no two saves of the version cross. A save that's
 * refused or fails doesn't stop the rest: its editor stays open, and it counts as failed (v5 §6, decided 2026-12-08).
 * Only a save that resolves to true counts as saved. */
export async function saveUnsavedAnswers(): Promise<{ saved: number; failed: number }> {
  const counts = { saved: 0, failed: 0 };
  if (isSavingAllAnswers()) return counts;
  useUnsavedAnswers.setState({ saving: true });
  try {
    for (const editor of [...useUnsavedAnswers.getState().editors.keys()]) {
      const actions = editorActions.get(editor);
      if (!actions) continue;
      try {
        if (await actions.save() === true) {
          useUnsavedAnswers.getState().mark(editor, false);
          counts.saved += 1;
        }
        else counts.failed += 1;
      } catch {
        counts.failed += 1;
      }
    }
  } finally {
    useUnsavedAnswers.setState({ saving: false });
  }
  return counts;
}

/** Drops the answer each open editor holds, closing it, and closes every section open for editing. */
export function discardUnsavedAnswers() {
  if (isSavingAllAnswers()) return;
  for (const editor of [...useUnsavedAnswers.getState().editors.keys()]) editorActions.get(editor)?.cancel();
  closeSections();
}

/** Opens a section's answers for editing (its header's Edit section). */
export function openSection(section: string) {
  useUnsavedAnswers.setState(state => state.sections.has(section) ? state : { sections: new Set(state.sections).add(section) });
}

/** Closes every section open for editing: its answers show as answers again. */
export function closeSections() {
  useUnsavedAnswers.setState(state => state.sections.size > 0 ? { sections: new Set() } : state);
}

export const useIsEditingAnySection = () => useUnsavedAnswers(state => state.sections.size > 0);

/** Whether leaving the Autofill tab now would drop an answer someone is writing. */
export const hasUnsavedAnswers = () => useUnsavedAnswers.getState().editors.size > 0;

/** The rows holding an answer being written (`draftRowOf`, `ADD_ROW`). */
export function useDraftRows(): ReadonlySet<string> {
  const editors = useUnsavedAnswers((state) => state.editors);
  return useMemo(() => new Set(editors.values()), [editors]);
}

/** Tells the studio whether this editor, on `row`, holds an unsaved answer; a closed editor (saved, cancelled, gone)
 * holds none. */
export function useUnsavedAnswer(isUnsaved: boolean, row: string, actions?: EditorActions) {
  const editor = useId();
  useEffect(() => {
    useUnsavedAnswers.getState().mark(editor, isUnsaved, row);
  }, [editor, isUnsaved, row]);
  // The latest save and cancel, after each render: the footer reaches the editor as it is now.
  useEffect(() => {
    setEditorActions(editor, actions ?? null);
  });
  useEffect(() => () => {
    setEditorActions(editor, null);
    useUnsavedAnswers.getState().mark(editor, false);
  }, [editor]);
}
