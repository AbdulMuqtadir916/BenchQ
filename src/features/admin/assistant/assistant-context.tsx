"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { useAskAssistant } from "@/lib/hooks/use-assistant";
import { MOST_ASSISTANT_MESSAGES, type AssistantMessage } from "@/lib/schemas/assistant";
import type { ShownMessage } from "./conversation";

interface AssistantState {
  isOpen: boolean;
  open: () => void;
  close: () => void;
  toggle: () => void;
  messages: ShownMessage[];
  /** Placeholder -> firm name, for this screen only (docs/02 §3.6). */
  names: Record<string, string>;
  draft: string;
  setDraft: (draft: string) => void;
  ask: (question: string) => void;
  retry: () => void;
  startOver: () => void;
  isThinking: boolean;
  error: unknown;
  isFull: boolean;
  canAsk: boolean;
  isUnanswered: boolean;
}

const AssistantContext = createContext<AssistantState | null>(null);

/**
 * The admin assistant's conversation and its panel (docs/04 §14.9c). Mounted by the admin layout, so the chat
 * survives moving between admin pages; a refresh, a principal change (the app remounts) or New chat ends it. Nothing is
 * stored. ⌘J (Ctrl+J) opens and closes the panel; Esc closes it.
 */
export function AssistantProvider({ children }: { children: ReactNode }) {
  const mutation = useAskAssistant();
  const [isOpen, setIsOpen] = useState(false);
  const [messages, setMessages] = useState<ShownMessage[]>([]);
  const [names, setNames] = useState<Record<string, string>>({});
  const [draft, setDraft] = useState("");
  const isFull = messages.length >= MOST_ASSISTANT_MESSAGES - 1;             // room for the question and its answer
  const isUnanswered = messages.at(-1)?.role === "user";
  const canAsk = !mutation.isPending && !isFull && !isUnanswered;

  const send = useCallback((conversation: ShownMessage[]) => {
    const sent: AssistantMessage[] = conversation.map(({ role, content }) => ({ role, content }));
    mutation.mutate(sent, {
      onSuccess: (answer) => {
        setNames((known) => ({ ...known, ...answer.names }));
        setMessages([...conversation, { role: "assistant", content: answer.reply, toolsUsed: answer.toolsUsed }]);
      },
    });
  }, [mutation]);

  const ask = useCallback((question: string) => {
    const text = question.trim();
    if (!text || !canAsk) return;
    const conversation = [...messages, { role: "user" as const, content: text }];
    setMessages(conversation);
    setDraft("");
    send(conversation);
  }, [canAsk, messages, send]);

  const startOver = useCallback(() => {
    mutation.reset();
    setMessages([]);
    setNames({});
    setDraft("");
  }, [mutation]);

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "j") {
        event.preventDefault();
        setIsOpen((open) => !open);
      } else if (event.key === "Escape" && isOpen) {
        setIsOpen(false);
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [isOpen]);

  const value = useMemo<AssistantState>(() => ({
    isOpen,
    open: () => setIsOpen(true),
    close: () => setIsOpen(false),
    toggle: () => setIsOpen((open) => !open),
    messages, names, draft, setDraft, ask, startOver,
    retry: () => send(messages),
    isThinking: mutation.isPending,
    error: mutation.error,
    isFull, canAsk, isUnanswered,
  }), [isOpen, messages, names, draft, ask, startOver, send, mutation.isPending, mutation.error, isFull, canAsk, isUnanswered]);

  return <AssistantContext.Provider value={value}>{children}</AssistantContext.Provider>;
}

export function useAssistant(): AssistantState {
  const state = useContext(AssistantContext);
  if (!state) throw new Error("useAssistant needs the admin layout's AssistantProvider");
  return state;
}
