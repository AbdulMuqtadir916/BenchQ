/// <reference types="vite/client" />
import { routeFieldOf, routingEligibility } from "./ai-step";
import type { ReviewRow } from "./types";

/** Temporary local trace. Normal and store builds compile out the console call. */
export const TRACE_AUTOFILL = import.meta.env.MODE === "development";

type Phase = "review" | "probe" | "route" | "write";
type Detail = {
  outcome?: string;
  optionCount?: number;
};

/** The field number refers to the current review list. Labels and values can contain personal data. */
export function traceAutofill(phase: Phase, row: ReviewRow, index: number, detail: Detail = {}) {
  if (!TRACE_AUTOFILL) return;
  console.debug("[BenchQ Autofill trace]", {
    phase,
    field: index < 0 ? null : index + 1,
    kind: row.field.kind,
    section: routeFieldOf(row).section,
    labelLength: row.field.label.length,
    current: row.field.current.trim() ? "existing" : "empty",
    optionMode: row.field.choiceMode ?? "unclassified",
    optionCount: detail.optionCount ?? row.field.options.length,
    review: row.status,
    hasSavedSource: Boolean(row.source),
    routing: routingEligibility(row),
    outcome: detail.outcome,
  });
}
