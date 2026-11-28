import { useCallback } from 'react';
import { useDeleteItem, useRestoreItem } from './useItems';
import { useToast } from '../components/ui/Toast';
import { TRASH_RETENTION_DAYS } from '../services/api';

/**
 * ✓ "Clear": the one way to remove a save. It goes to the Bin and is erased
 * after TRASH_RETENTION_DAYS; the toast offers Undo.
 */
export function useClear() {
  const remove = useDeleteItem();
  const restore = useRestoreItem();
  const { toast } = useToast();

  return useCallback((id: string, onCleared?: () => void) => {
    remove.mutate({ id }, {
      onSuccess: () => {
        onCleared?.();
        toast({
          type: 'success',
          title: 'Cleared',
          description: `In the Bin for ${TRASH_RETENTION_DAYS} days`,
          action: { label: 'Undo', onClick: () => restore.mutate(id) },
          duration: 6000,
        });
      },
      onError: e => toast({ type: 'error', title: 'Couldn’t clear', description: e instanceof Error ? e.message : undefined }),
    });
  }, [remove, restore, toast]);
}
