import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { boardsForItem, createBoard, deleteBoard, editBoardItems, getBoardSuggestions, listBoards, renameBoard } from '../services/api';

export const BOARDS_KEY = ['boards'] as const;

export function useBoards() {
  return useQuery({ queryKey: BOARDS_KEY, queryFn: listBoards, staleTime: 60_000 });
}

export function useBoardSuggestions(enabled = true) {
  return useQuery({
    queryKey: [...BOARDS_KEY, 'suggestions'],
    queryFn: getBoardSuggestions,
    enabled,
    staleTime: 60_000,
  });
}

export function useBoardsForItem(itemId: string | undefined) {
  return useQuery({
    queryKey: [...BOARDS_KEY, 'item', itemId],
    queryFn: () => boardsForItem(itemId as string),
    enabled: !!itemId,
    staleTime: 30_000,
  });
}

/** Board changes touch board lists, board feeds and item lists. */
function useInvalidateBoards() {
  const qc = useQueryClient();
  return () => {
    void qc.invalidateQueries({ queryKey: BOARDS_KEY });
    void qc.invalidateQueries({ queryKey: ['items'] });
  };
}

export function useCreateBoard() {
  const invalidate = useInvalidateBoards();
  return useMutation({
    mutationFn: ({ name, emoji = null, itemIds = [] }: { name: string; emoji?: string | null; itemIds?: string[] }) => createBoard(name, emoji, itemIds),
    onSuccess: invalidate,
  });
}

export function useEditBoardItems() {
  const invalidate = useInvalidateBoards();
  return useMutation({
    mutationFn: ({ boardId, action, itemIds }: { boardId: string; action: 'add' | 'remove'; itemIds: string[] }) => editBoardItems(boardId, action, itemIds),
    onSuccess: invalidate,
  });
}

export function useRenameBoard() {
  const invalidate = useInvalidateBoards();
  return useMutation({
    mutationFn: ({ boardId, name, emoji }: { boardId: string; name: string; emoji: string | null }) => renameBoard(boardId, name, emoji),
    onSuccess: invalidate,
  });
}

export function useDeleteBoard() {
  const invalidate = useInvalidateBoards();
  return useMutation({ mutationFn: (boardId: string) => deleteBoard(boardId), onSuccess: invalidate });
}
