"use client";

import { useMutation } from "@tanstack/react-query";
import { assistantApi } from "@/lib/api/assistant";
import type { AssistantMessage } from "@/lib/schemas/assistant";

/** The Ask AI panel: ask a question. Nothing is cached or stored: the admin layout keeps the conversation. */
export const useAskAssistant = () => useMutation({ mutationFn: (messages: AssistantMessage[]) => assistantApi.ask(messages) });
