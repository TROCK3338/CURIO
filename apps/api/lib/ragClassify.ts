/**
 * RAG Nearest-Neighbor Board Classification
 *
 * Uses the embedding already generated on save to find the closest items in the
 * user's library. If those neighbors strongly belong to an existing Board (above
 * strict cosine-distance thresholds), CURIO either auto-adds or suggests that board.
 * Unrelated items (e.g. a GitHub repo vs. a "Shaadi" board) are never matched.
 */

import { getDb } from './db.js';
import { addToBoard } from './boards.js';

export const AUTO_ADD_MAX_DISTANCE = 0.28;
export const SUGGEST_MAX_DISTANCE = 0.36;
export const MIN_BOARD_ITEMS_FOR_AUTO = 3;

export interface BoardMatch {
  id: string;
  name: string;
  emoji: string | null;
  distance: number;
  matches: number;
}

export interface RagClassification {
  autoBoard?: BoardMatch;
  suggestedBoard?: BoardMatch;
}

function cosineDistance(a: ArrayLike<number>, b: ArrayLike<number>): number {
  const len = Math.min(a.length, b.length);
  if (len === 0) return 1;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < len; i++) {
    const x = a[i];
    const y = b[i];
    dot += x * y;
    normA += x * x;
    normB += y * y;
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  if (denom === 0) return 1;
  return 1 - dot / denom;
}

async function findNearestNeighbors(
  userId: string,
  itemId: string,
  embedding: number[] | Float32Array,
): Promise<Array<{ id: string; distance: number }>> {
  const db = getDb();
  const queryVector = `[${Array.from(embedding).join(',')}]`;

  try {
    const res = await db.execute({
      sql: `SELECT id, vector_distance_cos(embedding, vector32(?)) AS distance
            FROM items
            WHERE user_id = ? AND id != ? AND embedding IS NOT NULL AND deleted_at IS NULL
            ORDER BY distance ASC
            LIMIT 8`,
      args: [queryVector, userId, itemId],
    });
    return res.rows
      .map(r => ({ id: String(r.id), distance: Number(r.distance) }))
      .filter(r => Number.isFinite(r.distance) && r.distance <= SUGGEST_MAX_DISTANCE);
  } catch {
    // Fallback for local SQLite (tests) where vector_distance_cos is not installed
    const res = await db.execute({
      sql: `SELECT id, embedding FROM items
            WHERE user_id = ? AND id != ? AND embedding IS NOT NULL AND deleted_at IS NULL
            ORDER BY saved_at DESC LIMIT 200`,
      args: [userId, itemId],
    });
    return res.rows
      .map(r => {
        const buf = r.embedding as ArrayBuffer;
        const vec = new Float32Array(buf);
        return { id: String(r.id), distance: cosineDistance(embedding, vec) };
      })
      .filter(r => Number.isFinite(r.distance) && r.distance <= SUGGEST_MAX_DISTANCE)
      .sort((a, b) => a.distance - b.distance)
      .slice(0, 8);
  }
}

export async function classifyIntoBoards(
  userId: string,
  itemId: string,
  embedding: number[] | Float32Array,
): Promise<RagClassification> {
  const neighbors = await findNearestNeighbors(userId, itemId, embedding);
  if (neighbors.length === 0) return {};

  const db = getDb();
  const distById = new Map(neighbors.map(n => [n.id, n.distance]));
  const ids = neighbors.map(n => n.id);

  const rows = await db.execute({
    sql: `SELECT bi.item_id, b.id AS board_id, b.name, b.emoji,
            (SELECT COUNT(*) FROM board_items bi2
             JOIN items i2 ON i2.id = bi2.item_id AND i2.deleted_at IS NULL
             WHERE bi2.board_id = b.id) AS board_size
          FROM board_items bi
          JOIN boards b ON b.id = bi.board_id
          JOIN board_members m ON m.board_id = b.id AND m.user_id = ?
          WHERE bi.item_id IN (${ids.map(() => '?').join(',')})`,
    args: [userId, ...ids],
  });

  if (rows.rows.length === 0) return {};

  interface Agg {
    id: string;
    name: string;
    emoji: string | null;
    boardSize: number;
    distances: number[];
  }
  const byBoard = new Map<string, Agg>();
  for (const r of rows.rows) {
    const boardId = String(r.board_id);
    const dist = distById.get(String(r.item_id));
    if (dist === undefined) continue;
    let agg = byBoard.get(boardId);
    if (!agg) {
      agg = {
        id: boardId,
        name: String(r.name),
        emoji: (r.emoji as string | null) ?? null,
        boardSize: Number(r.board_size ?? 0),
        distances: [],
      };
      byBoard.set(boardId, agg);
    }
    agg.distances.push(dist);
  }

  const ranked = [...byBoard.values()]
    .map(b => {
      const sum = b.distances.reduce((a, c) => a + c, 0);
      const avg = sum / b.distances.length;
      const min = Math.min(...b.distances);
      return { ...b, matches: b.distances.length, avgDistance: avg, bestDistance: min };
    })
    .sort((a, b) => b.matches - a.matches || a.avgDistance - b.avgDistance);

  const top = ranked[0];
  if (!top) return {};

  const shareOfNeighbors = top.matches / neighbors.length;
  if (
    top.boardSize >= MIN_BOARD_ITEMS_FOR_AUTO &&
    top.matches >= 2 &&
    top.avgDistance <= AUTO_ADD_MAX_DISTANCE &&
    shareOfNeighbors >= 0.5
  ) {
    await addToBoard(top.id, userId, [itemId]);
    return {
      autoBoard: {
        id: top.id,
        name: top.name,
        emoji: top.emoji,
        distance: top.avgDistance,
        matches: top.matches,
      },
    };
  }

  if (top.matches >= 1 && top.bestDistance <= SUGGEST_MAX_DISTANCE) {
    return {
      suggestedBoard: {
        id: top.id,
        name: top.name,
        emoji: top.emoji,
        distance: top.bestDistance,
        matches: top.matches,
      },
    };
  }

  return {};
}

