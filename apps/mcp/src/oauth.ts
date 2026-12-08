import { base64UrlSha256, ensureOAuthTables, getDb, MCP_TOKEN_PREFIX, randomToken, sha256Hex } from './db';
import type { Env } from './env';

const ACCESS_TOKEN_TTL_SECONDS = 2592000; // 30 days
const REFRESH_TOKEN_PREFIX = 'curio_rt_';

let tokenColumnsDone = false;

async function ensureOAuthTokenColumns(env: Env): Promise<void> {
  if (tokenColumnsDone) return;
  const db = getDb(env);
  const info = await db.execute(`PRAGMA table_info(oauth_tokens)`);
  const cols = new Set(info.rows.map(r => String(r.name)));
  if (!cols.has('refresh_token_hash')) {
    await db.execute(`ALTER TABLE oauth_tokens ADD COLUMN refresh_token_hash TEXT`);
  }
  if (!cols.has('expires_at')) {
    await db.execute(`ALTER TABLE oauth_tokens ADD COLUMN expires_at TEXT`);
  }
  tokenColumnsDone = true;
}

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
  const redirectUris = rawUris.filter((u): u is string => typeof u === 'string' && /^https?:\/\//.test(u));
  if (redirectUris.length === 0) {
    return jsonResponse({ error: 'invalid_redirect_uri', error_description: 'At least one http(s) redirect_uri is required' }, 400);
  }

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

/** OAuth 2.1 Authorization Endpoint: validates PKCE & redirects to CURIO web consent screen. */
export async function handleAuthorize(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const clientId = url.searchParams.get('client_id') ?? '';
  const redirectUri = url.searchParams.get('redirect_uri') ?? '';
  const codeChallenge = url.searchParams.get('code_challenge') ?? '';
  const method = url.searchParams.get('code_challenge_method') ?? 'S256';
  const state = url.searchParams.get('state') ?? '';
  const scope = url.searchParams.get('scope') ?? 'curio:read curio:write';

  if (!clientId || !redirectUri || !codeChallenge) {
    return jsonResponse({ error: 'invalid_request', error_description: 'Missing client_id, redirect_uri, or code_challenge' }, 400);
  }
  if (method !== 'S256') {
    return jsonResponse({ error: 'invalid_request', error_description: 'Only S256 code_challenge_method is supported' }, 400);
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

/** OAuth 2.1 Token Endpoint: verifies PKCE verifier & issues a Bearer curio_mcp_ token. */
export async function handleToken(request: Request, env: Env): Promise<Response> {
  const contentType = request.headers.get('content-type') || '';
  let params: Record<string, string> = {};

  if (contentType.includes('application/json')) {
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    for (const [k, v] of Object.entries(body)) {
      if (typeof v === 'string') params[k] = v;
    }
  } else {
    const form = new URLSearchParams(await request.text());
    form.forEach((v, k) => { params[k] = v; });
  }

  const grantType = params.grant_type;
  if (grantType !== 'authorization_code' && grantType !== 'refresh_token') {
    return jsonResponse({ error: 'unsupported_grant_type' }, 400);
  }

  await ensureOAuthTables(env);
  await ensureOAuthTokenColumns(env);
  const db = getDb(env);

  if (grantType === 'refresh_token') {
    const { refresh_token: refreshToken, client_id: clientId } = params;
    if (!refreshToken) {
      return jsonResponse({ error: 'invalid_request', error_description: 'Missing refresh_token' }, 400);
    }

    const refreshHash = await sha256Hex(refreshToken);
    const res = await db.execute({
      sql: `SELECT id, user_id, client_id, scope FROM oauth_tokens WHERE refresh_token_hash = ? AND revoked_at IS NULL`,
      args: [refreshHash],
    });
    const row = res.rows[0];
    if (!row) {
      return jsonResponse({ error: 'invalid_grant', error_description: 'Invalid or revoked refresh token' }, 400);
    }
    if (clientId && clientId !== String(row.client_id)) {
      return jsonResponse({ error: 'invalid_grant', error_description: 'client_id mismatch' }, 400);
    }

    const newAccessToken = randomToken(MCP_TOKEN_PREFIX, 24);
    const newRefreshToken = randomToken(REFRESH_TOKEN_PREFIX, 32);
    const now = new Date().toISOString();
    const expiresAt = new Date(Date.now() + ACCESS_TOKEN_TTL_SECONDS * 1000).toISOString();

    await db.execute({
      sql: `UPDATE oauth_tokens
            SET token_hash = ?, refresh_token_hash = ?, expires_at = ?, last_used_at = ?
            WHERE id = ? AND revoked_at IS NULL`,
      args: [await sha256Hex(newAccessToken), await sha256Hex(newRefreshToken), expiresAt, now, String(row.id)],
    });

    return jsonResponse({
      access_token: newAccessToken,
      token_type: 'Bearer',
      expires_in: ACCESS_TOKEN_TTL_SECONDS,
      refresh_token: newRefreshToken,
      scope: String(row.scope || 'curio:read curio:write'),
    });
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

  // Mark code single-use
  await db.execute({
    sql: `UPDATE oauth_codes SET used_at = ? WHERE code_hash = ?`,
    args: [new Date().toISOString(), codeHash],
  });

  const accessToken = randomToken(MCP_TOKEN_PREFIX, 24);
  const refreshToken = randomToken(REFRESH_TOKEN_PREFIX, 32);
  const tokenHash = await sha256Hex(accessToken);
  const refreshHash = await sha256Hex(refreshToken);
  const tokenId = crypto.randomUUID();
  const now = new Date().toISOString();
  const expiresAt = new Date(Date.now() + ACCESS_TOKEN_TTL_SECONDS * 1000).toISOString();

  await db.execute({
    sql: `INSERT INTO oauth_tokens (id, user_id, client_id, client_name, token_hash, refresh_token_hash, scope, created_at, expires_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    args: [
      tokenId,
      String(row.user_id),
      String(row.client_id),
      String(row.client_name || 'AI Assistant'),
      tokenHash,
      refreshHash,
      String(row.scope || 'curio:read curio:write'),
      now,
      expiresAt,
    ],
  });

  return jsonResponse({
    access_token: accessToken,
    token_type: 'Bearer',
    expires_in: ACCESS_TOKEN_TTL_SECONDS,
    refresh_token: refreshToken,
    scope: String(row.scope || 'curio:read curio:write'),
  });
}
