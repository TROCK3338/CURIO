import { useEffect, useState, type FormEvent } from 'react';
import { Check, Loader2, Plus } from 'lucide-react';
import { Sheet } from './Sheet';
import { useSuccessToast, useErrorToast } from './ui/Toast';
import { useBoards, useBoardsForItem, useCreateBoard, useEditBoardItems } from '../hooks/useBoards';
import type { Board } from '../services/api';
import { cn } from '../utils/cn';

export function boardLabel(b: Pick<Board, 'name' | 'emoji'>): string {
  return b.emoji ? `${b.emoji} ${b.name}` : b.name;
}

/** Small cover collage for a board (up to 4 thumbnails). */
export function BoardThumb({ board, className }: { board: Board; className?: string }) {
  const covers = board.covers.slice(0, 4);
  return (
    <span className={cn('grid shrink-0 overflow-hidden rounded-xl bg-elevated', covers.length > 1 ? 'grid-cols-2' : '', className)}>
      {covers.length === 0 ? (
        <span className="flex items-center justify-center text-lg">{board.emoji ?? '📌'}</span>
      ) : (
        covers.map((src, i) => <img key={i} src={src} alt="" referrerPolicy="no-referrer" className="h-full w-full object-cover" onError={e => { e.currentTarget.style.visibility = 'hidden'; }} />)
      )}
    </span>
  );
}

/**
 * "Add to board" sheet. One save: tap boards to toggle it on/off.
 * Several saves: tap a board to add them all. Either way you can make a new board here.
 */
export function BoardPicker({ itemIds, onClose }: { itemIds: string[]; onClose: () => void }) {
  const open = itemIds.length > 0;
  const single = itemIds.length === 1 ? itemIds[0] : undefined;
  const boards = useBoards();
  const onBoards = useBoardsForItem(single);
  const edit = useEditBoardItems();
  const create = useCreateBoard();
  const successToast = useSuccessToast();
  const errorToast = useErrorToast();
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [name, setName] = useState('');

  useEffect(() => { setChecked(new Set(onBoards.data ?? [])); }, [onBoards.data, single]);
  useEffect(() => { if (!open) setName(''); }, [open]);

  const fail = (e: unknown) => errorToast('Couldn’t update the board', e instanceof Error ? e.message : undefined);

  const pick = (b: Board) => {
    if (single) {
      const on = checked.has(b.id);
      const next = new Set(checked);
      if (on) next.delete(b.id); else next.add(b.id);
      setChecked(next);
      edit.mutate({ boardId: b.id, action: on ? 'remove' : 'add', itemIds: itemIds }, {
        onError: e => { setChecked(checked); fail(e); },
      });
      return;
    }
    edit.mutate({ boardId: b.id, action: 'add', itemIds }, {
      onSuccess: n => { successToast(`Added ${n} to ${boardLabel(b)}`); onClose(); },
      onError: fail,
    });
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    create.mutate({ name: name.trim(), itemIds }, {
      onSuccess: b => { successToast(`Added to ${boardLabel(b)}`); onClose(); },
      onError: fail,
    });
  };

  const list = boards.data ?? [];
  return (
    <Sheet open={open} onClose={onClose} title={single ? 'Save to board' : `Add ${itemIds.length} to a board`}>
      <form onSubmit={submit} className="flex items-center gap-2 rounded-2xl border bg-elevated p-1.5 pl-3">
        <Plus className="h-5 w-5 shrink-0 text-muted-foreground" />
        <input
          value={name}
          onChange={e => setName(e.target.value)}
          placeholder="New board"
          maxLength={60}
          className="h-10 min-w-0 flex-1 bg-transparent text-[16px] placeholder:text-muted-foreground focus:outline-none"
          aria-label="New board name"
        />
        <button type="submit" disabled={!name.trim() || create.isPending} className="flex h-10 items-center gap-1.5 rounded-xl bg-primary px-4 text-sm font-semibold text-primary-foreground disabled:opacity-40">
          {create.isPending && <Loader2 className="h-4 w-4 animate-spin" />} Create
        </button>
      </form>

      <div className="mt-3 max-h-[50vh] space-y-1 overflow-y-auto">
        {boards.isLoading && <p className="py-6 text-center text-sm text-muted-foreground">Loading…</p>}
        {list.map(b => {
          const on = checked.has(b.id);
          return (
            <button key={b.id} type="button" onClick={() => pick(b)} className="flex w-full items-center gap-3 rounded-2xl p-2 text-left hover:bg-accent">
              <BoardThumb board={b} className="h-12 w-12" />
              <span className="min-w-0 flex-1">
                <span className="block truncate font-semibold">{boardLabel(b)}</span>
                <span className="text-[13px] text-muted-foreground">{b.itemCount} {b.itemCount === 1 ? 'save' : 'saves'}</span>
              </span>
              {single && (
                <span className={cn('flex h-7 w-7 items-center justify-center rounded-full border', on && 'border-primary bg-primary text-primary-foreground')}>
                  {on && <Check className="h-4 w-4" strokeWidth={3} />}
                </span>
              )}
            </button>
          );
        })}
      </div>
    </Sheet>
  );
}
