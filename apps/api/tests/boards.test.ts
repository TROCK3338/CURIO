import { beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.TURSO_DATABASE_URL = `file:${join(mkdtempSync(join(tmpdir(), 'curio-boards-')), 'test.db')}`;
process.env.TURSO_AUTH_TOKEN = 'test';

const db = await import('../lib/db');
const boards = await import('../lib/boards');

function item(id: string, userId: string) {
  const now = new Date().toISOString();
  return {
    id, userId, url: `https://example.com/${id}`, platform: 'instagram' as const,
    title: `Item ${id}`, userNote: null, summary: null, tags: [], entities: {},
    embedding: null, mediaUrl: null, thumbnailUrl: `https://img/${id}.jpg`,
    authorUsername: null, authorDisplayName: null, publishedAt: null,
    savedAt: now, updatedAt: now, enrichmentStatus: 'enriched' as const, enrichmentError: null,
  };
}

let wedding = '';

beforeAll(async () => {
  await db.initializeSchema();
  for (const id of ['i1', 'i2', 'i3']) await db.upsertItem(item(id, 'user-a'));
  await db.upsertItem(item('b1', 'user-b'));
});

describe('boards', () => {
  it('creates a board owned by its creator', async () => {
    const b = await boards.createBoard('user-a', { name: '  Wedding ', emoji: '💍' });
    wedding = b.id;
    expect(b.name).toBe('Wedding');
    const list = await boards.listBoards('user-a');
    expect(list.map(x => x.name)).toEqual(['Wedding']);
    expect(list[0].role).toBe('owner');
    expect(await boards.listBoards('user-b')).toEqual([]);
  });

  it('adds only the member’s own saves, ignores duplicates, and counts them', async () => {
    expect(await boards.addToBoard(wedding, 'user-a', ['i1', 'i2', 'i1', 'b1'])).toBe(2);
    expect(await boards.addToBoard(wedding, 'user-a', ['i2'])).toBe(0);
    const [b] = await boards.listBoards('user-a');
    expect(b.itemCount).toBe(2);
    expect(b.covers.length).toBe(2);
  });

  it('refuses non-members', async () => {
    await expect(boards.addToBoard(wedding, 'user-b', ['b1'])).rejects.toThrow(/not found/i);
    expect(await boards.getBoard(wedding, 'user-b')).toBeNull();
  });

  it('filters search by board, and one save can be on several boards', async () => {
    const decor = await boards.createBoard('user-a', { name: 'Decor' });
    await boards.addToBoard(decor.id, 'user-a', ['i2', 'i3']);
    const ids = async (boardId: string) =>
      (await db.searchItems('', { userId: 'user-a', boardId, status: 'active' })).items.map(i => i.id).sort();
    expect(await ids(wedding)).toEqual(['i1', 'i2']);
    expect(await ids(decor.id)).toEqual(['i2', 'i3']);
    expect((await boards.boardsForItem('i2', 'user-a')).length).toBe(2);
  });

  it('cleared saves drop out of boards; removing and deleting boards works', async () => {
    await db.trashItem('i1', 'user-a');
    expect((await boards.listBoards('user-a')).find(b => b.id === wedding)?.itemCount).toBe(1);
    expect(await boards.removeFromBoard(wedding, 'user-a', ['i2'])).toBe(1);
    await boards.renameBoard(wedding, 'user-a', { name: 'Shaadi', emoji: '🩷' });
    expect((await boards.getBoard(wedding, 'user-a'))?.name).toBe('Shaadi');
    expect(await boards.deleteBoard(wedding, 'user-a')).toBe(true);
    expect(await boards.getBoard(wedding, 'user-a')).toBeNull();
    // the saves themselves are untouched
    expect(await db.getItem('i2', 'user-a')).not.toBeNull();
  });
});
