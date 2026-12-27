/**
 * GET /api/export
 * Export all saved items for the authenticated user as JSON (default) or Markdown (?format=markdown).
 */

import type { VercelRequest, VercelResponse } from '@vercel/node';
import { requireAuth, setCorsHeaders } from './lib/auth.js';
import { initializeSchema, searchItems } from './lib/db.js';
import type { SavedItem } from './lib/types';

export function formatItemsAsMarkdown(
  items: Array<Omit<SavedItem, 'embedding'>>,
  exportedAt: string = new Date().toISOString().split('T')[0],
): string {
  const lines: string[] = [
    '# Curio Library Export',
    '',
    `- **Exported:** ${exportedAt}`,
    `- **Total saves:** ${items.length}`,
    '',
    '---',
    '',
  ];

  for (const item of items) {
    const heading = (item.title && item.title.trim()) || item.url;
    lines.push(`## ${heading}`);
    lines.push('');
    lines.push(`- **URL:** ${item.url}`);
    lines.push(`- **Platform:** ${item.platform}`);
    lines.push(`- **Saved:** ${item.savedAt.slice(0, 10)}`);
    if (item.authorUsername) {
      lines.push(`- **Author:** @${item.authorUsername}`);
    }
    if (item.tags && item.tags.length > 0) {
      lines.push(`- **Tags:** ${item.tags.map(t => `#${t}`).join(', ')}`);
    }
    if (item.userNote) {
      lines.push(`- **Note:** ${item.userNote}`);
    }
    if (item.summary) {
      lines.push('');
      lines.push(item.summary.trim());
    }
    lines.push('');
    lines.push('---');
    lines.push('');
  }

  return lines.join('\n');
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  setCorsHeaders(req, res, 'GET, OPTIONS');

  if (req.method === 'OPTIONS') return res.status(200).send('');
  if (req.method !== 'GET') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const userId = await requireAuth(req, res);
  if (!userId) return;

  try {
    await initializeSchema();

    // Fetch all user items (up to 10,000)
    const { items } = await searchItems('', { userId }, 10000, 0);

    const exportData = items.map(item => {
      const { embedding: _embedding, ...rest } = item;
      return rest;
    });

    const dateStr = new Date().toISOString().split('T')[0];
    const format = typeof req.query.format === 'string' ? req.query.format.toLowerCase() : 'json';

    if (format === 'markdown' || format === 'md') {
      res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="curio-export-${dateStr}.md"`);
      return res.status(200).send(formatItemsAsMarkdown(exportData, dateStr));
    }

    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Content-Disposition', `attachment; filename="curio-export-${dateStr}.json"`);

    return res.status(200).send(JSON.stringify(exportData, null, 2));
  } catch (error) {
    console.error('[Export] Error:', error);
    return res.status(500).json({
      error: error instanceof Error ? error.message : 'Internal server error',
    });
  }
}
