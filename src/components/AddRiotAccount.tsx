'use client';

// Multi-step Riot sign-in → enroll dialog. Drives the full flow that the local
// (Electron) Authenticator used to run: creds, optional hCaptcha, optional
// email MFA, confirm, enroll. No TOTP seed is ever generated client-side; the
// server runs Riot's `riotmobile enable` endpoint and stores the per-account
// seed encrypted. On success the vault's regular list refreshes to show the
// new entry.

import { useEffect, useMemo, useRef, useState } from 'react';
import { useToast } from './Toast';

type Step = 'auth' | 'captcha' | 'mfa' | 'ready' | 'enrolling' | 'done' | 'error';

type SigninResponse = {
  signinToken?: string;
  stage: 'ok' | 'ready' | 'need_mfa' | 'mfa' | 'need_captcha' | 'captcha';
  sitekey?: string;
  emailHint?: string;
  codeLength?: number;
  riotId?: string;
  puuid?: string;
  // Set by /api/riot/captcha when Riot replays the captcha challenge:
  // the hCaptcha token the UI just sent is already burned, so the widget
  // must produce a fresh one before we PUT /authentication again.
  freshTokenRequired?: boolean;
  replaysLeft?: number;
};

type RiotAccountDto = {
  id: string;
  riotId: string;
  puuid: string;
  gameName: string;
  tagLine: string;
  device: string;
  pushState: 'pending' | 'registered' | 'failed' | 'disabled' | string;
  pushLastSyncAt: string | null;
  pushLastError: string | null;
  createdAt: string;
  updatedAt: string;
};

type EnrollResponse = {
  account: RiotAccountDto;
};

type HCaptchaGlobal = {
  render: (
    container: string | HTMLElement,
    opts: {
      sitekey: string;
      callback?: (token: string) => void;
      'error-callback'?: () => void;
      'expired-callback'?: () => void;
      size?: 'normal' | 'compact' | 'invisible';
      theme?: 'light' | 'dark';
    },
  ) => string;
  execute: (widgetId: string) => void;
  reset: (widgetId?: string) => void;
  remove: (widgetId: string) => void;
};

declare global {
  interface Window {
    hcaptcha?: HCaptchaGlobal;
  }
}

