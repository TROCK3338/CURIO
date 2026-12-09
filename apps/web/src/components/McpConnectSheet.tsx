import { useEffect, useState } from 'react';
import { ArrowUpRight, Check, Copy, KeyRound, Loader2, Sparkles, Unplug } from 'lucide-react';
import { Sheet } from './Sheet';
import { cn } from '../utils/cn';
import {
  createSaveKey,
  listConnectedMcpApps,
  revokeConnectedMcpApp,
  type ConnectedMcpApp,
} from '../services/api';

const MCP_URL =
  (import.meta.env.VITE_MCP_URL as string | undefined) ||
  'https://curio-mcp.finanzas-app-26.workers.dev/mcp';

type ClientTab = 'claude' | 'chatgpt' | 'gemini' | 'ide';
type CopyTarget = 'url' | 'claudeCode' | 'geminiJson' | 'cliJson';

function formatRelativeDate(iso: string | null): string {
  if (!iso) return 'Never used';
  const diffMs = Date.now() - new Date(iso).getTime();
  if (Number.isNaN(diffMs)) return 'Recently';
  const mins = Math.floor(diffMs / 60_000);
  if (mins < 1) return 'Just now';
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return `${days}d ago`;
}

export function McpConnectSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [tab, setTab] = useState<ClientTab>('claude');
  const [copied, setCopied] = useState<CopyTarget | null>(null);

  const [generatedKey, setGeneratedKey] = useState<string | null>(null);
  const [generatingKey, setGeneratingKey] = useState(false);
  const [keyError, setKeyError] = useState<string | null>(null);

  const [connectedApps, setConnectedApps] = useState<ConnectedMcpApp[]>([]);
  const [loadingApps, setLoadingApps] = useState(false);
  const [revokingId, setRevokingId] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setLoadingApps(true);
    listConnectedMcpApps()
      .then(apps => {
        if (!cancelled) setConnectedApps(apps);
      })
      .catch(() => {
        if (!cancelled) setConnectedApps([]);
      })
      .finally(() => {
        if (!cancelled) setLoadingApps(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open]);

  const copy = (text: string, which: CopyTarget) => {
    void navigator.clipboard?.writeText(text).then(
      () => {
        setCopied(which);
        window.setTimeout(() => setCopied(curr => (curr === which ? null : curr)), 1800);
      },
      () => {},
    );
  };

  // Native Streamable HTTP config for Cursor (no Node.js / mcp-remote required)
  const cursorConfig = { url: MCP_URL };
  const cursorDeeplink = `cursor://anysphere.cursor-deeplink/mcp/install?name=curio&config=${encodeURIComponent(
    btoa(JSON.stringify(cursorConfig)),
  )}`;

  const claudeCodeCmd = `claude mcp add --transport http curio ${MCP_URL}`;

  const geminiCliSnippet = JSON.stringify(
    {
      mcpServers: {
        curio: {
          httpUrl: MCP_URL,
        },
      },
    },
    null,
    2,
  );

  const cliKeySnippet = JSON.stringify(
    {
      mcpServers: {
        curio: {
          serverUrl: MCP_URL,
          headers: {
            Authorization: `Bearer ${generatedKey ?? '<YOUR_CURIO_KEY>'}`,
          },
        },
      },
    },
    null,
    2,
  );

  const handleGenerateAndCopyKeyConfig = async () => {
    setGeneratingKey(true);
    setKeyError(null);
    try {
      const created = await createSaveKey('MCP CLI', 'mcp');
      setGeneratedKey(created.key);
      const readyJson = JSON.stringify(
        {
          mcpServers: {
            curio: {
              serverUrl: MCP_URL,
              headers: {
                Authorization: `Bearer ${created.key}`,
              },
            },
          },
        },
        null,
        2,
      );
      copy(readyJson, 'cliJson');
    } catch (e) {
      setKeyError(e instanceof Error ? e.message : 'Failed to generate key');
    } finally {
      setGeneratingKey(false);
    }
  };

  const handleDisconnect = async (id: string) => {
    setRevokingId(id);
    try {
      await revokeConnectedMcpApp(id);
      setConnectedApps(prev => prev.filter(a => a.id !== id));
    } finally {
      setRevokingId(null);
    }
  };

  return (
    <Sheet open={open} onClose={onClose} title="Connect AI Apps (MCP)">
      <div className="space-y-4">
        <p className="text-sm leading-relaxed text-muted-foreground">
          Let Claude, ChatGPT, Cursor, or CLI agents search your CURIO saves, read your boards, and save new links for you.
        </p>

        {/* Server URL */}
        <div className="rounded-2xl border bg-elevated p-3">
          <div className="mb-1.5 flex items-center justify-between gap-2">
            <span className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-primary">
              <Sparkles className="h-3.5 w-3.5" /> CURIO MCP URL
            </span>
            <button
              type="button"
              onClick={() => copy(MCP_URL, 'url')}
              className="inline-flex items-center gap-1 rounded-full bg-card px-2.5 py-0.5 text-[11px] font-semibold hover:bg-accent"
            >
              {copied === 'url' ? (
                <>
                  <Check className="h-3 w-3 text-success" /> Copied
                </>
              ) : (
                <>
                  <Copy className="h-3 w-3" /> Copy
                </>
              )}
            </button>
          </div>
          <code className="block break-all font-mono text-xs text-foreground">{MCP_URL}</code>
        </div>

        {/* Client selector */}
        <div className="grid grid-cols-4 gap-1 rounded-2xl bg-elevated p-1 text-xs font-semibold">
          {(
            [
              ['claude', 'Claude'],
              ['chatgpt', 'ChatGPT'],
              ['gemini', 'Gemini'],
              ['ide', 'Cursor / CLI'],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setTab(key)}
              className={cn(
                'rounded-xl py-2 transition-colors',
                tab === key ? 'bg-foreground text-background' : 'text-muted-foreground hover:text-foreground',
              )}
            >
              {label}
            </button>
          ))}
        </div>

        {tab === 'claude' && (
          <div className="space-y-3">
            <ol className="list-decimal space-y-2 pl-5 text-sm text-foreground/90">
              <li>
                Open Claude → <strong>Settings → Connectors</strong>.
              </li>
              <li>
                Click <strong>Add custom connector</strong> and paste the CURIO MCP URL above.
              </li>
              <li>
                Sign in with your CURIO account and click <strong>Allow</strong>.
              </li>
            </ol>

            <div className="rounded-2xl border bg-elevated p-3">
              <div className="mb-1.5 flex items-center justify-between gap-2">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                  Claude Code (1 command)
                </span>
                <button
                  type="button"
                  onClick={() => copy(claudeCodeCmd, 'claudeCode')}
                  className="inline-flex items-center gap-1 rounded-full bg-card px-2.5 py-0.5 text-[11px] font-semibold hover:bg-accent"
                >
                  {copied === 'claudeCode' ? (
                    <>
                      <Check className="h-3 w-3 text-success" /> Copied
                    </>
                  ) : (
                    <>
                      <Copy className="h-3 w-3" /> Copy
                    </>
                  )}
                </button>
              </div>
              <code className="block break-all font-mono text-[11px] text-foreground">{claudeCodeCmd}</code>
            </div>
          </div>
        )}

        {tab === 'chatgpt' && (
          <ol className="list-decimal space-y-2 pl-5 text-sm text-foreground/90">
            <li>
              Open ChatGPT → <strong>Settings → Apps &amp; Connectors → Advanced → Developer Mode (ON)</strong>.
            </li>
            <li>
              Click <strong>Create / Add custom MCP</strong> and paste the CURIO MCP URL above.
            </li>
            <li>
              Choose <strong>OAuth</strong>, sign in to CURIO, and click <strong>Allow</strong>.
            </li>
          </ol>
        )}

        {tab === 'gemini' && (
          <div className="space-y-3">
            <p className="rounded-2xl border bg-elevated/70 p-3 text-xs leading-relaxed text-muted-foreground">
              Consumer Gemini web does not support custom remote MCP servers yet. Use <strong>Gemini CLI</strong> by
              adding this to <code className="font-mono text-foreground">~/.gemini/settings.json</code>:
            </p>
            <div className="rounded-2xl border bg-elevated p-3">
              <div className="mb-1.5 flex items-center justify-between gap-2">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                  ~/.gemini/settings.json
                </span>
                <button
                  type="button"
                  onClick={() => copy(geminiCliSnippet, 'geminiJson')}
                  className="inline-flex items-center gap-1 rounded-full bg-card px-2.5 py-0.5 text-[11px] font-semibold hover:bg-accent"
                >
                  {copied === 'geminiJson' ? (
                    <>
                      <Check className="h-3 w-3 text-success" /> Copied
                    </>
                  ) : (
                    <>
                      <Copy className="h-3 w-3" /> Copy JSON
                    </>
                  )}
                </button>
              </div>
              <pre className="overflow-x-auto font-mono text-[11px] leading-relaxed text-foreground">
                {geminiCliSnippet}
              </pre>
            </div>
          </div>
        )}

        {tab === 'ide' && (
          <div className="space-y-3">
            <a
              href={cursorDeeplink}
              className="flex h-11 w-full items-center justify-center gap-1.5 rounded-2xl bg-primary text-sm font-semibold text-primary-foreground hover:opacity-95"
            >
              1-click Install in Cursor <ArrowUpRight className="h-4 w-4" />
            </a>

            <div className="rounded-2xl border bg-elevated p-3">
              <div className="mb-1.5 flex items-center justify-between gap-2">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                  Claude Code
                </span>
                <button
                  type="button"
                  onClick={() => copy(claudeCodeCmd, 'claudeCode')}
                  className="inline-flex items-center gap-1 rounded-full bg-card px-2.5 py-0.5 text-[11px] font-semibold hover:bg-accent"
                >
                  {copied === 'claudeCode' ? (
                    <>
                      <Check className="h-3 w-3 text-success" /> Copied
                    </>
                  ) : (
                    <>
                      <Copy className="h-3 w-3" /> Copy
                    </>
                  )}
                </button>
              </div>
              <code className="block break-all font-mono text-[11px] text-foreground">{claudeCodeCmd}</code>
            </div>

            <div className="space-y-2 rounded-2xl border bg-elevated p-3">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                  agy / CLI (Direct Token — No OAuth needed)
                </span>
                {generatedKey && (
                  <button
                    type="button"
                    onClick={() => copy(cliKeySnippet, 'cliJson')}
                    className="inline-flex items-center gap-1 rounded-full bg-card px-2.5 py-0.5 text-[11px] font-semibold hover:bg-accent"
                  >
                    {copied === 'cliJson' ? (
                      <>
                        <Check className="h-3 w-3 text-success" /> Copied
                      </>
                    ) : (
                      <>
                        <Copy className="h-3 w-3" /> Copy JSON
                      </>
                    )}
                  </button>
                )}
              </div>

              <button
                type="button"
                onClick={handleGenerateAndCopyKeyConfig}
                disabled={generatingKey}
                className="flex h-10 w-full items-center justify-center gap-1.5 rounded-xl bg-foreground text-xs font-semibold text-background hover:opacity-90 disabled:opacity-50"
              >
                {generatingKey ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : copied === 'cliJson' && generatedKey ? (
                  <Check className="h-3.5 w-3.5" />
                ) : (
                  <KeyRound className="h-3.5 w-3.5" />
                )}
                {copied === 'cliJson' && generatedKey
                  ? 'Key generated & config copied!'
                  : 'Generate & Copy Key Config'}
              </button>

              {keyError && <p className="text-xs text-destructive">{keyError}</p>}

              <pre className="overflow-x-auto rounded-xl bg-card/70 p-2.5 font-mono text-[11px] leading-relaxed text-foreground">
                {cliKeySnippet}
              </pre>
            </div>
          </div>
        )}

        {/* Connected AI Apps */}
        <div className="border-t pt-4">
          <div className="mb-2 flex items-center justify-between">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
              Connected AI apps
            </h3>
            {loadingApps && <Loader2 className="h-3.5 w-3.5 animate-spin text-muted-foreground" />}
          </div>

          {!loadingApps && connectedApps.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              No AI apps connected yet. Authorize Claude, ChatGPT, or Cursor above to see them here.
            </p>
          ) : (
            <ul className="space-y-2">
              {connectedApps.map(app => (
                <li
                  key={app.id}
                  className="flex items-center justify-between gap-3 rounded-2xl border bg-elevated px-3.5 py-2.5"
                >
                  <div className="min-w-0">
                    <p className="truncate text-sm font-medium text-foreground">{app.clientName}</p>
                    <p className="text-[11px] text-muted-foreground">
                      Last used: {formatRelativeDate(app.lastUsedAt ?? app.createdAt)}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleDisconnect(app.id)}
                    disabled={revokingId === app.id}
                    className="inline-flex shrink-0 items-center gap-1 rounded-full border bg-card px-3 py-1 text-xs font-semibold text-destructive hover:bg-destructive/10 disabled:opacity-50"
                  >
                    {revokingId === app.id ? (
                      <Loader2 className="h-3 w-3 animate-spin" />
                    ) : (
                      <Unplug className="h-3 w-3" />
                    )}
                    Disconnect
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </Sheet>
  );
}
