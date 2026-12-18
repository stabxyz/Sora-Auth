'use client';
import { Suspense, useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'next/navigation';

type Step = 'loading' | 'password' | 'discord' | 'exchanging';

function safeNext(raw: string | null): string {
  if (!raw) return '/';
  if (!raw.startsWith('/')) return '/';
  if (/[\x00-\x1f\x7f]/.test(raw)) return '/';
  if (raw.startsWith('//') || raw.startsWith('/\\')) return '/';
  return raw;
}

const bootstrap: { token: string | null; state: string | null } = (() => {
  if (typeof window === 'undefined') return { token: null, state: null };
  const hash = window.location.hash;
  if (!hash.startsWith('#')) return { token: null, state: null };
  const q = new URLSearchParams(hash.slice(1));
  const token = q.get('access_token');
  const state = q.get('state');
  if (token) {
    try {
      window.history.replaceState(
        {},
        '',
        window.location.pathname + window.location.search,
      );
    } catch {
      /* ignore */
    }
  }
  return { token, state };
})();

function GateForm() {
  const sp = useSearchParams();
  const next = safeNext(sp.get('next'));
  const [step, setStep] = useState<Step>('loading');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [authorizeUrl, setAuthorizeUrl] = useState<string | null>(null);
  const [discordIdentity, setDiscordIdentity] = useState<string | null>(null);
  const pendingToken = useRef<{ token: string; state: string } | null>(
    bootstrap.token ? { token: bootstrap.token, state: bootstrap.state ?? '' } : null,
  );

  async function loadStatus(): Promise<{
    passwordRequired: boolean;
    discordRequired: boolean;
    step1Done: boolean;
    authorizeUrl: string | null;
  }> {
    const r = await fetch('/api/gate/status', { cache: 'no-store' });
    if (!r.ok) throw new Error('could not read gate status');
    return r.json();
  }

  async function resolveStep(): Promise<void> {
    try {
      const s = await loadStatus();
      setAuthorizeUrl(s.authorizeUrl);
      if (s.passwordRequired && !s.step1Done) {
        setStep('password');
        return;
      }
      if (s.discordRequired) {
        setStep('discord');
        return;
      }
      window.location.href = next;
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
      setStep('password');
    }
  }

  async function exchangeToken(): Promise<'ok' | 'need_password' | 'retry' | 'failed'> {
    const t = pendingToken.current;
    if (!t) return 'failed';
    pendingToken.current = null;
    setStep('exchanging');
    let r: Response;
    try {
      r = await fetch('/api/gate/discord/oauth', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ access_token: t.token, state: t.state }),
      });
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'network error');
      pendingToken.current = t;
      return 'retry';
    }
    const j = (await r.json().catch(() => ({}))) as {
      ok?: boolean;
      error?: string;
      retryable?: boolean;
      user?: { id: string; username: string };
    };
    if (r.ok && j.ok) {
      if (j.user) setDiscordIdentity(j.user.username);
      window.location.href = next;
      return 'ok';
    }
    setErr(j.error ?? 'discord sign-in rejected');
    if (r.status === 403 && j.error === 'password step required') {
      pendingToken.current = t;
      return 'need_password';
    }
    if (j.retryable || r.status === 429 || r.status === 502) {
      pendingToken.current = t;
      return 'retry';
    }
    return 'failed';
  }

  useEffect(() => {
    (async () => {
      if (pendingToken.current) {
        const outcome = await exchangeToken();
        if (outcome === 'ok') return;
        await resolveStep();
        return;
      }
      await resolveStep();
    })();
  }, []);

  async function submitPassword(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    try {
      const r = await fetch('/api/gate/password', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ password }),
      });
      const j = (await r.json().catch(() => ({}))) as {
        ok?: boolean;
        next?: string;
        error?: string;
      };
      if (!r.ok || !j.ok) throw new Error(j.error ?? 'wrong password');
      setPassword('');
      if (j.next === 'discord') {
        if (pendingToken.current) {
          const outcome = await exchangeToken();
          if (outcome === 'ok') return;
          pendingToken.current = null;
        }
        try {
          const s = await loadStatus();
          setAuthorizeUrl(s.authorizeUrl);
        } catch {
          /* ignore */
        }
        setStep('discord');
      } else {
        window.location.href = next;
      }
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  const onPassword = step === 'password';
  const onDiscord = step === 'discord' || step === 'exchanging';

  return (
    <div className="min-h-screen flex items-center justify-center p-6 fade-in">
      <div className="card card-hero w-full max-w-md p-10">
        <div className="flex items-center justify-between mb-8">
          <div className="brand text-base">
            <span className="brand-dot" />
            Sora Auth
          </div>
          <div className="step-dots" aria-label={`step ${onDiscord ? 2 : 1} of 2`}>
            <span className="step-dot" data-on={onPassword ? '1' : onDiscord ? '0' : '0'} />
            <span className="step-dot" data-on={onDiscord ? '1' : '0'} />
          </div>
        </div>

        {step === 'loading' ? (
          <div className="py-10 text-center">
            <span className="spinner" />
          </div>
        ) : step === 'password' ? (
          <form onSubmit={submitPassword} className="space-y-5">
            <div>
              <h2 className="text-2xl font-semibold tracking-tight mb-1.5">access password</h2>
              <p className="text-sm text-ink-3">
                shared pass required before discord sign-in.
              </p>
            </div>
            <div>
              <label className="block text-xs text-ink-3 mb-1.5 uppercase tracking-wider">
                password
              </label>
              <input
                className="input"
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                autoFocus
                autoComplete="off"
                required
              />
            </div>
            {err ? <ErrorNote>{err}</ErrorNote> : null}
            <button type="submit" className="btn btn-primary w-full" disabled={busy}>
              {busy ? <span className="spinner" /> : 'continue'}
            </button>
          </form>
        ) : step === 'exchanging' ? (
          <div className="py-8 text-center">
            <span className="spinner mb-3" />
            <div className="text-sm text-ink-2">signing you in with discord…</div>
            {discordIdentity ? (
              <div className="text-xs text-ink-3 mt-1">hello, {discordIdentity}</div>
            ) : null}
          </div>
        ) : (
          <div className="space-y-5">
            <div>
              <h2 className="text-2xl font-semibold tracking-tight mb-1.5">sign in with discord</h2>
              <p className="text-sm text-ink-3 leading-relaxed">
                you need to be on the sora auth allow list. an admin can add you if you&apos;re not.
              </p>
            </div>
            {err ? <ErrorNote>{err}</ErrorNote> : null}
            {authorizeUrl ? (
              <a href={authorizeUrl} className="btn btn-primary w-full">
                <DiscordLogo />
                continue with discord
              </a>
            ) : (
              <ErrorNote>
                discord client id not configured — set DISCORD_CLIENT_ID (or make sure
                DISCORD_BOT_TOKEN is set).
              </ErrorNote>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

function ErrorNote({ children }: { children: React.ReactNode }) {
  return (
    <div
      className="text-sm px-3 py-2 rounded-lg"
      style={{
        color: 'var(--accent-soft)',
        background: 'rgba(255, 79, 79, 0.08)',
        border: '1px solid rgba(255, 79, 79, 0.25)',
      }}
    >
      {children}
    </div>
  );
}

function DiscordLogo() {
  return (
    <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden>
      <path d="M20.317 4.37a19.791 19.791 0 0 0-4.885-1.515.074.074 0 0 0-.079.037c-.21.375-.444.864-.608 1.25a18.27 18.27 0 0 0-5.487 0 12.64 12.64 0 0 0-.617-1.25.077.077 0 0 0-.079-.037A19.736 19.736 0 0 0 3.677 4.37a.07.07 0 0 0-.032.027C.533 9.046-.32 13.58.099 18.057a.082.082 0 0 0 .031.057 19.9 19.9 0 0 0 5.993 3.03.078.078 0 0 0 .084-.028 14.09 14.09 0 0 0 1.226-1.994.076.076 0 0 0-.041-.106 13.107 13.107 0 0 1-1.872-.892.077.077 0 0 1-.008-.128 10.2 10.2 0 0 0 .372-.292.074.074 0 0 1 .077-.01c3.928 1.793 8.18 1.793 12.062 0a.074.074 0 0 1 .078.009c.12.098.246.198.373.292a.077.077 0 0 1-.006.127 12.299 12.299 0 0 1-1.873.892.077.077 0 0 0-.041.107c.36.698.772 1.362 1.225 1.993a.076.076 0 0 0 .084.028 19.839 19.839 0 0 0 6.002-3.03.077.077 0 0 0 .032-.054c.5-5.177-.838-9.674-3.549-13.66a.061.061 0 0 0-.031-.03zM8.02 15.33c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.956-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.956 2.418-2.157 2.418zm7.975 0c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.955-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.946 2.418-2.157 2.418z" />
    </svg>
  );
}

export default function Page() {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen flex items-center justify-center text-ink-3 text-sm">
          <span className="spinner" />
        </div>
      }
    >
      <GateForm />
    </Suspense>
  );
}
