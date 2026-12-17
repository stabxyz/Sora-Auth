'use client';
import { useCallback, useEffect, useState } from 'react';
import Vault from '@/components/Vault';
import { ToastProvider } from '@/components/Toast';
import { b64decode } from '@/lib/crypto-client';

type UnlockOk = { email: string; keyB64: string };
type Phase =
  | { kind: 'loading' }
  | { kind: 'needs-discord' }
  | { kind: 'not-allowed' }
  | { kind: 'error'; message: string }
  | { kind: 'ready'; email: string; encKey: CryptoKey };

export default function Home() {
  const [phase, setPhase] = useState<Phase>({ kind: 'loading' });

  const unlock = useCallback(async () => {
    setPhase({ kind: 'loading' });
    let r: Response;
    try {
      r = await fetch('/api/vault/unlock', {
        method: 'POST',
        cache: 'no-store',
      });
    } catch {
      setPhase({ kind: 'error', message: 'network error — try again' });
      return;
    }
    if (r.status === 401) {
      setPhase({ kind: 'needs-discord' });
      return;
    }
    if (r.status === 403) {
      setPhase({ kind: 'not-allowed' });
      return;
    }
    if (!r.ok) {
      setPhase({ kind: 'error', message: `unlock failed (${r.status})` });
      return;
    }
    const j = (await r.json()) as UnlockOk;
    const raw = b64decode(j.keyB64);
    const key = await crypto.subtle.importKey(
      'raw',
      raw as BufferSource,
      'AES-GCM',
      false,
      ['encrypt', 'decrypt'],
    );
    setPhase({ kind: 'ready', email: j.email, encKey: key });
  }, []);

  useEffect(() => {
    unlock();
  }, [unlock]);

  async function logout() {
    await fetch('/api/auth/logout', { method: 'POST' });
    window.location.href = '/gate';
  }

  if (phase.kind === 'loading') {
    return (
      <div className="min-h-screen flex items-center justify-center text-ink-400 text-sm">
        unlocking…
      </div>
    );
  }

  if (phase.kind === 'needs-discord' || phase.kind === 'not-allowed') {
    const title =
      phase.kind === 'needs-discord' ? 'sign in with discord' : 'not authorized';
    const body =
      phase.kind === 'needs-discord'
        ? 'your discord sign-in has expired or was never completed. sign in again to open the vault.'
        : 'your discord account is not on the allow list. ask an admin to add you.';
    return (
      <div className="min-h-screen flex items-center justify-center p-6">
        <div className="card w-full max-w-sm p-8 text-center">
          <h1 className="text-xl font-semibold mb-3">{title}</h1>
          <p className="text-sm text-ink-400 mb-5 leading-relaxed">{body}</p>
          <a
            href="/gate"
            className="btn btn-primary w-full inline-block"
            style={{ textDecoration: 'none' }}
          >
            {phase.kind === 'needs-discord' ? 'go to sign-in' : 'back to gate'}
          </a>
        </div>
      </div>
    );
  }

  if (phase.kind === 'error') {
    return (
      <div className="min-h-screen flex items-center justify-center p-6">
        <div className="card w-full max-w-sm p-8 text-center">
          <h1 className="text-xl font-semibold mb-3">couldn&apos;t unlock</h1>
          <p className="text-sm text-accent-400 mb-5">{phase.message}</p>
          <button className="btn btn-primary w-full" onClick={unlock}>
            try again
          </button>
        </div>
      </div>
    );
  }

  return (
    <ToastProvider>
      <Vault
        encKey={phase.encKey}
        email={phase.email}
        onLock={logout}
        onLogout={logout}
      />
    </ToastProvider>
  );
}
