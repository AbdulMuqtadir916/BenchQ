import type { RouteField } from "../api";
import { suggestedRow } from "./review";
import { normalize, questionOf } from "./text";
import type { BankEntry, ReviewRow } from "./types";

/** The AI in the extension (plan v4). The rules go first, and the AI gets only what they left empty: never self-ID (kept
 * out of the saved form), and never a field the form or the BDE already filled.
 * - An Autofill run asks it which saved answer a question wants in other words, and fills that answer.
 * - A long-answer question gets "Draft with AI" on its row; the draft shows in the panel, never on the form. */

const NO_ANSWER = "No answer in the bank.";
const ROUTED_KINDS = new Set<string>(["text", "textarea", "select", "radio", "combobox", "number"]);
/** The backend routes at most 25 questions in one call. */
const MOST_ROUTED = 25;
const LONGEST = 180;

export type DraftKind = "project" | "background" | "interest";

const PROJECT = /^(please )?(describe|tell us about|share|walk us through|talk about) (a|an|one|your)\b.{0,40}\bprojects?\b/;
const BACKGROUND = /^(please )?((briefly )?tell (us|me) (a (little|bit) )?about (yourself|your (professional )?background)|introduce yourself|(briefly )?(summarize|describe) your (professional )?background)\b(?! check)/;
const INTEREST = /^(please )?(why (are you interested in|do you want to (work|join)|would you like to (work|join)|did you apply)|what (interests|excites|attracts|draws) you (to|about)|why (this|our) (role|position|company|team|opportunity))\b/;

/** The long-answer question a label asks, as the backend drafts it, or null. "Why Acme?" asks about interest too. */
export function draftKind(label: string, company: string | null = null): DraftKind | null {
  const asked = normalize(questionOf(label));
  if (PROJECT.test(asked)) return "project";
  if (BACKGROUND.test(asked)) return "background";
  if (INTEREST.test(asked)) return "interest";
  return company && normalize(company) && asked === `why ${normalize(company)}` ? "interest" : null;
}

/** Left empty by the rules: no saved answer, nothing on the form yet, and not self-ID. */
const isOpen = (row: ReviewRow) => row.status === "manual" && row.reason === NO_ANSWER && !row.isUnsaved && !row.field.current.trim();

/** Whether a row offers "Draft with AI": a long-answer question left empty, of a kind the backend drafts. */
export const canDraft = (row: ReviewRow, company: string | null = null) =>
  isOpen(row) && row.field.kind === "textarea" && draftKind(row.field.label, company) !== null;

const isRoutable = ({ field }: ReviewRow) => ROUTED_KINDS.has(field.kind) && field.label.length > 0 && field.label.length <= LONGEST
  && field.options.length <= 30 && field.options.every(({ label }) => label.length > 0 && label.length <= LONGEST);

/** The questions an Autofill run asks the AI to match to a saved answer: what the rules left empty, but not the
 * long-answer questions, which the BDE drafts from their rows. */
export const routedQuestions = (rows: readonly ReviewRow[]) =>
  rows.filter((row) => isOpen(row) && isRoutable(row) && !canDraft(row)).slice(0, MOST_ROUTED);

/** A question as the backend's router takes it: its words, kind, options and section, never an answer. */
export const routeFieldOf = ({ field }: ReviewRow): RouteField => ({
  label: field.label, kind: field.kind, options: field.options.map(({ label }) => label),
  section: /education/i.test(field.clues.sectionHeading) ? "education" : /employment|work history/i.test(field.clues.sectionHeading) ? "employment" : "general",
});

/** The saved answer the AI matched, as a fill for the row the panel shows now (the form may have been looked at again
 * while the AI answered): only while that row is still open, and only when the answer fits the field. */
export function aiFill(rows: readonly ReviewRow[], asked: ReviewRow, entry: BankEntry): ReviewRow | null {
  const row = rows.find(({ key }) => key === asked.key);
  if (!row || !isOpen(row)) return null;
  const picked = suggestedRow(row, entry);
  return picked.status === "ready" && picked.write ? picked : null;
}
