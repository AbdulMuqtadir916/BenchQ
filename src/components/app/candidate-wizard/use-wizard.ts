"use client";

import { useCallback, useEffect, useMemo, useReducer } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import type { ResumeDraft } from "@/lib/schemas/resume-draft";
import { applyDraft, DRAFTABLE, EMPTY_VALUES, firstOpenStep, isDirty, STEPS, StepIdSchema, type DraftableField, type StepId, type WizardValues } from "./model";

/**
 * The new-candidate flow's state: the values in memory only (no drafts, 07 Q48), which fields came from the résumé,
 * and the step, which lives in the URL as `?step=` (CLAUDE.md: tabs live in the URL, parsed with Zod).
 */
interface State {
  values: WizardValues;
  drafted: ReadonlySet<DraftableField>;
  /** Left step 1 (a résumé read, or "Skip, enter manually"). Until then an empty flow belongs on step 1. */
  hasStarted: boolean;
}

type Action =
  | { type: "set"; field: keyof WizardValues; value: WizardValues[keyof WizardValues] }
  | { type: "draft"; draft: ResumeDraft }
  | { type: "start" }
  | { type: "reset" };

/**
 * How many entries back leaves the flow: `steps` step entries plus the page it opened on, or null when the browser
 * can't go that far back (opened in a fresh tab, say) and the flow should go to the candidates list instead.
 * `index` is the current entry's position in the tab's history (the Navigation API's `currentEntry.index`); without
 * it, as in a browser lacking that API, there's no telling, so null. `history.length` counts forward entries too, so it
 * can't say this (Abdul's review on #175).
 */
export function stepsBackToLeave(steps: number, index: number | null | undefined): number | null {
  return typeof index === "number" && index - steps >= 1 ? steps + 1 : null;
}

/** The current entry's position in the tab's history, where the browser says (the Navigation API). */
export function historyIndex(): number | null {
  const navigation = (window as Window & { navigation?: { currentEntry?: { index: number } | null } }).navigation;
  const index = navigation?.currentEntry?.index;
  return typeof index === "number" && index >= 0 ? index : null;
}

/** How many step entries this flow has added to the browser's history, kept in the entry's own state. */
const DEPTH_KEY = "benchqWizardStepDepth";
export function stepDepth(): number {
  const depth: unknown = (window.history.state as Record<string, unknown> | null)?.[DEPTH_KEY];
  return typeof depth === "number" && depth > 0 ? depth : 0;
}

const INITIAL: State = { values: EMPTY_VALUES, drafted: new Set(), hasStarted: false };
const isDraftable = (field: string): field is DraftableField => (DRAFTABLE as readonly string[]).includes(field);

function reducer(state: State, action: Action): State {
  switch (action.type) {
    case "set": {
      const drafted = new Set(state.drafted);
      // Editing a drafted field makes it the person's own: the marker goes (Q49).
      if (isDraftable(action.field)) drafted.delete(action.field);
      return { ...state, values: { ...state.values, [action.field]: action.value }, drafted };
    }
    case "draft": {
      // A second résumé replaces every résumé field, so only the new file's markers remain.
      const { values, drafted } = applyDraft(state.values, action.draft);
      const kept = state.values.resume === null ? [...state.drafted] : [];
      return { values, drafted: new Set([...kept, ...drafted]), hasStarted: true };
    }
    case "start":
      return state.hasStarted ? state : { ...state, hasStarted: true };
    case "reset":
      return INITIAL;
  }
}

export function useWizard() {
  const [state, dispatch] = useReducer(reducer, INITIAL);
  const pathname = usePathname();
  const requested = StepIdSchema.catch("resume").parse(useSearchParams().get("step") ?? "resume");
  // A reload starts empty, so a step past an unfinished one opens that one instead.
  const step = firstOpenStep(requested, state.values, state.hasStarted);

  // The native history API, not the router: Next keys a page by its search params, so a router navigation would
  // remount the page and lose everything entered. Next keeps useSearchParams in step with pushState and replaceState.
  // Each step gets its own history entry, so the browser's back (button or swipe) goes to the step before, not out of
  // the flow. `replace` is for corrections that shouldn't add an entry.
  const goTo = useCallback((next: StepId, { replace = false }: { replace?: boolean } = {}) => {
    if (next !== "resume") dispatch({ type: "start" });
    const url = next === "resume" ? pathname : `${pathname}?step=${next}`;
    const depth = stepDepth();
    // Only our own key: Next adds its own state, and passing its `__NA` flag back would make Next skip the update
    // (it reads that as its own call), so useSearchParams would never see the new step.
    if (replace) window.history.replaceState({ [DEPTH_KEY]: depth }, "", url);
    else window.history.pushState({ [DEPTH_KEY]: depth + 1 }, "", url);
  }, [pathname]);

  useEffect(() => {
    if (step !== requested) goTo(step, { replace: true });
  }, [step, requested, goTo]);

  const set = useCallback(<K extends keyof WizardValues>(field: K, value: WizardValues[K]) => dispatch({ type: "set", field, value }), []);
  const applyResume = useCallback((draft: ResumeDraft) => dispatch({ type: "draft", draft }), []);
  const reset = useCallback(() => dispatch({ type: "reset" }), []);

  const index = STEPS.findIndex((item) => item.id === step);
  return useMemo(() => ({
    values: state.values,
    drafted: state.drafted,
    isDirty: isDirty(state.values),
    step,
    stepIndex: index,
    goTo,
    set,
    applyResume,
    reset,
  }), [state, step, index, goTo, set, applyResume, reset]);
}

export type Wizard = ReturnType<typeof useWizard>;
/** What a step's fields read and write: the wizard, or the "Additional candidate details" tab's own form. */
export type WizardForm = Pick<Wizard, "values" | "drafted" | "set">;
