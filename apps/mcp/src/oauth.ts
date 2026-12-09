import {
  base64UrlSha256,
  ensureOAuthTables,
  getDb,
  isExpired,
  MCP_TOKEN_PREFIX,
  normalizeScope,
  randomToken,
  sha256Hex,
} from './db';
import type { Env } from './env';

/** Access tokens are short-lived; AI apps refresh them silently with the refresh token. */
export const ACCESS_TOKEN_TTL_SECONDS = 60 * 60; // 1 hour
/** A refresh token dies if the app goes unused this long (each refresh slides it forward). */
export const REFRESH_TOKEN_TTL_SECONDS = 60 * 24 * 60 * 60; // 60 days
const REFRESH_TOKEN_PREFIX = 'curio_rt_';
const MAX_REDIRECT_URIS = 10;
const MAX_REDIRECT_URI_LENGTH = 2000;
/** Private-use callback schemes of desktop AI editors (RFC 8252); PKCE protects them. */
export const DESKTOP_APP_SCHEMES = ['cursor:', 'vscode:', 'vscode-insiders:', 'windsurf:'];

export function jsonResponse(body: unknown, status = 200, extraHeaders: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
      ...extraHeaders,
    },
  });
}

export function oauthProtectedResourceMetadata(origin: string): Response {
  return jsonResponse({
    resource: `${origin}/mcp`,
    authorization_servers: [origin],
    scopes_supported: ['curio:read', 'curio:write'],
    bearer_methods_supported: ['header'],
  });
}

export function oauthAuthorizationServerMetadata(origin: string): Response {
  return jsonResponse({
    issuer: origin,
    authorization_endpoint: `${origin}/authorize`,
    token_endpoint: `${origin}/token`,
    registration_endpoint: `${origin}/register`,
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none'],
    scopes_supported: ['curio:read', 'curio:write'],
  });
}

/**
 * Redirect URIs must be https, http only on this machine (localhost / 127.0.0.1 / [::1],
 * used by CLI bridges like mcp-remote), or a known desktop editor scheme (cursor://, vscode://).
 * No javascript:, data:, or plain-http remote hosts.
 */
export function isAllowedRedirectUri(raw: unknown): raw is string {
  if (typeof raw !== 'string' || raw.length > MAX_REDIRECT_URI_LENGTH) return false;
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return false;
  }
  if (u.username || u.password || u.hash) return false;
  if (DESKTOP_APP_SCHEMES.includes(u.protocol)) return true;
  if (u.protocol === 'https:') return true;
  if (u.protocol === 'http:') return ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
  return false;
}

/** RFC 7591 Dynamic Client Registration (required by Claude, ChatGPT, Gemini). */
export async function handleRegister(request: Request, env: Env): Promise<Response> {
  await ensureOAuthTables(env);
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return jsonResponse({ error: 'invalid_client_metadata' }, 400);
  }

  const rawUris = Array.isArray(body.redirect_uris) ? body.redirect_uris : [];
  if (rawUris.length > MAX_REDIRECT_URIS) {
    return jsonResponse({ error: 'invalid_redirect_uri', error_description: 'Too many redirect_uris' }, 400);
  }
  if (rawUris.length === 0 || !rawUris.every(isAllowedRedirectUri)) {
    return jsonResponse(
      {
        error: 'invalid_redirect_uri',
        error_description: 'redirect_uris must be https URLs (http is only allowed for localhost)',
      },
      400,
    );
  }
  const redirectUris = rawUris as string[];

  const clientName = typeof body.client_name === 'string' && body.client_name.trim()
    ? body.client_name.trim().slice(0, 80)
    : 'AI Assistant';
  const clientId = randomToken('curio_client_', 12);
  const now = new Date().toISOString();

  await getDb(env).execute({
    sql: `INSERT INTO oauth_clients (client_id, client_name, redirect_uris, created_at) VALUES (?, ?, ?, ?)`,
    args: [clientId, clientName, JSON.stringify(redirectUris), now],
  });

  return jsonResponse({
    client_id: clientId,
    client_name: clientName,
    redirect_uris: redirectUris,
    token_endpoint_auth_method: 'none',
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
  }, 201);
}

