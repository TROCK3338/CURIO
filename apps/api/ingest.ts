/**
 * POST /api/ingest
 * Receives shared content from PWA, processes with AI, stores in Turso
 */

import type { VercelRequest, VercelResponse } from '@vercel/node';
import { z } from 'zod';
import { requireAuth, setCorsHeaders } from './lib/auth.js';
import { getDb, initializeSchema, rowToItem, upsertItem } from './lib/db.js';
import { enrichItem } from './lib/enrich.js';
import { classifyIntoBoards, type RagClassification } from './lib/ragClassify.js';
import { detectPlatform, extractShortcode, buildCanonicalUrl } from './lib/extractor.js';
import { normalizeUrlForDedup } from './lib/dedup.js';
import { checkQuota, getMonthlyUsage, getUserPlan, incrementMonthlyUsage } from './lib/billing.js';
import type { IngestResponse, SavedItem } from './lib/types';

// ============================================
// Request Validation
// ============================================

const IngestSchema = z.object({
  url: z.string().trim().url(),
  title: z.string().optional(),
  text: z.string().optional(),
  userNote: z.string().optional(),
});

/** One-line text for the iOS Shortcut's "Show Notification" step. */
function notificationText(prefix: string, title: string | null, platform: string): string {
  const clean = (title ?? '')
    .replace(/^.+?\s+on\s+Instagram:?\s*/i, '')
    .replace(/^["\u201c]|["\u201d]$/g, '')
    .trim();
  const label = clean || `${platform === 'generic' ? 'Link' : platform.charAt(0).toUpperCase() + platform.slice(1)} saved`;
  return `${prefix} \u2713 ${label.length > 80 ? `${label.slice(0, 77)}\u2026` : label}`;
}

// ============================================
// Handler
// ============================================

