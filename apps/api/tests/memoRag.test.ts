import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { generateMemoryClues, mergeRrfItems, parseMemoryClues } from '../lib/memoRag.js';
import type { SavedItem } from '../lib/types.js';

function makeItem(id: string, title = `Item ${id}`): SavedItem {
  return {
    id,
    url: `https://example.com/${id}`,
    platform: 'generic',
    title,
    userNote: null,
    summary: `Summary for ${title}`,
    tags: ['test'],
    entities: {},
    embedding: null,
    mediaUrl: null,
    thumbnailUrl: null,
    authorUsername: null,
    authorDisplayName: null,
    publishedAt: null,
    savedAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    enrichmentStatus: 'enriched',
    enrichmentError: null,
  };
}

describe('parseMemoryClues', () => {
  it('parses a clean JSON array of clues', () => {
    const clues = parseMemoryClues('["cursor mcp setup", "turso vector search", "claude code"]');
    expect(clues).toEqual(['cursor mcp setup', 'turso vector search', 'claude code']);
  });

  it('parses markdown-fenced JSON arrays', () => {
    const raw = '```json\n["react server components", "vite pwa caching"]\n```';
    expect(parseMemoryClues(raw)).toEqual(['react server components', 'vite pwa caching']);
  });

  it('falls back to numbered or bulleted lines', () => {
    const raw = '1. "drizzle orm migrations"\n2. - cloudflare workers ai\n* turso libsql';
    expect(parseMemoryClues(raw)).toEqual([
      'drizzle orm migrations',
      '- cloudflare workers ai',
      'turso libsql',
    ]);
  });

  it('deduplicates case-insensitively, caps length at 140 chars, and limits to 3 clues', () => {
    const longClue = 'a'.repeat(200);
    const raw = JSON.stringify(['Vite PWA', 'vite pwa', longClue, 'third clue', 'fourth clue']);
    const clues = parseMemoryClues(raw);
    expect(clues).toHaveLength(3);
    expect(clues[0]).toBe('Vite PWA');
    expect(clues[1]).toHaveLength(140);
    expect(clues[2]).toBe('third clue');
  });
});

describe('mergeRrfItems', () => {
  it('ranks items appearing across multiple clue lists highest', () => {
    const a = makeItem('a');
    const b = makeItem('b');
    const c = makeItem('c');
    const d = makeItem('d');

    // `b` appears in all 3 lists; `a` appears in 2; `c` and `d` in 1
    const merged = mergeRrfItems(
      [
        [a, b, c],
        [b, d],
        [b, a],
      ],
      4,
    );

    // `b` appears in all 3 lists; `a` in 2; `d` at rank 1 (1/61) beats `c` at rank 2 (1/62)
    expect(merged.map(i => i.id)).toEqual(['b', 'a', 'd', 'c']);
  });

  it('filters out excludeId and respects limit', () => {
    const a = makeItem('a');
    const b = makeItem('b');
    const c = makeItem('c');

    const merged = mergeRrfItems([[a, b, c], [a, c]], 2, 'a');
    expect(merged.map(i => i.id)).toEqual(['c', 'b']);
  });
});

describe('generateMemoryClues', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    process.env.CLOUDFLARE_ACCOUNT_ID = 'test-account';
    process.env.CLOUDFLARE_API_TOKEN = 'test-token';
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    process.env = { ...originalEnv };
  });

  it('calls fast 8B model and returns parsed clues', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        success: true,
        result: {
          response: '["mcp server oauth", "cursor ide integration"]',
        },
      }),
    });
    vi.stubGlobal('fetch', fetchMock);

    const clues = await generateMemoryClues(
      'How does this compare to my other coding tools?',
      'Boards: Dev Tools (4)\n\nRecent saves:\n- [github] curio-mcp: MCP server',
      'MemoRAG',
    );

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0][0])).toContain('llama-3.1-8b-instruct-fp8-fast');
    expect(clues).toEqual(['mcp server oauth', 'cursor ide integration']);
  });

  it('gracefully returns [] when Cloudflare fetch fails', async () => {
    const fetchMock = vi.fn().mockRejectedValue(new Error('network error'));
    vi.stubGlobal('fetch', fetchMock);

    const clues = await generateMemoryClues('Anything about recipes?', 'Recent saves:\n- [instagram] pasta');
    expect(clues).toEqual([]);
  });
});
