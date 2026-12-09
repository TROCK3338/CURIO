import { beforeAll, describe, expect, it, vi } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.TURSO_DATABASE_URL = `file:${join(mkdtempSync(join(tmpdir(), 'curio-import-')), 'test.db')}`;
process.env.TURSO_AUTH_TOKEN = 'test';

vi.mock('../lib/auth.js', () => ({
  requireAuth: vi.fn(async () => 'user-test'),
  setCorsHeaders: vi.fn(),
}));

const db = await import('../lib/db');
const boards = await import('../lib/boards');
const { default: importHandler } = await import('../import');

function mockRes() {
  const res: any = { statusCode: 200, body: null };
  res.status = (code: number) => { res.statusCode = code; return res; };
  res.json = (data: unknown) => { res.body = data; return res; };
  res.send = (data: unknown) => { res.body = data; return res; };
  return res;
}

beforeAll(async () => {
  await db.initializeSchema();
});

describe('bulk import & 1-week triage', () => {
  it('bulk-imports items, canonicalizes URLs, claims legacy saves, and creates boards', async () => {
    const legacyNow = new Date(Date.now() - 10 * 86400_000).toISOString();
    await db.upsertItem({
      id: 'legacy-1',
      userId: 'legacy',
      url: 'https://www.instagram.com/reel/ABC123/',
      platform: 'instagram',
      title: 'Legacy Reel',
      userNote: null,
      summary: null,
      tags: ['instagram'],
      entities: {},
      embedding: null,
      mediaUrl: null,
      thumbnailUrl: null,
      authorUsername: null,
      authorDisplayName: null,
      publishedAt: null,
      savedAt: legacyNow,
      updatedAt: legacyNow,
      enrichmentStatus: 'enriched',
      enrichmentError: null,
    });

    const req: any = {
      method: 'POST',
      query: {},
      headers: {},
      body: {
        createBoards: true,
        items: [
          {
            url: 'https://www.instagram.com/reel/ABC123/?igsh=tracking123',
            boards: ['Wedding'],
          },
          {
            url: 'https://www.instagram.com/reel/XYZ789/?utm_source=ig_web',
            userNote: 'Great decor idea',
            authorUsername: 'decorstudio',
            savedAt: new Date(Date.now() - 14 * 86400_000).toISOString(),
            boards: ['Wedding', 'Inspiration'],
          },
          {
            url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
            title: 'Old unsorted video',
            savedAt: new Date(Date.now() - 9 * 86400_000).toISOString(),
          },
          {
            url: 'https://www.youtube.com/watch?v=fresh123456',
            title: 'Fresh video saved today',
            savedAt: new Date().toISOString(),
          },
        ],
      },
    };
    const res = mockRes();
    await importHandler(req, res);

    expect(res.statusCode).toBe(200);
    expect(res.body.imported).toBe(3);
    expect(res.body.skipped).toBe(1);
    expect(res.body.boardsCreated).toBe(2);

    const userBoards = await boards.listBoards('user-test');
    expect(userBoards.map(b => b.name).sort()).toEqual(['Inspiration', 'Wedding']);
    const weddingBoard = userBoards.find(b => b.name === 'Wedding')!;
    expect(weddingBoard.itemCount).toBe(2);

    // Legacy item was claimed for user-test
    const claimed = await db.getItem('legacy-1', 'user-test');
    expect(claimed).not.toBeNull();
  });

  it('filters 1-week unsorted items for triage and marks them triaged on Keep', async () => {
    const facetsBefore = await db.getLibraryFacets('user-test');
    expect(facetsBefore.triage).toBe(1); // Only 'Old unsorted video' (>7 days, not on any board)

    const triageResults = await db.searchItems('', { userId: 'user-test', triage: true, status: 'active' });
    expect(triageResults.items.map(i => i.title)).toEqual(['Old unsorted video']);

    const id = triageResults.items[0].id;
    expect(await db.markItemTriaged(id, 'user-test')).toBe(true);

    const facetsAfter = await db.getLibraryFacets('user-test');
    expect(facetsAfter.triage).toBe(0);
  });

  it('skips a malformed row and clips over-long fields instead of failing the batch', async () => {
    const req: any = {
      method: 'POST',
      query: {},
      headers: {},
      body: {
        createBoards: true,
        items: [
          { url: 'not a url' },
          { url: 'https://example.com/long', tags: ['x'.repeat(80)], boards: ['B'.repeat(90)], title: 't'.repeat(900) },
        ],
      },
    };
    const res = mockRes();
    await importHandler(req, res);
    expect(res.statusCode).toBe(200);
    expect(res.body.imported).toBe(1);
    expect(res.body.skipped).toBe(1);
  });
});
