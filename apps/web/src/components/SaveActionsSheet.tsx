import type { SavedItem } from '@curio/shared';
import { ArrowUpRight, Check, FolderPlus, Minus, Share, type LucideIcon } from 'lucide-react';
import { Sheet } from './Sheet';
import { shareItem } from './SaveCard';
import { useSuccessToast, useToast } from './ui/Toast';
import { useClear } from '../hooks/useClear';
import { useEditBoardItems } from '../hooks/useBoards';
import { platformMeta } from '../utils/platform';
import { displayTitle } from '../utils/text';

export interface CardAction { key: string; icon: LucideIcon; label: string; run: () => void }

/**
 * The card actions, shared by the ⋯ sheet and the long-press menu.
 * Inside a board, ✓ removes the save from that board instead of clearing it.
 */
export function useCardActions({ onBoard, boardId }: { onBoard: (item: SavedItem) => void; boardId?: string }) {
  const clear = useClear();
  const edit = useEditBoardItems();
  const successToast = useSuccessToast();
  const { toast } = useToast();

  const removeFromBoard = (item: SavedItem) =>
    edit.mutate({ boardId: boardId as string, action: 'remove', itemIds: [item.id] }, {
      onSuccess: () => toast({
        type: 'success',
        title: 'Removed from board',
        description: 'Still in your library',
        action: { label: 'Undo', onClick: () => edit.mutate({ boardId: boardId as string, action: 'add', itemIds: [item.id] }) },
        duration: 5000,
      }),
    });

  return (item: SavedItem): CardAction[] => [
    boardId
      ? { key: 'remove', icon: Minus, label: 'Remove from board', run: () => removeFromBoard(item) }
      : { key: 'clear', icon: Check, label: 'Clear', run: () => clear(item.id) },
    { key: 'board', icon: FolderPlus, label: 'Save to board', run: () => onBoard(item) },
    { key: 'open', icon: ArrowUpRight, label: `Open on ${platformMeta(item.platform).label}`, run: () => window.open(item.url, '_blank', 'noopener,noreferrer') },
    { key: 'share', icon: Share, label: 'Share', run: () => void shareItem(item, () => successToast('Link copied')) },
  ];
}

/** The ⋯ menu for a card in the grid. */
export function SaveActionsSheet({ item, actions, onClose }: { item: SavedItem | null; actions: (item: SavedItem) => CardAction[]; onClose: () => void }) {
  return (
    <Sheet open={!!item} onClose={onClose} title={item ? displayTitle(item) : undefined}>
      {item && (
        <div className="divide-y overflow-hidden rounded-2xl border bg-elevated">
          {actions(item).map(a => (
            <button key={a.key} type="button" onClick={() => { onClose(); a.run(); }} className="flex w-full items-center gap-3 px-4 py-3.5 text-left hover:bg-accent">
              <a.icon className="h-5 w-5" /> <span className="font-medium">{a.label}</span>
            </button>
          ))}
        </div>
      )}
    </Sheet>
  );
}
