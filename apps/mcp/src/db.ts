import { createClient, type Client } from '@libsql/client/web';
import type { Env } from './env';

export const SAVE_KEY_PREFIX = 'curio_sk_';
export const MCP_TOKEN_PREFIX = 'curio_mcp_';

export function getDb(env: Env): Client {
  if (!env.TURSO_DATABASE_URL) {
    throw new Error('Missing TURSO_DATABASE_URL');
  }
  return createClient({
    url: env.TURSO_DATABASE_URL.replace(/^libsql:\/\//, 'https://'),
    authToken: env.TURSO_AUTH_TOKEN,
  });
}

export async function sha256Hex(input: string): Promise<string> {
  const bytes = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest))
    .map(b => b.toString(16).padStart(2, '0'))
    .join('');
}

export async function base64UrlSha256(input: string): Promise<string> {
  const bytes = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  const bin = String.fromCharCode(...new Uint8Array(digest));
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function randomToken(prefix: string, byteLength = 24): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  const bin = String.fromCharCode(...bytes);
  const b64 = btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return `${prefix}${b64}`;
}

export async function authenticateBearer(token: string, env: Env): Promise<string | null> {
  const clean = token.trim();
  if (!clean) return null;

  const db = getDb(env);
  const hash = await sha256Hex(clean);

  if (clean.startsWith(MCP_TOKEN_PREFIX)) {
    const res = await db.execute({
      sql: `SELECT id, user_id FROM oauth_tokens WHERE token_hash = ? AND revoked_at IS NULL`,
      args: [hash],
    });
    const row = res.rows[0];
    if (!row) return null;
    db.execute({
      sql: `UPDATE oauth_tokens SET last_used_at = ? WHERE id = ?`,
      args: [new Date().toISOString(), String(row.id)],
    }).catch(() => {});
    return String(row.user_id);
  }

  if (clean.startsWith(SAVE_KEY_PREFIX)) {
    const res = await db.execute({
      sql: `SELECT id, user_id FROM api_keys WHERE key_hash = ? AND revoked_at IS NULL`,
      args: [hash],
    });
    const row = res.rows[0];
    if (!row) return null;
    db.execute({
      sql: `UPDATE api_keys SET last_used_at = ? WHERE id = ?`,
      args: [new Date().toISOString(), String(row.id)],
    }).catch(() => {});
    return String(row.user_id);
  }

  return null;
}
