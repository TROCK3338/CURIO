/**
 * /api/boards
 *   GET                      your boards (name, emoji, count, cover thumbnails)
 *   GET    ?itemId=          ids of your boards a save is on
 *   POST                     create            { name, emoji? }  (+ itemIds? to fill it)
 *   POST   ?id=              add / remove saves { action: "add" | "remove", itemIds }
 *   PATCH  ?id=              rename            { name?, emoji? }
 *   DELETE ?id=              delete the board (its saves stay in the library)
 * A board's saves come from /api/search?boardId=
 */

import type { VercelRequest, VercelResponse } from '@vercel/node';
import { z } from 'zod';
import { requireAuth, setCorsHeaders } from './lib/auth.js';
import { initializeSchema } from './lib/db.js';
import { addToBoard, boardsForItem, createBoard, deleteBoard, getBoard, listBoards, removeFromBoard, renameBoard } from './lib/boards.js';
import { suggestBoardsForUnboarded } from './lib/ragClassify.js';

const ItemIds = z.array(z.string().min(1).max(100)).max(1000);
const CreateSchema = z.object({ name: z.string().min(1).max(60), emoji: z.string().max(16).nullable().optional(), itemIds: ItemIds.optional() });
const EditSchema = z.object({ action: z.enum(['add', 'remove']), itemIds: ItemIds });
const RenameSchema = z.object({ name: z.string().min(1).max(60).optional(), emoji: z.string().max(16).nullable().optional() });

export default async function handler(req: VercelRequest, res: VercelResponse) {
  setCorsHeaders(req, res, 'GET, POST, PATCH, DELETE, OPTIONS');
  if (req.method === 'OPTIONS') return res.status(200).send('');

  const userId = await requireAuth(req, res);
  if (!userId) return;

  const id = typeof req.query.id === 'string' ? req.query.id : undefined;
  try {
    await initializeSchema();

    if (req.method === 'GET') {
      if (req.query.suggestions === '1') {
        return res.status(200).json({ suggestions: await suggestBoardsForUnboarded(userId) });
      }
      if (typeof req.query.itemId === 'string') {
        return res.status(200).json({ boardIds: await boardsForItem(req.query.itemId, userId) });
      }
      if (id) {
        const board = await getBoard(id, userId);
        return board ? res.status(200).json(board) : res.status(404).json({ error: 'Board not found' });
      }
      return res.status(200).json({ boards: await listBoards(userId) });
    }

    if (req.method === 'POST' && !id) {
      const parsed = CreateSchema.safeParse(req.body);
      if (!parsed.success) return res.status(400).json({ error: 'Invalid request', details: parsed.error.flatten() });
      const board = await createBoard(userId, parsed.data);
      const added = parsed.data.itemIds?.length ? await addToBoard(board.id, userId, parsed.data.itemIds) : 0;
      return res.status(201).json({ ...board, itemCount: added });
    }

    if (!id) return res.status(400).json({ error: 'Missing board id' });

    if (req.method === 'POST') {
      const parsed = EditSchema.safeParse(req.body);
      if (!parsed.success) return res.status(400).json({ error: 'Invalid request', details: parsed.error.flatten() });
      const { action, itemIds } = parsed.data;
      const changed = action === 'add' ? await addToBoard(id, userId, itemIds) : await removeFromBoard(id, userId, itemIds);
      return res.status(200).json({ success: true, changed });
    }

    if (req.method === 'PATCH') {
      const parsed = RenameSchema.safeParse(req.body);
      if (!parsed.success) return res.status(400).json({ error: 'Invalid request', details: parsed.error.flatten() });
      await renameBoard(id, userId, parsed.data);
      return res.status(200).json(await getBoard(id, userId));
    }

    if (req.method === 'DELETE') {
      return (await deleteBoard(id, userId))
        ? res.status(200).json({ success: true })
        : res.status(403).json({ error: 'Only the owner can delete this board' });
    }

    return res.status(405).json({ error: 'Method not allowed' });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Internal server error';
    const status = /not found/i.test(message) ? 404 : /only the owner|needs a name/i.test(message) ? 400 : 500;
    if (status === 500) console.error('[Boards] Error:', error);
    return res.status(status).json({ error: message });
  }
}
