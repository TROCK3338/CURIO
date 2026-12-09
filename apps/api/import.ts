/**
 * POST /api/import
 *   default        - bulk insert saves from Instagram, TikTok, X, YouTube, Browser bookmarks, or CURIO JSON
 *   ?action=work   - enrich a small batch of the user's pending saves (client pump)
 */

import type { VercelRequest, VercelResponse } from '@vercel/node';
import { z } from 'zod';
import { requireAuth, setCorsHeaders } from './lib/auth.js';
import {
  countPendingEnrichment,
  getDb,
  getUserItemsToEnrich,
  initializeSchema,
  upsertItem,
} from './lib/db.js';
import { addToBoard, createBoard, listBoards } from './lib/boards.js';
import { enrichItem } from './lib/enrich.js';
import { buildCanonicalUrl, detectPlatform, extractShortcode } from './lib/extractor.js';
import type { ExtractedEntities, Platform } from './lib/types';

const TIME_BUDGET_MS = 20_000;

/** Over-long text is clipped instead of failing the whole 250-item batch. */
const clipped = (max: number) => z.string().transform(v => v.slice(0, max));
const clippedList = (maxLen: number, maxItems: number, lower = false) =>
  z.array(z.unknown()).transform(arr =>
    [...new Set(
      arr
        .filter((v): v is string => typeof v === 'string')
        .map(v => (lower ? v.trim().toLowerCase() : v.trim()).slice(0, maxLen).trim())
        .filter(Boolean),
    )].slice(0, maxItems),
  );

const ImportItemSchema = z.object({
  url: z.string().trim().url(),
  title: clipped(500).nullable().optional(),
  userNote: clipped(10_000).nullable().optional(),
  summary: clipped(5_000).nullable().optional(),
  tags: clippedList(40, 30, true).optional(),
  entities: z.record(z.unknown()).optional(),
  authorUsername: clipped(120).nullable().optional(),
  authorDisplayName: clipped(200).nullable().optional(),
  thumbnailUrl: z.string().max(2000).nullable().optional().catch(null),
  mediaUrl: z.string().max(2000).nullable().optional().catch(null),
  savedAt: z.string().optional().catch(undefined),
  boards: clippedList(60, 10).optional(),
});

/** One malformed entry (bad URL etc.) is skipped, not the whole batch. */
const BulkImportSchema = z.object({
  items: z
    .array(z.unknown())
    .min(1)
    .max(500)
    .transform(arr => {
      const valid: Array<z.infer<typeof ImportItemSchema>> = [];
      for (const raw of arr) {
        const r = ImportItemSchema.safeParse(raw);
        if (r.success) valid.push(r.data);
      }
      return { valid, invalid: arr.length - valid.length };
    }),
  createBoards: z.boolean().default(true),
});

const WorkSchema = z.object({
  limit: z.coerce.number().int().min(1).max(5).default(3),
});

function safeIsoDate(raw: string | undefined, fallback: string): string {
  if (!raw) return fallback;
  const d = new Date(raw);
  return Number.isNaN(d.getTime()) ? fallback : d.toISOString();
}

function canonicalize(rawUrl: string): { url: string; platform: Platform } | null {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    const normalized = parsed.toString();
    const platform = detectPlatform(normalized);
    const shortcode = extractShortcode(normalized, platform);
    const url = shortcode ? buildCanonicalUrl(platform, shortcode) : normalized;
    return { url, platform };
  } catch {
    return null;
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

    if (req.query.action === 'work') {
      const parsed = WorkSchema.safeParse(req.body ?? {});
      const limit = parsed.success ? parsed.data.limit : 3;
      return res.status(200).json(await runWorkBatch(userId, limit));
    }

    const parsed = BulkImportSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'Invalid import payload', details: parsed.error.flatten() });
    }

    return res.status(200).json(await runBulkImport(userId, parsed.data));
  } catch (error) {
    console.error('[Import] Error:', error);
    return res.status(500).json({
      error: error instanceof Error ? error.message : 'Internal server error',
    });
  }
}

