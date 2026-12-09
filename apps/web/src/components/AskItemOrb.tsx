import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link } from 'react-router-dom';
import { useMutation } from '@tanstack/react-query';
import {
  ArrowUp,
  BookOpen,
  Globe,
  Loader2,
  RotateCcw,
  Sparkles,
  X,
} from 'lucide-react';
import type { ChatCitation, SavedItem } from '@curio/shared';
import { chatWithSaves } from '../services/api';
import { cn } from '../utils/cn';

interface Turn {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  source?: 'rag' | 'ai';
  citations?: ChatCitation[];
  error?: boolean;
}

function starterPromptsFor(item: SavedItem): string[] {
  if (item.platform === 'github' || item.entities?.repo) {
    return [
      'Key takeaways?',
      'How do I set this up?',
      'Compare with my saves',
    ];
  }
  if (item.entities?.recipe) {
    return [
      'Key takeaways?',
      'What ingredients do I need?',
      'Any quick substitutions?',
    ];
  }
  return [
    'Key takeaways?',
    'How can I apply this?',
    'Compare with my saves',
  ];
}

interface DynamicIslandAskProps {
  item: SavedItem;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/**
 * Apple Dynamic Island-inspired per-item AI pill + top-anchored expanding panel.
 * Rests centered between the Back and More buttons on the hero image, and
 * expands downward from the top-center of the viewport when tapped.
 */
export function DynamicIslandAsk({ item, open, onOpenChange }: DynamicIslandAskProps) {
  const [input, setInput] = useState('');
  const [turns, setTurns] = useState<Turn[]>([]);
  const [expanded, setExpanded] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);

  const { mutate, isPending } = useMutation({
    mutationFn: (question: string) =>
      chatWithSaves({ message: question, itemId: item.id }),
    onSuccess: res => {
      setTurns(prev => [
        ...prev,
        {
          id: `${Date.now()}-a`,
          role: 'assistant',
          content: res.answer,
          source: res.source ?? 'rag',
          citations: res.citations,
        },
      ]);
    },
    onError: err => {
      setTurns(prev => [
        ...prev,
        {
          id: `${Date.now()}-e`,
          role: 'assistant',
          content: err instanceof Error ? err.message : 'Something went wrong. Please try again.',
          error: true,
        },
      ]);
    },
  });

  const ask = useCallback(
    (question: string) => {
      const trimmed = question.trim();
      if (!trimmed || isPending) return;
      setTurns(prev => [...prev, { id: `${Date.now()}-u`, role: 'user', content: trimmed }]);
      setInput('');
      mutate(trimmed);
    },
    [isPending, mutate],
  );

  // Each save gets a fresh instance (ItemPage keys this by item.id), so an answer
  // still in flight for the previous save can't land in this thread.

