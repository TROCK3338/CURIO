import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useUser } from '@clerk/react';
import { Check, Loader2, ShieldCheck, Sparkles, X } from 'lucide-react';
import { approveOAuthClient, getOAuthClient } from '../services/api';

export function OAuthAuthorizePage() {
  const [params] = useSearchParams();
  const { user } = useUser();
  const clientId = params.get('client_id') ?? '';
  const redirectUri = params.get('redirect_uri') ?? '';
  const codeChallenge = params.get('code_challenge') ?? '';
  const scope = params.get('scope') ?? 'curio:read curio:write';
  const state = params.get('state') ?? '';

  const [clientName, setClientName] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const missingParams = !clientId || !redirectUri || !codeChallenge;

  useEffect(() => {
    if (missingParams) return;
    getOAuthClient(clientId)
      .then(c => setClientName(c.client_name))
      .catch(e => setError(e instanceof Error ? e.message : 'Unknown application'));
  }, [clientId, missingParams]);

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
      window.location.href = redirectUrl;
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Authorization failed');
      setBusy(false);
    }
  };

  const handleDeny = () => {
    if (!redirectUri) return;
    try {
      const target = new URL(redirectUri);
      target.searchParams.set('error', 'access_denied');
      if (state) target.searchParams.set('state', state);
      window.location.href = target.toString();
    } catch {
      setError('Invalid redirect URI');
    }
  };

  return (
    <div className="flex min-h-[100dvh] items-center justify-center bg-background px-5 py-10">
      <div className="w-full max-w-md space-y-6 rounded-[28px] border bg-card p-6 shadow-2xl">
        <div className="flex items-center gap-3">
          <img src="/icons/icon-192x192.png" alt="" className="h-12 w-12 rounded-2xl" />
          <div className="min-w-0 flex-1">
            <p className="text-xs font-semibold uppercase tracking-wider text-primary">Connect to CURIO</p>
            <h1 className="truncate text-xl font-bold">
              {clientName ? `Allow ${clientName}?` : 'Authorize application'}
            </h1>
          </div>
        </div>

        {missingParams ? (
          <p className="rounded-2xl bg-destructive/10 p-3.5 text-sm text-destructive">
            Invalid authorization request — missing required OAuth parameters.
          </p>
        ) : error ? (
          <p className="rounded-2xl bg-destructive/10 p-3.5 text-sm text-destructive">{error}</p>
        ) : (
          <>
            <p className="text-sm leading-relaxed text-muted-foreground">
              <strong className="text-foreground">{clientName ?? 'This AI app'}</strong> wants to connect to your CURIO library
              {user?.primaryEmailAddress?.emailAddress ? ` (${user.primaryEmailAddress.emailAddress})` : ''}.
            </p>

            <ul className="space-y-2.5 rounded-2xl border bg-elevated/60 p-4 text-sm">
              <li className="flex items-start gap-2.5">
                <Check className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
                <span>Search and read your saved links, summaries, tags, and boards</span>
              </li>
              <li className="flex items-start gap-2.5">
                <Sparkles className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
                <span>Save new links directly into your CURIO library</span>
              </li>
              <li className="flex items-start gap-2.5">
                <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
                <span className="text-muted-foreground">Cannot delete your saves or access your account password</span>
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
                disabled={busy || !clientName}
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