async function runBulkImport(userId: string, payload: z.infer<typeof BulkImportSchema>) {
  const db = getDb();
  const now = new Date().toISOString();

  // Canonicalize and deduplicate within the incoming batch, merging board memberships
  interface NormalizedEntry {
    url: string;
    platform: Platform;
    title: string | null;
    userNote: string | null;
    summary: string | null;
    tags: string[];
    entities: ExtractedEntities;
    authorUsername: string | null;
    authorDisplayName: string | null;
    thumbnailUrl: string | null;
    mediaUrl: string | null;
    savedAt: string;
    boards: Set<string>;
  }

  const byUrl = new Map<string, NormalizedEntry>();
  for (const raw of payload.items.valid) {
    const canon = canonicalize(raw.url);
    if (!canon) continue;

    const existing = byUrl.get(canon.url);
    if (existing) {
      for (const b of raw.boards ?? []) existing.boards.add(b);
      if (!existing.title && raw.title) existing.title = raw.title;
      if (!existing.userNote && raw.userNote) existing.userNote = raw.userNote;
      if (!existing.authorUsername && raw.authorUsername) existing.authorUsername = raw.authorUsername;
      continue;
    }

    const tags = [...new Set([...(raw.tags ?? []), canon.platform].map(t => t.trim().toLowerCase()).filter(Boolean))];
    byUrl.set(canon.url, {
      url: canon.url,
      platform: canon.platform,
      title: raw.title?.trim() || null,
      userNote: raw.userNote?.trim() || null,
      summary: raw.summary?.trim() || null,
      tags,
      entities: (raw.entities ?? {}) as ExtractedEntities,
      authorUsername: raw.authorUsername?.trim() || null,
      authorDisplayName: raw.authorDisplayName?.trim() || null,
      thumbnailUrl: raw.thumbnailUrl?.trim() || null,
      mediaUrl: raw.mediaUrl?.trim() || null,
      savedAt: safeIsoDate(raw.savedAt, now),
      boards: new Set(raw.boards ?? []),
    });
  }

  const entries = [...byUrl.values()];
  if (entries.length === 0) {
    return { imported: 0, skipped: payload.items.invalid, boardsCreated: 0, pendingCount: await countPendingEnrichment(userId) };
  }

  // Look up existing items in chunks of 200
  const existingByUrl = new Map<string, { id: string; userId: string }>();
  for (let i = 0; i < entries.length; i += 200) {
    const chunk = entries.slice(i, i + 200).map(e => e.url);
    const found = await db.execute({
      sql: `SELECT id, url, user_id FROM items
            WHERE (user_id = ? OR user_id = 'legacy') AND url IN (${chunk.map(() => '?').join(',')})`,
      args: [userId, ...chunk],
    });
    for (const row of found.rows) {
      const url = String(row.url);
      const rowUserId = String(row.user_id);
      if (!existingByUrl.has(url) || rowUserId === userId) {
        existingByUrl.set(url, { id: String(row.id), userId: rowUserId });
      }
    }
  }

  let imported = 0;
  let skipped = payload.items.invalid;
  const boardToItemIds = new Map<string, string[]>();

  const toInsert: Array<NormalizedEntry & { id: string }> = [];
  const legacyToClaim: string[] = [];

  for (const entry of entries) {
    const match = existingByUrl.get(entry.url);
    let itemId: string;
    if (match) {
      itemId = match.id;
      skipped++;
      if (match.userId === 'legacy') legacyToClaim.push(itemId);
    } else {
      itemId = crypto.randomUUID();
      toInsert.push({ ...entry, id: itemId });
      imported++;
    }

    for (const boardName of entry.boards) {
      const list = boardToItemIds.get(boardName) ?? [];
      list.push(itemId);
      boardToItemIds.set(boardName, list);
    }
  }

  // Claim any legacy items
  for (let i = 0; i < legacyToClaim.length; i += 200) {
    const chunk = legacyToClaim.slice(i, i + 200);
    await db.execute({
      sql: `UPDATE items SET user_id = ? WHERE id IN (${chunk.map(() => '?').join(',')})`,
      args: [userId, ...chunk],
    });
  }

  // Batch insert new pending items
  for (let i = 0; i < toInsert.length; i += 50) {
    const chunk = toInsert.slice(i, i + 50);
    await db.batch(
      chunk.map(item => ({
        sql: `INSERT OR IGNORE INTO items (
                id, user_id, url, platform, title, user_note, summary, tags, entities,
                embedding, media_url, thumbnail_url, author_username, author_display_name,
                published_at, saved_at, updated_at, enrichment_status, enrichment_error, enrichment_attempts
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, NULL, ?, ?, 'pending', NULL, 0)`,
        args: [
          item.id,
          userId,
          item.url,
          item.platform,
          item.title,
          item.userNote,
          item.summary,
          JSON.stringify(item.tags),
          JSON.stringify(item.entities),
          item.mediaUrl,
          item.thumbnailUrl,
          item.authorUsername,
          item.authorDisplayName,
          item.savedAt,
          now,
        ],
      })),
      'write',
    );
  }

  // Create boards and attach items
  let boardsCreated = 0;
  if (payload.createBoards && boardToItemIds.size > 0) {
    const existingBoards = await listBoards(userId);
    const boardByName = new Map(existingBoards.map(b => [b.name.toLowerCase(), b.id]));

    for (const [name, itemIds] of boardToItemIds.entries()) {
      let boardId = boardByName.get(name.toLowerCase());
      if (!boardId) {
        const created = await createBoard(userId, { name });
        boardId = created.id;
        boardByName.set(name.toLowerCase(), boardId);
        boardsCreated++;
      }
      await addToBoard(boardId, userId, itemIds);
    }
  }

  return {
    imported,
    skipped,
    boardsCreated,
    pendingCount: await countPendingEnrichment(userId),
  };
}

async function runWorkBatch(userId: string, limit: number) {
  const started = Date.now();
  const pending = await getUserItemsToEnrich(userId, limit);

  let processed = 0;
  let enriched = 0;
  for (const item of pending) {
    if (Date.now() - started > TIME_BUDGET_MS) break;
    processed++;
    try {
      const updated = await enrichItem({
        id: item.id,
        userId,
        url: item.url,
        platform: item.platform,
        sharedTitle: item.title,
        sharedText: '',
        userNote: item.userNote,
        savedAt: item.savedAt,
        previousAttempts: item.enrichmentAttempts ?? 0,
      });
      if (!updated.authorUsername && item.authorUsername) {
        updated.authorUsername = item.authorUsername;
      }
      if (!updated.authorDisplayName && item.authorDisplayName) {
        updated.authorDisplayName = item.authorDisplayName;
      }
      await upsertItem(updated);
      if (updated.enrichmentStatus === 'enriched') enriched++;
    } catch (error) {
      console.error(`[Import] Work failed for item ${item.id}:`, error);
      // Count the failure so a repeatedly-throwing item drops out of the queue
      // (getUserItemsToEnrich skips attempts >= 3) instead of looping forever.
      await getDb()
        .execute({
          sql: `UPDATE items SET enrichment_attempts = COALESCE(enrichment_attempts, 0) + 1 WHERE id = ? AND user_id = ?`,
          args: [item.id, userId],
        })
        .catch(() => {});
    }
  }

  return {
    processed,
    enriched,
    remaining: await countPendingEnrichment(userId),
  };
}
