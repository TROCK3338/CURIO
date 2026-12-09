/**
 * Personal save keys for the iOS Shortcut ("silent save").
 *
 * A key is shown to the user once. We store only its SHA-256 hash plus a short
 * prefix for display. Keys are deliberately limited to saving links: routes
 * opt in with requireAuth(req, res, { allowSaveKey: true }), and only
 * /api/ingest does.
 */

import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { getDb } from './db.js';

export const SAVE_KEY_PREFIX = 'curio_sk_';
export const MCP_TOKEN_PREFIX = 'curio_mcp_';
const MAX_ACTIVE_KEYS = 10;

/** 'save' = iPhone Shortcut (can only save links); 'mcp' = AI app key (can also read via MCP). */
export type SaveKeyKind = 'save' | 'mcp';

export interface SaveKeySummary {
  id: string;
  kind: SaveKeyKind;
  label: string;
  prefix: string;
  createdAt: string;
  lastUsedAt: string | null;
}

export function hashKey(key: string): string {
  return createHash('sha256').update(key).digest('hex');
}

export function looksLikeSaveKey(token: string): boolean {
  return token.startsWith(SAVE_KEY_PREFIX) && token.length > SAVE_KEY_PREFIX.length + 20;
}

export function looksLikeMcpToken(token: string): boolean {
  return token.startsWith(MCP_TOKEN_PREFIX) && token.length > MCP_TOKEN_PREFIX.length + 20;
}

export async function createSaveKey(
  userId: string,
  label: string,
  kind: SaveKeyKind = 'save',
): Promise<{ key: string; summary: SaveKeySummary }> {
  const db = getDb();
  const active = await db.execute({
    sql: `SELECT COUNT(*) AS n FROM api_keys WHERE user_id = ? AND revoked_at IS NULL`,
    args: [userId],
  });
  if (Number(active.rows[0]?.n ?? 0) >= MAX_ACTIVE_KEYS) {
    throw new Error(`You already have ${MAX_ACTIVE_KEYS} active keys. Revoke one first.`);
  }

  const key = SAVE_KEY_PREFIX + randomBytes(24).toString('base64url');
  const summary: SaveKeySummary = {
    id: randomUUID(),
    kind,
    label: label.trim().slice(0, 60) || (kind === 'mcp' ? 'AI app key' : 'iPhone Shortcut'),
    prefix: key.slice(0, SAVE_KEY_PREFIX.length + 4),
    createdAt: new Date().toISOString(),
    lastUsedAt: null,
  };

  await db.execute({
    sql: `INSERT INTO api_keys (id, user_id, key_hash, prefix, label, kind, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    args: [summary.id, userId, hashKey(key), summary.prefix, summary.label, kind, summary.createdAt],
  });

  return { key, summary };
}

export async function listSaveKeys(userId: string): Promise<SaveKeySummary[]> {
  const result = await getDb().execute({
    sql: `SELECT id, kind, label, prefix, created_at, last_used_at FROM api_keys
          WHERE user_id = ? AND revoked_at IS NULL ORDER BY created_at DESC`,
    args: [userId],
  });
  return result.rows.map(r => ({
    id: String(r.id),
    kind: String(r.kind ?? 'save') === 'mcp' ? 'mcp' : 'save',
    label: String(r.label),
    prefix: String(r.prefix),
    createdAt: String(r.created_at),
    lastUsedAt: r.last_used_at ? String(r.last_used_at) : null,
  }));
}

export async function revokeSaveKey(userId: string, id: string): Promise<boolean> {
  const result = await getDb().execute({
    sql: `UPDATE api_keys SET revoked_at = ? WHERE id = ? AND user_id = ? AND revoked_at IS NULL`,
    args: [new Date().toISOString(), id, userId],
  });
  return (result.rowsAffected ?? 0) > 0;
}

/** Returns the owner's user id for a valid, unrevoked key, or null. */
export async function verifySaveKey(key: string): Promise<string | null> {
  if (!looksLikeSaveKey(key)) return null;
  const db = getDb();
  const result = await db.execute({
    sql: `SELECT id, user_id FROM api_keys WHERE key_hash = ? AND revoked_at IS NULL`,
    args: [hashKey(key)],
  });
  const row = result.rows[0];
  if (!row) return null;

  // Best effort; never block a save on this
  db.execute({
    sql: `UPDATE api_keys SET last_used_at = ? WHERE id = ?`,
    args: [new Date().toISOString(), String(row.id)],
  }).catch(() => {});

  return String(row.user_id);
}

/** Legacy tokens issued before expires_at existed get the old 30-day lifetime from created_at. */
export function isTokenExpired(expiresAt: unknown, createdAt: unknown, now = Date.now()): boolean {
  const exp = expiresAt
    ? new Date(String(expiresAt)).getTime()
    : new Date(String(createdAt)).getTime() + 30 * 24 * 60 * 60 * 1000;
  return !Number.isFinite(exp) || exp <= now;
}

/**
 * Returns the owner's user id for a valid, unrevoked, unexpired OAuth MCP token that
 * was granted write access (the only thing an MCP token may do on this API is save links).
 */
export async function verifyMcpToken(token: string): Promise<string | null> {
  if (!looksLikeMcpToken(token)) return null;
  const db = getDb();
  const result = await db.execute({
    sql: `SELECT * FROM oauth_tokens WHERE token_hash = ? AND revoked_at IS NULL`,
    args: [hashKey(token)],
  });
  const row = result.rows[0];
  if (!row || isTokenExpired(row.expires_at, row.created_at)) return null;
  const scopes = String(row.scope || '').split(/\s+/);
  if (!scopes.includes('curio:write')) return null;

  db.execute({
    sql: `UPDATE oauth_tokens SET last_used_at = ? WHERE id = ?`,
    args: [new Date().toISOString(), String(row.id)],
  }).catch(() => {});

  return String(row.user_id);
}
