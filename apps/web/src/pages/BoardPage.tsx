import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { ArrowLeft, MoreHorizontal, Pencil, Trash2 } from 'lucide-react';
import { useInfiniteSearch } from '../hooks/useItems';
import { useBoards, useDeleteBoard, useEditBoardItems, useRenameBoard } from '../hooks/useBoards';
import { SaveGrid, SelectBar, useSelection } from '../components/SaveGrid';
import { BoardPicker } from '../components/BoardPicker';
import { PinCardSkeleton } from '../components/SaveCard';
import { Sheet } from '../components/Sheet';
import { useErrorToast, useSuccessToast } from '../components/ui/Toast';

export function BoardPage() {
  const { id = '' } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const boards = useBoards();
  const board = boards.data?.find(b => b.id === id);
  const feed = useInfiniteSearch({ boardId: id, status: 'active', limit: 30 });
  const items = useMemo(() => (feed.data?.pages.flatMap(p => p.items) ?? []).filter(i => !i.deletedAt), [feed.data]);
  const sel = useSelection();
  const edit = useEditBoardItems();
  const rename = useRenameBoard();
  const remove = useDeleteBoard();
  const successToast = useSuccessToast();
  const errorToast = useErrorToast();
  const [menu, setMenu] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [pickerIds, setPickerIds] = useState<string[]>([]);
  const [name, setName] = useState('');
  const [emoji, setEmoji] = useState('');

  useEffect(() => { if (board) { setName(board.name); setEmoji(board.emoji ?? ''); } }, [board?.name, board?.emoji]);

  const sentinel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = sentinel.current;
    if (!el) return;
    const io = new IntersectionObserver(e => { if (e[0].isIntersecting && feed.hasNextPage && !feed.isFetchingNextPage) void feed.fetchNextPage(); }, { rootMargin: '800px' });
    io.observe(el);
    return () => io.disconnect();
  }, [feed.hasNextPage, feed.isFetchingNextPage, feed.fetchNextPage]);

  if (!boards.isLoading && !board) {
    return (
      <div className="py-20 text-center">
        <p className="text-muted-foreground">This board doesn’t exist anymore.</p>
        <Link to="/collections" className="mt-3 inline-block font-semibold text-primary">Your boards</Link>
      </div>
    );
  }

  const saveName = (e: FormEvent) => {
    e.preventDefault();
    rename.mutate({ boardId: id, name: name.trim() || board!.name, emoji: emoji.trim() || null }, {
      onSuccess: () => setRenaming(false),
      onError: err => errorToast('Couldn’t rename', err instanceof Error ? err.message : undefined),
    });
  };

  return (
    <div className="space-y-4 pt-1">
      <div className="flex items-center gap-2">
        <button type="button" onClick={() => (window.history.length > 1 ? navigate(-1) : navigate('/collections'))} className="-ml-2 rounded-full p-2 hover:bg-accent" aria-label="Back">
          <ArrowLeft className="h-5 w-5" />
        </button>
        <div className="flex-1" />
        {items.length > 0 && (
          <button type="button" onClick={sel.selection.active ? sel.stop : sel.start} className="rounded-full bg-elevated px-3 py-1 text-[13px] font-semibold">
            {sel.selection.active ? 'Done' : 'Select'}
          </button>
        )}
        {board?.role === 'owner' && (
          <button type="button" onClick={() => setMenu(true)} className="rounded-full p-2 hover:bg-accent" aria-label="Board options">
            <MoreHorizontal className="h-5 w-5" />
          </button>
        )}
      </div>

      <header className="text-center">
        {board?.emoji && <div className="text-4xl">{board.emoji}</div>}
        <h1 className="screen-title mt-1">{board?.name ?? ' '}</h1>
        <p className="mt-1 text-sm text-muted-foreground">{board ? `${board.itemCount} ${board.itemCount === 1 ? 'save' : 'saves'}` : ''}</p>
      </header>

      {feed.isLoading ? (
        <div className="grid grid-cols-2 gap-[10px]">{[0, 1, 2, 3].map(i => <PinCardSkeleton key={i} tall={i % 3 === 0} />)}</div>
      ) : items.length === 0 ? (
        <p className="py-16 text-center text-sm text-muted-foreground">
          Nothing here yet. Long-press any save and tap <b className="text-foreground">Save to board</b>.
        </p>
      ) : (
        <SaveGrid items={items} boardId={id} selection={sel.selection} onToggle={sel.toggle} />
      )}
      <div ref={sentinel} />

      {sel.selection.active && (
        <SelectBar
          count={sel.selection.ids.size}
          onBoard={() => setPickerIds([...sel.selection.ids])}
          onRemove={() => {
            const ids = [...sel.selection.ids];
            edit.mutate({ boardId: id, action: 'remove', itemIds: ids }, {
              onSuccess: n => successToast(`Removed ${n} from this board`, 'Still in your library'),
            });
            sel.stop();
          }}
          onCancel={sel.stop}
        />
      )}
      <BoardPicker itemIds={pickerIds} onClose={() => { setPickerIds([]); sel.stop(); }} />

      <Sheet open={menu} onClose={() => setMenu(false)}>
        <div className="divide-y overflow-hidden rounded-2xl border bg-elevated">
          <button type="button" onClick={() => { setMenu(false); setRenaming(true); }} className="flex w-full items-center gap-3 px-4 py-3.5 text-left hover:bg-accent">
            <Pencil className="h-5 w-5" /> <span className="font-medium">Rename</span>
          </button>
          <button type="button" onClick={() => { setMenu(false); setConfirmDelete(true); }} className="flex w-full items-center gap-3 px-4 py-3.5 text-left text-destructive hover:bg-accent">
            <Trash2 className="h-5 w-5" /> <span className="font-medium">Delete board</span>
          </button>
        </div>
      </Sheet>

      <Sheet open={renaming} onClose={() => setRenaming(false)} title="Rename board">
        <form onSubmit={saveName} className="space-y-3">
          <div className="flex gap-2">
            <input value={emoji} onChange={e => setEmoji(e.target.value)} placeholder="🙂" maxLength={4} className="h-12 w-14 rounded-2xl border bg-card text-center text-xl focus:outline-none" aria-label="Emoji" />
            <input value={name} onChange={e => setName(e.target.value)} maxLength={60} className="h-12 min-w-0 flex-1 rounded-2xl border bg-card px-4 text-[16px] focus:outline-none" aria-label="Board name" autoFocus />
          </div>
          <button type="submit" className="h-12 w-full rounded-2xl bg-primary font-semibold text-primary-foreground">Save</button>
        </form>
      </Sheet>

      <Sheet open={confirmDelete} onClose={() => setConfirmDelete(false)} title="Delete this board?">
        <p className="text-sm text-muted-foreground">The saves stay in your library.</p>
        <div className="mt-5 grid grid-cols-2 gap-2">
          <button type="button" onClick={() => setConfirmDelete(false)} className="h-12 rounded-2xl border bg-elevated font-semibold">Cancel</button>
          <button
            type="button"
            onClick={() => remove.mutate(id, { onSuccess: () => { successToast('Board deleted'); navigate('/', { replace: true }); } })}
            className="h-12 rounded-2xl bg-destructive font-semibold text-white"
          >
            Delete
          </button>
        </div>
      </Sheet>
    </div>
  );
}
