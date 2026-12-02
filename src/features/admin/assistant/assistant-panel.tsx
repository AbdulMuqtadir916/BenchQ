"use client";

import { Lightbulb, MessageSquarePlus, SendHorizontal, ShieldCheck, Sparkles, X } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { ErrorNote } from "@/components/app/error-note";
import { Button } from "@/components/ui/button";
import { describeError } from "@/lib/api/error-text";
import { cn } from "@/lib/cn";
import { MOST_ASSISTANT_CHARS } from "@/lib/schemas/assistant";
import { useAssistant } from "./assistant-context";
import { Conversation } from "./conversation";
import { SUGGESTED_QUESTIONS } from "./suggestions";

const NEAR_LIMIT = 3500;

/** The top bar's Ask AI button, between Search and the notifications (docs/04 §14.9c). */
export function AskAiButton() {
  const { isOpen, toggle } = useAssistant();
  return (
    <button
      type="button"
      onClick={toggle}
      aria-expanded={isOpen}
      aria-controls="ask-ai-panel"
      className="bq-secondary inline-flex h-8 items-center gap-2 rounded-[var(--radius-md)] px-2.5 text-sm"
    >
      <Sparkles size={14} aria-hidden />
      <span className="hidden sm:inline">Ask AI</span>
      <kbd className="ml-3 hidden text-mono-sm text-[var(--color-text-3)] sm:inline">⌘ J</kbd>
    </button>
  );
}

/**
 * The admin assistant in a panel on the right of every admin page (docs/04 §14.9c, docs/02 §3.6): every number comes
 * from read-only tools on the server; firm names, people and contact details never reach the AI model, which sees
 * placeholders this panel turns back into names. Empty, it shows what to ask and the suggestions above the box; once
 * the chat starts, the suggestions fold behind a button so the answers have room. Docked beside the page, which narrows
 * to make room (the app shell's `aside`); full screen on a phone.
 */
export function AssistantPanel() {
  const chat = useAssistant();
  const input = useRef<HTMLTextAreaElement>(null);
  const [areSuggestionsOpen, setAreSuggestionsOpen] = useState(false);
  const isEmpty = chat.messages.length === 0;
  const showSuggestions = isEmpty || areSuggestionsOpen;

  useEffect(() => {
    if (chat.isOpen) input.current?.focus();
  }, [chat.isOpen]);

  function ask(question: string) {
    setAreSuggestionsOpen(false);
    chat.ask(question);
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    ask(chat.draft);
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      ask(chat.draft);
    }
  }

  return (
    <aside
      id="ask-ai-panel"
      aria-label="Ask AI"
      hidden={!chat.isOpen}
      className="bq-side-panel bq-ask-ai"
    >
      <header className="flex items-center justify-end gap-1 px-3 pt-3">
        {!isEmpty ? (
          <Button variant="ghost" size="sm" onClick={() => { chat.startOver(); setAreSuggestionsOpen(false); input.current?.focus(); }}>
            <MessageSquarePlus size={13} aria-hidden /> New chat
          </Button>
        ) : null}
        <Button variant="ghost" size="sm" onClick={chat.close} aria-label="Close Ask AI"><X size={14} aria-hidden /></Button>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto px-5">
        {isEmpty ? (
          <div className="flex h-full flex-col items-center justify-center gap-2 text-center">
            <Sparkles size={22} aria-hidden className="text-[var(--color-violet-fg)]" />
            <h2 className="text-h2 text-[var(--color-text)]">Ask AI</h2>
            <p className="max-w-xs text-caption text-[var(--color-text-3)]">
              Ask about firms, plans, AI spend, tailorings, searches, presets and system health, or pick a question below. Every number is read, never guessed.
            </p>
          </div>
        ) : (
          <div className="space-y-3 py-2">
            <Conversation messages={chat.messages} names={chat.names} isThinking={chat.isThinking} onAsk={ask} canAsk={chat.canAsk} />
            {chat.error ? (
              <div className="flex flex-wrap items-center gap-2">
                <ErrorNote text={describeError(chat.error, { fallback: "The assistant couldn't answer. Try again." })} />
                {chat.isUnanswered ? <Button variant="secondary" size="sm" onClick={chat.retry}>Try again</Button> : null}
              </div>
            ) : null}
          </div>
        )}
      </div>

      <div className="space-y-2 px-5 pb-4 pt-2">
        {showSuggestions ? (
          <section aria-labelledby="ask-ai-suggestions" className="mb-4 space-y-1.5">
            <h3 id="ask-ai-suggestions" className="text-caption text-[var(--color-text-3)]">Suggestions</h3>
            <ul className="grid max-h-[40vh] grid-cols-1 gap-1.5 overflow-y-auto min-[420px]:grid-cols-2">
              {SUGGESTED_QUESTIONS.map((question) => (
                <li key={question}>
                  <button
                    type="button"
                    disabled={!chat.canAsk}
                    onClick={() => ask(question)}
                    className="bq-suggestion h-full w-full rounded-[var(--radius-md)] px-2.5 py-2 text-left text-caption transition-colors disabled:opacity-50"
                  >
                    {question}
                  </button>
                </li>
              ))}
            </ul>
          </section>
        ) : (
          <button
            type="button"
            onClick={() => setAreSuggestionsOpen(true)}
            className="mb-2 inline-flex items-center gap-1.5 rounded-[var(--radius-sm)] text-caption text-[var(--color-text-3)] hover:text-[var(--color-text)]"
          >
            <Lightbulb size={12} aria-hidden /> Suggestions
          </button>
        )}

        <form onSubmit={submit} className="relative">
          <label htmlFor="ask-ai-question" className="sr-only">Your question</label>
          <textarea
            id="ask-ai-question"
            ref={input}
            rows={1}
            value={chat.draft}
            maxLength={MOST_ASSISTANT_CHARS}
            disabled={chat.isFull}
            onChange={(event) => chat.setDraft(event.target.value)}
            onKeyDown={onKeyDown}
            placeholder={chat.isFull ? "This chat is full. Start a new chat." : "Ask about firms, costs, presets…"}
            aria-describedby="ask-ai-privacy"
            className="bq-input block h-auto max-h-32 min-h-10 w-full resize-none py-2.5 pr-11 [field-sizing:content]"
          />
          <button
            type="submit"
            aria-label="Ask"
            disabled={!chat.canAsk || !chat.draft.trim()}
            className={cn(
              "absolute bottom-1.5 right-1.5 inline-flex h-7 w-7 items-center justify-center rounded-[var(--radius-sm)] transition-colors",
              "text-[var(--color-primary)] hover:bg-[var(--color-primary-subtle)] disabled:text-[var(--color-text-disabled)] disabled:hover:bg-transparent",
            )}
          >
            <SendHorizontal size={16} aria-hidden />
          </button>
        </form>
        <p id="ask-ai-privacy" className="flex items-start gap-1.5 text-caption text-[var(--color-text-3)]">
          <ShieldCheck size={12} aria-hidden className="mt-0.5 shrink-0" />
          <span>Firm names, people and contact details stay on BenchQ&apos;s server; the AI model sees placeholders. Nothing is saved.
            {chat.draft.length > NEAR_LIMIT ? <span className="tabular"> {chat.draft.length}/{MOST_ASSISTANT_CHARS}</span> : null}
          </span>
        </p>
      </div>
    </aside>
  );
}
