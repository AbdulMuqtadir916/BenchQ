import type { AssistantMessage, AssistantReply } from "@/lib/schemas/assistant";
import { AssistantReplyDto, toAssistantReply } from "./dto/assistant";
import { http } from "./http";

/** The Ask AI panel (docs/04 §14.9c): one question, with the conversation so far. Always the backend: no mock of it. */
export const assistantApi = {
  ask: async (messages: AssistantMessage[]): Promise<AssistantReply> =>
    toAssistantReply(await http.post("/api/admin/assistant", AssistantReplyDto, { body: { messages } })),
};