  // Body scroll lock, Escape to close, and spring entrance animation
  useEffect(() => {
    if (!open) {
      setExpanded(false);
      return;
    }

    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onOpenChange(false);
    };
    window.addEventListener('keydown', onKey);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const frame = window.requestAnimationFrame(() => setExpanded(true));

    return () => {
      window.cancelAnimationFrame(frame);
      window.removeEventListener('keydown', onKey);
      document.body.style.overflow = prevOverflow;
    };
  }, [open, onOpenChange]);

  // Keep newest message in view
  useEffect(() => {
    if (!open) return;
    scrollRef.current?.scrollTo({
      top: scrollRef.current.scrollHeight,
      behavior: 'smooth',
    });
  }, [turns.length, isPending, open]);

  const starters = starterPromptsFor(item);
  const hasConversation = turns.length > 0;

  return (
    <>
      {/* Resting Dynamic Island pill */}
      <button
        type="button"
        onClick={() => onOpenChange(true)}
        aria-label="Ask AI about this save"
        aria-expanded={open}
        className={cn(
          'pressable flex h-10 items-center gap-1.5 rounded-full border border-white/15 bg-black/80 px-3.5',
          'text-[13px] font-semibold text-white shadow-[0_8px_24px_rgba(0,0,0,0.45)] backdrop-blur-xl',
          'transition-all hover:bg-black/90',
          open && 'pointer-events-none opacity-0',
        )}
      >
        <Sparkles className="h-3.5 w-3.5 text-primary" />
        <span>Ask AI</span>
        {(hasConversation || isPending) && (
          <span
            aria-hidden="true"
            className={cn(
              'ml-0.5 h-1.5 w-1.5 rounded-full bg-emerald-400',
              isPending && 'animate-pulse',
            )}
          />
        )}
      </button>

      {/* Expanded Dynamic Island */}
      {open && createPortal(
        <>
          <div
            onClick={() => onOpenChange(false)}
            aria-hidden="true"
            className={cn(
              'fixed inset-0 z-[60] bg-black/50 backdrop-blur-[2px] transition-opacity duration-200',
              expanded ? 'opacity-100' : 'opacity-0',
            )}
          />

          <div
            role="dialog"
            aria-modal="true"
            aria-label="Ask AI about this save"
            className={cn(
              'fixed inset-x-3 top-[max(0.75rem,env(safe-area-inset-top))] z-[61] mx-auto flex max-h-[78dvh] max-w-lg origin-top flex-col overflow-hidden',
              'rounded-[28px] border border-white/12 bg-[#0b0a10]/95 text-white shadow-[0_24px_60px_rgba(0,0,0,0.75)] backdrop-blur-2xl',
              'transition-all duration-300 ease-[cubic-bezier(0.22,1,0.36,1)]',
              expanded
                ? 'translate-y-0 scale-100 opacity-100'
                : '-translate-y-2 scale-95 opacity-0',
            )}
          >
            {/* Header */}
            <div className="flex items-center gap-2.5 border-b border-white/10 px-4 py-3">
              <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-white/10">
                <Sparkles className="h-3.5 w-3.5 text-primary" />
              </div>
              <div className="min-w-0 flex-1">
                <p className="text-[13px] font-semibold leading-tight text-white">Ask AI</p>
                <p className="truncate text-[11.5px] text-white/55">
                  {item.title || item.url}
                </p>
              </div>
              {hasConversation && (
                <button
                  type="button"
                  onClick={() => setTurns([])}
                  disabled={isPending}
                  aria-label="Clear conversation"
                  className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-white/60 transition-colors hover:bg-white/10 hover:text-white disabled:opacity-35"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                </button>
              )}
              <button
                type="button"
                onClick={() => onOpenChange(false)}
                aria-label="Close"
                className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-white/60 transition-colors hover:bg-white/10 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {/* Thread / Starter Chips */}
            <div ref={scrollRef} className="flex-1 space-y-3 overflow-y-auto overscroll-contain px-4 py-3.5">
              {turns.length === 0 && (
                <div className="space-y-3 py-1">
                  <p className="text-xs leading-relaxed text-white/60">
                    Searches this save and your memory first, then falls back to General AI when needed.
                  </p>
                  <div className="flex flex-wrap gap-2">
                    {starters.map(q => (
                      <button
                        key={q}
                        type="button"
                        onClick={() => ask(q)}
                        className="pressable inline-flex items-center rounded-full border border-white/12 bg-white/[0.07] px-3 py-1.5 text-xs font-medium text-white/90 transition-colors hover:bg-white/[0.13]"
                      >
                        {q}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {turns.map(turn => (
                <div
                  key={turn.id}
                  className={cn(
                    'flex flex-col gap-1.5',
                    turn.role === 'user' ? 'items-end' : 'items-start',
                  )}
                >
                  {turn.role === 'user' ? (
                    <div className="max-w-[85%] rounded-2xl rounded-br-md bg-white px-3.5 py-2.5 text-sm font-medium text-black">
                      {turn.content}
                    </div>
                  ) : (
                    <div
                      className={cn(
                        'w-full rounded-2xl rounded-bl-md border px-3.5 py-3 text-sm',
                        turn.error
                          ? 'border-destructive/40 bg-destructive/15 text-red-300'
                          : 'border-white/10 bg-white/[0.06] text-white/95',
                      )}
                    >
                      {!turn.error && turn.source && (
                        <div className="mb-2 flex items-center gap-1.5">
                          <span
                            className={cn(
                              'inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold',
                              turn.source === 'rag'
                                ? 'bg-emerald-500/15 text-emerald-400'
                                : 'bg-primary/15 text-primary',
                            )}
                          >
                            {turn.source === 'rag' ? (
                              <>
                                <BookOpen className="h-3 w-3" /> From this save · RAG
                              </>
                            ) : (
                              <>
                                <Globe className="h-3 w-3" /> General AI
                              </>
                            )}
                          </span>
                        </div>
                      )}

                      <p className="whitespace-pre-wrap leading-relaxed">{turn.content}</p>

                      {turn.citations && turn.citations.length > 0 && (
                        <div className="mt-2.5 flex flex-wrap gap-1.5 border-t border-white/10 pt-2">
                          {turn.citations.map(c => (
                            <Link
                              key={`${turn.id}-${c.itemId}`}
                              to={`/item/${c.itemId}`}
                              onClick={() => onOpenChange(false)}
                              className="inline-flex max-w-full items-center gap-1 rounded-full bg-white/10 px-2.5 py-1 text-[11px] font-medium text-primary transition-colors hover:bg-white/15 hover:underline"
                            >
                              {c.marker ? <span className="font-bold">[{c.marker}]</span> : null}
                              <span className="max-w-[190px] truncate">{c.itemTitle}</span>
                            </Link>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              ))}

              {isPending && (
                <div className="flex items-center gap-2 rounded-2xl border border-white/10 bg-white/[0.05] px-3.5 py-2.5 text-xs text-white/65">
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-primary" />
                  <span>Searching your memory…</span>
                </div>
              )}
            </div>

            {/* Footer input bar */}
            <form
              onSubmit={e => {
                e.preventDefault();
                ask(input);
              }}
              className="flex shrink-0 items-center gap-2 border-t border-white/10 px-3 py-3"
            >
              <input
                type="text"
                value={input}
                onChange={e => setInput(e.target.value)}
                placeholder="Ask anything about this save…"
                disabled={isPending}
                className="min-w-0 flex-1 rounded-2xl border border-white/12 bg-white/[0.07] px-3.5 py-2.5 text-[16px] text-white placeholder:text-white/45 focus:border-primary/60 focus:outline-none sm:text-sm"
              />
              <button
                type="submit"
                disabled={!input.trim() || isPending}
                aria-label="Send question"
                className="pressable flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-white text-black transition-opacity disabled:opacity-35"
              >
                <ArrowUp className="h-4 w-4" />
              </button>
            </form>
          </div>
        </>,
        document.body,
      )}
    </>
  );
}
