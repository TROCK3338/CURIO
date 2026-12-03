import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { askAboutItem, isNotInSaveResponse, NOT_IN_SAVE_SENTINEL } from '../lib/ai.js';
import type { SavedItem } from '../lib/types.js';

function makeItem(overrides: Partial<SavedItem> = {}): SavedItem {
  return {
    id: 'item-1',
    url: 'https://github.com/acme/demo',
    platform: 'github',
    title: 'acme/demo',
    userNote: null,
    summary: 'A CLI tool for fast local builds.',
    tags: ['cli', 'build'],
    entities: {
      repo: {
        name: 'acme/demo',
        whatItDoes: 'Runs incremental builds in parallel.',
        installCmd: 'npm install -g acme-demo',
      },
    },
    embedding: null,
    mediaUrl: null,
    thumbnailUrl: null,
    authorUsername: 'acme',
    authorDisplayName: 'acme',
    publishedAt: null,
    savedAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    enrichmentStatus: 'enriched',
    enrichmentError: null,
    ...overrides,
  };
}

describe('isNotInSaveResponse', () => {
  it('detects exact and whitespace/case variants of [NOT_IN_SAVE]', () => {
    expect(isNotInSaveResponse(NOT_IN_SAVE_SENTINEL)).toBe(true);
    expect(isNotInSaveResponse('  [not_in_save]  ')).toBe(true);
    expect(isNotInSaveResponse('[NOT_IN_SAVE]\nNo info.')).toBe(true);
    expect(isNotInSaveResponse('')).toBe(true);
  });

  it('does not trigger on normal answers', () => {
    expect(isNotInSaveResponse('Run `npm install -g acme-demo` to install it.')).toBe(false);
    expect(isNotInSaveResponse('It compares well with your other CLI save [1].')).toBe(false);
  });
});

describe('askAboutItem (2-tier RAG -> General AI)', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    process.env.CLOUDFLARE_ACCOUNT_ID = 'test-account';
    process.env.CLOUDFLARE_API_TOKEN = 'test-token';
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    process.env = { ...originalEnv };
  });

  it('returns Tier 1 RAG answer with citations and makes 1 LLM call when save covers the question', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        success: true,
        result: {
          response: 'Install it via `npm install -g acme-demo`. It pairs with your Vite plugin save [1].',
        },
      }),
    });
    vi.stubGlobal('fetch', fetchMock);

    const primary = makeItem();
    const related = makeItem({
      id: 'item-2',
      title: 'vite-plugin-fast',
      url: 'https://github.com/acme/vite-plugin-fast',
      summary: 'Speeds up Vite bundling.',
    });

    const res = await askAboutItem('How do I install it and does it relate to anything else?', primary, [related]);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(res.source).toBe('rag');
    expect(res.answer).toContain('npm install -g acme-demo');
    expect(res.citations).toHaveLength(1);
    expect(res.citations[0].itemId).toBe('item-2');
    expect(res.citations[0].marker).toBe(1);
  });

  it('falls back to Tier 2 General AI when Tier 1 returns [NOT_IN_SAVE]', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          success: true,
          result: { response: '[NOT_IN_SAVE]' },
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          success: true,
          result: { response: 'Incremental builds reuse unchanged task outputs to skip redundant work.' },
        }),
      });
    vi.stubGlobal('fetch', fetchMock);

    const res = await askAboutItem('How do incremental builds work in general?', makeItem(), []);

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(res.source).toBe('ai');
    expect(res.answer).toContain('Incremental builds reuse unchanged task outputs');
    expect(res.citations).toEqual([]);
  });
});
