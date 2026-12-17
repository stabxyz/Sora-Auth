'use client';
import { Suspense, useState } from 'react';
import { useSearchParams } from 'next/navigation';

function GateForm() {
  const sp = useSearchParams();
  const next = sp.get('next') ?? '/';
  const [pw, setPw] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    try {
      const r = await fetch('/api/gate/open', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ password: pw }),
      });
      if (!r.ok) {
        const j = await r.json().catch(() => ({}));
        throw new Error(j.error ?? 'wrong password');
      }
      window.location.href = next.startsWith('/') ? next : '/';
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  }

  return (
    <div className="min-h-screen flex items-center justify-center p-6">
      <form onSubmit={submit} className="card w-full max-w-sm p-8">
        <div className="mb-5 flex items-center justify-between">
          <h1 className="text-xl font-semibold">Sora Auth</h1>
          <span className="text-xs text-ink-400">access code</span>
        </div>
        <label className="block text-xs text-ink-400 mb-1">password</label>
        <input
          className="input"
          type="password"
          value={pw}
          onChange={(e) => setPw(e.target.value)}
          autoFocus
          required
        />
        {err ? <div className="mt-2 text-sm text-accent-400">{err}</div> : null}
        <button type="submit" className="btn btn-primary w-full mt-4" disabled={busy}>
          {busy ? '…' : 'unlock'}
        </button>
        <p className="mt-5 text-[11px] text-ink-400">
          this gate protects the vault's sign-up / sign-in surface. only after
          unlocking it do you get to the per-user account layer.
        </p>
      </form>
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
