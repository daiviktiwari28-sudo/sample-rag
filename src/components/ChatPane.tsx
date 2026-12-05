import React, { useEffect, useRef, useState } from 'react';
import { AlertCircle, Highlighter, Loader2, RotateCcw, Send } from 'lucide-react';
import type {
  ChatMessage,
  IndexedDocumentView,
  SourceExcerpt,
} from '../types/rag';

interface ChatPaneProps {
  activeDoc: IndexedDocumentView | null;
  messages: ChatMessage[];
  isQuerying: boolean;
  onSendQuestion: (question: string) => Promise<void>;
  onClearChat: () => void;
  onHighlightSources: (sources: SourceExcerpt[]) => void;
}

const STARTER_QUESTIONS = [
  'Summarize this document',
  'What are the main points?',
  'Explain the key concepts mentioned',
];

function renderBoldText(line: string): React.ReactNode[] {
  const parts = line.split(/(\*\*[^*]+\*\*)/g);
  return parts.map((part, idx) => {
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
      return (
        <strong key={idx} className="font-semibold text-slate-950">
          {part.slice(2, -2)}
        </strong>
      );
    }
    return <React.Fragment key={idx}>{part}</React.Fragment>;
  });
}

function FormattedAnswer({ content }: { content: string }) {
  const blocks = content.split(/\n\n+/);

  return (
    <div className="space-y-2.5 text-[15px] leading-relaxed text-slate-800">
      {blocks.map((block, bIdx) => {
        const lines = block.split('\n').filter((l) => l.trim().length > 0);
        const isBulletList =
          lines.length > 0 && lines.every((l) => /^[-*•]\s+/.test(l.trim()));
        const isNumberedList =
          lines.length > 0 && lines.every((l) => /^\d+\.\s+/.test(l.trim()));

        if (isBulletList) {
          return (
            <ul key={bIdx} className="list-disc pl-5 space-y-1.5">
              {lines.map((line, lIdx) => (
                <li key={lIdx}>
                  {renderBoldText(line.trim().replace(/^[-*•]\s+/, ''))}
                </li>
              ))}
            </ul>
          );
        }

        if (isNumberedList) {
          return (
            <ol key={bIdx} className="list-decimal pl-5 space-y-1.5">
              {lines.map((line, lIdx) => (
                <li key={lIdx}>
                  {renderBoldText(line.trim().replace(/^\d+\.\s+/, ''))}
                </li>
              ))}
            </ol>
          );
        }

        return (
          <p key={bIdx} className="whitespace-pre-line">
            {renderBoldText(block)}
          </p>
        );
      })}
    </div>
  );
}

