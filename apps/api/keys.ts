/**
 * /api/keys - personal save keys for the iOS Shortcut ("silent save")
 *   GET            list active keys (never the keys themselves)
 *   POST {label}   create a key; the full key is returned once
 *   DELETE ?id=    revoke a key
 *
 * Requires a signed-in browser session: a save key can't manage keys.
 */

import type { VercelRequest, VercelResponse } from '@vercel/node';
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { requireAuth, setCorsHeaders } from './lib/auth.js';
import { getDb, initializeSchema } from './lib/db.js';
import { createSaveKey, hashKey, listSaveKeys, revokeSaveKey } from './lib/apiKeys.js';
import { describeRedirect, normalizeScope } from './lib/oauth.js';

const CreateSchema = z.object({
  label: z.string().trim().max(60).optional(),
  kind: z.enum(['save', 'mcp']).optional(),
});
async function loadRegisteredRedirect(clientId: string, redirectUri: string) {
  const row = await getDb().execute({
    sql: `SELECT client_id, client_name, redirect_uris FROM oauth_clients WHERE client_id = ?`,
    args: [clientId],
  });
  if (row.rows.length === 0) return { error: 'Unknown OAuth client' as const };
  const allowed = JSON.parse(String(row.rows[0].redirect_uris || '[]')) as string[];
  const described = describeRedirect(redirectUri);
  if (!allowed.includes(redirectUri) || !described) {
    return { error: 'redirect_uri does not match registered client' as const };
  }
  return { clientName: String(row.rows[0].client_name), described };
}
const OAuthApproveSchema = z.object({
  client_id: z.string().min(1).max(200),
  redirect_uri: z.string().url(),
  code_challenge: z.string().regex(/^[A-Za-z0-9_-]{43,128}$/),
  scope: z.string().max(200).optional(),
  state: z.string().max(500).optional(),
});

export default async function handler(req: VercelRequest, res: VercelResponse) {
  setCorsHeaders(req, res, 'GET, POST, DELETE, OPTIONS');
  if (req.method === 'OPTIONS') return res.status(200).send('');
  if (!['GET', 'POST', 'DELETE'].includes(req.method ?? '')) {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const userId = await requireAuth(req, res);
  if (!userId) return;

  // Never cache responses that may contain a freshly created key
  res.setHeader('Cache-Control', 'no-store');

  try {
    await initializeSchema();

    const action = Array.isArray(req.query.action) ? req.query.action[0] : req.query.action;

    if (req.method === 'GET' && action === 'oauth-client') {
      const q = (k: string) => (Array.isArray(req.query[k]) ? req.query[k]![0] : (req.query[k] as string | undefined));
      const clientId = q('client_id');
      const redirectUri = q('redirect_uri');
      const state = q('state');
      if (!clientId || !redirectUri) return res.status(400).json({ error: 'Missing client_id or redirect_uri' });
      const found = await loadRegisteredRedirect(clientId, redirectUri);
      if ('error' in found) return res.status(400).json({ error: found.error });
      // Deny goes back to the *registered* redirect only, built here rather than in the browser
      const deny = new URL(redirectUri);
      deny.searchParams.set('error', 'access_denied');
      if (state) deny.searchParams.set('state', state);
      return res.status(200).json({
        client_id: clientId,
        client_name: found.clientName,
        redirect_host: found.described.host,
        known_app: found.described.knownApp,
        local: found.described.local,
        deny_url: deny.toString(),
      });
    }

    if (req.method === 'GET' && action === 'oauth-tokens') {
      const result = await getDb().execute({
        sql: `SELECT id, client_id, client_name, scope, created_at, last_used_at
              FROM oauth_tokens
              WHERE user_id = ? AND revoked_at IS NULL
              ORDER BY created_at DESC`,
        args: [userId],
      });
      const tokens = result.rows.map(r => ({
        id: String(r.id),
        clientId: String(r.client_id),
        clientName: String(r.client_name),
        scope: String(r.scope || 'curio:read curio:write'),
        createdAt: String(r.created_at),
        lastUsedAt: r.last_used_at ? String(r.last_used_at) : null,
      }));
      return res.status(200).json({ tokens });
    }

    if (req.method === 'GET') {
      return res.status(200).json({ keys: await listSaveKeys(userId) });
    }

    if (req.method === 'POST' && action === 'oauth-approve') {
      const parsed = OAuthApproveSchema.safeParse(req.body ?? {});
      if (!parsed.success) return res.status(400).json({ error: 'Invalid OAuth request' });
      const { client_id, redirect_uri, code_challenge, scope, state } = parsed.data;

      const found = await loadRegisteredRedirect(client_id, redirect_uri);
      if ('error' in found) return res.status(400).json({ error: found.error });
      const db = getDb();

      const code = randomBytes(32).toString('base64url');
      const expiresAt = new Date(Date.now() + 5 * 60_000).toISOString();
      await db.execute({
        sql: `INSERT INTO oauth_codes (code_hash, user_id, client_id, redirect_uri, code_challenge, scope, expires_at)
              VALUES (?, ?, ?, ?, ?, ?, ?)`,
        args: [hashKey(code), userId, client_id, redirect_uri, code_challenge, normalizeScope(scope), expiresAt],
      });

      const target = new URL(redirect_uri);
      target.searchParams.set('code', code);
      if (state) target.searchParams.set('state', state);
      return res.status(200).json({ redirectUrl: target.toString() });
    }

    if (req.method === 'POST') {
      const parsed = CreateSchema.safeParse(req.body ?? {});
      if (!parsed.success) return res.status(400).json({ error: 'Invalid request' });
      const { key, summary } = await createSaveKey(userId, parsed.data.label ?? '', parsed.data.kind ?? 'save');
      return res.status(201).json({ key, ...summary });
    }

    if (req.method === 'DELETE' && action === 'oauth-token') {
      const id = Array.isArray(req.query.id) ? req.query.id[0] : req.query.id;
      if (!id) return res.status(400).json({ error: 'Missing token id' });
      const result = await getDb().execute({
        sql: `UPDATE oauth_tokens SET revoked_at = ? WHERE id = ? AND user_id = ? AND revoked_at IS NULL`,
        args: [new Date().toISOString(), id, userId],
      });
      if ((result.rowsAffected ?? 0) === 0) {
        return res.status(404).json({ error: 'Connected app not found' });
      }
      return res.status(200).json({ success: true, id });
    }

    const id = Array.isArray(req.query.id) ? req.query.id[0] : req.query.id;
    if (!id) return res.status(400).json({ error: 'Missing key id' });
    const revoked = await revokeSaveKey(userId, id);
    if (!revoked) return res.status(404).json({ error: 'Key not found' });
    return res.status(200).json({ success: true, id });
  } catch (error) {
    console.error('[Keys] Error:', error);
    const message = error instanceof Error ? error.message : 'Internal server error';
    return res.status(message.startsWith('You already have') ? 409 : 500).json({ error: message });
  }
}
