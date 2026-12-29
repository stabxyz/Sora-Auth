'use client';
import { useEffect, useState } from 'react';
import { useToast } from './Toast';

export default function RelayDialog({ onClose }: { onClose: () => void }) {
  const [token, setToken] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [revealed, setRevealed] = useState(false);
  const toast = useToast();

  useEffect(() => {
    let alive = true;
    fetch('/api/relay/token', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((j: { token: string | null } | null) => {
        if (alive) {
          setToken(j?.token ?? null);
          setLoading(false);
        }
      })
      .catch(() => setLoading(false));
    return () => {
      alive = false;
    };
  }, []);

  async function generate() {
    setBusy(true);
    try {
      const r = await fetch('/api/relay/token', { method: 'POST' });
      const j = (await r.json()) as { token: string };
      setToken(j.token);
      setRevealed(true);
      toast.push({ text: token ? 'token rotated' : 'token generated' }, 1500);
    } finally {
      setBusy(false);
    }
  }

  async function revoke() {
    if (!confirm('revoke the relay token? the authenticator will stop forwarding.')) return;
    setBusy(true);
    try {
      await fetch('/api/relay/token', { method: 'DELETE' });
      setToken(null);
      setRevealed(false);
      toast.push({ text: 'revoked' }, 1500);
    } finally {
      setBusy(false);
    }
  }

  async function copy() {
    if (!token) return;
    try {
      await navigator.clipboard.writeText(token);
      toast.push({ text: 'copied token' }, 1500);
    } catch {
      toast.push({ text: 'copy failed' });
    }
  }

  const origin =
    typeof window !== 'undefined' ? window.location.origin : 'https://sora-auth-production.up.railway.app';
  const configJson = JSON.stringify(
    { soraRelayUrl: origin, soraRelayToken: token ?? '<token-above>' },
    null,
    2,
  );

  const masked = token
    ? revealed
      ? token
      : token.slice(0, 10) + '•'.repeat(14) + token.slice(-6)
    : null;

  return (
    <div
      className="fixed inset-0 modal-backdrop flex items-center justify-center z-40 p-4"
      onClick={onClose}
    >
      <div
        className="card modal-enter w-full max-w-lg p-6"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between mb-5">
          <h2 className="text-lg font-semibold tracking-tight">authenticator relay</h2>
          <button className="btn btn-ghost btn-icon" onClick={onClose} aria-label="close">
            ✕
          </button>
        </div>

        <p className="text-sm text-ink-3 mb-4">
          your desktop Authenticator forwards riot login pushes here. generate a token,
          drop it in the app's <code className="code-font text-ink-1">push.config.json</code>,
          and every push lands in the vault as a live attempt.
        </p>

        <div className="space-y-4">
          <div>
            <label className="block text-xs text-ink-3 mb-1.5 uppercase tracking-wider">
              relay token
            </label>
            {loading ? (
              <div className="h-10 rounded-md shimmer" />
            ) : token ? (
              <div className="flex gap-2">
                <div
                  className="input code-font text-xs flex-1 flex items-center overflow-hidden"
                  onClick={() => setRevealed((v) => !v)}
                  style={{ cursor: 'pointer' }}
                  title={revealed ? 'hide' : 'reveal'}
                >
                  {masked}
                </div>
                <button className="btn" onClick={copy} disabled={busy}>
                  copy
                </button>
              </div>
            ) : (
              <div className="text-sm text-ink-3 italic">no token yet — generate one below.</div>
            )}
          </div>

          <div className="flex gap-2">
            <button
              className="btn btn-primary"
              onClick={generate}
              disabled={busy}
            >
              {busy ? <span className="spinner" /> : token ? 'rotate' : 'generate'}
            </button>
            {token ? (
              <button className="btn" onClick={revoke} disabled={busy}>
                revoke
              </button>
            ) : null}
          </div>

          {token ? (
            <div>
              <label className="block text-xs text-ink-3 mb-1.5 uppercase tracking-wider">
                save as sora-relay.json
              </label>
              <pre
                className="code-font text-xs rounded-md p-3 overflow-x-auto"
                style={{
                  background: 'rgba(10,10,14,0.7)',
                  border: '1px solid var(--border)',
                  color: 'var(--ink-2)',
                }}
              >
                {configJson}
              </pre>
              <p className="text-[11px] text-ink-4 mt-2">
                drop the file at{' '}
                <code className="code-font">%APPDATA%\authenticator\sora-relay.json</code>,
                then restart the Authenticator. the patched build reads it on boot.
              </p>
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}