/** OAuth 2.1 Authorization Endpoint: validates the client & PKCE, then hands off to CURIO's consent screen. */
export async function handleAuthorize(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const clientId = url.searchParams.get('client_id') ?? '';
  const redirectUri = url.searchParams.get('redirect_uri') ?? '';
  const codeChallenge = url.searchParams.get('code_challenge') ?? '';
  const method = url.searchParams.get('code_challenge_method') ?? 'S256';
  const responseType = url.searchParams.get('response_type') ?? 'code';
  const state = url.searchParams.get('state') ?? '';
  const scope = normalizeScope(url.searchParams.get('scope'));

  if (!clientId || !redirectUri || !codeChallenge) {
    return jsonResponse({ error: 'invalid_request', error_description: 'Missing client_id, redirect_uri, or code_challenge' }, 400);
  }
  if (responseType !== 'code') {
    return jsonResponse({ error: 'unsupported_response_type' }, 400);
  }
  if (method !== 'S256') {
    return jsonResponse({ error: 'invalid_request', error_description: 'Only S256 code_challenge_method is supported' }, 400);
  }
  if (!/^[A-Za-z0-9_-]{43,128}$/.test(codeChallenge)) {
    return jsonResponse({ error: 'invalid_request', error_description: 'Malformed code_challenge' }, 400);
  }

  await ensureOAuthTables(env);

  const row = await getDb(env).execute({
    sql: `SELECT redirect_uris FROM oauth_clients WHERE client_id = ?`,
    args: [clientId],
  });
  if (row.rows.length === 0) {
    return jsonResponse({ error: 'invalid_client' }, 400);
  }
  const allowed = JSON.parse(String(row.rows[0].redirect_uris || '[]')) as string[];
  // Never redirect anywhere that wasn't registered: errors are shown here instead.
  if (!allowed.includes(redirectUri)) {
    return jsonResponse({ error: 'invalid_redirect_uri' }, 400);
  }

  const appBase = (env.CURIO_APP_URL || 'https://curio-omega-tawny.vercel.app').replace(/\/$/, '');
  const consent = new URL(`${appBase}/oauth/authorize`);
  consent.searchParams.set('client_id', clientId);
  consent.searchParams.set('redirect_uri', redirectUri);
  consent.searchParams.set('code_challenge', codeChallenge);
  consent.searchParams.set('scope', scope);
  if (state) consent.searchParams.set('state', state);

  return Response.redirect(consent.toString(), 302);
}

async function readParams(request: Request): Promise<Record<string, string>> {
  const contentType = request.headers.get('content-type') || '';
  const params: Record<string, string> = {};
  if (contentType.includes('application/json')) {
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    for (const [k, v] of Object.entries(body)) {
      if (typeof v === 'string') params[k] = v;
    }
  } else {
    new URLSearchParams(await request.text()).forEach((v, k) => {
      params[k] = v;
    });
  }
  return params;
}

function tokenResponse(accessToken: string, refreshToken: string, scope: string): Response {
  return jsonResponse({
    access_token: accessToken,
    token_type: 'Bearer',
    expires_in: ACCESS_TOKEN_TTL_SECONDS,
    refresh_token: refreshToken,
    scope,
  });
}

function expiryIsoFromNow(seconds: number): string {
  return new Date(Date.now() + seconds * 1000).toISOString();
}

