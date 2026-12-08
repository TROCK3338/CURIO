/**
 * MemoRAG Dual-System Clue-Guided Memory Retrieval (Serverless Edition)
 *
 * Inspired by BAAI's MemoRAG (https://github.com/qhjqhj00/MemoRAG):
 *  - System 1 (Memory Model): Llama 3.1 8B reads a compact Global Memory digest
 *    of the user's boards + recent saves and generates 2–3 targeted retrieval
 *    clues to bridge vague, holistic, or cross-library questions.
 *  - Hybrid Evidence Retrieval: Embeds the original question + generated clues
 *    in parallel, queries Turso vector+keyword search, and merges evidence via
 *    Reciprocal Rank Fusion (RRF).
 *  - System 2 (Generation Model): Llama 3.3 70B synthesizes the final cited
 *    answer from the RRF-merged evidence (in chat.ts / ai.ts).
 */

import { generateEmbedding, generateFastText } from './ai.js';
import { getDb, semanticSearch, type SearchFilters } from './db.js';
import type { SavedItem } from './types';

const MAX_DIGEST_CHARS = 3400;
const MIN_ITEMS_FOR_MEMORAG = 4;
const MAX_CLUE_CHARS = 140;
const MAX_CLUES = 3;
const RRF_K = 60;

function parseTags(raw: unknown): string[] {
  if (typeof raw !== 'string' || !raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((t): t is string => typeof t === 'string') : [];
  } catch {
    return [];
  }
}

async function fetchGlobalMemory(
  userId: string,
  maxItems = 60,
): Promise<{ digest: string; itemCount: number }> {
  const db = getDb();
  const [boardsRes, itemsRes] = await Promise.all([
    db.execute({
      sql: `SELECT b.name, COUNT(bi.item_id) AS item_count
            FROM boards b
            JOIN board_members m ON m.board_id = b.id AND m.user_id = ?
            LEFT JOIN board_items bi ON bi.board_id = b.id
            GROUP BY b.id
            ORDER BY b.updated_at DESC
            LIMIT 20`,
      args: [userId],
    }),
    db.execute({
      sql: `SELECT id, title, platform, summary, tags
            FROM items
            WHERE user_id = ? AND deleted_at IS NULL
            ORDER BY saved_at DESC
            LIMIT ?`,
      args: [userId, maxItems],
    }),
  ]);

  const itemCount = itemsRes.rows.length;
  if (itemCount === 0) return { digest: '', itemCount: 0 };

  const sections: string[] = [];
  if (boardsRes.rows.length > 0) {
    const boardSummary = boardsRes.rows
      .map(r => `${String(r.name)} (${Number(r.item_count ?? 0)})`)
      .join(', ');
    sections.push(`Boards: ${boardSummary}`);
  }

  let budget = MAX_DIGEST_CHARS - (sections[0]?.length ?? 0) - 20;
  const lines: string[] = [];
  for (const r of itemsRes.rows) {
    const title = String(r.title || 'Untitled').replace(/\s+/g, ' ').trim().slice(0, 60);
    const platform = String(r.platform || 'generic');
    const summary = String(r.summary || '').replace(/\s+/g, ' ').trim().slice(0, 90);
    const tags = parseTags(r.tags).slice(0, 3).join(',');
    const line = `- [${platform}] ${title}${summary ? `: ${summary}` : ''}${tags ? ` #${tags}` : ''}`;
    if (line.length + 1 > budget) break;
    lines.push(line);
    budget -= line.length + 1;
  }

  if (lines.length > 0) {
    sections.push(`Recent saves:\n${lines.join('\n')}`);
  }

  return { digest: sections.join('\n\n'), itemCount };
}

/**
 * Queries the user's boards and up to `maxItems` recent active saves and
 * compresses them into a compact macro-level Global Memory string (~2500-3500 chars).
 */
export async function buildGlobalMemoryDigest(userId: string, maxItems = 60): Promise<string> {
  const { digest } = await fetchGlobalMemory(userId, maxItems);
  return digest;
}

/**
 * Parses a JSON array or bulleted/numbered list from the System 1 Memory Model
 * into 1–3 clean, deduplicated search clues (capped at 140 chars each).
 */