export default function AddRiotAccount({
  onClose,
  onEnrolled,
}: {
  onClose: () => void;
  onEnrolled?: () => void;
}) {
  const [step, setStep] = useState<Step>('auth');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPw, setShowPw] = useState(false);

  const [signinToken, setSigninToken] = useState<string | null>(null);
  const [emailHint, setEmailHint] = useState<string>('');
  const [codeLength, setCodeLength] = useState(6);
  const [sitekey, setSitekey] = useState<string>('');
  const [mfaCode, setMfaCode] = useState('');

  const [device, setDevice] = useState(() => randomDeviceName());
  const [confirmAck, setConfirmAck] = useState(false);

  const [riotId, setRiotId] = useState<string>('');
  const [pushEnabled, setPushEnabled] = useState<boolean>(false);
  const [pushError, setPushError] = useState<string | null>(null);

  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const toast = useToast();
  const captchaBoxRef = useRef<HTMLDivElement | null>(null);
  const captchaIdRef = useRef<string | null>(null);
  // Password lives only in React state and this ref. The ref lets the
  // hCaptcha callback (captured at widget-mount time) read the current
  // password without re-mounting the widget on every keystroke. Nothing
  // persists outside the component: unmount drops both.
  const passwordRef = useRef<string>('');
  passwordRef.current = password;

  // ESC closes, except while busy to avoid orphaning a running enroll.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) {
        void cancel();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [busy, signinToken]);

  // Mount hCaptcha widget when captcha step opens.
  useEffect(() => {
    if (step !== 'captcha' || !sitekey) return;
    let cancelled = false;
    const renderWidget = () => {
      if (cancelled) return;
      const hc = window.hcaptcha;
      const box = captchaBoxRef.current;
      if (!hc || !box) return;
      try {
        if (captchaIdRef.current) hc.remove(captchaIdRef.current);
      } catch {
        /* ignore */
      }
      captchaIdRef.current = hc.render(box, {
        sitekey,
        theme: 'dark',
        size: 'normal',
        callback: (token: string) => {
          void submitCaptcha(token);
        },
        'error-callback': () => setErr('hcaptcha widget error'),
        'expired-callback': () => {
          try {
            if (captchaIdRef.current) hc.reset(captchaIdRef.current);
          } catch {
            /* ignore */
          }
        },
      });
    };
    if (window.hcaptcha) {
      renderWidget();
      return () => {
        cancelled = true;
      };
    }
    const existing = document.querySelector('script[data-hcaptcha-api]') as HTMLScriptElement | null;
    const script =
      existing ??
      Object.assign(document.createElement('script'), {
        src: 'https://js.hcaptcha.com/1/api.js?render=explicit&onload=__soraHcaptchaOnload',
        async: true,
        defer: true,
      });
    if (!existing) {
      script.setAttribute('data-hcaptcha-api', '1');
      (window as unknown as Record<string, unknown>).__soraHcaptchaOnload = renderWidget;
      document.head.appendChild(script);
    } else {
      const check = setInterval(() => {
        if (window.hcaptcha) {
          clearInterval(check);
          renderWidget();
        }
      }, 120);
      // give up after 10s — the user can retry
      setTimeout(() => clearInterval(check), 10_000);
    }
    return () => {
      cancelled = true;
      if (captchaIdRef.current && window.hcaptcha) {
        try {
          window.hcaptcha.remove(captchaIdRef.current);
        } catch {
          /* ignore */
        }
        captchaIdRef.current = null;
      }
    };
  }, [step, sitekey]);

  async function submitSignin(e?: React.FormEvent) {
    e?.preventDefault();
    setErr(null);
    if (!username.trim() || !password) {
      setErr('email and password required');
      return;
    }
    setBusy(true);
    try {
      const r = await fetch('/api/riot/signin', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ username: username.trim(), password }),
      });
      await handleSigninResponse(r);
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'network error');
    } finally {
      setBusy(false);
    }
  }

  async function submitCaptcha(token: string) {
    setErr(null);
    if (!signinToken) {
      setErr('signin session missing');
      return;
    }
    // Password is re-sent with every captcha submit — the server never
    // persists it, and each hCaptcha token is one-shot, so a fresh PUT
    // needs both. Read through the ref so the widget's at-mount callback
    // picks up the current value without the effect re-running.
    const pw = passwordRef.current;
    if (!pw) {
      setErr('password cleared — start over');
      setStep('auth');
      return;
    }
    setBusy(true);
    try {
      const r = await fetch('/api/riot/captcha', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          signinToken,
          hcaptchaToken: token,
          password: pw,
        }),
      });
      await handleSigninResponse(r);
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'network error');
    } finally {
      setBusy(false);
    }
  }

  async function submitMfa(e?: React.FormEvent) {
    e?.preventDefault();
    setErr(null);
    const code = mfaCode.replace(/\s+/g, '');
    if (!/^\d{4,8}$/.test(code)) {
      setErr('enter the code from your email');
      return;
    }
    if (!signinToken) {
      setErr('signin session missing');
      return;
    }
    setBusy(true);
    try {
      const r = await fetch('/api/riot/mfa', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ signinToken, code }),
      });
      await handleSigninResponse(r);
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'network error');
    } finally {
      setBusy(false);
    }
  }

  async function handleSigninResponse(r: Response): Promise<void> {
    if (!r.ok) {
      const j = (await r.json().catch(() => ({ error: `HTTP ${r.status}` }))) as {
        error?: string;
      };
      throw new Error(j.error ?? `HTTP ${r.status}`);
    }
    const j = (await r.json()) as SigninResponse;
    if (j.signinToken) setSigninToken(j.signinToken);
    const stage = j.stage;
    if (stage === 'ok' || stage === 'ready') {
      if (j.riotId) setRiotId(j.riotId);
      setStep('ready');
      return;
    }
    if (stage === 'need_captcha' || stage === 'captcha') {
      const nextSitekey = j.sitekey ?? sitekey;
      const sitekeyChanged = !!j.sitekey && j.sitekey !== sitekey;
      if (sitekeyChanged) {
        // Sitekey rotated: the mount effect will re-render the widget
        // with the new key, which also produces a fresh token.
        setSitekey(j.sitekey!);
      } else if (j.freshTokenRequired) {
        // Same sitekey, but the last token was burned on the server.
        // Reset the widget in-place to coax a fresh solve out of it.
        const id = captchaIdRef.current;
        if (id && window.hcaptcha) {
          try {
            window.hcaptcha.reset(id);
          } catch {
            /* ignore */
          }
        }
        setErr(
          j.replaysLeft != null
            ? `verification needs another try (${j.replaysLeft} left)`
            : 'verification needs another try',
        );
      } else if (j.sitekey) {
        setSitekey(j.sitekey);
      }
      // nextSitekey is only read to keep sitekeyChanged's logic honest;
      // the actual state update happens above. Silence the lint:
      void nextSitekey;
      setStep('captcha');
      return;
    }
    if (stage === 'need_mfa' || stage === 'mfa') {
      setEmailHint(j.emailHint ?? '');
      setCodeLength(j.codeLength ?? 6);
      setStep('mfa');
      return;
    }
    throw new Error(`unknown stage: ${stage}`);
  }

  async function submitEnroll() {
    setErr(null);
    if (!signinToken) {
      setErr('signin session missing');
      return;
    }
    setBusy(true);
    setStep('enrolling');
    try {
      const r = await fetch('/api/riot/accounts', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ signinToken, device: device.trim() || undefined }),
      });
      if (!r.ok) {
        const j = (await r.json().catch(() => ({ error: `HTTP ${r.status}` }))) as {
          error?: string;
        };
        throw new Error(j.error ?? `HTTP ${r.status}`);
      }
      const j = (await r.json()) as EnrollResponse;
      const acc = j.account;
      setRiotId(acc.riotId);
      setPushEnabled(acc.pushState === 'registered');
      setPushError(acc.pushLastError ?? null);
      // Enroll complete — the password has no job left to do. Drop it
      // from state and the ref before rendering the done screen.
      setPassword('');
      passwordRef.current = '';
      setStep('done');
      toast.push({ text: `linked ${acc.riotId}` }, 1800);
      onEnrolled?.();
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'enroll failed');
      setStep('error');
    } finally {
      setBusy(false);
    }
  }

  async function cancel(): Promise<void> {
    if (signinToken) {
      try {
        await fetch('/api/riot/cancel', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ signinToken }),
          keepalive: true,
        });
      } catch {
        /* best-effort */
      }
    }
    // Belt-and-braces: React unmount already drops this state, but clear
    // it explicitly so a long async cancel can't leave the password
    // reachable through the ref for an extra tick.
    setPassword('');
    passwordRef.current = '';
    onClose();
  }

  const headline = useMemo(() => {
    switch (step) {
      case 'auth':
        return 'link Riot account';
      case 'captcha':
        return 'verify you are human';
      case 'mfa':
        return 'email code';
      case 'ready':
        return 'confirm enrollment';
      case 'enrolling':
        return 'linking account';
      case 'done':
        return 'linked';
      case 'error':
        return 'something broke';
    }
  }, [step]);

  return (
    <div
      className="fixed inset-0 modal-backdrop flex items-center justify-center z-40 p-4"
      onClick={busy ? undefined : () => void cancel()}
    >
      <div
        className="card modal-enter w-full max-w-md p-6"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
      >
        <div className="flex items-center justify-between mb-5">
          <h2 className="text-lg font-semibold tracking-tight">{headline}</h2>
          <button
            className="btn btn-ghost btn-icon"
            onClick={() => void cancel()}
            aria-label="close"
            disabled={busy && step === 'enrolling'}
          >
            ✕
          </button>
        </div>

        <StepIndicator step={step} />

        {step === 'auth' ? (
          <form className="space-y-4 mt-4" onSubmit={submitSignin}>
            <Field label="riot email or username">
              <input
                className="input"
                autoComplete="username"
                autoCapitalize="none"
                spellCheck={false}
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                autoFocus
              />
            </Field>
            <Field label="password">
              <div className="relative">
                <input
                  className="input pr-20"
                  type={showPw ? 'text' : 'password'}
                  autoComplete="current-password"
                  spellCheck={false}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                />
                <button
                  type="button"
                  onClick={() => setShowPw((v) => !v)}
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-xs text-ink-3 hover:text-ink-1 px-2 py-1 rounded"
                  tabIndex={-1}
                >
                  {showPw ? 'hide' : 'show'}
                </button>
              </div>
            </Field>
            <ErrorBox err={err} />
            <div className="flex gap-2 justify-end pt-1">
              <button
                type="button"
                className="btn btn-ghost"
                onClick={() => void cancel()}
                disabled={busy}
              >
                cancel
              </button>
              <button type="submit" className="btn btn-primary" disabled={busy}>
                {busy ? <span className="spinner" /> : 'sign in'}
              </button>
            </div>
          </form>
        ) : null}

        {step === 'captcha' ? (
          <div className="mt-4">
            <p className="text-sm text-ink-3 mb-3">
              Riot asked us to verify. Solve the hCaptcha challenge below — we never see the
              answer, just the token your browser produces.
            </p>
            <div
              ref={captchaBoxRef}
              className="min-h-[82px] flex items-center justify-center rounded-xl p-2"
              style={{ background: 'rgba(0,0,0,0.2)', border: '1px solid var(--border)' }}
            />
            <ErrorBox err={err} />
            <div className="flex gap-2 justify-end mt-4">
              <button
                type="button"
                className="btn btn-ghost"
                onClick={() => void cancel()}
                disabled={busy}
              >
                cancel
              </button>
              <button
                type="button"
                className="btn"
                onClick={() => {
                  setErr(null);
                  const id = captchaIdRef.current;
                  if (window.hcaptcha && id) {
                    try {
                      window.hcaptcha.reset(id);
                    } catch {
                      /* ignore */
                    }
                  }
                }}
                disabled={busy}
              >
                reset
              </button>
            </div>
          </div>
        ) : null}

        {step === 'mfa' ? (
          <form className="space-y-4 mt-4" onSubmit={submitMfa}>
            <p className="text-sm text-ink-3">
              Riot sent a {codeLength}-digit code to{' '}
              <span className="text-ink-1 font-medium">{emailHint || 'your email'}</span>. Enter
              it to finish signing in.
            </p>
            <Field label="verification code">
              <input
                className="input code-font tracking-[0.3em] text-center text-lg"
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={codeLength + 2}
                value={mfaCode}
                onChange={(e) =>
                  setMfaCode(e.target.value.replace(/\D/g, '').slice(0, codeLength))
                }
                autoFocus
              />
            </Field>
            <ErrorBox err={err} />
            <div className="flex gap-2 justify-end">
              <button
                type="button"
                className="btn btn-ghost"
                onClick={() => void cancel()}
                disabled={busy}
              >
                cancel
              </button>
              <button type="submit" className="btn btn-primary" disabled={busy}>
                {busy ? <span className="spinner" /> : 'verify'}
              </button>
            </div>
          </form>
        ) : null}

        {step === 'ready' ? (
          <div className="mt-4 space-y-4">
            <p className="text-sm text-ink-3">
              signed in as{' '}
              <span className="text-ink-1 font-medium">{riotId || 'your riot account'}</span>.
            </p>
            <div
              className="rounded-xl p-4 text-xs leading-relaxed"
              style={{
                background: 'rgba(255,79,79,0.06)',
                border: '1px solid rgba(255,79,79,0.25)',
                color: 'var(--ink-2)',
              }}
            >
              <div className="text-accent-soft font-semibold text-[11px] tracking-wider uppercase mb-2">
                heads up
              </div>
              Enrolling will replace the Riot Mobile authenticator you may have on your phone —
              only this web vault will produce valid codes and receive push approvals for this
              account afterwards.
            </div>
            <Field label="device label (shown on Riot's security page)">
              <input
                className="input"
                value={device}
                onChange={(e) => setDevice(e.target.value)}
                spellCheck={false}
              />
            </Field>
            <label className="flex items-start gap-2 text-sm text-ink-2 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={confirmAck}
                onChange={(e) => setConfirmAck(e.target.checked)}
                className="mt-0.5"
              />
              <span>i understand this replaces my existing Riot Mobile authenticator.</span>
            </label>
            <ErrorBox err={err} />
            <div className="flex gap-2 justify-end">
              <button
                type="button"
                className="btn btn-ghost"
                onClick={() => void cancel()}
                disabled={busy}
              >
                cancel
              </button>
              <button
                type="button"
                className="btn btn-primary"
                onClick={submitEnroll}
                disabled={busy || !confirmAck}
              >
                {busy ? <span className="spinner" /> : 'confirm & enroll'}
              </button>
            </div>
          </div>
        ) : null}

        {step === 'enrolling' ? (
          <div className="mt-4 flex flex-col items-center py-8 text-center">
            <span className="spinner" style={{ width: 22, height: 22 }} />
            <p className="mt-4 text-sm text-ink-2">rotating the seed, registering push…</p>
            <p className="mt-1 text-[11px] text-ink-4">
              hold tight — this takes up to 12 seconds on first run.
            </p>
          </div>
        ) : null}

        {step === 'done' ? (
          <div className="mt-4 space-y-4">
            <div className="flex flex-col items-center text-center py-2">
              <div
                className="w-12 h-12 rounded-full flex items-center justify-center mb-3"
                style={{
                  background:
                    'radial-gradient(60% 60% at 50% 40%, rgba(255,79,79,0.28), rgba(255,79,79,0.08))',
                  border: '1px solid rgba(255,79,79,0.35)',
                }}
              >
                <svg
                  viewBox="0 0 24 24"
                  width="20"
                  height="20"
                  fill="none"
                  stroke="var(--accent-soft)"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <path d="m5 13 4 4L19 7" />
                </svg>
              </div>
              <p className="text-base font-medium">{riotId}</p>
              <p className="mt-1 text-xs text-ink-3">
                {pushEnabled
                  ? 'push approvals ON — login prompts land in your vault'
                  : 'push approvals DOWN — codes still work, but approvals need re-register'}
              </p>
              {pushError ? (
                <p className="mt-2 text-[11px] text-accent-soft">{pushError}</p>
              ) : null}
            </div>
            <div className="flex justify-end">
              <button className="btn btn-primary" onClick={onClose}>
                done
              </button>
            </div>
          </div>
        ) : null}

        {step === 'error' ? (
          <div className="mt-4 space-y-4">
            <ErrorBox err={err ?? 'unknown error'} />
            <div className="flex gap-2 justify-end">
              <button
                className="btn btn-ghost"
                onClick={() => {
                  setErr(null);
                  setStep('auth');
                }}
              >
                start over
              </button>
              <button className="btn btn-primary" onClick={onClose}>
                close
              </button>
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}

function StepIndicator({ step }: { step: Step }) {
  const order: Step[] = ['auth', 'captcha', 'mfa', 'ready', 'done'];
  const idx = order.indexOf(step);
  const done = step === 'done';
  const activeIdx = step === 'enrolling' ? order.indexOf('ready') : idx;
  return (
    <div className="flex items-center gap-2">
      {['sign in', 'verify', 'confirm'].map((label, i) => {
        const dotActive = i <= Math.min(activeIdx, 2) || done;
        return (
          <div key={label} className="flex items-center gap-2 flex-1">
            <span
              className="rounded-full w-1.5 h-1.5 shrink-0"
              style={{
                background: dotActive ? 'var(--accent-soft)' : 'rgba(255,255,255,0.12)',
                boxShadow: dotActive ? '0 0 0 3px rgba(255,79,79,0.14)' : 'none',
              }}
            />
            <span
              className={
                'text-[10px] tracking-wider uppercase ' +
                (dotActive ? 'text-ink-2' : 'text-ink-4')
              }
            >
              {label}
            </span>
            {i < 2 ? (
              <span
                className="flex-1 h-px"
                style={{
                  background:
                    i < activeIdx ? 'var(--accent-soft)' : 'rgba(255,255,255,0.08)',
                }}
              />
            ) : null}
          </div>
        );
      })}
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <label className="block text-xs text-ink-3 mb-1.5 uppercase tracking-wider">
        {label}
      </label>
      {children}
    </div>
  );
}

function ErrorBox({ err }: { err: string | null }) {
  if (!err) return null;
  return (
    <div
      className="text-sm px-3 py-2 rounded-lg"
      style={{
        color: 'var(--accent-soft)',
        background: 'rgba(255, 79, 79, 0.08)',
        border: '1px solid rgba(255, 79, 79, 0.25)',
      }}
    >
      {err}
    </div>
  );
}

const DEVICE_POOL = [
  'iPhone 15 Pro',
  'iPhone 15',
  'iPhone 14 Pro',
  'Pixel 8 Pro',
  'Pixel 8',
  'Galaxy S24 Ultra',
  'Galaxy S24',
  'OnePlus 12',
  'Xiaomi 14',
];

function randomDeviceName(): string {
  return DEVICE_POOL[Math.floor(Math.random() * DEVICE_POOL.length)];
}