/** OAuth 2.1 Token Endpoint: verifies PKCE and issues / rotates Bearer tokens. */
export async function handleToken(request: Request, env: Env): Promise<Response> {
  const params = await readParams(request);
  const grantType = params.grant_type;
  if (grantType !== 'authorization_code' && grantType !== 'refresh_token') {
    return jsonResponse({ error: 'unsupported_grant_type' }, 400);
  }

  await ensureOAuthTables(env);
  const db = getDb(env);

  if (grantType === 'refresh_token') {
    const { refresh_token: refreshToken, client_id: clientId } = params;
    if (!refreshToken) {
      return jsonResponse({ error: 'invalid_request', error_description: 'Missing refresh_token' }, 400);
    }

    const refreshHash = await sha256Hex(refreshToken);
    const res = await db.execute({
      sql: `SELECT * FROM oauth_tokens WHERE refresh_token_hash = ? AND revoked_at IS NULL`,
      args: [refreshHash],
    });
    const row = res.rows[0];
    if (!row) {
      return jsonResponse({ error: 'invalid_grant', error_description: 'Invalid or revoked refresh token' }, 400);
    }
    if (clientId && clientId !== String(row.client_id)) {
      return jsonResponse({ error: 'invalid_grant', error_description: 'client_id mismatch' }, 400);
    }
    // Legacy rows have no refresh expiry: give them the full window from creation.
    if (isExpired(row.refresh_expires_at, row.created_at, REFRESH_TOKEN_TTL_SECONDS * 1000)) {
      return jsonResponse({ error: 'invalid_grant', error_description: 'Refresh token expired' }, 400);
    }

    const newAccessToken = randomToken(MCP_TOKEN_PREFIX, 24);
    const newRefreshToken = randomToken(REFRESH_TOKEN_PREFIX, 32);
    const now = new Date().toISOString();

    // Rotation is conditional on the old refresh hash, so two concurrent refreshes
    // with the same token can't both win.
    const upd = await db.execute({
      sql: `UPDATE oauth_tokens
            SET token_hash = ?, refresh_token_hash = ?, expires_at = ?, refresh_expires_at = ?, last_used_at = ?
            WHERE id = ? AND refresh_token_hash = ? AND revoked_at IS NULL`,
      args: [
        await sha256Hex(newAccessToken),
        await sha256Hex(newRefreshToken),
        expiryIsoFromNow(ACCESS_TOKEN_TTL_SECONDS),
        expiryIsoFromNow(REFRESH_TOKEN_TTL_SECONDS),
        now,
        String(row.id),
        refreshHash,
      ],
    });
    if ((upd.rowsAffected ?? 0) === 0) {
      return jsonResponse({ error: 'invalid_grant', error_description: 'Refresh token already used' }, 400);
    }

    return tokenResponse(newAccessToken, newRefreshToken, normalizeScope(row.scope));
  }

  const { code, code_verifier: codeVerifier, client_id: clientId, redirect_uri: redirectUri } = params;
  if (!code || !codeVerifier || !clientId || !redirectUri) {
    return jsonResponse(
      { error: 'invalid_request', error_description: 'Missing code, code_verifier, client_id, or redirect_uri' },
      400,
    );
  }

  const codeHash = await sha256Hex(code);
  const res = await db.execute({
    sql: `SELECT c.user_id, c.client_id, c.redirect_uri, c.code_challenge, c.scope, c.expires_at, c.used_at, cl.client_name
          FROM oauth_codes c
          LEFT JOIN oauth_clients cl ON cl.client_id = c.client_id
          WHERE c.code_hash = ?`,
    args: [codeHash],
  });

  if (res.rows.length === 0) {
    return jsonResponse({ error: 'invalid_grant' }, 400);
  }

  const row = res.rows[0];
  if (row.used_at || new Date(String(row.expires_at)).getTime() < Date.now()) {
    return jsonResponse({ error: 'invalid_grant', error_description: 'Authorization code expired or already used' }, 400);
  }
  if (clientId !== String(row.client_id)) {
    return jsonResponse({ error: 'invalid_grant', error_description: 'client_id mismatch' }, 400);
  }
  if (redirectUri !== String(row.redirect_uri)) {
    return jsonResponse({ error: 'invalid_grant', error_description: 'redirect_uri mismatch' }, 400);
  }

  const expectedChallenge = await base64UrlSha256(codeVerifier);
  if (expectedChallenge !== String(row.code_challenge)) {
    return jsonResponse({ error: 'invalid_grant', error_description: 'PKCE verification failed' }, 400);
  }

  // Claim the code atomically: only one request can flip used_at from NULL.
  const claim = await db.execute({
    sql: `UPDATE oauth_codes SET used_at = ? WHERE code_hash = ? AND used_at IS NULL`,
    args: [new Date().toISOString(), codeHash],
  });
  if ((claim.rowsAffected ?? 0) === 0) {
    return jsonResponse({ error: 'invalid_grant', error_description: 'Authorization code already used' }, 400);
  }

  const accessToken = randomToken(MCP_TOKEN_PREFIX, 24);
  const refreshToken = randomToken(REFRESH_TOKEN_PREFIX, 32);
  const scope = normalizeScope(row.scope);

  await db.execute({
    sql: `INSERT INTO oauth_tokens (id, user_id, client_id, client_name, token_hash, refresh_token_hash, scope, created_at, expires_at, refresh_expires_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    args: [
      crypto.randomUUID(),
      String(row.user_id),
      String(row.client_id),
      String(row.client_name || 'AI Assistant'),
      await sha256Hex(accessToken),
      await sha256Hex(refreshToken),
      scope,
      new Date().toISOString(),
      expiryIsoFromNow(ACCESS_TOKEN_TTL_SECONDS),
      expiryIsoFromNow(REFRESH_TOKEN_TTL_SECONDS),
    ],
  });

  return tokenResponse(accessToken, refreshToken, scope);
}
