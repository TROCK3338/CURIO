/** OAuth helpers for CURIO's MCP consent flow (the token side lives in apps/mcp). */

const KNOWN_SCOPES = ['curio:read', 'curio:write'];

/** Keeps only known scopes; empty or unknown input falls back to read + write. */
export function normalizeScope(raw: string | undefined): string {
  const requested = (raw ?? '').split(/\s+/).filter(Boolean);
  const kept = KNOWN_SCOPES.filter(s => requested.includes(s));
  return (kept.length ? kept : KNOWN_SCOPES).join(' ');
}

/**
 * Where approved access goes. A client's display name is self-chosen at registration,
 * so the consent screen shows the redirect host and only marks well-known AI apps as known.
 */
const KNOWN_APP_HOSTS: Array<{ app: string; hosts: RegExp }> = [
  { app: 'Claude', hosts: /^(claude\.ai|claude\.com)$/ },
  { app: 'ChatGPT', hosts: /^(chatgpt\.com|chat\.openai\.com)$/ },
  { app: 'Gemini', hosts: /^(gemini\.google\.com)$/ },
];
const LOCAL_HOSTS = ['localhost', '127.0.0.1', '[::1]'];
/** Desktop AI editors that sign in via their own URL scheme (must match apps/mcp). */
const DESKTOP_APP_SCHEMES: Record<string, string> = {
  'cursor:': 'Cursor',
  'vscode:': 'VS Code',
  'vscode-insiders:': 'VS Code',
  'windsurf:': 'Windsurf',
};

export function describeRedirect(redirectUri: string): { host: string; knownApp: string | null; local: boolean } | null {
  let u: URL;
  try {
    u = new URL(redirectUri);
  } catch {
    return null;
  }
  const desktop = DESKTOP_APP_SCHEMES[u.protocol];
  if (desktop) return { host: desktop, knownApp: desktop, local: true };
  const local = u.protocol === 'http:' && LOCAL_HOSTS.includes(u.hostname);
  if (u.protocol !== 'https:' && !local) return null;
  const known = KNOWN_APP_HOSTS.find(k => k.hosts.test(u.hostname));
  return { host: u.host, knownApp: known?.app ?? null, local };
}

