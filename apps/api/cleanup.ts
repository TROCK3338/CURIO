/**
 * GET /api/cleanup  - Scan active library for duplicate URLs
 * POST /api/cleanup - Move duplicate saves to Bin (soft-delete), keeping the best copy
 */

import type { VercelRequest, VercelResponse } from '@vercel/node';
import { requireAuth, setCorsHeaders } from './lib/auth.js';
import { getDb, initializeSchema, searchItems } from './lib/db.js';
import { findDuplicateGroups } from './lib/dedup.js';

export default async function handler(req: VercelRequest, res: VercelResponse) {
  setCorsHeaders(req, res, 'GET, POST, OPTIONS');

  if (req.method === 'OPTIONS') return res.status(200).send('');
  if (req.method !== 'GET' && req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const userId = await requireAuth(req, res);
  if (!userId) return;

  try {
    await initializeSchema();

    const { items } = await searchItems('', { userId, status: 'active' }, 10000, 0);
    const scan = findDuplicateGroups(items);

    if (req.method === 'GET') {
      return res.status(200).json({
        totalScanned: items.length,
        duplicateCount: scan.totalDuplicates,
        groups: scan.groups.map(group => ({
          normalizedUrl: group.normalizedUrl,
          keep: {
            id: group.keep.id,
            title: group.keep.title,
            url: group.keep.url,
            savedAt: group.keep.savedAt,
          },
          duplicates: group.duplicates.map(d => ({
            id: d.id,
            title: d.title,
            url: d.url,
            savedAt: d.savedAt,
          })),
        })),
      });
    }

    if (scan.duplicateIds.length === 0) {
      return res.status(200).json({
        removedCount: 0,
        keptCount: items.length,
        groupsCleaned: 0,
      });
    }

    const db = getDb();
    const now = new Date().toISOString();
    const placeholders = scan.duplicateIds.map(() => '?').join(', ');

    await db.execute({
      sql: `UPDATE items SET deleted_at = ?, updated_at = ? WHERE user_id = ? AND id IN (${placeholders})`,
      args: [now, now, userId, ...scan.duplicateIds],
    });

    return res.status(200).json({
      removedCount: scan.duplicateIds.length,
      keptCount: items.length - scan.duplicateIds.length,
      groupsCleaned: scan.groups.length,
    });
  } catch (error) {
    console.error('[Cleanup] Error:', error);
    return res.status(500).json({
      error: error instanceof Error ? error.message : 'Internal server error',
    });
  }
}
