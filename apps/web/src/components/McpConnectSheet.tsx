import { useState } from 'react';
import { ArrowUpRight, Check, Copy, Sparkles } from 'lucide-react';
import { Sheet } from './Sheet';
import { cn } from '../utils/cn';

const MCP_URL =
  (import.meta.env.VITE_MCP_URL as string | undefined) ||
  'https://curio-mcp.finanzas-app-26.workers.dev/mcp';

type ClientTab = 'claude' | 'chatgpt' | 'gemini' | 'ide';

export function McpConnectSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [tab, setTab] = useState<ClientTab>('claude');
  const [copiedUrl, setCopiedUrl] = useState(false);
  const [copiedPrompt, setCopiedPrompt] = useState(false);
  const [copiedJson, setCopiedJson] = useState(false);

  const copy = (text: string, which: 'url' | 'prompt' | 'json') => {
    void navigator.clipboard?.writeText(text).then(() => {
      const setter = which === 'url' ? setCopiedUrl : which === 'prompt' ? setCopiedPrompt : setCopiedJson;
      setter(true);
      window.setTimeout(() => setter(false), 1500);
    }, () => {});
  };

  const agentPrompt = `Connect to my CURIO MCP server using npx -y mcp-remote ${MCP_URL} so I can sign in via my browser.`;

  const cursorConfig = { command: 'npx', args: ['-y', 'mcp-remote', MCP_URL] };
  const cursorDeeplink = `cursor://anysphere.cursor-deeplink/mcp/install?name=curio&config=${encodeURIComponent(btoa(JSON.stringify(cursorConfig)))}`;

  const ideSnippet = JSON.stringify(
    {
      mcpServers: {
        curio: cursorConfig,
      },
    },
    null,
    2,
  );

  return (
    <Sheet open={open} onClose={onClose} title="Connect AI Apps (MCP)">
      <div className="space-y-4">
        <p className="text-sm leading-relaxed text-muted-foreground">
          Let Claude, ChatGPT, Gemini, or Cursor search your CURIO saves, read your boards, and save new links for you.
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
              {copiedUrl ? <><Check className="h-3 w-3 text-success" /> Copied</> : <><Copy className="h-3 w-3" /> Copy</>}
            </button>
          </div>
          <code className="block break-all font-mono text-xs text-foreground">{MCP_URL}</code>
        </div>

        {/* Client selector */}
        <div className="grid grid-cols-4 gap-1 rounded-2xl bg-elevated p-1 text-xs font-semibold">
          {([
            ['claude', 'Claude'],
            ['chatgpt', 'ChatGPT'],
            ['gemini', 'Gemini'],
            ['ide', 'Cursor / IDE'],
          ] as const).map(([key, label]) => (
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
          <ol className="list-decimal space-y-2 pl-5 text-sm text-foreground/90">
            <li>Open Claude → <strong>Settings / Customize → Connectors</strong>.</li>
            <li>Click <strong>Add custom connector</strong> and paste the CURIO MCP URL above.</li>
            <li>Sign in with your CURIO account and click <strong>Allow</strong>.</li>
          </ol>
        )}

        {tab === 'chatgpt' && (
          <ol className="list-decimal space-y-2 pl-5 text-sm text-foreground/90">
            <li>Open ChatGPT → <strong>Settings → Advanced → Developer Mode (ON)</strong>.</li>
            <li>Go to <strong>Apps / Connectors → Add custom MCP server</strong>.</li>
            <li>Paste the CURIO MCP URL above, choose <strong>OAuth</strong>, and click <strong>Allow</strong>.</li>
          </ol>
        )}

        {tab === 'gemini' && (
          <ol className="list-decimal space-y-2 pl-5 text-sm text-foreground/90">
            <li>In Gemini web/app → <strong>Connected Apps → Add Custom MCP</strong> (or <code>~/.gemini/settings.json</code> in Gemini CLI).</li>
            <li>Paste the CURIO MCP URL above and authorize your account.</li>
          </ol>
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
                  Or tell your AI agent (agy / Claude Code)
                </span>
                <button
                  type="button"
                  onClick={() => copy(agentPrompt, 'prompt')}
                  className="inline-flex items-center gap-1 rounded-full bg-card px-2.5 py-0.5 text-[11px] font-semibold hover:bg-accent"
                >
                  {copiedPrompt ? <><Check className="h-3 w-3 text-success" /> Copied</> : <><Copy className="h-3 w-3" /> Copy</>}
                </button>
              </div>
              <p className="text-xs leading-relaxed text-foreground/90">{agentPrompt}</p>
            </div>

            <div className="rounded-2xl border bg-elevated p-3">
              <div className="mb-1.5 flex items-center justify-between gap-2">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                  Manual JSON (no API key needed)
                </span>
                <button
                  type="button"
                  onClick={() => copy(ideSnippet, 'json')}
                  className="inline-flex items-center gap-1 rounded-full bg-card px-2.5 py-0.5 text-[11px] font-semibold hover:bg-accent"
                >
                  {copiedJson ? <><Check className="h-3 w-3 text-success" /> Copied</> : <><Copy className="h-3 w-3" /> Copy JSON</>}
                </button>
              </div>
              <pre className="overflow-x-auto font-mono text-[11px] leading-relaxed text-foreground">
                {ideSnippet}
              </pre>
            </div>
          </div>
        )}
      </div>
    </Sheet>
  );
}
