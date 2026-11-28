import type { SavedItem } from '@curio/shared';
import { ArrowUpRight, Check, Share, type LucideIcon } from 'lucide-react';
import { Sheet } from './Sheet';
import { shareItem } from './SaveCard';
import { useSuccessToast } from './ui/Toast';
import { useClear } from '../hooks/useClear';
import { platformMeta } from '../utils/platform';
import { displayTitle } from '../utils/text';

/** The three card actions, shared by the ⋯ sheet and the long-press menu. */
export function useCardActions() {
  const clear = useClear();
  const successToast = useSuccessToast();
  return (item: SavedItem): { key: string; icon: LucideIcon; label: string; run: () => void }[] => [
    { key: 'clear', icon: Check, label: 'Clear', run: () => clear(item.id) },
    { key: 'open', icon: ArrowUpRight, label: `Open on ${platformMeta(item.platform).label}`, run: () => window.open(item.url, '_blank', 'noopener,noreferrer') },
    { key: 'share', icon: Share, label: 'Share', run: () => void shareItem(item, () => successToast('Link copied')) },
  ];
}

/** The ⋯ menu for a card in the grid. */
export function SaveActionsSheet({ item, onClose }: { item: SavedItem | null; onClose: () => void }) {
  const actions = useCardActions();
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
