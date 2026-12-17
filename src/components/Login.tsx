'use client';
import { useState } from 'react';
import { deriveAuthHash, deriveEncKey, newSaltB64 } from '@/lib/crypto-client';

type Props = {
  onSignedIn: (encKey: CryptoKey, encSaltB64: string, email: string) => void;
};

export default function Login({ onSignedIn }: Props) {
  const [mode, setMode] = useState<'signin' | 'signup'>('signin');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [password2, setPassword2] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setErr(null);
    if (!email || !password) return;
    if (mode === 'signup' && password !== password2) {
      setErr('passwords do not match');
      return;
    }
    if (mode === 'signup' && password.length < 10) {
      setErr('password must be at least 10 characters');
      return;
    }
    setBusy(true);
    try {
      if (mode === 'signup') {
        const authSaltB64 = newSaltB64(16);
        const encSaltB64 = newSaltB64(16);
        const authHashB64 = await deriveAuthHash(password, authSaltB64);
        const encKey = await deriveEncKey(password, encSaltB64);
        const res = await fetch('/api/auth/signup', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ email, authHashB64, authSaltB64, encSaltB64 }),
        });
        if (!res.ok) {
          const j = await res.json().catch(() => ({}));
          throw new Error(j.error ?? `signup failed (${res.status})`);
        }
        onSignedIn(encKey, encSaltB64, email.trim().toLowerCase());
      } else {
        const saltRes = await fetch('/api/auth/salts', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ email }),
        });
        const salts = (await saltRes.json()) as {
          authSaltB64: string;
          encSaltB64: string;
          stub?: boolean;
        };
        const authHashB64 = await deriveAuthHash(password, salts.authSaltB64);
        const encKey = await deriveEncKey(password, salts.encSaltB64);
        const res = await fetch('/api/auth/login', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ email, authHashB64 }),
        });
        if (!res.ok) {
          const j = await res.json().catch(() => ({}));
          throw new Error(j.error ?? 'invalid credentials');
        }
        onSignedIn(encKey, salts.encSaltB64, email.trim().toLowerCase());
      }
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="min-h-screen flex items-center justify-center p-6">
      <div className="card w-full max-w-sm p-8">
        <div className="flex items-center justify-between mb-6">
          <h1 className="text-xl font-semibold">Authenticator</h1>
          <span className="text-xs text-ink-400">self-hosted</span>
        </div>
        <form onSubmit={submit} className="space-y-3">
          <label className="block text-xs text-ink-400 mb-1">email</label>
          <input
            className="input"
            type="email"
            autoComplete="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            required
          />
          <label className="block text-xs text-ink-400 mb-1 mt-2">password</label>
          <input
            className="input"
            type="password"
            autoComplete={mode === 'signup' ? 'new-password' : 'current-password'}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
          />
          {mode === 'signup' ? (
            <>
              <label className="block text-xs text-ink-400 mb-1 mt-2">confirm</label>
              <input
                className="input"
                type="password"
                autoComplete="new-password"
                value={password2}
                onChange={(e) => setPassword2(e.target.value)}
                required
              />
            </>
          ) : null}
          {err ? <div className="text-sm text-accent-400">{err}</div> : null}
          <button
            type="submit"
            disabled={busy}
            className="btn btn-primary w-full mt-2"
          >
            {busy ? '…' : mode === 'signin' ? 'sign in' : 'create vault'}
          </button>
        </form>
        <div className="mt-5 text-center text-sm text-ink-400">
          {mode === 'signin' ? (
            <>
              no account?{' '}
              <button
                className="text-ink-200 hover:text-white underline-offset-2 hover:underline"
                onClick={() => {
                  setMode('signup');
                  setErr(null);
                }}
              >
                create one
              </button>
            </>
          ) : (
            <>
              have an account?{' '}
              <button
                className="text-ink-200 hover:text-white underline-offset-2 hover:underline"
                onClick={() => {
                  setMode('signin');
                  setErr(null);
                }}
              >
                sign in
              </button>
            </>
          )}
        </div>
        <p className="mt-6 text-[11px] leading-relaxed text-ink-400">
          your password never leaves your browser. seeds are encrypted on-device
          with AES-GCM; only ciphertext is stored on the server.
        </p>
      </div>
    </div>
  );
}
