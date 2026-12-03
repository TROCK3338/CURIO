import { useEffect, useRef, useState } from 'react';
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
      'How do I set this up?',
      'What problem does this solve?',
      'Compare with my other saves',
    ];
  }
  if (item.entities?.recipe) {
    return [
      'What ingredients do I need?',
      'Any quick substitutions?',
      'How long does this take?',
    ];
  }
  return [
    'Key takeaways?',
    'How can I apply this?',
    'Compare with my other saves',
  ];
}

export function AskItemOrb({ item }: { item: SavedItem }) {
  const [open, setOpen] = useState(false);
  const [input, setInput] = useState('');
  const [turns, setTurns] = useState<Turn[]>([]);
  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const mutation = useMutation({
    mutationFn: (question: string) =>
      chatWithSaves({ message: question, itemId: item.id }),
    onSuccess: (res) => {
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
    onError: (err) => {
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

  // Reset conversation when navigating to a different save
  useEffect(() => {
    setTurns([]);
    setInput('');
    setOpen(false);
  }, [item.id]);

  // Close on Escape
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  // Scroll to newest message
  useEffect(() => {
    if (!open) return;
    scrollRef.current?.scrollTo({
      top: scrollRef.current.scrollHeight,
      behavior: 'smooth',
    });
  }, [turns.length, mutation.isPending, open]);

  const handleOpen = () => {
    navigator.vibrate?.(15);
    setOpen(true);
    window.setTimeout(() => inputRef.current?.focus(), 180);
  };

  const ask = (question: string) => {
    const trimmed = question.trim();
    if (!trimmed || mutation.isPending) return;
    setTurns(prev => [...prev, { id: `${Date.now()}-u`, role: 'user', content: trimmed }]);
    setInput('');
    mutation.mutate(trimmed);
  };

  const starters = starterPromptsFor(item);

  return (
    <>
      <button
        type="button"
        onClick={handleOpen}
        aria-label="Ask AI about this save"
        className={cn(
          'fixed bottom-[max(1.25rem,calc(env(safe-area-inset-bottom)+0.75rem))] right-5 z-40',
          'flex h-[52px] w-[52px] items-center justify-center rounded-full',
          'bg-gradient-to-br from-violet-500 via-fuchsia-500 to-indigo-500 text-white',
          'curio-orb-glow transition-transform active:scale-95 hover:scale-105',
        )}
      >
        <Sparkles className="h-5 w-5" />
      </button>

      {open && createPortal(
        <>
          {/* Siri / Zomato-style full-viewport aurora edge glow */}
          <div
            aria-hidden="true"
            className={cn(
              'pointer-events-none fixed inset-0 z-50 curio-aurora-edge',
              mutation.isPending && 'curio-aurora-thinking',
            )}
          />

          {/* Dimmed backdrop */}
          <div
            onClick={() => setOpen(false)}
            className="fixed inset-0 z-50 bg-black/45 backdrop-blur-[2px] animate-in"
          />

          {/* Frosted Q&A drawer */}
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Ask about this save"
            className={cn(
              'fixed inset-x-0 bottom-0 z-[51] mx-auto flex max-h-[82dvh] w-full max-w-xl flex-col',
              'rounded-t-3xl border border-white/10 bg-card/90 shadow-2xl backdrop-blur-2xl',
              'md:bottom-6 md:rounded-3xl',
            )}
          >
            {/* Header */}
            <div className="flex items-center gap-3 border-b border-border/60 px-4 py-3.5">
              <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-violet-500 via-fuchsia-500 to-indigo-500 text-white shadow-sm">
                <Sparkles className="h-4 w-4" />
              </div>
              <div className="min-w-0 flex-1">
                <p className="text-sm font-semibold leading-tight">Ask about this save</p>
                <p className="truncate text-xs text-muted-foreground">
                  {item.title || item.url}
                </p>
              </div>
              {turns.length > 0 && (
                <button
                  type="button"
                  onClick={() => setTurns([])}
                  disabled={mutation.isPending}
                  aria-label="Clear conversation"
                  className="inline-flex h-8 w-8 items-center justify-center rounded-full text-muted-foreground hover:bg-elevated hover:text-foreground disabled:opacity-40"
                >
                  <RotateCcw className="h-4 w-4" />
                </button>
              )}
              <button
                type="button"
                onClick={() => setOpen(false)}
                aria-label="Close"
                className="inline-flex h-8 w-8 items-center justify-center rounded-full text-muted-foreground hover:bg-elevated hover:text-foreground"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {/* Thread / Starter Chips */}
            <div ref={scrollRef} className="flex-1 space-y-3 overflow-y-auto px-4 py-4">
              {turns.length === 0 && (
                <div className="space-y-3 py-2">
                  <p className="text-xs leading-relaxed text-muted-foreground">
                    Checks this save and your library first, then falls back to General AI if the answer isn&apos;t in your save.
                  </p>
                  <div className="flex flex-wrap gap-2">
                    {starters.map(q => (
                      <button
                        key={q}
                        type="button"
                        onClick={() => ask(q)}
                        className="rounded-full border border-border/70 bg-elevated/80 px-3.5 py-2 text-xs font-medium text-foreground transition-colors hover:border-primary/50 hover:bg-elevated"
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
                    <div className="max-w-[85%] rounded-2xl rounded-br-md bg-primary px-3.5 py-2.5 text-sm text-primary-foreground">
                      {turn.content}
                    </div>
                  ) : (
                    <div
                      className={cn(
                        'w-full rounded-2xl rounded-bl-md border px-3.5 py-3 text-sm',
                        turn.error
                          ? 'border-destructive/30 bg-destructive/10 text-destructive'
                          : 'border-border/60 bg-elevated/75 text-foreground',
                      )}
                    >
                      {!turn.error && turn.source && (
                        <div className="mb-2 flex items-center gap-1.5">
                          <span
                            className={cn(
                              'inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold',
                              turn.source === 'rag'
                                ? 'bg-emerald-500/15 text-emerald-400'
                                : 'bg-violet-500/15 text-violet-300',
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
                        <div className="mt-2.5 flex flex-wrap gap-1.5 border-t border-border/50 pt-2">
                          {turn.citations.map(c => (
                            <Link
                              key={`${turn.id}-${c.itemId}`}
                              to={`/item/${c.itemId}`}
                              onClick={() => setOpen(false)}
                              className="inline-flex max-w-full items-center gap-1 rounded-full bg-background/70 px-2.5 py-1 text-[11px] font-medium text-primary hover:underline"
                            >
                              {c.marker ? <span className="font-bold">[{c.marker}]</span> : null}
                              <span className="truncate max-w-[190px]">{c.itemTitle}</span>
                            </Link>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              ))}

              {mutation.isPending && (
                <div className="flex items-center gap-2 rounded-2xl border border-border/50 bg-elevated/60 px-3.5 py-2.5 text-xs text-muted-foreground">
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-fuchsia-400" />
                  <span>Checking this save…</span>
                </div>
              )}
            </div>

            {/* Input bar */}
            <form
              onSubmit={(e) => {
                e.preventDefault();
                ask(input);
              }}
              className="flex items-center gap-2 border-t border-border/60 px-3 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]"
            >
              <input
                ref={inputRef}
                type="text"
                value={input}
                onChange={(e) => setInput(e.target.value)}
                placeholder="Ask anything about this save…"
                disabled={mutation.isPending}
                className="flex-1 rounded-full border border-border/70 bg-background/70 px-4 py-2.5 text-sm text-foreground placeholder:text-muted-foreground focus:border-primary"
              />
              <button
                type="submit"
                disabled={!input.trim() || mutation.isPending}
                aria-label="Send question"
                className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-violet-500 to-fuchsia-500 text-white transition-opacity disabled:opacity-40"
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
