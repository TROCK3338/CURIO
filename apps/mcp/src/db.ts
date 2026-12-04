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

let oauthSchemaReady: Promise<void> | null = null;

/** Ensures OAuth tables exist even before any user hits Vercel's /api/keys. */
export function ensureOAuthTables(env: Env): Promise<void> {
  if (!oauthSchemaReady) {
    oauthSchemaReady = getDb(env)
      .batch(
        [
          `CREATE TABLE IF NOT EXISTS oauth_clients (
            client_id TEXT PRIMARY KEY,
            client_name TEXT NOT NULL,
            redirect_uris TEXT NOT NULL,
            created_at TEXT NOT NULL
          )`,
          `CREATE TABLE IF NOT EXISTS oauth_codes (
            code_hash TEXT PRIMARY KEY,
            user_id TEXT NOT NULL,
            client_id TEXT NOT NULL,
            redirect_uri TEXT NOT NULL,
            code_challenge TEXT NOT NULL,
            scope TEXT NOT NULL DEFAULT 'curio:read curio:write',
            expires_at TEXT NOT NULL,
            used_at TEXT
          )`,
          `CREATE TABLE IF NOT EXISTS oauth_tokens (
            id TEXT PRIMARY KEY,
            user_id TEXT NOT NULL,
            client_id TEXT NOT NULL,
            client_name TEXT NOT NULL,
            token_hash TEXT UNIQUE NOT NULL,
            scope TEXT NOT NULL DEFAULT 'curio:read curio:write',
            created_at TEXT NOT NULL,
            last_used_at TEXT,
            revoked_at TEXT
          )`,
        ],
        'write',
      )
      .then(() => undefined)
      .catch(err => {
        oauthSchemaReady = null;
        throw err;
      });
  }
  return oauthSchemaReady;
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
