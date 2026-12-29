'use client';
import { useEffect, useState } from 'react';

export type LoginAttempt = {
  id: string;
  accountTag: string;
  location: string;
  time: string;
  gameName?: string | null;
  tagLine?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  ipAddress?: string | null;
  cluster?: string | null;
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

  const coords = formatCoords(attempt.latitude, attempt.longitude);
  const mapHref =
    attempt.latitude != null && attempt.longitude != null
      ? `https://www.openstreetmap.org/?mlat=${attempt.latitude}&mlon=${attempt.longitude}&zoom=10`
      : null;

  const riotIdLine = formatRiotId(attempt);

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
          <p className="mt-1 text-sm text-ink-2 font-medium">{riotIdLine}</p>
        </div>

        <div
          className="mt-6 rounded-xl overflow-hidden"
          style={{
            background: 'rgba(10, 10, 14, 0.55)',
            border: '1px solid var(--border)',
          }}
        >
          <Row label="LOCATION" value={attempt.location || 'unknown'} />
          {coords ? (
            <>
              <Divider />
              <Row
                label="COORDS"
                value={coords}
                trailing={
                  mapHref ? (
                    <a
                      href={mapHref}
                      target="_blank"
                      rel="noreferrer"
                      className="text-[11px] text-accent-soft hover:underline ml-2 shrink-0"
                    >
                      map
                    </a>
                  ) : null
                }
              />
            </>
          ) : null}
          {attempt.ipAddress ? (
            <>
              <Divider />
              <Row label="IP" value={attempt.ipAddress} mono />
            </>
          ) : null}
          {attempt.cluster ? (
            <>
              <Divider />
              <Row label="CLUSTER" value={attempt.cluster} mono />
            </>
          ) : null}
          <Divider />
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

function Row({
  label,
  value,
  trailing,
  mono,
}: {
  label: string;
  value: string;
  trailing?: React.ReactNode;
  mono?: boolean;
}) {
  return (
    <div className="flex items-center justify-between px-4 py-3 gap-3">
      <span className="text-[11px] tracking-wider text-ink-3 uppercase shrink-0">
        {label}
      </span>
      <span
        className={
          'text-sm text-ink-1 font-medium truncate text-right ' +
          (mono ? 'code-font text-xs' : '')
        }
        title={value}
      >
        {value}
      </span>
      {trailing}
    </div>
  );
}

function Divider() {
  return <div className="h-px mx-4" style={{ background: 'var(--border)' }} />;
}

function formatRiotId(a: LoginAttempt): string {
  if (a.gameName && a.tagLine) return `${a.gameName}#${a.tagLine}`;
  return a.accountTag;
}

function formatCoords(lat: number | null | undefined, lon: number | null | undefined): string | null {
  if (
    lat == null ||
    lon == null ||
    !Number.isFinite(lat) ||
    !Number.isFinite(lon)
  ) {
    return null;
  }
  return `${lat.toFixed(3)}, ${lon.toFixed(3)}`;
}