export function ChatPane({
  activeDoc,
  messages,
  isQuerying,
  onSendQuestion,
  onClearChat,
  onHighlightSources,
}: ChatPaneProps) {
  const [input, setInput] = useState('');
  const scrollEndRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    scrollEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, isQuerying]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = input.trim();
    if (!trimmed || !activeDoc || isQuerying) return;
    setInput('');
    await onSendQuestion(trimmed);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      if (input.trim() && activeDoc && !isQuerying) {
        const question = input.trim();
        setInput('');
        void onSendQuestion(question);
      }
    }
  };

  return (
    <section className="flex flex-col bg-white border border-slate-200 rounded-xl overflow-hidden min-h-[520px] lg:h-[calc(100vh-5.5rem)]">
      {/* Header */}
      <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-sm font-semibold text-slate-900">
            Ask a Question
          </h2>
          <p className="text-xs text-slate-500 truncate">
            {activeDoc
              ? `Answers are based on ${activeDoc.filename}`
              : 'Upload a document on the left to begin'}
          </p>
        </div>

        {messages.length > 0 && (
          <button
            type="button"
            onClick={onClearChat}
            disabled={isQuerying}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:text-slate-900 hover:bg-slate-100 rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-40"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>Clear chat</span>
          </button>
        )}
      </div>

      {/* Conversation Area */}
      <div className="flex-1 overflow-y-auto px-5 py-5 space-y-6">
        {!activeDoc ? (
          <div className="h-full flex flex-col items-center justify-center text-center max-w-sm mx-auto space-y-2 py-12">
            <p className="text-sm font-medium text-slate-900">
              No document loaded yet
            </p>
            <p className="text-sm text-slate-500 leading-relaxed">
              Upload a PDF, text, or Markdown file on the left, then ask any question about it here.
            </p>
          </div>
        ) : messages.length === 0 ? (
          <div className="max-w-md mx-auto py-10 space-y-6">
            <div className="space-y-1.5">
              <h3 className="text-base font-semibold text-slate-900">
                What would you like to know?
              </h3>
              <p className="text-sm text-slate-600 leading-relaxed">
                Ask any question and get an answer directly from your uploaded document.
              </p>
            </div>

            <div className="space-y-2">
              <p className="text-xs font-medium text-slate-500">
                Try asking
              </p>
              <div className="flex flex-col gap-2">
                {STARTER_QUESTIONS.map((q) => (
                  <button
                    key={q}
                    type="button"
                    disabled={isQuerying}
                    onClick={() => void onSendQuestion(q)}
                    className="text-left px-3.5 py-2.5 text-sm text-slate-700 bg-slate-50 hover:bg-slate-100 border border-slate-200 rounded-lg transition-colors cursor-pointer disabled:opacity-50"
                  >
                    {q}
                  </button>
                ))}
              </div>
            </div>
          </div>
        ) : (
          messages.map((msg) => {
            if (msg.role === 'user') {
              return (
                <div key={msg.id} className="flex justify-end">
                  <div className="max-w-[85%] bg-slate-900 text-white px-4 py-2.5 rounded-xl text-sm leading-relaxed">
                    {msg.content}
                  </div>
                </div>
              );
            }

            if (msg.error) {
              return (
                <div
                  key={msg.id}
                  role="alert"
                  className="flex items-start gap-2.5 p-3.5 text-sm text-red-800 bg-red-50 border border-red-200 rounded-lg"
                >
                  <AlertCircle className="w-4 h-4 mt-0.5 shrink-0 text-red-600" />
                  <span>{msg.content}</span>
                </div>
              );
            }

            return (
              <div
                key={msg.id}
                className="space-y-2.5 pb-5 border-b border-slate-100 last:border-b-0"
              >
                <FormattedAnswer content={msg.content} />

                {msg.sources && msg.sources.length > 0 && (
                  <button
                    type="button"
                    onClick={() => onHighlightSources(msg.sources ?? [])}
                    className="inline-flex items-center gap-1.5 text-xs font-medium text-blue-600 hover:text-blue-800 transition-colors cursor-pointer"
                  >
                    <Highlighter className="w-3.5 h-3.5" />
                    <span>Highlight source in document</span>
                  </button>
                )}
              </div>
            );
          })
        )}

        {isQuerying && (
          <div className="flex items-center gap-2.5 text-sm text-slate-500 py-2">
            <Loader2 className="w-4 h-4 text-blue-600 animate-spin shrink-0" />
            <span>Finding answer in your document...</span>
          </div>
        )}

        <div ref={scrollEndRef} />
      </div>

      {/* Input Composer */}
      <form
        onSubmit={handleSubmit}
        className="p-4 border-t border-slate-200 bg-slate-50/60"
      >
        <div className="flex items-end gap-2.5">
          <textarea
            rows={2}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={handleKeyDown}
            disabled={!activeDoc || isQuerying}
            placeholder={
              activeDoc
                ? 'Ask a question about this document...'
                : 'Upload a document first...'
            }
            className="flex-1 px-3.5 py-2.5 text-sm text-slate-900 bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-600/15 resize-none disabled:bg-slate-100 disabled:text-slate-400"
          />
          <button
            type="submit"
            disabled={!activeDoc || !input.trim() || isQuerying}
            className="inline-flex items-center gap-1.5 px-4 py-2.5 text-sm font-medium text-white bg-blue-600 hover:bg-blue-700 active:bg-blue-800 rounded-lg transition-colors whitespace-nowrap shrink-0 disabled:opacity-45 cursor-pointer h-[42px]"
          >
            <Send className="w-4 h-4" />
            <span>Ask</span>
          </button>
        </div>
      </form>
    </section>
  );
}
