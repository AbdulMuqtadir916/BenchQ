/** The common questions under the admin assistant's chat (docs/04 §14.9c): one click asks one. Each is answerable
 * from the assistant's tools (backend/assistant/tools.py). */
export const SUGGESTED_QUESTIONS = [
  "How much did AI cost this month, by use case?",
  "Which firm spent the most on AI in the last 7 days?",
  "What did one tailoring cost on average this month?",
  "How many tailorings failed this week, and why?",
  "How many job searches did each firm run this month, and how many jobs did they find?",
  "Which firms are at or over their seat limit?",
  "Show AI spend per day for the last 7 days.",
  "Is anything failing in the last 24 hours?",
  "What changed in the tailoring preset's last 3 versions?",
  "How many candidates and applications did each firm add this month?",
] as const;
