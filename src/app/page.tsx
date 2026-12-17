'use client';
import { useCallback, useEffect, useState } from 'react';
import Login from '@/components/Login';
import Unlock from '@/components/Unlock';
import Vault from '@/components/Vault';
import { ToastProvider } from '@/components/Toast';

type Me = { email: string; encSaltB64: string } | null;

export default function Home() {
  const [me, setMe] = useState<Me | undefined>(undefined);
  const [encKey, setEncKey] = useState<CryptoKey | null>(null);

  const refreshMe = useCallback(async () => {
    const r = await fetch('/api/me');
    if (!r.ok) {
      setMe(null);
      return;
    }
    const j = (await r.json()) as { user: Me };
    setMe(j.user ?? null);
  }, []);

  useEffect(() => {
    refreshMe();
  }, [refreshMe]);

  async function logout() {
    await fetch('/api/auth/logout', { method: 'POST' });
    setEncKey(null);
    setMe(null);
  }

  let body: React.ReactNode;
  if (me === undefined) {
    body = (
      <div className="min-h-screen flex items-center justify-center text-ink-400 text-sm">
        loading…
      </div>
    );
  } else if (me === null) {
    body = (
      <Login
        onSignedIn={(key, _salt, email) => {
          setEncKey(key);
          setMe({ email, encSaltB64: _salt });
        }}
      />
    );
  } else if (!encKey) {
    body = (
      <Unlock
        email={me.email}
        encSaltB64={me.encSaltB64}
        onUnlock={(k) => setEncKey(k)}
        onLogout={logout}
      />
    );
  } else {
    body = (
      <Vault
        encKey={encKey}
        email={me.email}
        onLock={() => setEncKey(null)}
        onLogout={logout}
      />
    );
  }

  return <ToastProvider>{body}</ToastProvider>;
}
