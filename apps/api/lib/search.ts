/**
 * Hybrid search: combines tokenized keyword matching (including items with
 * embedding IS NULL) and BGE vector similarity via Reciprocal Rank Fusion (RRF).
 */

import type { SavedItem } from './types';
import {
  buildFilterConditions,
  getDb,
  ITEM_COLUMNS,
  rowToItem,
  searchItems,
  SEMANTIC_MAX_DISTANCE,
  type SearchFilters,
} from './db.js';

const RRF_K = 60;
const CANDIDATE_LIMIT = 200;

/** Splits a user query into unique lowercase alphanumeric tokens. */
export function tokenizeQuery(query: string): string[] {
  const raw = query
    .toLowerCase()
    .split(/[^a-z0-9]+/i)
    .map(t => t.trim())
    .filter(Boolean);
  return [...new Set(raw)];
}

/** Simple plural/stem variants so "workouts" matches "workout" and vice versa. */
export function tokenVariants(token: string): string[] {
  const variants = new Set([token]);
  if (token.length >= 5 && token.endsWith('ies')) {
    variants.add(token.slice(0, -3) + 'y');
  } else if (token.length >= 5 && token.endsWith('es') && /(sh|ch|x|z|s)es$/.test(token)) {
    variants.add(token.slice(0, -2));
  } else if (token.length >= 4 && token.endsWith('s') && !token.endsWith('ss')) {
    variants.add(token.slice(0, -1));
  }
  return [...variants];
}

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, '\\$&');
}

const SEARCHABLE_COLS = [
  'title',
  'user_note',
  'summary',
  'tags',
  'author_username',
  'author_display_name',
  'url',
];

/**
 * Tokenized keyword search across title, user_note, summary, tags, author, and url.
 * Matches every query token (with plural stemming) even when embedding IS NULL.
 */
export async function keywordCandidates(
  query: string,
  filters: SearchFilters = {},
  maxCandidates = CANDIDATE_LIMIT,
): Promise<SavedItem[]> {
  const tokens = tokenizeQuery(query);
  if (tokens.length === 0) return [];

  const db = getDb();
  const { conditions, args } = buildFilterConditions(filters);

  for (const token of tokens) {
    const variants = tokenVariants(token);
    const perVariant = variants.map(v => {
      const pattern = `%${escapeLike(v)}%`;
      const colClauses = SEARCHABLE_COLS.map(col => {
        args.push(pattern);
        return `LOWER(COALESCE(${col}, '')) LIKE ? ESCAPE '\\'`;
      });
      return `(${colClauses.join(' OR ')})`;
    });
    conditions.push(`(${perVariant.join(' OR ')})`);
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const result = await db.execute({
    sql: `SELECT ${ITEM_COLUMNS} FROM items ${whereClause} ORDER BY saved_at DESC LIMIT ?`,
    args: [...args, maxCandidates],
  });

  return result.rows.map(row => rowToItem(row as Record<string, unknown>));
}

/**
 * Vector similarity candidates within SEMANTIC_MAX_DISTANCE.
 * Returns [] cleanly if vector_distance_cos is unavailable or fails.
 */
export async function vectorCandidates(
  queryEmbedding: Float32Array,
  filters: SearchFilters = {},
  maxCandidates = CANDIDATE_LIMIT,
): Promise<SavedItem[]> {
  const db = getDb();
  const { conditions, args } = buildFilterConditions(filters);
  conditions.unshift('embedding IS NOT NULL');
  const whereClause = `WHERE ${conditions.join(' AND ')}`;

  const queryVector = `[${Array.from(queryEmbedding).join(',')}]`;
  const ranked = `
    SELECT ${ITEM_COLUMNS}, vector_distance_cos(embedding, vector32(?)) AS distance
    FROM items
    ${whereClause}
  `;

  try {
    const result = await db.execute({
      sql: `SELECT * FROM (${ranked}) WHERE distance <= ? ORDER BY distance ASC LIMIT ?`,
      args: [queryVector, ...args, SEMANTIC_MAX_DISTANCE, maxCandidates],
    });
    return result.rows.map(row => rowToItem(row as Record<string, unknown>));
  } catch (e) {
    console.warn('[Search] Vector candidates failed, using keyword results only:', e);
    return [];
  }
}

/**
 * Reciprocal Rank Fusion over keyword and vector result lists.
 * Always preserves every keyword hit (even without embeddings) and every
 * vector-only hit within SEMANTIC_MAX_DISTANCE.
 */
export function reciprocalRankFusion(
  keywordItems: SavedItem[],
  vectorItems: SavedItem[],
  k = RRF_K,
): SavedItem[] {
  const scores = new Map<string, number>();
  const byId = new Map<string, SavedItem>();

  keywordItems.forEach((item, rank) => {
    byId.set(item.id, item);
    scores.set(item.id, (scores.get(item.id) ?? 0) + 1 / (k + rank + 1));
  });

  vectorItems.forEach((item, rank) => {
    if (!byId.has(item.id)) byId.set(item.id, item);
    scores.set(item.id, (scores.get(item.id) ?? 0) + 1 / (k + rank + 1));
  });

  return [...byId.values()].sort((a, b) => (scores.get(b.id) ?? 0) - (scores.get(a.id) ?? 0));
}

/**
 * Unified hybrid search: fuses keyword matches and vector similarity with RRF.
 * Falls back to keyword-only when embedding generation fails.
 */
export async function hybridSearch(
  query: string,
  filters: SearchFilters = {},
  limit = 20,
  offset = 0,
  embedQuery?: (q: string) => Promise<Float32Array>,
): Promise<{ items: SavedItem[]; total: number }> {
  if (!query.trim()) {
    return searchItems('', filters, limit, offset);
  }

  const keywordPromise = keywordCandidates(query, filters, CANDIDATE_LIMIT);
  const embeddingPromise = embedQuery
    ? embedQuery(query).catch(err => {
        console.warn('[Search] Query embedding failed, falling back to keyword:', err);
        return null;
      })
    : Promise.resolve(null);

  const [kwItems, queryEmbedding] = await Promise.all([keywordPromise, embeddingPromise]);
  const vecItems = queryEmbedding ? await vectorCandidates(queryEmbedding, filters, CANDIDATE_LIMIT) : [];

  const fused = reciprocalRankFusion(kwItems, vecItems);
  return {
    items: fused.slice(offset, offset + limit),
    total: fused.length,
  };
}
