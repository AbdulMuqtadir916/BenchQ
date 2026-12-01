"use client";

import { Sparkles } from "lucide-react";
import { answerBlocks, sourcesLine, type AnswerBlock } from "@/lib/derive/assistant-answer";
import { boldParts, withNames } from "@/lib/derive/assistant-names";
import type { AssistantMessage } from "@/lib/schemas/assistant";

export interface ShownMessage extends AssistantMessage {
  /** The tools an answer read, named under it so the admin sees where its numbers came from. */
  toolsUsed?: string[];
}

/** Text with **bold** marks shown as bold, built as elements (never as HTML). */
function Rich({ text }: { text: string }) {
  return (
    <>
      {boldParts(text).map((part, at) => (part.isBold
        ? <strong key={at} className="text-body-strong text-[var(--color-text)]">{part.text}</strong>
        : <span key={at}>{part.text}</span>))}
    </>
  );
}

/** An answer drawn as the admin reads a statement: the figure, what it covers, aligned rows, then the takeaway. */
function Answer({ blocks }: { blocks: AnswerBlock[] }) {
  const parts: React.ReactNode[] = [];
  let rows: Extract<AnswerBlock, { kind: "row" }>[] = [];
  const flushRows = (key: number) => {
    if (!rows.length) return;
    parts.push(
      <dl key={`rows-${key}`} className="divide-y divide-[var(--color-border)] border-y border-[var(--color-border)]">
        {rows.map((row, at) => (
          <div key={at} className="flex items-baseline justify-between gap-3 py-1.5 text-sm">
            <dt className="min-w-0 text-[var(--color-text-2)]">{row.label}</dt>
            <dd className="flex shrink-0 items-baseline gap-2">
              <span className="tabular text-body-strong text-[var(--color-text)]">{row.value}</span>
              {row.share ? <span className="tabular w-10 text-right text-caption text-[var(--color-text-3)]">{row.share}</span> : null}
            </dd>
          </div>
        ))}
      </dl>,
    );
    rows = [];
  };
  blocks.forEach((block, at) => {
    if (block.kind === "followup") return;                 // offered under the answer instead (Conversation)
    if (block.kind === "row") {
      rows.push(block);
      return;
    }
    flushRows(at);
    if (block.kind === "headline") parts.push(<p key={at} className="tabular text-h2 text-[var(--color-text)]">{block.text}</p>);
    else if (block.kind === "caption") parts.push(<p key={at} className="-mt-1 text-caption text-[var(--color-text-3)]">{block.text}</p>);
    else parts.push(<p key={at} className="whitespace-pre-wrap break-words text-sm text-[var(--color-text-2)]"><Rich text={block.text} /></p>);
  });
  flushRows(blocks.length);
  return <div className="min-w-0 flex-1 space-y-2">{parts}</div>;
}

/** The latest answer's follow-up questions, each asked in one click. */
function FollowUps({ blocks, onAsk, canAsk }: { blocks: AnswerBlock[]; onAsk: (question: string) => void; canAsk: boolean }) {
  const questions = blocks.filter((block) => block.kind === "followup").map((block) => block.text);
  if (!questions.length) return null;
  return (
    <ul aria-label="Follow-up questions" className="flex flex-wrap gap-1.5 pt-1">
      {questions.map((question) => (
        <li key={question}>
          <button type="button" disabled={!canAsk} onClick={() => onAsk(question)} className="bq-suggestion rounded-[var(--radius-md)] px-2.5 py-1.5 text-left text-caption transition-colors disabled:opacity-50">
            {question}
          </button>
        </li>
      ))}
    </ul>
  );
}

/** The conversation, newest last. An answer's firm placeholders show as names, from this screen's own list. */
export function Conversation({ messages, names, isThinking, onAsk, canAsk }: {
  messages: ShownMessage[];
  names: Record<string, string>;
  isThinking: boolean;
  /** Ask one of the latest answer's follow-up questions. */
  onAsk: (question: string) => void;
  canAsk: boolean;
}) {
  const latest = messages.length - 1;
  return (
    <ol role="log" aria-label="Conversation" aria-live="polite" className="space-y-5">
      {messages.map((message, index) => (
        message.role === "user" ? (
          <li key={index} className="flex justify-end">
            <p className="max-w-[85%] whitespace-pre-wrap break-words rounded-[var(--radius-lg)] bg-[var(--color-primary-subtle)] px-3 py-2 text-sm text-[var(--color-text)]">
              <span className="sr-only">You: </span>{message.content}
            </p>
          </li>
        ) : (
          <li key={index} className="flex gap-2.5">
            <Sparkles size={15} aria-hidden className="mt-1 shrink-0 text-[var(--color-violet-fg)]" />
            {/* Its own box, a shade apart from the panel and from the input (docs/04 §14.9c). */}
            <div className="min-w-0 flex-1 space-y-2 rounded-[var(--radius-lg)] border border-[var(--color-border)] bg-[var(--color-surface-2)] px-3.5 py-3">
              <span className="sr-only">Assistant: </span>
              <Answer blocks={answerBlocks(withNames(message.content, names))} />
              {message.toolsUsed?.length ? (
                <p className="text-caption text-[var(--color-text-3)]">From: {sourcesLine(message.toolsUsed)}</p>
              ) : null}
              {index === latest ? <FollowUps blocks={answerBlocks(withNames(message.content, names))} onAsk={onAsk} canAsk={canAsk} /> : null}
            </div>
          </li>
        )
      ))}
      {isThinking ? (
        <li className="flex items-center gap-2.5 text-sm text-[var(--color-text-2)]" role="status">
          <Sparkles size={15} aria-hidden className="shrink-0 text-[var(--color-violet-fg)]" /> Reading the data…
        </li>
      ) : null}
    </ol>
  );
}
