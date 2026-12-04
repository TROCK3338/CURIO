import { useState } from 'react';
import type { SavedItem } from '@curio/shared';
import type { BoardSuggestion } from '../services/api';
import { Check, FolderPlus, Minus, X } from 'lucide-react';
import { PinCard, pinRatio } from './SaveCard';
import { Masonry, useMasonryColumns } from './Masonry';
import { LongPress } from './LongPressMenu';
import { SaveActionsSheet, useCardActions } from './SaveActionsSheet';
import { BoardPicker } from './BoardPicker';
import { cn } from '../utils/cn';

export interface Selection {
  active: boolean;
  ids: Set<string>;
}

/**
 * The Pinterest grid with every card behaviour: long-press menu, ⋯ sheet,
 * "Save to board", and select mode (tap cards to pick several).
 */
export function SaveGrid({
  items,
  boardId,
  selection,
  onToggle,
  suggestions,
  onAcceptSuggestion,
  onDismissSuggestion,
}: {
  items: SavedItem[];
  boardId?: string;
  selection?: Selection;
  onToggle?: (id: string) => void;
  suggestions?: Record<string, BoardSuggestion>;
  onAcceptSuggestion?: (item: SavedItem, board: BoardSuggestion) => Promise<void> | void;
  onDismissSuggestion?: (itemId: string) => void;
}) {
  const columns = useMasonryColumns();
  const [menuItem, setMenuItem] = useState<SavedItem | null>(null);
  const [boardIds, setBoardIds] = useState<string[]>([]);
  const actions = useCardActions({ onBoard: item => setBoardIds([item.id]), boardId });
  const selecting = Boolean(selection?.active);

  return (
    <>
      <Masonry
        key={columns}
        items={items}
        columns={columns}
        estimateRatio={pinRatio}
        className="-mx-2 lg:mx-0 lg:[--masonry-gap:16px] lg:[--masonry-row-gap:20px]"
        render={item => {
          if (selecting) {
            const on = selection!.ids.has(item.id);
            return (
              <div className="relative">
                <div className={cn('transition-transform', on && 'scale-[0.94]')}><PinCard item={item} onMenu={() => {}} /></div>
                <button
                  type="button"
                  onClick={() => onToggle?.(item.id)}
                  className="absolute inset-0 z-10 rounded-[18px]"
                  aria-pressed={on}
                  aria-label={on ? 'Unselect' : 'Select'}
                >
                  <span className={cn(
                    'absolute right-2 top-2 flex h-7 w-7 items-center justify-center rounded-full border-2 border-white shadow',
                    on ? 'bg-primary text-primary-foreground' : 'bg-black/30',
                  )}>
                    {on && <Check className="h-4 w-4" strokeWidth={3} />}
                  </span>
                </button>
              </div>
            );
          }
          return (
            <LongPress actions={() => actions(item)}>
              <PinCard
                item={item}
                onMenu={setMenuItem}
                suggestion={!boardId ? suggestions?.[item.id] : undefined}
                onAcceptSuggestion={onAcceptSuggestion}
                onDismissSuggestion={onDismissSuggestion}
              />
            </LongPress>
          );
        }}
      />
      <SaveActionsSheet item={menuItem} actions={actions} onClose={() => setMenuItem(null)} />
      <BoardPicker itemIds={boardIds} onClose={() => setBoardIds([])} />
    </>
  );
}

/** Bottom bar while selecting: count, Add to board, Clear (or Remove inside a board), cancel. */
export function SelectBar({ count, onBoard, onClear, onRemove, onCancel }: {
  count: number;
  onBoard: () => void;
  onClear?: () => void;
  onRemove?: () => void;
  onCancel: () => void;
}) {
  return (
    <div className="fixed inset-x-0 bottom-[max(0.75rem,calc(env(safe-area-inset-bottom)+0.25rem))] z-[60] flex justify-center px-4 lg:left-[72px]">
      <div className="glass flex items-center gap-1 rounded-[20px] border border-white/10 p-1.5 shadow-[0_8px_28px_rgba(0,0,0,0.45)]">
        <button type="button" onClick={onCancel} className="flex h-11 w-11 items-center justify-center rounded-2xl hover:bg-accent" aria-label="Cancel selection">
          <X className="h-5 w-5" />
        </button>
        <span className="min-w-[88px] px-1 text-center text-sm font-semibold">{count} selected</span>
        <button type="button" disabled={count === 0} onClick={onBoard} className="flex h-11 items-center gap-1.5 rounded-2xl bg-primary px-4 text-sm font-semibold text-primary-foreground disabled:opacity-40">
          <FolderPlus className="h-4 w-4" /> Board
        </button>
        {onRemove && (
          <button type="button" disabled={count === 0} onClick={onRemove} className="flex h-11 items-center gap-1.5 rounded-2xl px-3 text-sm font-semibold hover:bg-accent disabled:opacity-40">
            <Minus className="h-4 w-4" /> Remove
          </button>
        )}
        {onClear && (
          <button type="button" disabled={count === 0} onClick={onClear} className="flex h-11 items-center gap-1.5 rounded-2xl px-3 text-sm font-semibold hover:bg-accent disabled:opacity-40">
            <Check className="h-4 w-4" /> Clear
          </button>
        )}
      </div>
    </div>
  );
}

/** Select-mode state helper. */
export function useSelection() {
  const [active, setActive] = useState(false);
  const [ids, setIds] = useState<Set<string>>(new Set());
  return {
    selection: { active, ids } as Selection,
    start: () => { setActive(true); setIds(new Set()); },
    stop: () => { setActive(false); setIds(new Set()); },
    toggle: (id: string) => setIds(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    }),
  };
}
