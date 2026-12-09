/**
 * End-to-end OAuth + MCP flow against an in-memory libSQL database:
 * register → (CURIO approves) → token → tools/call → refresh, plus the attacks that must fail.
 */
import { createClient } from '@libsql/client';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const mem = createClient({ url: ':memory:' });
vi.mock('@libsql/client/web', () => ({ createClient: () => mem }));

const { default: worker } = await import('../src/index');
const { base64UrlSha256, sha256Hex, isExpired, normalizeScope, ensureOAuthTables } = await import('../src/db');
const { isAllowedRedirectUri } = await import('../src/oauth');

import type { Env } from '../src/env';

const env: Env = { TURSO_DATABASE_URL: 'file::memory:', TURSO_AUTH_TOKEN: '', CURIO_APP_URL: 'https://app.test' };
const BASE = 'https://mcp.test';
const CLAUDE_CB = 'https://claude.ai/api/mcp/auth_callback';
const VERIFIER = 'v'.repeat(64);

async function call(path: string, init?: RequestInit) {
  return worker.fetch(new Request(`${BASE}${path}`, init), env);
}

async function register(redirectUris: unknown[]) {
  return call('/register', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ client_name: 'Claude', redirect_uris: redirectUris }),
  });
}

/** Stands in for CURIO's consent screen (/api/keys?action=oauth-approve) issuing a code. */
async function approve(clientId: string, userId: string, scope = 'curio:read curio:write') {
  const code = `code-${Math.random()}`;
  await mem.execute({
    sql: `INSERT INTO oauth_codes (code_hash, user_id, client_id, redirect_uri, code_challenge, scope, expires_at)
          VALUES (?, ?, ?, ?, ?, ?, ?)`,
    args: [await sha256Hex(code), userId, clientId, CLAUDE_CB, await base64UrlSha256(VERIFIER), scope,
      new Date(Date.now() + 60_000).toISOString()],
  });
  return code;
}

function exchange(clientId: string, code: string, verifier = VERIFIER) {
  return call('/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'authorization_code', code, code_verifier: verifier, client_id: clientId, redirect_uri: CLAUDE_CB }),
  });
}

function mcp(token: string, body: unknown) {
  return call('/mcp', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  });
}

async function setupClient() {
  const reg = await register([CLAUDE_CB]);
  expect(reg.status).toBe(201);
  return ((await reg.json()) as { client_id: string }).client_id;
}

beforeAll(async () => {
  await mem.batch([
    `CREATE TABLE items (id TEXT PRIMARY KEY, user_id TEXT, url TEXT, platform TEXT, title TEXT, user_note TEXT,
      summary TEXT, tags TEXT, entities TEXT, author_username TEXT, author_display_name TEXT, saved_at TEXT,
      deleted_at TEXT, embedding BLOB)`,
    `CREATE TABLE api_keys (id TEXT PRIMARY KEY, user_id TEXT, key_hash TEXT, prefix TEXT, label TEXT,
      kind TEXT NOT NULL DEFAULT 'save', created_at TEXT, last_used_at TEXT, revoked_at TEXT)`,
  ], 'write');
  await ensureOAuthTables(env);
});

beforeEach(async () => {
  await mem.batch([
    'DELETE FROM items', 'DELETE FROM api_keys', 'DELETE FROM oauth_clients', 'DELETE FROM oauth_codes', 'DELETE FROM oauth_tokens',
    `INSERT INTO items (id, user_id, url, platform, title, tags, entities, saved_at)
      VALUES ('a1', 'alice', 'https://a.test', 'generic', 'Alice pasta 100% recipe', '[]', '{}', '2026-12-01')`,
    `INSERT INTO items (id, user_id, url, platform, title, tags, entities, saved_at)
      VALUES ('b1', 'bob', 'https://b.test', 'generic', 'Bob pasta secret', '[]', '{}', '2026-12-01')`,
  ], 'write');
});