export interface BoardSuggestion {
  id: string;
  name: string;
  emoji: string | null;
  distance: number;
}

function blobToFloat32(raw: unknown): Float32Array | null {
  if (!raw) return null;
  if (raw instanceof ArrayBuffer) {
    return new Float32Array(raw);
  }
  if (ArrayBuffer.isView(raw)) {
    return new Float32Array(raw.buffer, raw.byteOffset, Math.floor(raw.byteLength / 4));
  }
  return null;
}

/**
 * Computes 1-click board suggestions for recent active unboarded saves in the
 * user's All feed by comparing their embeddings against existing boarded items.
 */
const MAX_VECTORS_PER_BOARD = 30;

export async function suggestBoardsForUnboarded(
  userId: string,
  limit = 40,
): Promise<Record<string, BoardSuggestion>> {
  const db = getDb();

  const boardedRes = await db.execute({
    // Only each board's most recent items: enough signal, bounded transfer and CPU
    sql: `SELECT board_id, name, emoji, embedding FROM (
            SELECT b.id AS board_id, b.name, b.emoji, i.embedding,
                   ROW_NUMBER() OVER (PARTITION BY b.id ORDER BY bi.added_at DESC) AS rn
            FROM board_items bi
            JOIN boards b ON b.id = bi.board_id
            JOIN board_members m ON m.board_id = b.id AND m.user_id = ?
            JOIN items i ON i.id = bi.item_id
            WHERE i.embedding IS NOT NULL AND i.deleted_at IS NULL
          ) WHERE rn <= ?`,
    args: [userId, MAX_VECTORS_PER_BOARD],
  });

  if (boardedRes.rows.length === 0) return {};

  interface BoardVectors {
    id: string;
    name: string;
    emoji: string | null;
    vectors: Float32Array[];
  }

  const boards = new Map<string, BoardVectors>();
  for (const r of boardedRes.rows) {
    const vec = blobToFloat32(r.embedding);
    if (!vec || vec.length === 0) continue;
    const boardId = String(r.board_id);
    let entry = boards.get(boardId);
    if (!entry) {
      entry = {
        id: boardId,
        name: String(r.name),
        emoji: (r.emoji as string | null) ?? null,
        vectors: [],
      };
      boards.set(boardId, entry);
    }
    entry.vectors.push(vec);
  }

  if (boards.size === 0) return {};

  const unboardedRes = await db.execute({
    sql: `SELECT id, embedding FROM items
          WHERE user_id = ? AND embedding IS NOT NULL AND deleted_at IS NULL AND done_at IS NULL
            AND NOT EXISTS (SELECT 1 FROM board_items bi WHERE bi.item_id = items.id)
          ORDER BY saved_at DESC
          LIMIT ?`,
    args: [userId, limit],
  });

  const suggestions: Record<string, BoardSuggestion> = {};
  for (const r of unboardedRes.rows) {
    const vec = blobToFloat32(r.embedding);
    if (!vec || vec.length === 0) continue;

    let best: BoardSuggestion | null = null;
    for (const board of boards.values()) {
      for (const bVec of board.vectors) {
        const dist = cosineDistance(vec, bVec);
        if (dist <= SUGGEST_MAX_DISTANCE && (!best || dist < best.distance)) {
          best = { id: board.id, name: board.name, emoji: board.emoji, distance: dist };
        }
      }
    }

    if (best) {
      suggestions[String(r.id)] = best;
    }
  }

  return suggestions;
}
