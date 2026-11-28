import { z } from "zod";
import type { AssistantReply } from "@/lib/schemas/assistant";

/** POST /api/admin/assistant (backend/api/routes_assistant.py), mapped to docs/02 §3.6 AssistantReply. */
export const AssistantReplyDto = z.object({
  reply: z.string(),
  names: z.record(z.string(), z.string()),
  tools_used: z.array(z.string()),
});

export function toAssistantReply(dto: z.infer<typeof AssistantReplyDto>): AssistantReply {
  return { reply: dto.reply, names: dto.names, toolsUsed: dto.tools_used };
}