export default async function handler(req: VercelRequest, res: VercelResponse) {
  setCorsHeaders(req, res, 'POST, OPTIONS');

  // CORS preflight
  if (req.method === 'OPTIONS') {
    return res.status(200).send('');
  }

  if (req.method !== 'POST') {
    return res.status(405).json({ success: false, error: 'Method not allowed' });
  }

  // The iOS Shortcut saves with a personal save key instead of a browser session
  const userId = await requireAuth(req, res, { allowSaveKey: true });
  if (!userId) return;

  try {
    // Initialize DB schema on first request (idempotent)
    await initializeSchema();

    // Validate request
    const parseResult = IngestSchema.safeParse(req.body);
    if (!parseResult.success) {
      return res.status(400).json({
        success: false,
        error: 'Invalid request',
        details: parseResult.error.flatten(),
      });
    }

    const { title, text, userNote } = parseResult.data;
    let url: string;
    try {
      const parsedUrl = new URL(parseResult.data.url);
      if (parsedUrl.protocol !== 'https:' && parsedUrl.protocol !== 'http:') {
        throw new Error('Only HTTP and HTTPS links can be saved');
      }
      url = parsedUrl.toString();
    } catch (error) {
      return res.status(400).json({
        success: false,
        error: error instanceof Error ? error.message : 'Invalid URL',
      });
    }

    // Detect platform and canonicalize URL (strip tracking params like ?igsh=...)
    const platform = detectPlatform(url);
    const shortcode = extractShortcode(url, platform);
    const canonicalUrl = shortcode ? buildCanonicalUrl(platform, shortcode) : url;
    const normalizedUrl = normalizeUrlForDedup(canonicalUrl);

    // Check if already saved for this user or legacy
    const db = getDb();
    let existing = await db.execute({
      sql: `SELECT id, user_id, saved_at, enrichment_status, done_at, deleted_at, (embedding IS NOT NULL) AS has_embedding
            FROM items 
            WHERE (url = ? OR url = ?) AND (user_id = ? OR user_id = 'legacy')
            ORDER BY CASE WHEN user_id = ? THEN 0 ELSE 1 END LIMIT 1`,
      args: [canonicalUrl, url, userId, userId],
    });

    // Normalized URL fallback for generic URLs with trailing slashes / www / tracking params
    if (existing.rows.length === 0) {
      const candidates = await db.execute({
        sql: `SELECT id, user_id, url, saved_at, enrichment_status, done_at, deleted_at, (embedding IS NOT NULL) AS has_embedding
              FROM items
              WHERE user_id = ? AND deleted_at IS NULL
              ORDER BY saved_at DESC LIMIT 500`,
        args: [userId],
      });
      const matched = candidates.rows.find(r => normalizeUrlForDedup(String(r.url)) === normalizedUrl);
      if (matched) {
        existing = { ...existing, rows: [matched] };
      }
    }

    let existingId: string | null = null;
    let existingSavedAt: string | null = null;

    if (existing.rows.length > 0) {
      const row = existing.rows[0];
      existingId = String(row.id);
      existingSavedAt = String(row.saved_at);

      // Claim legacy item for this user if needed
      if (String(row.user_id) === 'legacy') {
        await db.execute({
          sql: 'UPDATE items SET user_id = ? WHERE id = ?',
          args: [userId, existingId],
        });
      }

      // Saving something again that was done or deleted brings it back to the library
      const wasHidden = Boolean(row.done_at || row.deleted_at);
      if (wasHidden) {
        await db.execute({
          sql: 'UPDATE items SET done_at = NULL, deleted_at = NULL WHERE id = ? AND user_id = ?',
          args: [existingId, userId],
        });
      }

      const isComplete = row.enrichment_status === 'enriched' && Number(row.has_embedding) === 1;
      if (isComplete) {
        const existingItem = await db.execute({
          sql: 'SELECT * FROM items WHERE id = ?',
          args: [existingId],
        });
        const { embedding: _embedding, ...savedItem } = rowToItem(existingItem.rows[0] as Record<string, unknown>);
        return res.status(200).json({
          success: true,
          duplicate: true,
          item: savedItem,
          message: 'Already saved',
          notification: notificationText(wasHidden ? 'Back in your library' : 'Already in CURIO', savedItem.title, savedItem.platform),
        });
      }
      // Saved earlier but never fully processed: fall through and finish the job
    }

    // Monthly Free vs. Pro usage metering
    const [plan, usage] = await Promise.all([
      getUserPlan(userId),
      getMonthlyUsage(userId),
    ]);

    if (!existingId) {
      const saveQuota = checkQuota(plan, usage.savesCount, 'saves');
      if (!saveQuota.allowed) {
        return res.status(429).json({
          success: false,
          code: 'QUOTA_EXCEEDED',
          metric: 'saves',
          error: `Monthly free save limit reached (${saveQuota.limit}/${saveQuota.limit}). Upgrade to Curio Pro for unlimited saves.`,
        } as IngestResponse);
      }
    }

    const enrichQuota = checkQuota(plan, usage.enrichmentsCount, 'enrichments');
    let quotaNotice: string | undefined;
    let item: SavedItem & { enrichmentAttempts?: number };

    if (!enrichQuota.allowed) {
      const now = new Date().toISOString();
      item = {
        id: existingId ?? crypto.randomUUID(),
        userId,
        url: canonicalUrl,
        platform,
        title: title ?? null,
        userNote: userNote ?? null,
        summary: null,
        tags: [],
        entities: {},
        embedding: null,
        mediaUrl: null,
        thumbnailUrl: null,
        authorUsername: null,
        authorDisplayName: null,
        publishedAt: null,
        savedAt: existingSavedAt ?? now,
        updatedAt: now,
        enrichmentStatus: 'pending',
        enrichmentError: null,
      };
      quotaNotice = `Monthly free AI enrichment limit reached (${enrichQuota.limit}/${enrichQuota.limit}). Saved without AI summary.`;
    } else {
      // Scrape, run AI and embed (shared with reprocess + the retry cron)
      item = await enrichItem({
        id: existingId ?? crypto.randomUUID(),
        userId,
        url: canonicalUrl,
        platform,
        sharedTitle: title ?? null,
        // Share sheets often send the (un-canonicalized) link itself as the text
        sharedText: text && text.trim() !== url && text.trim() !== parseResult.data.url ? text : '',
        userNote: userNote ?? null,
        savedAt: existingSavedAt ?? new Date().toISOString(),
      });
    }

    // Store in database
    await upsertItem(item);

    if (!existingId) {
      await incrementMonthlyUsage(userId, 'saves');
    }
    if (enrichQuota.allowed && item.enrichmentStatus === 'enriched') {
      await incrementMonthlyUsage(userId, 'enrichments');
    }

    // RAG nearest-neighbor board classification (best-effort; never fails a save)
    let classification: RagClassification = {};
    if (item.embedding) {
      try {
        classification = await classifyIntoBoards(userId, item.id, item.embedding);
      } catch (err) {
        console.warn('[Ingest] RAG board classification failed:', err);
      }
    }

    // Return success (omit embedding for response size)
    const { embedding: _, enrichmentAttempts: _attempts, ...responseItem } = item;
    const baseNotif = notificationText('Saved to CURIO', responseItem.title, responseItem.platform);
    const boardSuffix = classification.autoBoard
      ? ` \u2192 ${classification.autoBoard.emoji ? `${classification.autoBoard.emoji} ` : ''}${classification.autoBoard.name}`
      : '';

    return res.status(200).json({
      success: true,
      item: responseItem,
      notification: `${baseNotif}${boardSuffix}`,
      ...(quotaNotice ? { quotaNotice } : {}),
      ...(classification.autoBoard ? {
        autoBoard: {
          id: classification.autoBoard.id,
          name: classification.autoBoard.name,
          emoji: classification.autoBoard.emoji,
        },
      } : {}),
      ...(classification.suggestedBoard ? {
        suggestedBoard: {
          id: classification.suggestedBoard.id,
          name: classification.suggestedBoard.name,
          emoji: classification.suggestedBoard.emoji,
        },
      } : {}),
    } as IngestResponse);

  } catch (error) {
    console.error('[Ingest] Error:', error);
    return res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : 'Internal server error',
    } as IngestResponse);
  }
}
