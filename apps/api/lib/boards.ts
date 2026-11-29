/**
 * Boards: named lists of saves. A save can be on several boards and never
 * leaves the library ("All"). Every board has members; today only its owner,
 * sharing adds more later. Saves that are cleared (in the Bin) are hidden from
 * boards; erasing a save removes it from its boards.
 */

import { getDb } from './db.js';

export interface BoardSummary {
  id: string;
  name: string;
  emoji: string | null;
  role: 'owner' | 'member';
  itemCount: number;
  /** Up to 4 recent thumbnails for the board tile */
  covers: string[];
  createdAt: string;
  updatedAt: string;
}

export interface BoardInput {
  name: string;
  emoji?: string | null;
}

function cleanName(name: string): string {
  const n = name.replace(/\s+/g, ' ').trim().slice(0, 60);
  if (!n) throw new Error('A board needs a name');
  return n;
}

/** Visible (not cleared) saves on a board. */
const VISIBLE_ITEM = `JOIN items i ON i.id = bi.item_id AND i.deleted_at IS NULL`;

export async function createBoard(userId: string, input: BoardInput): Promise<BoardSummary> {
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  const name = cleanName(input.name);
  await getDb().batch([
    { sql: `INSERT INTO boards (id, owner_id, name, emoji, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)`, args: [id, userId, name, input.emoji ?? null, now, now] },
    { sql: `INSERT INTO board_members (board_id, user_id, role, joined_at, last_read_at) VALUES (?, ?, 'owner', ?, ?)`, args: [id, userId, now, now] },
  ], 'write');
  return { id, name, emoji: input.emoji ?? null, role: 'owner', itemCount: 0, covers: [], createdAt: now, updatedAt: now };
}

export async function listBoards(userId: string): Promise<BoardSummary[]> {
  const db = getDb();
  const rows = await db.execute({
    sql: `SELECT b.id, b.name, b.emoji, b.created_at, b.updated_at, m.role,
            (SELECT COUNT(*) FROM board_items bi ${VISIBLE_ITEM} WHERE bi.board_id = b.id) AS item_count
          FROM boards b JOIN board_members m ON m.board_id = b.id AND m.user_id = ?
          ORDER BY b.updated_at DESC`,
    args: [userId],
  });
  if (rows.rows.length === 0) return [];

  const ids = rows.rows.map(r => String(r.id));
  const covers = await db.execute({
    sql: `SELECT board_id, thumbnail_url FROM (
            SELECT bi.board_id, i.thumbnail_url,
                   ROW_NUMBER() OVER (PARTITION BY bi.board_id ORDER BY bi.added_at DESC) AS n
            FROM board_items bi ${VISIBLE_ITEM}
            WHERE bi.board_id IN (${ids.map(() => '?').join(',')}) AND i.thumbnail_url IS NOT NULL
          ) WHERE n <= 4`,
    args: ids,
  });
  const coverMap = new Map<string, string[]>();
  for (const c of covers.rows) {
    const list = coverMap.get(String(c.board_id)) ?? [];
    list.push(String(c.thumbnail_url).replace(/&amp;/g, '&'));
    coverMap.set(String(c.board_id), list);
  }

  return rows.rows.map(r => ({
    id: String(r.id),
    name: String(r.name),
    emoji: (r.emoji as string | null) ?? null,
    role: r.role === 'owner' ? 'owner' : 'member',
    itemCount: Number(r.item_count ?? 0),
    covers: coverMap.get(String(r.id)) ?? [],
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at),
  }));
}

/** The board if the user is a member, else null. */
export async function getBoard(boardId: string, userId: string): Promise<BoardSummary | null> {
  return (await listBoards(userId)).find(b => b.id === boardId) ?? null;
}

