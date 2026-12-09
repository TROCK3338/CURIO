import { describe, expect, it } from 'vitest';
import { describeRedirect, normalizeScope } from '../lib/oauth.js';
import { isTokenExpired } from '../lib/apiKeys.js';

describe('OAuth consent helpers', () => {
  it('names well-known AI apps only by their real redirect host', () => {
    expect(describeRedirect('https://claude.ai/api/mcp/auth_callback')).toEqual({ host: 'claude.ai', knownApp: 'Claude', local: false });
    expect(describeRedirect('https://chatgpt.com/connector_platform_oauth_redirect')?.knownApp).toBe('ChatGPT');
    expect(describeRedirect('https://claude.ai.evil.test/cb')?.knownApp).toBeNull();
    expect(describeRedirect('http://localhost:3334/oauth/callback')).toEqual({ host: 'localhost:3334', knownApp: null, local: true });
    expect(describeRedirect('cursor://anysphere.cursor-mcp/oauth/callback')?.knownApp).toBe('Cursor');
  });

  it('rejects unsafe redirect schemes', () => {
    expect(describeRedirect('javascript:alert(1)//')).toBeNull();
    expect(describeRedirect('http://evil.test/cb')).toBeNull();
    expect(describeRedirect('not a url')).toBeNull();
  });

  it('keeps only known scopes', () => {
    expect(normalizeScope('curio:read')).toBe('curio:read');
    expect(normalizeScope('admin curio:write')).toBe('curio:write');
    expect(normalizeScope(undefined)).toBe('curio:read curio:write');
  });

  it('expires tokens, giving legacy ones 30 days from creation', () => {
    const now = Date.parse('2026-12-09T00:00:00Z');
    expect(isTokenExpired('2026-12-09T01:00:00Z', null, now)).toBe(false);
    expect(isTokenExpired('2026-12-08T23:00:00Z', null, now)).toBe(true);
    expect(isTokenExpired(null, '2026-11-20T00:00:00Z', now)).toBe(false);
    expect(isTokenExpired(null, '2026-10-01T00:00:00Z', now)).toBe(true);
  });
});
