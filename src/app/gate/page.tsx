'use client';
import { Suspense, useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'next/navigation';

type Step = 'password' | 'discord-id' | 'discord-code' | 'done';

function GateForm() {
  const sp = useSearchParams();
  const next = sp.get('next') ?? '/';
  const [step, setStep] = useState<Step>('loading' as unknown as Step);
  const [password, setPassword] = useState('');
  const [userId, setUserId] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [resendInMs, setResendInMs] = useState(0);
  const resendTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  useEffect(() => {
    (async () => {
      try {
        const r = await fetch('/api/gate/status', { cache: 'no-store' });
        if (r.ok) {
          const j = (await r.json()) as { passwordRequired: boolean; discordRequired: boolean };
          if (j.passwordRequired) setStep('password');
          else if (j.discordRequired) setStep('discord-id');
          else setStep('done');
        } else {
          setStep('password');
        }
      } catch {
        setStep('password');
      }
    })();
  }, []);

  useEffect(() => {
    return () => {
      if (resendTimerRef.current) clearInterval(resendTimerRef.current);
    };
  }, []);

  function startResendCountdown(seconds: number) {
    const until = Date.now() + seconds * 1000;
    setResendInMs(seconds * 1000);
    if (resendTimerRef.current) clearInterval(resendTimerRef.current);
    resendTimerRef.current = setInterval(() => {
      const left = until - Date.now();
      if (left <= 0) {
        if (resendTimerRef.current) clearInterval(resendTimerRef.current);
        setResendInMs(0);
      } else setResendInMs(left);
    }, 500);
  }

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
      if (j.next === 'discord') setStep('discord-id');
      else window.location.href = next.startsWith('/') ? next : '/';
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function sendCode(e?: React.FormEvent) {
    e?.preventDefault();
    setBusy(true);
    setErr(null);
    try {
      const r = await fetch('/api/gate/discord/send', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ userId: userId.trim() }),
      });
      const j = (await r.json().catch(() => ({}))) as { ok?: boolean; error?: string };
      if (!r.ok || !j.ok) throw new Error(j.error ?? 'could not send code');
      setNotice('code sent — check your Discord DMs from the Sora bot');
      setStep('discord-code');
      startResendCountdown(30);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function verifyCode(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    try {
      const r = await fetch('/api/gate/discord/verify', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ userId: userId.trim(), code: code.replace(/\s+/g, '') }),
      });
      const j = (await r.json().catch(() => ({}))) as { ok?: boolean; error?: string };
      if (!r.ok || !j.ok) throw new Error(j.error ?? 'wrong code');
      window.location.href = next.startsWith('/') ? next : '/';
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  }

  const title = 'Sora Auth';

  if ((step as string) === 'loading') {
    return (
      <div className="min-h-screen flex items-center justify-center text-ink-400 text-sm">
        …
      </div>
    );
  }

  return (
    <div className="min-h-screen flex items-center justify-center p-6">
      <div className="card w-full max-w-sm p-8">
        <div className="mb-5 flex items-center justify-between">
          <h1 className="text-xl font-semibold">{title}</h1>
          <span className="text-xs text-ink-400">
            {step === 'password' ? 'step 1 / 2' : step === 'discord-id' ? 'step 2 / 2' : 'verify'}
          </span>
        </div>

        {step === 'password' ? (
          <form onSubmit={submitPassword} className="space-y-3">
            <label className="block text-xs text-ink-400">access password</label>
            <input
              className="input"
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoFocus
              autoComplete="off"
              required
            />
            {err ? <div className="text-sm text-accent-400">{err}</div> : null}
            <button type="submit" className="btn btn-primary w-full" disabled={busy}>
              {busy ? '…' : 'continue'}
            </button>
          </form>
        ) : step === 'discord-id' ? (
          <form onSubmit={sendCode} className="space-y-3">
            <label className="block text-xs text-ink-400">your discord user id</label>
            <input
              className="input code-font"
              inputMode="numeric"
              pattern="\d*"
              value={userId}
              onChange={(e) => setUserId(e.target.value.replace(/\D/g, ''))}
              autoFocus
              placeholder="e.g. 158311538467904718"
              required
            />
            <p className="text-[11px] text-ink-400">
              in discord: user settings → advanced → enable developer mode, then right-click
              your name and copy user id. the bot will DM you a 6-digit code.
            </p>
            {err ? <div className="text-sm text-accent-400">{err}</div> : null}
            <button type="submit" className="btn btn-primary w-full" disabled={busy || !userId}>
              {busy ? '…' : 'send me a code'}
            </button>
          </form>
        ) : (
          <form onSubmit={verifyCode} className="space-y-3">
            {notice ? <div className="text-xs text-ink-300">{notice}</div> : null}
            <label className="block text-xs text-ink-400">6-digit code from your DMs</label>
            <input
              className="input code-font tracking-widest text-center text-xl"
              inputMode="numeric"
              pattern="\d{6}"
              maxLength={6}
              value={code}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
              autoFocus
              required
            />
            {err ? <div className="text-sm text-accent-400">{err}</div> : null}
            <button
              type="submit"
              className="btn btn-primary w-full"
              disabled={busy || code.length !== 6}
            >
              {busy ? '…' : 'unlock'}
            </button>
            <div className="flex items-center justify-between text-[11px] text-ink-400">
              <button
                type="button"
                onClick={() => {
                  setStep('discord-id');
                  setCode('');
                  setErr(null);
                  setNotice(null);
                }}
                className="hover:text-ink-200"
              >
                ← change user id
              </button>
              <button
                type="button"
                disabled={resendInMs > 0 || busy}
                onClick={() => sendCode()}
                className="hover:text-ink-200 disabled:opacity-40"
              >
                {resendInMs > 0 ? `resend in ${Math.ceil(resendInMs / 1000)}s` : 'resend code'}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}

export default function Page() {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen flex items-center justify-center text-ink-400 text-sm">
          …
        </div>
      }
    >
      <GateForm />
    </Suspense>
  );
}
