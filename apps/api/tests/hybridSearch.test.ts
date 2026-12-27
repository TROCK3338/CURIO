import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { SavedItem } from '../lib/types';

vi.stubEnv('TURSO_DATABASE_URL', 'file::memory:');
vi.stubEnv('TURSO_AUTH_TOKEN', 'test');
vi.stubEnv('CRON_SECRET', 'test-cron-secret');

const db = await import('../lib/db.js');
const search = await import('../lib/search.js');
const cron = await import('../cron.js');

function makeItem(overrides: Partial<SavedItem> & { id: string }): SavedItem {
  const now = new Date().toISOString();
  return {
    userId: 'user-search',
    url: `https://example.com/${overrides.id}`,
    platform: 'instagram',
    title: null,
    userNote: null,
    summary: null,
    tags: [],
    entities: {},
    embedding: null,
    mediaUrl: null,
    thumbnailUrl: null,
    authorUsername: null,
    authorDisplayName: null,
    publishedAt: null,
    savedAt: now,
    updatedAt: now,
    enrichmentStatus: 'enriched',
    enrichmentError: null,
    ...overrides,
  };
}

describe('hybridSearch & embedding backfill', () => {
  beforeAll(async () => {
    await db.initializeSchema();

    await db.upsertItem(makeItem({
      id: 'kw-no-emb',
      title: '10-Minute Morning Workout',
      summary: 'Quick bodyweight routine',
      tags: ['instagram', 'reels'],
      embedding: null,
      savedAt: '2026-12-20T10:00:00.000Z',
    }));

    await db.upsertItem(makeItem({
      id: 'kw-plural',
      title: 'Home Workouts Without Gear',
      summary: 'Strength circuit for beginners',
      tags: ['gym', 'fitness'],
      embedding: null,
      savedAt: '2026-12-19T10:00:00.000Z',
    }));

    await db.upsertItem(makeItem({
      id: 'kw-note-only',
      title: 'Saved Reel',
      userNote: 'Great abs and yoga workout sequence',
      tags: ['yoga'],
      embedding: null,
      savedAt: '2026-12-18T10:00:00.000Z',
    }));

    await db.upsertItem(makeItem({
      id: 'non-match',
      title: 'Creamy Garlic Pasta Recipe',
      summary: 'Italian dinner in 20 minutes',
      tags: ['recipe', 'cooking'],
      embedding: null,
      savedAt: '2026-12-17T10:00:00.000Z',
    }));
  });

  it('finds items with embedding IS NULL for exact and plural/case queries', async () => {
    const res1 = await search.hybridSearch('workout', { userId: 'user-search', status: 'all' }, 20, 0);
    expect(res1.total).toBe(3);
    expect(res1.items.map(i => i.id)).toEqual(['kw-no-emb', 'kw-plural', 'kw-note-only']);

    const res2 = await search.hybridSearch('WORKOUTS', { userId: 'user-search', status: 'all' }, 20, 0);
    expect(res2.total).toBe(3);
  });

  it('falls back cleanly to keyword results when query embedding fails', async () => {
    const failingEmbed = vi.fn().mockRejectedValue(new Error('Cloudflare 503'));
    const res = await search.hybridSearch('workout', { userId: 'user-search', status: 'all' }, 2, 0, failingEmbed);
    expect(failingEmbed).toHaveBeenCalledWith('workout');
    expect(res.total).toBe(3);
    expect(res.items.length).toBe(2);

    const page2 = await search.hybridSearch('workout', { userId: 'user-search', status: 'all' }, 2, 2, failingEmbed);
    expect(page2.total).toBe(3);
    expect(page2.items.length).toBe(1);
  });

  it('fuses keyword and vector hits via RRF with items in both ranked highest', () => {
    const a = makeItem({ id: 'a', title: 'A' });
    const b = makeItem({ id: 'b', title: 'B' });
    const c = makeItem({ id: 'c', title: 'C' });
    const fused = search.reciprocalRankFusion([a, b], [b, c]);
    expect(fused.map(i => i.id)).toEqual(['b', 'a', 'c']);
  });

  it('broadens workout smart collection to gym and yoga tags', async () => {
    const res = await db.searchItems('', { userId: 'user-search', entity: 'workout', status: 'active' });
    expect(res.items.map(i => i.id).sort()).toEqual(['kw-note-only', 'kw-plural']);
  });

  it('backfills missing embeddings via runEmbeddingBackfill', async () => {
    const fakeVec = new Array(768).fill(0.01);
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(
      () => Promise.resolve(
        new Response(JSON.stringify({ success: true, result: { data: [fakeVec] } }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      ),
    );
    vi.stubEnv('CLOUDFLARE_ACCOUNT_ID', 'acc-test');
    vi.stubEnv('CLOUDFLARE_API_TOKEN', 'tok-test');

    try {
      const before = await db.getItemsMissingEmbeddings(10);
      expect(before.length).toBe(4);

      const result = await cron.runEmbeddingBackfill(Date.now(), 10);
      expect(result.backfilled).toBe(4);
      expect(result.failed).toBe(0);

      const after = await db.getItemsMissingEmbeddings(10);
      expect(after.length).toBe(0);
    } finally {
      fetchSpy.mockRestore();
    }
  });
});
