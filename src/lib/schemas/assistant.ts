import { z } from "zod";

/**
 * The admin assistant (docs/02 §3.6): a Super Admin's chat about the platform. Nothing is stored; the page keeps the
 * conversation. A reply names firms by placeholder (FIRM-3A9B1C); `names` turns them back into names on this screen.
 */
export const AssistantMessageSchema = z.object({
  role: z.enum(["user", "assistant"]),
  /** At most 4,000 characters. An assistant message keeps its placeholders. */
  content: z.string().min(1).max(4000),
});
export type AssistantMessage = z.infer<typeof AssistantMessageSchema>;

export const AssistantReplySchema = z.object({
  reply: z.string(),
  /** Placeholder -> firm name, for this screen only: names never go to the AI model. */
  names: z.record(z.string(), z.string()),
  toolsUsed: z.array(z.string()),
});
export type AssistantReply = z.infer<typeof AssistantReplySchema>;

/** The most messages one conversation sends (the backend's limit). */
export const MOST_ASSISTANT_MESSAGES = 30;
export const MOST_ASSISTANT_CHARS = 4000;
