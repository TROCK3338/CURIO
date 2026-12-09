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

let oauthSchemaDone = false;

/** Ensures OAuth tables exist even before any user hits Vercel's /api/keys. */
export async function ensureOAuthTables(env: Env): Promise<void> {
  if (oauthSchemaDone) return;
  await getDb(env).batch(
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
        refresh_token_hash TEXT,
        scope TEXT NOT NULL DEFAULT 'curio:read curio:write',
        created_at TEXT NOT NULL,
        expires_at TEXT,
        refresh_expires_at TEXT,
        last_used_at TEXT,
        revoked_at TEXT
      )`,
    ],
    'write',
  );
  // Tables created by older builds miss the newer columns. Concurrent isolates may race
  // on ALTER; a "duplicate column" error just means another one already added it.
  const info = await getDb(env).execute(`PRAGMA table_info(oauth_tokens)`);
  const cols = new Set(info.rows.map(r => String(r.name)));
  for (const col of ['refresh_token_hash', 'expires_at', 'refresh_expires_at']) {
    if (cols.has(col)) continue;
    try {
      await getDb(env).execute(`ALTER TABLE oauth_tokens ADD COLUMN ${col} TEXT`);
    } catch (err) {
      if (!/duplicate column/i.test(err instanceof Error ? err.message : String(err))) throw err;
    }
  }
  oauthSchemaDone = true;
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

export type Scope = 'curio:read' | 'curio:write';
export const ALL_SCOPES: Scope[] = ['curio:read', 'curio:write'];

/** Keeps only known scopes; empty or unknown input falls back to read + write. */
export function normalizeScope(raw: unknown): string {
  const requested = typeof raw === 'string' ? raw.split(/\s+/).filter(Boolean) : [];
  const kept = ALL_SCOPES.filter(s => requested.includes(s));
  return (kept.length ? kept : ALL_SCOPES).join(' ');
}

export interface AuthContext {
  userId: string;
  scopes: Set<Scope>;
}

/** Legacy tokens issued before expires_at existed get the old 30-day lifetime from created_at. */
export function isExpired(
  expiresAt: unknown,
  createdAt: unknown,
  legacyTtlMs = 30 * 24 * 60 * 60 * 1000,
  now = Date.now(),
): boolean {
  const exp = expiresAt
    ? new Date(String(expiresAt)).getTime()
    : new Date(String(createdAt)).getTime() + legacyTtlMs;
  return !Number.isFinite(exp) || exp <= now;
}

export async function authenticateBearer(token: string, env: Env): Promise<AuthContext | null> {
  const clean = token.trim();
  if (!clean) return null;

  const db = getDb(env);
  const hash = await sha256Hex(clean);

  if (clean.startsWith(MCP_TOKEN_PREFIX)) {
    const res = await db.execute({
      sql: `SELECT * FROM oauth_tokens WHERE token_hash = ? AND revoked_at IS NULL`,
      args: [hash],
    });
    const row = res.rows[0];
    if (!row || isExpired(row.expires_at, row.created_at)) return null;
    db.execute({
      sql: `UPDATE oauth_tokens SET last_used_at = ? WHERE id = ?`,
      args: [new Date().toISOString(), String(row.id)],
    }).catch(() => {});
    const scopes = new Set(normalizeScope(row.scope).split(' ') as Scope[]);
    return { userId: String(row.user_id), scopes };
  }

  if (clean.startsWith(SAVE_KEY_PREFIX)) {
    // Only keys created for AI apps ("mcp" kind) can read the library.
    // iPhone Shortcut save keys stay save-only, so a leaked Shortcut can't expose saves.
    const res = await db.execute({
      sql: `SELECT * FROM api_keys WHERE key_hash = ? AND revoked_at IS NULL`,
      args: [hash],
    });
    const row = res.rows[0];
    if (!row || String(row.kind ?? 'save') !== 'mcp') return null;
    db.execute({
      sql: `UPDATE api_keys SET last_used_at = ? WHERE id = ?`,
      args: [new Date().toISOString(), String(row.id)],
    }).catch(() => {});
    return { userId: String(row.user_id), scopes: new Set(ALL_SCOPES) };
  }

  return null;
}
