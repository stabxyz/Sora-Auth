'use client';
import { useState } from 'react';
import { deriveEncKey } from '@/lib/crypto-client';

export default function Unlock({
  email,
  encSaltB64,
  onUnlock,
  onLogout,
}: {
  email: string;
  encSaltB64: string;
  onUnlock: (key: CryptoKey) => void;
  onLogout: () => void;
}) {
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setErr(null);
    setBusy(true);
    try {
      const key = await deriveEncKey(password, encSaltB64);
      onUnlock(key);
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'unlock failed');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="min-h-screen flex items-center justify-center p-6">
      <form onSubmit={submit} className="card w-full max-w-sm p-8">
        <div className="mb-4">
          <div className="text-sm text-ink-400">signed in as</div>
          <div className="text-ink-100 font-medium truncate">{email}</div>
        </div>
        <label className="block text-xs text-ink-400 mb-1">vault password</label>
        <input
          className="input"
          type="password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          autoFocus
          required
        />
        {err ? <div className="mt-2 text-sm text-accent-400">{err}</div> : null}
        <button type="submit" className="btn btn-primary w-full mt-4" disabled={busy}>
          {busy ? '…' : 'unlock'}
        </button>
        <button
          type="button"
          className="btn btn-ghost w-full mt-2 text-sm"
          onClick={onLogout}
        >
          sign out
        </button>
      </form>
    </div>
  );
}
