import { beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.TURSO_DATABASE_URL = `file:${join(mkdtempSync(join(tmpdir(), 'curio-rag-')), 'test.db')}`;
process.env.TURSO_AUTH_TOKEN = 'test';

const db = await import('../lib/db');
const boards = await import('../lib/boards');
const { classifyIntoBoards, suggestBoardsForUnboarded } = await import('../lib/ragClassify');

function unitVec(dims: [number, number, number]): number[] {
  const vec = new Array<number>(768).fill(0);
  const mag = Math.hypot(dims[0], dims[1], dims[2]);
  vec[0] = dims[0] / mag;
  vec[1] = dims[1] / mag;
  vec[2] = dims[2] / mag;
  return vec;
}

function makeItem(id: string, userId: string, embedding: number[], tags: string[] = []) {
  const now = new Date().toISOString();
  return {
    id,
    userId,
    url: `https://example.com/${id}`,
    platform: 'instagram' as const,
    title: `Item ${id}`,
    userNote: null,
    summary: null,
    tags,
    entities: {},
    embedding,
    mediaUrl: null,
    thumbnailUrl: null,
    authorUsername: null,
    authorDisplayName: null,
    publishedAt: null,
    savedAt: now,
    updatedAt: now,
    enrichmentStatus: 'enriched' as const,
    enrichmentError: null,
  };
}

let shaadiId = '';

beforeAll(async () => {
  await db.initializeSchema();
  const shaadi = await boards.createBoard('user-rag', { name: 'Shaadi', emoji: '💍' });
  shaadiId = shaadi.id;

  // 4 wedding saves clustered around [1, 0, 0]
  for (const [idx, v] of [
    unitVec([1, 0.05, 0]),
    unitVec([1, -0.05, 0]),
    unitVec([1, 0, 0.05]),
    unitVec([1, 0.02, -0.02]),
  ].entries()) {
    const id = `wedding-${idx}`;
    await db.upsertItem(makeItem(id, 'user-rag', v, ['wedding', 'decor']));
    await boards.addToBoard(shaadiId, 'user-rag', [id]);
  }
});

describe('RAG nearest-neighbor board classification & Smart Collection fallbacks', () => {
  it('never routes an unrelated coding/repo save into the Shaadi board', async () => {
    const repoVec = unitVec([0, 1, 0]); // orthogonal -> cosine distance = 1.0
    await db.upsertItem(makeItem('new-repo', 'user-rag', repoVec, ['github', 'ai']));

    const res = await classifyIntoBoards('user-rag', 'new-repo', repoVec);
    expect(res).toEqual({});
    expect(await boards.boardsForItem('new-repo', 'user-rag')).toEqual([]);
  });

  it('auto-adds a close wedding save to Shaadi', async () => {
    const closeWedding = unitVec([1, 0.03, 0.03]); // distance ~0.001 <= 0.28
    await db.upsertItem(makeItem('new-wedding', 'user-rag', closeWedding, ['wedding']));

    const res = await classifyIntoBoards('user-rag', 'new-wedding', closeWedding);
    expect(res.autoBoard?.id).toBe(shaadiId);
    expect(res.autoBoard?.name).toBe('Shaadi');
    expect(await boards.boardsForItem('new-wedding', 'user-rag')).toContain(shaadiId);
  });

  it('suggests (without auto-adding) a medium-close save (~0.32 distance)', async () => {
    // cos(theta) = 0.68 -> distance = 0.32 (between 0.28 and 0.36)
    const medium = unitVec([0.68, Math.sqrt(1 - 0.68 * 0.68), 0]);
    await db.upsertItem(makeItem('medium-wedding', 'user-rag', medium));

    const res = await classifyIntoBoards('user-rag', 'medium-wedding', medium);
    expect(res.autoBoard).toBeUndefined();
    expect(res.suggestedBoard?.id).toBe(shaadiId);
    expect(await boards.boardsForItem('medium-wedding', 'user-rag')).toEqual([]);
  });

  it('includes tag-matched items in Smart Collections even when entities object is empty', async () => {
    await db.upsertItem(makeItem('pasta-reel', 'user-rag', unitVec([0, 0, 1]), ['recipe', 'italian']));

    const facets = await db.getLibraryFacets('user-rag');
    expect(facets.entities.recipe).toBe(1);

    const recipes = await db.searchItems('', { userId: 'user-rag', entity: 'recipe', status: 'active' });
    expect(recipes.items.map(i => i.id)).toEqual(['pasta-reel']);
  });

  it('suggests matching boards for unboarded saves and skips unrelated ones', async () => {
    const books = await boards.createBoard('user-rag', { name: 'Books', emoji: '📚' });
    // Seed 1 book item inside Books board on an orthogonal axis (index 3)
    const bookSeed = new Array<number>(768).fill(0);
    bookSeed[3] = 1;
    await db.upsertItem(makeItem('book-seed', 'user-rag', bookSeed, ['books']));
    await boards.addToBoard(books.id, 'user-rag', ['book-seed']);

    // Unboarded book reel close to book-seed (cos distance ~ 0.005 <= 0.36)
    const unboardedBook = new Array<number>(768).fill(0);
    unboardedBook[3] = 0.995;
    unboardedBook[4] = 0.1;
    await db.upsertItem(makeItem('new-book-reel', 'user-rag', unboardedBook, ['reading']));

    const suggestions = await suggestBoardsForUnboarded('user-rag');
    expect(suggestions['new-book-reel']?.id).toBe(books.id);
    expect(suggestions['new-book-reel']?.name).toBe('Books');
    expect(suggestions['new-repo']).toBeUndefined();
    expect(suggestions['pasta-reel']).toBeUndefined();
  });
});
