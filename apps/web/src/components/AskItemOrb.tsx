import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation } from '@tanstack/react-query';
import {
  ArrowUp,
  BookOpen,
  Globe,
  Loader2,
  RotateCcw,
  Sparkles,
} from 'lucide-react';
import type { ChatCitation, SavedItem } from '@curio/shared';
import { chatWithSaves } from '../services/api';
import { cn } from '../utils/cn';
import { Sheet } from './Sheet';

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

interface AskItemPanelProps {
  item: SavedItem;
  onAsk: (question?: string) => void;
  /** When true, renders as a quiet footer inside the AI Summary card. */
  embedded?: boolean;
}

/**
 * Quiet obsidian "Ask about this save" prompt bar + starter chips.
 * Sits inline inside the AI Summary card (or as its own matching card when
 * no summary exists yet), eliminating floating FAB clutter and nav collisions.
 */
export function AskItemPanel({ item, onAsk, embedded = false }: AskItemPanelProps) {
  const [draft, setDraft] = useState('');
  const starters = starterPromptsFor(item);

  useEffect(() => {
    setDraft('');
  }, [item.id]);

  const submit = () => {
    const trimmed = draft.trim();
    if (!trimmed) {
      onAsk();
      return;
    }
    setDraft('');
    onAsk(trimmed);
  };

  const body = (
    <div className="space-y-2.5">
      <div className="no-scrollbar flex gap-1.5 overflow-x-auto pb-0.5">
        {starters.map(q => (
          <button
            key={q}
            type="button"
            onClick={() => onAsk(q)}
            className="chip pressable text-xs"
          >
            {q}
          </button>
        ))}
      </div>

      <form
        onSubmit={e => {
          e.preventDefault();
          submit();
        }}
        className="flex items-center gap-2 rounded-2xl border bg-elevated/80 py-1.5 pl-3.5 pr-1.5 transition-colors focus-within:border-primary/50"
      >
        <Sparkles className="h-4 w-4 shrink-0 text-primary" />
        <input
          type="text"
          value={draft}
          onChange={e => setDraft(e.target.value)}
          placeholder="Ask a follow-up about this save…"
          aria-label="Ask about this save"
          className="min-w-0 flex-1 bg-transparent py-1.5 text-[16px] text-foreground placeholder:text-muted-foreground focus:outline-none sm:text-sm"
        />
        <button
          type="submit"
          disabled={!draft.trim()}
          aria-label="Send question"
          className="pressable flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-foreground text-background transition-opacity disabled:opacity-35"
        >
          <ArrowUp className="h-4 w-4" />
        </button>
      </form>
    </div>
  );

  if (embedded) {
    return (
      <div className="mt-3.5 border-t border-border/60 pt-3.5">
        {body}
      </div>
    );
  }

  return (
    <section className="rounded-[22px] border bg-card p-4">
      <h2 className="mb-3 flex items-center gap-1.5 text-[13px] font-semibold text-primary">
        <Sparkles className="h-4 w-4" /> Ask about this save
      </h2>
      {body}
    </section>
  );
}

interface AskItemSheetProps {
  open: boolean;
  item: SavedItem;
  initialQuestion?: string | null;
  onInitialQuestionConsumed?: () => void;
  onClose: () => void;
}

/**
 * Native CURIO Sheet-based Q&A thread for a single save.
 * Uses Sheet.tsx (z-[60], body scroll lock, drag handle, pb-safe) with quiet
 * obsidian surfaces, RAG vs General AI badges, and clickable library citations.
 */
export function AskItemSheet({
  open,
  item,
  initialQuestion,
  onInitialQuestionConsumed,
  onClose,
}: AskItemSheetProps) {
  const [input, setInput] = useState('');
  const [turns, setTurns] = useState<Turn[]>([]);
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

  // Reset conversation when navigating to a different save
  useEffect(() => {
    setTurns([]);
    setInput('');
  }, [item.id]);

  // Fire any question submitted from the embedded prompt bar or starter chips
  useEffect(() => {
    if (!open || !initialQuestion) return;
    onInitialQuestionConsumed?.();
    ask(initialQuestion);
  }, [open, initialQuestion, onInitialQuestionConsumed, ask]);

  // Keep newest message in view
  useEffect(() => {
    if (!open) return;
    scrollRef.current?.scrollTo({
      top: scrollRef.current.scrollHeight,
      behavior: 'smooth',
    });
  }, [turns.length, isPending, open]);

  const starters = starterPromptsFor(item);

  return (
    <Sheet open={open} onClose={onClose} title="Ask about this save" className="sm:max-w-xl">
      <div className="flex h-[min(66dvh,500px)] flex-col">
        {/* Context subtitle + clear button */}
        <div className="flex items-center justify-between gap-2 border-b border-border/60 pb-2.5">
          <p className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
            {item.title || item.url}
          </p>
          {turns.length > 0 && (
            <button
              type="button"
              onClick={() => setTurns([])}
              disabled={isPending}
              aria-label="Clear conversation"
              className="inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-1 text-xs font-medium text-muted-foreground transition-colors hover:bg-elevated hover:text-foreground disabled:opacity-40"
            >
              <RotateCcw className="h-3.5 w-3.5" /> Clear
            </button>
          )}
        </div>

        {/* Thread / starter chips */}
        <div ref={scrollRef} className="flex-1 space-y-3 overflow-y-auto overscroll-contain py-3.5 pr-0.5">
          {turns.length === 0 && (
            <div className="space-y-3 py-1">
              <p className="text-xs leading-relaxed text-muted-foreground">
                Checks this save and your library first, then falls back to General AI if the answer isn&apos;t in your save.
              </p>
              <div className="flex flex-wrap gap-2">
                {starters.map(q => (
                  <button
                    key={q}
                    type="button"
                    onClick={() => ask(q)}
                    className="chip pressable text-xs text-foreground"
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
                <div className="max-w-[85%] rounded-2xl rounded-br-md bg-foreground px-3.5 py-2.5 text-sm text-background">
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
                    <div className="mt-2.5 flex flex-wrap gap-1.5 border-t border-border/50 pt-2">
                      {turn.citations.map(c => (
                        <Link
                          key={`${turn.id}-${c.itemId}`}
                          to={`/item/${c.itemId}`}
                          onClick={onClose}
                          className="inline-flex max-w-full items-center gap-1 rounded-full bg-background/70 px-2.5 py-1 text-[11px] font-medium text-primary hover:underline"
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
            <div className="flex items-center gap-2 rounded-2xl border border-border/50 bg-elevated/60 px-3.5 py-2.5 text-xs text-muted-foreground">
              <Loader2 className="h-3.5 w-3.5 animate-spin text-primary" />
              <span>Checking this save…</span>
            </div>
          )}
        </div>

        {/* Input bar */}
        <form
          onSubmit={e => {
            e.preventDefault();
            ask(input);
          }}
          className="flex shrink-0 items-center gap-2 border-t border-border/60 pt-3"
        >
          <input
            type="text"
            value={input}
            onChange={e => setInput(e.target.value)}
            placeholder="Ask anything about this save…"
            disabled={isPending}
            className="min-w-0 flex-1 rounded-2xl border border-border/70 bg-elevated px-3.5 py-2.5 text-[16px] text-foreground placeholder:text-muted-foreground focus:border-primary/60 focus:outline-none sm:text-sm"
          />
          <button
            type="submit"
            disabled={!input.trim() || isPending}
            aria-label="Send question"
            className="pressable flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-foreground text-background transition-opacity disabled:opacity-35"
          >
            <ArrowUp className="h-4 w-4" />
          </button>
        </form>
      </div>
    </Sheet>
  );
}
