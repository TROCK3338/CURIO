import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowUpRight, Check, FolderPlus, Loader2, Sparkles } from 'lucide-react';
import type { SavedItem } from '@curio/shared';
import { deleteItem, searchItems, updateItem } from '../services/api';
import { deleteItemLocally } from '../services/indexeddb';
import { Sheet } from './Sheet';
import { Cover } from './Cover';
import { BoardPicker } from './BoardPicker';
import { timeAgo } from './SaveCard';
import { platformMeta } from '../utils/platform';
import { cleanCaption, displayTitle, oneLineSummary } from '../utils/text';
import { useErrorToast, useSuccessToast } from './ui/Toast';
import { cn } from '../utils/cn';

/**
 * 1-week triage flow: shows unsorted saves older than 7 days one card at a time
 * with three quick decisions: + Board, Keep (don't remind again), or ✓ Clear (to Bin).
 */
export function ReviewSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const queryClient = useQueryClient();
  const successToast = useSuccessToast();
  const errorToast = useErrorToast();

  const triage = useQuery({
    queryKey: ['items', 'triage'],
    queryFn: () => searchItems({ triage: true, status: 'active', limit: 50 }),
    enabled: open,
    staleTime: 0,
  });

  const [queue, setQueue] = useState<SavedItem[]>([]);
  const [busy, setBusy] = useState(false);
  const [pickingBoardFor, setPickingBoardFor] = useState<string[]>([]);

  useEffect(() => {
    if (open && triage.data?.items) {
      setQueue(triage.data.items);
    }
  }, [open, triage.data]);

  const current = queue[0];
  const advance = () => {
    setQueue(prev => prev.slice(1));
    void queryClient.invalidateQueries({ queryKey: ['items'] });
  };

  const handleKeep = async () => {
    if (!current || busy) return;
    setBusy(true);
    try {
      await updateItem(current.id, { triaged: true });
      advance();
    } catch (e) {
      errorToast('Couldn’t update', e instanceof Error ? e.message : undefined);
    } finally {
      setBusy(false);
    }
  };

  const handleClear = async () => {
    if (!current || busy) return;
    setBusy(true);
    try {
      await deleteItem(current.id);
      await deleteItemLocally(current.id);
      advance();
      successToast('Cleared to Bin');
    } catch (e) {
      errorToast('Couldn’t clear', e instanceof Error ? e.message : undefined);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Sheet open={open} onClose={onClose} title="Weekly review">
        {triage.isLoading ? (
          <div className="flex flex-col items-center py-10">
            <Loader2 className="h-7 w-7 animate-spin text-primary" />
            <p className="mt-3 text-sm text-muted-foreground">Loading saves from last week…</p>
          </div>
        ) : !current ? (
          <div className="space-y-4 py-4 text-center">
            <span className="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-success/15 text-success">
              <Sparkles className="h-7 w-7" />
            </span>
            <div>
              <p className="text-lg font-bold">All caught up!</p>
              <p className="mt-1 text-sm text-muted-foreground">
                Every save over a week old is sorted or reviewed.
              </p>
            </div>
            <button
              type="button"
              onClick={onClose}
              className="pressable h-12 w-full rounded-2xl bg-primary font-semibold text-primary-foreground"
            >
              Done
            </button>
          </div>
        ) : (
          <ReviewCard
            item={current}
            remaining={queue.length}
            busy={busy}
            onBoard={() => setPickingBoardFor([current.id])}
            onKeep={() => void handleKeep()}
            onClear={() => void handleClear()}
          />
        )}
      </Sheet>

      <BoardPicker
        itemIds={pickingBoardFor}
        onClose={() => {
          const hadItem = pickingBoardFor.length > 0;
          setPickingBoardFor([]);
          if (hadItem) {
            void queryClient.invalidateQueries({ queryKey: ['boards'] });
            advance();
          }
        }}
      />
    </>
  );
}

function ReviewCard({
  item, remaining, busy, onBoard, onKeep, onClear,
}: {
  item: SavedItem;
  remaining: number;
  busy: boolean;
  onBoard: () => void;
  onKeep: () => void;
  onClear: () => void;
}) {
  const meta = platformMeta(item.platform);
  const PlatformIcon = meta.icon;
  const title = displayTitle(item);
  const summary = oneLineSummary(item.summary) || cleanCaption(item.userNote);

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between text-xs text-muted-foreground">
        <span className={cn('inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 font-semibold', meta.chip)}>
          <PlatformIcon className="h-3 w-3" /> {meta.label}
        </span>
        <span>
          Saved {timeAgo(item.savedAt)} · {remaining} left
        </span>
      </div>

      <div className="overflow-hidden rounded-2xl border bg-elevated">
        <Cover item={item} size="md" className="aspect-[16/10] w-full" />
        <div className="space-y-1.5 p-3.5">
          <p className="font-semibold leading-snug line-clamp-2">{title}</p>
          {summary && <p className="text-sm text-muted-foreground line-clamp-2">{summary}</p>}
          <a
            href={item.url}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 pt-1 text-xs font-medium text-primary"
          >
            Open original <ArrowUpRight className="h-3.5 w-3.5" />
          </a>
        </div>
      </div>

      <div className="grid grid-cols-3 gap-2">
        <button
          type="button"
          disabled={busy}
          onClick={onBoard}
          className="pressable flex h-12 items-center justify-center gap-1.5 rounded-2xl bg-primary text-sm font-semibold text-primary-foreground disabled:opacity-50"
        >
          <FolderPlus className="h-4 w-4" /> Board
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={onKeep}
          className="pressable flex h-12 items-center justify-center rounded-2xl border bg-elevated text-sm font-semibold disabled:opacity-50"
        >
          Keep
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={onClear}
          className="pressable flex h-12 items-center justify-center gap-1.5 rounded-2xl border bg-elevated text-sm font-semibold disabled:opacity-50"
        >
          <Check className="h-4 w-4" /> Clear
        </button>
      </div>
    </div>
  );
}