async function requireMember(boardId: string, userId: string): Promise<'owner' | 'member'> {
  const r = await getDb().execute({
    sql: `SELECT role FROM board_members WHERE board_id = ? AND user_id = ?`,
    args: [boardId, userId],
  });
  if (r.rows.length === 0) throw new Error('Board not found');
  return r.rows[0].role === 'owner' ? 'owner' : 'member';
}

async function touch(boardId: string): Promise<void> {
  await getDb().execute({ sql: `UPDATE boards SET updated_at = ? WHERE id = ?`, args: [new Date().toISOString(), boardId] });
}

/** Adds the user's own saves to a board. Returns how many were newly added. */
export async function addToBoard(boardId: string, userId: string, itemIds: string[]): Promise<number> {
  await requireMember(boardId, userId);
  const unique = [...new Set(itemIds)].slice(0, 1000);
  if (unique.length === 0) return 0;
  const now = new Date().toISOString();
  const db = getDb();
  let added = 0;
  // Chunk to stay well under SQLite's bound-parameter limit
  for (let i = 0; i < unique.length; i += 200) {
    const chunk = unique.slice(i, i + 200);
    const result = await db.execute({
      sql: `INSERT OR IGNORE INTO board_items (board_id, item_id, added_by, added_at)
            SELECT ?, id, ?, ? FROM items
            WHERE user_id = ? AND deleted_at IS NULL AND id IN (${chunk.map(() => '?').join(',')})`,
      args: [boardId, userId, now, userId, ...chunk],
    });
    added += result.rowsAffected ?? 0;
  }
  if (added > 0) await touch(boardId);
  return added;
}

/** Removes saves from a board (the saves stay in the library). Owners can remove anything; members what they added. */
export async function removeFromBoard(boardId: string, userId: string, itemIds: string[]): Promise<number> {
  const role = await requireMember(boardId, userId);
  const unique = [...new Set(itemIds)].slice(0, 1000);
  if (unique.length === 0) return 0;
  const result = await getDb().execute({
    sql: `DELETE FROM board_items WHERE board_id = ? AND item_id IN (${unique.map(() => '?').join(',')})
          ${role === 'owner' ? '' : 'AND added_by = ?'}`,
    args: role === 'owner' ? [boardId, ...unique] : [boardId, ...unique, userId],
  });
  return result.rowsAffected ?? 0;
}

export async function renameBoard(boardId: string, userId: string, input: Partial<BoardInput>): Promise<void> {
  if ((await requireMember(boardId, userId)) !== 'owner') throw new Error('Only the owner can rename this board');
  const sets: string[] = [];
  const args: (string | null)[] = [];
  if (input.name !== undefined) { sets.push('name = ?'); args.push(cleanName(input.name)); }
  if (input.emoji !== undefined) { sets.push('emoji = ?'); args.push(input.emoji || null); }
  if (sets.length === 0) return;
  sets.push('updated_at = ?');
  args.push(new Date().toISOString());
  await getDb().execute({ sql: `UPDATE boards SET ${sets.join(', ')} WHERE id = ?`, args: [...args, boardId] });
}

/** Deletes a board (owner only). The saves on it stay in the library. */
export async function deleteBoard(boardId: string, userId: string): Promise<boolean> {
  if ((await requireMember(boardId, userId)) !== 'owner') return false;
  await getDb().batch([
    { sql: `DELETE FROM board_items WHERE board_id = ?`, args: [boardId] },
    { sql: `DELETE FROM board_members WHERE board_id = ?`, args: [boardId] },
    { sql: `DELETE FROM boards WHERE id = ?`, args: [boardId] },
  ], 'write');
  return true;
}

/** Which of the user's boards a save is on. */
export async function boardsForItem(itemId: string, userId: string): Promise<string[]> {
  const r = await getDb().execute({
    sql: `SELECT bi.board_id FROM board_items bi
          JOIN board_members m ON m.board_id = bi.board_id AND m.user_id = ?
          WHERE bi.item_id = ?`,
    args: [userId, itemId],
  });
  return r.rows.map(x => String(x.board_id));
}
