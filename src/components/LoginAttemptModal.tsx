'use client';
import { useEffect, useState } from 'react';

export type LoginAttempt = {
  id: string;
  accountTag: string;
  location: string;
  time: string;
};

export default function LoginAttemptModal({
  attempt,
  onAllow,
  onRefuse,
  onClose,
}: {
  attempt: LoginAttempt;
  onAllow: () => void | Promise<void>;
  onRefuse: () => void | Promise<void>;
  onClose?: () => void;
}) {
  const [busy, setBusy] = useState<'allow' | 'refuse' | null>(null);

  useEffect(() => {
    if (!onClose) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  async function go(which: 'allow' | 'refuse') {
    if (busy) return;
    setBusy(which);
    try {
      await (which === 'allow' ? onAllow() : onRefuse());
    } finally {
      setBusy(null);
    }
  }

  return (
    <div
      className="fixed inset-0 modal-backdrop flex items-center justify-center z-50 p-4"
      onClick={onClose}
    >
      <div
        className="card modal-enter w-full max-w-sm p-7"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-labelledby="login-attempt-title"
      >
        <div className="flex flex-col items-center text-center">
          <div
            className="w-14 h-14 rounded-full flex items-center justify-center mb-4"
            style={{
              background:
                'radial-gradient(60% 60% at 50% 40%, rgba(255,79,79,0.28), rgba(255,79,79,0.08))',
              border: '1px solid rgba(255,79,79,0.35)',
              boxShadow:
                '0 8px 32px -10px rgba(255,79,79,0.5), 0 0 0 1px rgba(255,79,79,0.08) inset',
            }}
          >
            <svg
              viewBox="0 0 24 24"
              width="22"
              height="22"
              fill="none"
              stroke="var(--accent-soft)"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden
            >
              <path d="M12 2 4 5v6c0 5 3.4 9.3 8 11 4.6-1.7 8-6 8-11V5l-8-3Z" />
            </svg>
          </div>

          <h2
            id="login-attempt-title"
            className="text-xl font-semibold tracking-tight text-ink-0"
          >
            Login attempt
          </h2>
          <p className="mt-1 text-sm text-ink-2 font-medium">{attempt.accountTag}</p>
        </div>

        <div
          className="mt-6 rounded-xl overflow-hidden"
          style={{
            background: 'rgba(10, 10, 14, 0.55)',
            border: '1px solid var(--border)',
          }}
        >
          <Row label="LOCATION" value={attempt.location} />
          <div className="h-px mx-4" style={{ background: 'var(--border)' }} />
          <Row label="TIME" value={attempt.time} />
        </div>

        <div className="mt-6 grid grid-cols-2 gap-3">
          <button
            type="button"
            className="btn"
            onClick={() => go('refuse')}
            disabled={busy !== null}
            style={{
              color: 'var(--accent-soft)',
              borderColor: 'rgba(255,79,79,0.25)',
            }}
          >
            {busy === 'refuse' ? <span className="spinner" /> : 'Refuse'}
          </button>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => go('allow')}
            disabled={busy !== null}
          >
            {busy === 'allow' ? <span className="spinner" /> : 'Allow'}
          </button>
        </div>

        <p className="mt-4 text-center text-[11px] text-ink-4">
          Only allow if this is you signing in right now.
        </p>
      </div>
    </div>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-center justify-between px-4 py-3">
      <span className="text-[11px] tracking-wider text-ink-3 uppercase">{label}</span>
      <span className="text-sm text-ink-1 font-medium">{value}</span>
    </div>
  );
}
