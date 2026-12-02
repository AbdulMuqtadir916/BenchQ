/** One part of an admin assistant answer, as the Ask AI panel draws it (docs/04 §14.9c). */
export type AnswerBlock =
  | { kind: "headline"; text: string }
  | { kind: "caption"; text: string }
  | { kind: "row"; label: string; value: string; share: string | null }
  | { kind: "text"; text: string }
  /** A question the admin may ask next, offered under the answer to ask in one click. */
  | { kind: "followup"; text: string };

const BULLET = /^(?:[-•*–—]|\d+[.)])\s+/;
const ROW = /^([^:]{1,60}):\s+(.+)$/;
const FOLLOW_UP = /^follow-?up:\s*(.+)$/i;
const SHARE = /^<?\d{1,3}%$/;
const MOST_HEADLINE = 40;

const plain = (text: string) => text.replace(/\*\*/g, "").trim();

/**
 * An answer's text as blocks: its first line as the headline when it is short (the figure: "$0.149", "3 firms"), a
 * "a · b · c" line after it as the caption, each "Label: value · share" line as a row, anything else as text. Bullets
 * and dashes the model adds anyway are dropped. A refusal or a question back is a sentence, so it stays text.
 */
export function answerBlocks(answer: string): AnswerBlock[] {
  const lines = answer.split("\n").map((line) => line.trim().replace(BULLET, "")).filter(Boolean);
  const blocks: AnswerBlock[] = [];
  lines.forEach((line, at) => {
    const text = plain(line);
    const followUp = FOLLOW_UP.exec(text);
    if (followUp) {
      blocks.push({ kind: "followup", text: followUp[1].trim() });
      return;
    }
    if (at === 0 && text.length <= MOST_HEADLINE && !ROW.test(text) && !/[.?!]$/.test(text)) {
      blocks.push({ kind: "headline", text });
      return;
    }
    if (at === 1 && blocks[0]?.kind === "headline" && text.includes(" · ") && !ROW.test(text)) {
      blocks.push({ kind: "caption", text });
      return;
    }
    const row = ROW.exec(text);
    if (row && !/[.?!]$/.test(row[1])) {
      const parts = row[2].split(" · ").map((part) => part.trim());
      const at = parts.findIndex((part, index) => index > 0 && SHARE.test(part));    // the share, wherever it sits
      const share = at > 0 ? parts.splice(at, 1)[0] : null;
      blocks.push({ kind: "row", label: row[1].trim(), value: parts.join(" · "), share });
      return;
    }
    blocks.push({ kind: "text", text: line });
  });
  return blocks;
}

/** The assistant's tools by the name the panel shows under an answer ("From: AI spend, Tailorings"). */
export const TOOL_NAMES: Record<string, string> = {
  list_firms: "Firms", ai_spend: "AI spend", platform_spend: "Platform cost", tailoring_summary: "Tailorings",
  search_summary: "Job search", activity_summary: "Activity", plans_summary: "Plans", ai_setup: "AI setup",
  preset_history: "Preset history", audit_summary: "Audit log", system_status: "System status",
  pending_requests: "Requests", team_summary: "Team", support_views: "Support views",
};

export function sourcesLine(tools: string[]): string {
  return [...new Set(tools)].map((tool) => TOOL_NAMES[tool] ?? tool).join(", ");
}
