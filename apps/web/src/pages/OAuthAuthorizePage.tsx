import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useClerk, useUser } from '@clerk/react';
import { AlertTriangle, Check, Loader2, ShieldCheck, Sparkles, X } from 'lucide-react';
import { approveOAuthClient, getOAuthClient, type OAuthClientInfo } from '../services/api';

/** Same desktop editor schemes the server accepts; never javascript:, data:, … */
const SAFE_PROTOCOLS = ['https:', 'http:', 'cursor:', 'vscode:', 'vscode-insiders:', 'windsurf:'];

function safeNavigate(url: string): boolean {
  try {
    const u = new URL(url);
    if (!SAFE_PROTOCOLS.includes(u.protocol)) return false;
    window.location.assign(u.toString());
    return true;
  } catch {
    return false;
  }
}

const BRAND_WORDS = /claude|anthropic|chatgpt|openai|gemini|google|cursor|copilot|microsoft/i;

export function OAuthAuthorizePage() {
  const [params] = useSearchParams();
  const { user } = useUser();
  const { signOut } = useClerk();
  const clientId = params.get('client_id') ?? '';
  const redirectUri = params.get('redirect_uri') ?? '';
  const codeChallenge = params.get('code_challenge') ?? '';
  const scope = params.get('scope') ?? 'curio:read curio:write';
  const state = params.get('state') ?? '';

  const [client, setClient] = useState<OAuthClientInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [trustUnknown, setTrustUnknown] = useState(false);

  const missingParams = !clientId || !redirectUri || !codeChallenge;
  const canWrite = scope.split(/\s+/).includes('curio:write');
  const email = user?.primaryEmailAddress?.emailAddress ?? null;

  useEffect(() => {
    if (missingParams) return;
    let cancelled = false;
    getOAuthClient({ client_id: clientId, redirect_uri: redirectUri, ...(state ? { state } : {}) })
      .then(c => {
        if (!cancelled) setClient(c);
      })
      .catch(e => {
        if (!cancelled) setError(e instanceof Error ? e.message : 'Unknown application');
      });
    return () => {
      cancelled = true;
    };
  }, [clientId, redirectUri, state, missingParams]);

  // An app is "known" when its redirect goes to that app's own domain, or to this computer.
  const unknown = !!client && !client.known_app && !client.local;
  // A self-chosen name like "Claude" whose redirect doesn't go to Claude is a red flag.
  const lookalike =
    !!client && !client.local && BRAND_WORDS.test(client.client_name) &&
    !(client.known_app && client.client_name.toLowerCase().includes(client.known_app.toLowerCase()));
  const displayName = client ? (client.known_app ?? client.client_name) : null;
  const needsTrustTick = unknown || lookalike;

  const handleApprove = async () => {
    setBusy(true);
    setError(null);
    try {
      const { redirectUrl } = await approveOAuthClient({
        client_id: clientId,
        redirect_uri: redirectUri,
        code_challenge: codeChallenge,
        scope,
        ...(state ? { state } : {}),
      });
      if (!safeNavigate(redirectUrl)) throw new Error('Invalid redirect');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Authorization failed');
      setBusy(false);
    }
  };

  const handleDeny = () => {
    // Only the server-validated, registered redirect is used; otherwise just stay here.
    if (!client || !safeNavigate(client.deny_url)) {
      setError('Request cancelled. You can close this tab.');
    }
  };

  return (
    <div className="flex min-h-[100dvh] items-center justify-center bg-background px-5 py-10">
      <div className="w-full max-w-md space-y-5 rounded-[28px] border bg-card p-6 shadow-2xl">
        <div className="flex items-center gap-3">
          <img src="/icons/icon-192x192.png" alt="" className="h-12 w-12 rounded-2xl" />
          <div className="min-w-0 flex-1">
            <p className="text-xs font-semibold uppercase tracking-wider text-primary">Connect to CURIO</p>
            <h1 className="truncate text-xl font-bold">
              {displayName ? `Allow ${displayName}?` : 'Authorize application'}
            </h1>
          </div>
        </div>

        {missingParams ? (
          <p className="rounded-2xl bg-destructive/10 p-3.5 text-sm text-destructive">
            Invalid request. Start connecting again from your AI app.
          </p>
        ) : error ? (
          <p className="rounded-2xl bg-destructive/10 p-3.5 text-sm text-destructive">{error}</p>
        ) : !client ? (
          <div className="flex justify-center py-6">
            <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
          </div>
        ) : (
          <>
            {/* Exactly whose library, and exactly where access goes */}
            <div className="space-y-1.5 rounded-2xl border bg-elevated/60 p-3.5 text-sm">
              <p>
                <span className="text-muted-foreground">Your library: </span>
                <strong className="break-all">{email ?? 'this account'}</strong>
              </p>
              <p>
                <span className="text-muted-foreground">Access goes to: </span>
                <strong className="break-all">
                  {client.local ? `${client.known_app ?? 'an app'} on this computer` : client.redirect_host}
                </strong>
              </p>
              <button
                type="button"
                onClick={() => void signOut({ redirectUrl: window.location.href })}
                className="text-xs font-semibold text-primary hover:underline"
              >
                Not you? Switch account
              </button>
            </div>

            {needsTrustTick && (
              <div className="space-y-2 rounded-2xl border border-destructive/40 bg-destructive/10 p-3.5 text-sm">
                <p className="flex items-start gap-2 text-destructive">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>
                    {lookalike
                      ? `Calls itself “${client.client_name}” but isn’t on that app’s website.`
                      : 'Unverified app.'}{' '}
                    Only allow if you just started this from <strong>{client.redirect_host}</strong>.
                  </span>
                </p>
                <label className="flex items-center gap-2 text-foreground">
                  <input
                    type="checkbox"
                    checked={trustUnknown}
                    onChange={e => setTrustUnknown(e.target.checked)}
                    className="h-4 w-4 accent-[hsl(var(--primary))]"
                  />
                  I started this and trust {client.redirect_host}
                </label>
              </div>
            )}

            <ul className="space-y-2 text-sm">
              <li className="flex items-start gap-2.5">
                <Check className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
                <span>Search and read your saves and boards</span>
              </li>
              {canWrite && (
                <li className="flex items-start gap-2.5">
                  <Sparkles className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
                  <span>Save new links</span>
                </li>
              )}
              <li className="flex items-start gap-2.5">
                <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
                <span className="text-muted-foreground">Can’t delete anything. Disconnect anytime in Settings.</span>
              </li>
            </ul>

            <div className="grid grid-cols-2 gap-2.5 pt-1">
              <button
                type="button"
                onClick={handleDeny}
                disabled={busy}
                className="flex h-12 items-center justify-center gap-1.5 rounded-2xl border bg-elevated font-semibold hover:bg-accent disabled:opacity-50"
              >
                <X className="h-4 w-4" /> Deny
              </button>
              <button
                type="button"
                onClick={handleApprove}
                disabled={busy || (needsTrustTick && !trustUnknown)}
                className="flex h-12 items-center justify-center gap-1.5 rounded-2xl bg-primary font-semibold text-primary-foreground hover:opacity-95 disabled:opacity-50"
              >
                {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />}
                Allow
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
