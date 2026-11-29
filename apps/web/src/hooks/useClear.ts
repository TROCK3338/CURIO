import { useCallback } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { deleteItemLocally } from '../services/indexeddb';
import { useDeleteItem, useRestoreItem } from './useItems';
import { useToast } from '../components/ui/Toast';
import { TRASH_RETENTION_DAYS, deleteItem, restoreItem } from '../services/api';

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

/** Clear several saves at once (select mode), with one Undo for all of them. */
export function useClearMany() {
  const qc = useQueryClient();
  const { toast } = useToast();
  return useCallback(async (ids: string[]) => {
    const results = await Promise.allSettled(ids.map(id => deleteItem(id)));
    const cleared = ids.filter((_, i) => results[i].status === 'fulfilled');
    await Promise.all(cleared.map(id => deleteItemLocally(id)));
    void qc.invalidateQueries({ queryKey: ['items'] });
    void qc.invalidateQueries({ queryKey: ['boards'] });
    toast({
      type: cleared.length === ids.length ? 'success' : 'error',
      title: `Cleared ${cleared.length}`,
      description: cleared.length === ids.length ? `In the Bin for ${TRASH_RETENTION_DAYS} days` : `${ids.length - cleared.length} couldn’t be cleared`,
      action: cleared.length ? {
        label: 'Undo',
        onClick: () => {
          void Promise.allSettled(cleared.map(id => restoreItem(id))).then(() => {
            void qc.invalidateQueries({ queryKey: ['items'] });
            void qc.invalidateQueries({ queryKey: ['boards'] });
          });
        },
      } : undefined,
      duration: 6000,
    });
  }, [qc, toast]);
}
