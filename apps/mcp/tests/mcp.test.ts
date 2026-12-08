import { describe, expect, it } from 'vitest';
import worker from '../src/index';
import { base64UrlSha256 } from '../src/db';
import { DEFAULT_PROTOCOL_VERSION, negotiateProtocolVersion } from '../src/mcp';
import type { Env } from '../src/env';

const dummyEnv: Env = {
  TURSO_DATABASE_URL: 'https://example.turso.io',
  TURSO_AUTH_TOKEN: 'test-token',
  CURIO_APP_URL: 'https://curio-omega-tawny.vercel.app',
};

describe('CURIO MCP Worker', () => {
  it('exposes OAuth Protected Resource and Authorization Server metadata including refresh_token', async () => {
    const prRes = await worker.fetch(
      new Request('https://curio-mcp.workers.dev/.well-known/oauth-protected-resource'),
      dummyEnv,
    );
    expect(prRes.status).toBe(200);
    const pr = (await prRes.json()) as { resource: string; authorization_servers: string[] };
    expect(pr.resource).toBe('https://curio-mcp.workers.dev/mcp');
    expect(pr.authorization_servers).toEqual(['https://curio-mcp.workers.dev']);

    const asRes = await worker.fetch(
      new Request('https://curio-mcp.workers.dev/.well-known/oauth-authorization-server'),
      dummyEnv,
    );
    expect(asRes.status).toBe(200);
    const asMeta = (await asRes.json()) as {
      authorization_endpoint: string;
      token_endpoint: string;
      registration_endpoint: string;
      code_challenge_methods_supported: string[];
      grant_types_supported: string[];
    };
    expect(asMeta.authorization_endpoint).toBe('https://curio-mcp.workers.dev/authorize');
    expect(asMeta.token_endpoint).toBe('https://curio-mcp.workers.dev/token');
    expect(asMeta.registration_endpoint).toBe('https://curio-mcp.workers.dev/register');
    expect(asMeta.code_challenge_methods_supported).toEqual(['S256']);
    expect(asMeta.grant_types_supported).toEqual(['authorization_code', 'refresh_token']);
  });

  it('returns 405 Method Not Allowed on GET /mcp per Streamable HTTP spec', async () => {
    const res = await worker.fetch(
      new Request('https://curio-mcp.workers.dev/mcp', { method: 'GET' }),
      dummyEnv,
    );
    expect(res.status).toBe(405);
    expect(res.headers.get('Allow')).toBe('POST, OPTIONS');
  });

  it('negotiates supported MCP protocol versions and falls back to default', () => {
    expect(negotiateProtocolVersion('2025-06-18')).toBe('2025-06-18');
    expect(negotiateProtocolVersion('2025-03-26')).toBe('2025-03-26');
    expect(negotiateProtocolVersion('2024-11-05')).toBe('2024-11-05');
    expect(negotiateProtocolVersion('2099-01-01')).toBe(DEFAULT_PROTOCOL_VERSION);
    expect(negotiateProtocolVersion(undefined)).toBe(DEFAULT_PROTOCOL_VERSION);
  });

  it('returns 401 with WWW-Authenticate resource_metadata when unauthenticated', async () => {
    const res = await worker.fetch(
      new Request('https://curio-mcp.workers.dev/mcp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize' }),
      }),
      dummyEnv,
    );
    expect(res.status).toBe(401);
    expect(res.headers.get('WWW-Authenticate')).toContain('resource_metadata="https://curio-mcp.workers.dev/.well-known/oauth-protected-resource"');
  });

  it('computes RFC 7636 S256 PKCE code challenge accurately', async () => {
    // Known RFC 7636 Appendix B test vector
    const verifier = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk';
    const challenge = await base64UrlSha256(verifier);
    expect(challenge).toBe('E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM');
  });

  it('validates /authorize rejects non-S256 PKCE methods', async () => {
    const res = await worker.fetch(
      new Request(
        'https://curio-mcp.workers.dev/authorize?client_id=abc&redirect_uri=https://claude.ai/cb&code_challenge=xyz&code_challenge_method=plain',
      ),
      dummyEnv,
    );
    expect(res.status).toBe(400);
  });
});
