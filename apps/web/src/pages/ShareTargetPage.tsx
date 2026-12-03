import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { AlertCircle, Check, CloudOff, FolderPlus, Loader2 } from 'lucide-react';
import type { SavedItem } from '@curio/shared';
import { editBoardItems } from '../services/api';
import { findUrl, saveLink, type SaveOutcome } from '../services/save';
import { displayTitle } from '../utils/text';
import { deviceKind, isInstalled } from '../utils/install';

type State =
  | { kind: 'idle' }
  | { kind: 'saving' }
  | { kind: 'done'; outcome: SaveOutcome }
  | { kind: 'error'; message: string };

/**
 * Landing page for the Web Share Target (Android/desktop) and the iOS Shortcut
 * (`/share-target?url=...`). Saves immediately, then shows what was saved.
 */
export function ShareTargetPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [params] = useSearchParams();
  const [state, setState] = useState<State>({ kind: 'idle' });
  const [manual, setManual] = useState('');
  const attempted = useRef<string | null>(null);

  const run = async (raw: string) => {
    setState({ kind: 'saving' });
    try {
      const outcome = await saveLink(raw);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['items'] }),
        queryClient.invalidateQueries({ queryKey: ['boards'] }),
      ]);
      setState({ kind: 'done', outcome });
    } catch (err) {
      setState({ kind: 'error', message: err instanceof Error ? err.message : 'Couldn’t save that link' });
    }
  };

  // Shared via URL params
  useEffect(() => {
    const candidate = params.get('url') || findUrl(params.get('text')) || findUrl(params.get('title'));
    const key = JSON.stringify([params.get('url'), params.get('text'), params.get('title')]);
    if (!candidate) {
      if (params.get('text') || params.get('title')) {
        setState({ kind: 'error', message: 'No link came through. In the app, use Copy Link and paste it below.' });
      }
      return;
    }
    // Strict Mode mounts effects twice in development: never save the same share twice
    if (attempted.current === key) return;
    attempted.current = key;
    void run(candidate);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [params]);

  // Shared via POST, relayed by the service worker
  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (event.data?.type !== 'SHARED_CONTENT') return;
      const p = event.data.payload ?? {};
      const candidate = p.url || findUrl(p.text) || findUrl(p.title);
      if (candidate) void run(candidate);
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Shared from another app (Android share sheet): go straight back to it once saved
  const fromShare = Boolean(params.get('url') || params.get('text') || params.get('title'));
  useEffect(() => {
    if (state.kind !== 'done' || !fromShare || deviceKind() !== 'android' || !isInstalled()) return;
    const t = window.setTimeout(() => window.close(), 1300);
    return () => window.clearTimeout(t);
  }, [state.kind, fromShare]);

  const submitManual = (e: FormEvent) => {
    e.preventDefault();
    if (manual.trim()) void run(manual);
  };

  return (
    <div className="flex min-h-[100dvh] flex-col items-center justify-center bg-background px-6 pb-safe pt-safe">
      <div className="w-full max-w-sm">
        {state.kind === 'saving' && (
          <div className="text-center animate-in">
            <span className="mx-auto flex h-20 w-20 items-center justify-center rounded-[26px] bg-primary/15">
              <Loader2 className="h-9 w-9 animate-spin text-primary" />
            </span>
            <h1 className="mt-6 text-2xl font-bold">Saving…</h1>
          </div>
        )}

        {state.kind === 'done' && <Saved outcome={state.outcome} onDone={() => leave(() => navigate('/', { replace: true }))} />}

        {(state.kind === 'idle' || state.kind === 'error') && (
          <div className="animate-in">
            {state.kind === 'error' ? (
              <div className="mb-6 flex gap-3 rounded-2xl bg-destructive/15 p-4 text-sm text-destructive">
                <AlertCircle className="h-5 w-5 shrink-0" />
                <span>{state.message}</span>
              </div>
            ) : (
              <>
                <h1 className="font-display text-4xl italic">Save a link</h1>
                <p className="mt-2 text-muted-foreground">Paste a Reel, video, post or article.</p>
              </>
            )}
            <form onSubmit={submitManual} className="mt-6 space-y-3">
              <input
                type="url"
                inputMode="url"
                autoCapitalize="off"
                value={manual}
                onChange={e => setManual(e.target.value)}
                placeholder="https://"
                className="h-14 w-full rounded-2xl border bg-card px-4 text-[16px] focus:border-primary/60 focus:outline-none"
                aria-label="Link to save"
              />
              <button type="submit" disabled={!manual.trim()} className="pressable h-12 w-full rounded-2xl bg-primary font-semibold text-primary-foreground disabled:opacity-40">
                Save
              </button>
            </form>
            <Link to="/" className="mt-4 block text-center text-sm font-medium text-muted-foreground">Back to library</Link>
          </div>
        )}
      </div>
    </div>
  );
}