export function parseMemoryClues(raw: string): string[] {
  const cleaned = raw
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  if (!cleaned) return [];

  let candidates: string[] = [];

  const arrayMatch = cleaned.match(/\[[\s\S]*\]/);
  if (arrayMatch) {
    try {
      const parsed = JSON.parse(arrayMatch[0]);
      if (Array.isArray(parsed)) {
        candidates = parsed.filter((c): c is string => typeof c === 'string');
      }
    } catch {
      // Fall through to line-based parsing
    }
  }

  if (candidates.length === 0) {
    candidates = cleaned
      .split(/\r?\n/)
      .map(line =>
        line
          .trim()
          .replace(/^(?:[-*•]+|\d+[.)])\s+/, '')
          .replace(/^["'`]+|["'`,]+$/g, '')
          .trim(),
      )
      .filter(line => line.length > 0 && !/^(?:here are|clues?:|search queries?:)/i.test(line));
  }

  const seen = new Set<string>();
  const clues: string[] = [];
  for (const item of candidates) {
    const normalized = item.replace(/\s+/g, ' ').trim().slice(0, MAX_CLUE_CHARS);
    if (normalized.length < 2) continue;
    const key = normalized.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    clues.push(normalized);
    if (clues.length >= MAX_CLUES) break;
  }

  return clues;
}

/**
 * System 1 (Memory Model): Generates 2–3 targeted retrieval clues from the
 * Global Memory digest to bridge vague, holistic, or comparative questions.
 */
export async function generateMemoryClues(
  question: string,
  memoryDigest: string,
  focusTitle?: string,
): Promise<string[]> {
  if (!memoryDigest.trim()) return [];

  const focusLine = focusTitle ? `\nCurrent save being viewed: ${focusTitle}\n` : '';
  const prompt = `You are a fast MemoRAG System-1 Memory Model. Given a user's compact library memory and their question, produce 2 to 3 targeted search clues (specific saved item titles, tools, concepts, topics, or draft answer cues grounded in the memory) that will retrieve the most relevant saves.

GLOBAL MEMORY:
${memoryDigest}
${focusLine}
USER QUESTION: ${question}

Return ONLY a JSON array of 2 to 3 short search clue strings (each under 120 characters). Example: ["nextjs auth library", "turso sqlite vector search"]`;

  try {
    const raw = await generateFastText(prompt, { maxTokens: 180, temperature: 0.2 });
    return parseMemoryClues(raw);
  } catch (err) {
    console.warn('[MemoRAG] Clue generation failed, falling back to direct search:', err instanceof Error ? err.message : err);
    return [];
  }
}

/**
 * Reciprocal Rank Fusion (RRF): merges multiple ranked evidence lists into a
 * deduplicated top-`limit` list (`score += 1 / (60 + rank)`).
 */
export function mergeRrfItems(lists: SavedItem[][], limit: number, excludeId?: string): SavedItem[] {
  const scores = new Map<string, number>();
  const byId = new Map<string, SavedItem>();

  for (const list of lists) {
    for (let rank = 0; rank < list.length; rank++) {
      const item = list[rank];
      if (!item || (excludeId && item.id === excludeId)) continue;
      if (!byId.has(item.id)) byId.set(item.id, item);
      scores.set(item.id, (scores.get(item.id) ?? 0) + 1 / (RRF_K + rank));
    }
  }

  return [...scores.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([id]) => byId.get(id)!)
    .filter(Boolean);
}

/**
 * End-to-end MemoRAG retrieval:
 *  1. Builds Global Memory digest (if user has >= 4 saves) and generates 2–3 clues via System 1.
 *  2. Embeds original question + up to 2 clues in parallel.
 *  3. Runs hybrid semanticSearch for each in parallel and merges with RRF.
 *  4. Falls back cleanly to standard single-query semanticSearch when library is small or clues fail.
 */
export async function memoRagRetrieve(
  userId: string,
  question: string,
  opts: { filter?: SearchFilters; limit: number; excludeId?: string; focusTitle?: string },
): Promise<{ items: SavedItem[]; clues: string[] }> {
  const searchFilter: SearchFilters = {
    ...(opts.filter || {}),
    userId,
    ...(opts.excludeId ? { excludeId: opts.excludeId } : {}),
  };
  const perQueryLimit = Math.max(opts.limit * 2, 8);

  const [{ digest, itemCount }, baseEmbedding] = await Promise.all([
    fetchGlobalMemory(userId).catch(() => ({ digest: '', itemCount: 0 })),
    generateEmbedding(question),
  ]);

  if (itemCount < MIN_ITEMS_FOR_MEMORAG || !digest) {
    const { items } = await semanticSearch(baseEmbedding, searchFilter, perQueryLimit, 0, question);
    const filtered = opts.excludeId ? items.filter(i => i.id !== opts.excludeId) : items;
    return { items: filtered.slice(0, opts.limit), clues: [] };
  }

  const clues = await generateMemoryClues(question, digest, opts.focusTitle);
  const activeClues = clues
    .filter(c => c.toLowerCase() !== question.trim().toLowerCase())
    .slice(0, 2);

  if (activeClues.length === 0) {
    const { items } = await semanticSearch(baseEmbedding, searchFilter, perQueryLimit, 0, question);
    const filtered = opts.excludeId ? items.filter(i => i.id !== opts.excludeId) : items;
    return { items: filtered.slice(0, opts.limit), clues: [] };
  }

  const clueEmbeddingResults = await Promise.allSettled(
    activeClues.map(clue => generateEmbedding(clue)),
  );

  const queryJobs: Array<{ query: string; embedding: Float32Array }> = [
    { query: question, embedding: baseEmbedding },
  ];
  for (let i = 0; i < activeClues.length; i++) {
    const res = clueEmbeddingResults[i];
    if (res.status === 'fulfilled') {
      queryJobs.push({ query: activeClues[i], embedding: res.value });
    }
  }

  const searchResults = await Promise.allSettled(
    queryJobs.map(job => semanticSearch(job.embedding, searchFilter, perQueryLimit, 0, job.query)),
  );

  const lists: SavedItem[][] = [];
  for (const res of searchResults) {
    if (res.status === 'fulfilled' && res.value.items.length > 0) {
      lists.push(res.value.items);
    }
  }

  return {
    items: mergeRrfItems(lists, opts.limit, opts.excludeId),
    clues,
  };
}