describe('OAuth flow end to end', () => {
  it('issues a 1h token that reads only the approving user’s saves, then rotates it', async () => {
    const clientId = await setupClient();
    const tok = await exchange(clientId, await approve(clientId, 'alice'));
    expect(tok.status).toBe(200);
    const t = (await tok.json()) as { access_token: string; refresh_token: string; expires_in: number };
    expect(t.expires_in).toBe(3600);

    const res = await mcp(t.access_token, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'search_saves', arguments: { query: 'pasta' } } });
    const text = ((await res.json()) as { result: { content: Array<{ text: string }> } }).result.content[0].text;
    expect(text).toContain('Alice pasta');
    expect(text).not.toContain('Bob');

    const refreshed = await call('/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: t.refresh_token }),
    });
    expect(refreshed.status).toBe(200);
    const t2 = (await refreshed.json()) as { access_token: string };
    expect((await mcp(t.access_token, { jsonrpc: '2.0', id: 2, method: 'ping' })).status).toBe(401);
    expect((await mcp(t2.access_token, { jsonrpc: '2.0', id: 3, method: 'ping' })).status).toBe(200);

    // Replaying the old refresh token fails
    const replay = await call('/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: t.refresh_token }),
    });
    expect(replay.status).toBe(400);
  });

  it('rejects a reused code and a wrong PKCE verifier', async () => {
    const clientId = await setupClient();
    const code = await approve(clientId, 'alice');
    expect((await exchange(clientId, code, 'w'.repeat(64))).status).toBe(400);
    expect((await exchange(clientId, code)).status).toBe(200);
    expect((await exchange(clientId, code)).status).toBe(400);
  });

  it('rejects expired access tokens', async () => {
    const clientId = await setupClient();
    const t = (await (await exchange(clientId, await approve(clientId, 'alice'))).json()) as { access_token: string };
    await mem.execute(`UPDATE oauth_tokens SET expires_at = '2000-01-01T00:00:00.000Z'`);
    expect((await mcp(t.access_token, { jsonrpc: '2.0', id: 1, method: 'ping' })).status).toBe(401);
  });

  it('blocks save_link for a read-only token', async () => {
    const clientId = await setupClient();
    const t = (await (await exchange(clientId, await approve(clientId, 'alice', 'curio:read'))).json()) as { access_token: string };
    const res = await mcp(t.access_token, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'save_link', arguments: { url: 'https://x.test' } } });
    const body = (await res.json()) as { result: { isError: boolean; content: Array<{ text: string }> } };
    expect(body.result.isError).toBe(true);
    expect(body.result.content[0].text).toMatch(/read-only/);
  });

  it('accepts AI-app keys but not iPhone Shortcut save keys', async () => {
    const shortcutKey = 'curio_sk_' + 's'.repeat(32);
    const aiKey = 'curio_sk_' + 'm'.repeat(32);
    await mem.batch([
      { sql: `INSERT INTO api_keys (id, user_id, key_hash, prefix, label, kind) VALUES ('k1','alice',?, 'x','iPhone','save')`, args: [await sha256Hex(shortcutKey)] },
      { sql: `INSERT INTO api_keys (id, user_id, key_hash, prefix, label, kind) VALUES ('k2','alice',?, 'x','MCP CLI','mcp')`, args: [await sha256Hex(aiKey)] },
    ], 'write');
    expect((await mcp(shortcutKey, { jsonrpc: '2.0', id: 1, method: 'ping' })).status).toBe(401);
    expect((await mcp(aiKey, { jsonrpc: '2.0', id: 1, method: 'ping' })).status).toBe(200);
  });

  it('refuses unsafe redirect URIs at registration and unregistered ones at /authorize', async () => {
    for (const bad of ['javascript:alert(1)//', 'http://evil.test/cb', 'data:text/html,x', 'https://u:p@evil.test/']) {
      expect((await register([bad])).status).toBe(400);
    }
    const clientId = await setupClient();
    const q = new URLSearchParams({ client_id: clientId, redirect_uri: 'https://evil.test/cb', code_challenge: 'c'.repeat(43), response_type: 'code' });
    expect((await call(`/authorize?${q}`)).status).toBe(400);
    q.set('redirect_uri', CLAUDE_CB);
    const ok = await call(`/authorize?${q}`);
    expect(ok.status).toBe(302);
    expect(ok.headers.get('location')).toMatch(/^https:\/\/app\.test\/oauth\/authorize\?/);
  });

  it('does not leak internal error text', async () => {
    const res = await call('/token', { method: 'POST', body: 'grant_type=authorization_code&code=x&code_verifier=y&client_id=z&redirect_uri=w' });
    vi.spyOn(mem, 'execute').mockRejectedValueOnce(new Error('SQLITE_ERROR: no such table: oauth_codes'));
    const broken = await call('/token', { method: 'POST', body: 'grant_type=authorization_code&code=x&code_verifier=y&client_id=z&redirect_uri=w' });
    expect(res.status).toBe(400);
    expect(broken.status).toBe(500);
    expect(await broken.text()).not.toMatch(/oauth_codes|SQLITE/i);
  });
});

describe('helpers', () => {
  it('normalizes scopes and allows only safe redirects', () => {
    expect(normalizeScope('curio:read admin')).toBe('curio:read');
    expect(normalizeScope('')).toBe('curio:read curio:write');
    expect(isAllowedRedirectUri('http://localhost:3334/oauth/callback')).toBe(true);
    expect(isAllowedRedirectUri('cursor://anysphere.cursor-mcp/oauth/callback')).toBe(true);
    expect(isAllowedRedirectUri('http://192.168.1.5/cb')).toBe(false);
  });

  it('gives legacy tokens 30 days from creation', () => {
    const now = Date.parse('2026-12-09T00:00:00Z');
    expect(isExpired(null, '2026-12-01T00:00:00Z', undefined, now)).toBe(false);
    expect(isExpired(null, '2026-10-01T00:00:00Z', undefined, now)).toBe(true);
    expect(isExpired('2026-12-08T00:00:00Z', null, undefined, now)).toBe(true);
  });
});