/** Close the window a share opened (back to the app you shared from); otherwise go to the library. */
function leave(fallback: () => void) {
  window.close();
  // Still here: the browser didn't let us close this window
  window.setTimeout(fallback, 150);
}

function Saved({ outcome, onDone }: { outcome: SaveOutcome; onDone: () => void }) {
  const queryClient = useQueryClient();
  const item: SavedItem | null = outcome.status === 'queued' ? null : outcome.item;
  const title = outcome.status === 'queued' ? 'Saved offline' : outcome.status === 'duplicate' ? 'Already saved' : 'Saved';
  const autoBoard = outcome.status === 'saved' ? outcome.autoBoard : undefined;
  const suggestedBoard = outcome.status === 'saved' ? outcome.suggestedBoard : undefined;
  const [boardState, setBoardState] = useState<'auto' | 'undone' | 'suggest' | 'added'>(() =>
    autoBoard ? 'auto' : suggestedBoard ? 'suggest' : 'undone',
  );

  const toggleAutoUndo = async () => {
    if (!item || !autoBoard) return;
    await editBoardItems(autoBoard.id, 'remove', [item.id]);
    setBoardState('undone');
    void queryClient.invalidateQueries({ queryKey: ['boards'] });
  };

  const acceptSuggested = async () => {
    if (!item || !suggestedBoard) return;
    await editBoardItems(suggestedBoard.id, 'add', [item.id]);
    setBoardState('added');
    void queryClient.invalidateQueries({ queryKey: ['boards'] });
  };

  return (
    <div className="text-center animate-in">
      <span className="mx-auto flex h-20 w-20 items-center justify-center rounded-full bg-success/15 text-success">
        {outcome.status === 'queued' ? <CloudOff className="h-9 w-9" /> : <Check className="h-10 w-10" strokeWidth={2.5} />}
      </span>
      <h1 className="mt-5 text-2xl font-bold">{title}</h1>
      {item && <p className="mx-auto mt-1.5 max-w-xs text-muted-foreground line-clamp-2">{displayTitle(item)}</p>}

      {autoBoard && boardState === 'auto' && (
        <div className="mt-4 inline-flex items-center gap-2 rounded-full border border-primary/35 bg-primary/10 px-3.5 py-1.5 text-xs font-semibold">
          <span>
            Added to {autoBoard.emoji ? `${autoBoard.emoji} ` : ''}{autoBoard.name}
          </span>
          <button type="button" onClick={() => void toggleAutoUndo()} className="text-primary hover:underline">
            Undo
          </button>
        </div>
      )}

      {suggestedBoard && boardState === 'suggest' && (
        <button
          type="button"
          onClick={() => void acceptSuggested()}
          className="mt-4 inline-flex items-center gap-1.5 rounded-full border bg-elevated px-3.5 py-1.5 text-xs font-semibold hover:bg-accent"
        >
          <FolderPlus className="h-3.5 w-3.5 text-primary" />
          Add to {suggestedBoard.emoji ? `${suggestedBoard.emoji} ` : ''}{suggestedBoard.name}?
        </button>
      )}

      {suggestedBoard && boardState === 'added' && (
        <p className="mt-4 text-xs font-semibold text-success">
          Added to {suggestedBoard.emoji ? `${suggestedBoard.emoji} ` : ''}{suggestedBoard.name}
        </p>
      )}

      <button type="button" onClick={onDone} className="pressable mt-8 h-12 w-full rounded-2xl bg-primary font-semibold text-primary-foreground">Done</button>
      {item && <Link to={`/item/${item.id}`} replace className="mt-3 block text-sm font-medium text-muted-foreground">View in CURIO</Link>}
    </div>
  );
}
