/**
 * POST /api/chat
 * RAG chat over user's saved items
 */

import type { VercelRequest, VercelResponse } from '@vercel/node';
import { z } from 'zod';
import { requireAuth, setCorsHeaders } from './lib/auth.js';
import { initializeSchema, semanticSearch, getItem } from './lib/db.js';
import { generateEmbedding, chatWithSaves, askAboutItem } from './lib/ai.js';
import { parseGitHubRepo, cleanReadme } from './lib/extractor.js';
import type { ChatResponse, SavedItem } from './lib/types';

const ChatSchema = z.object({
  message: z.string().min(1).max(2000),
  itemId: z.string().min(1).max(120).optional(),
  contextLimit: z.coerce.number().min(1).max(50).default(10),
  filter: z.object({
    platform: z.enum([
      'instagram', 'tiktok', 'x', 'youtube', 'reddit',
      'pinterest', 'linkedin', 'threads', 'bluesky', 'github', 'generic'
    ]).optional(),
    tags: z.array(z.string()).optional(),
    dateFrom: z.string().datetime().optional(),
    dateTo: z.string().datetime().optional(),
  }).optional(),
});

async function fetchGitHubReadmeExcerpt(url: string): Promise<string | undefined> {
  const parsed = parseGitHubRepo(url);
  if (!parsed) return undefined;
  try {
    const headers: Record<string, string> = {
      'User-Agent': 'CURIO/1.0 (+https://curio-omega-tawny.vercel.app)',
      Accept: 'application/vnd.github.raw+json',
    };
    if (process.env.GITHUB_TOKEN) {
      headers['Authorization'] = `Bearer ${process.env.GITHUB_TOKEN}`;
    }
    const res = await fetch(
      `https://api.github.com/repos/${encodeURIComponent(parsed.owner)}/${encodeURIComponent(parsed.repo)}/readme`,
      { headers, signal: AbortSignal.timeout(3000) },
    );
    if (!res.ok) return undefined;
    const raw = await res.text();
    return cleanReadme(raw, 2500) || undefined;
  } catch {
    return undefined;
  }
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  setCorsHeaders(req, res, 'POST, OPTIONS');

  if (req.method === 'OPTIONS') return res.status(200).send('');
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  const userId = await requireAuth(req, res);
  if (!userId) return;

  try {
    await initializeSchema();

    const parseResult = ChatSchema.safeParse(req.body);
    if (!parseResult.success) {
      return res.status(400).json({
        error: 'Invalid request',
        details: parseResult.error.flatten(),
      });
    }

    const { message, itemId, contextLimit, filter } = parseResult.data;

    if (itemId) {
      const item = await getItem(itemId, userId);
      if (!item) {
        return res.status(404).json({ error: 'Item not found' });
      }

      const [relatedItems, extraContent] = await Promise.all([
        (async () => {
          try {
            const vec = item.embedding && item.embedding.length > 0
              ? new Float32Array(item.embedding)
              : await generateEmbedding(message);
            const { items } = await semanticSearch(vec, { userId }, 6, 0);
            return items.filter(r => r.id !== item.id).slice(0, 3);
          } catch {
            return [] as SavedItem[];
          }
        })(),
        item.platform === 'github' ? fetchGitHubReadmeExcerpt(item.url) : Promise.resolve(undefined),
      ]);

      const result = await askAboutItem(message, item, relatedItems, extraContent);

      return res.status(200).json({
        answer: result.answer,
        citations: result.citations,
        relatedItems: relatedItems.map(({ embedding, ...rest }) => rest),
        source: result.source,
      } as ChatResponse);
    }

    // Find relevant items using semantic search scoped to this user
    const queryEmbedding = await generateEmbedding(message);
    const { items } = await semanticSearch(queryEmbedding, { ...(filter || {}), userId }, contextLimit * 2, 0, message);

    let relevantItems: SavedItem[] = items;
    if (items.length > 0) {
      relevantItems = items.slice(0, contextLimit);
    }

    const result = await chatWithSaves(message, relevantItems, contextLimit);

    return res.status(200).json({
      answer: result.answer,
      citations: result.citations,
      relatedItems: relevantItems.map(({ embedding, ...item }) => item),
      source: 'rag',
    } as ChatResponse);

  } catch (error) {
    console.error('[Chat] Error:', error);
    return res.status(500).json({
      error: error instanceof Error ? error.message : 'Internal server error',
    });
  }
}
