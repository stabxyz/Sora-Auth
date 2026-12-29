'use client';

// Live list of Riot accounts the server is authenticating for. Polls every
// 10s so pushState transitions ("registered" → "expired" after a day) show up
// without a page reload. Each row offers re-register (fast path when just the
// ritoplus access token aged out), re-sign in (full re-auth, picks fresh SSO
// cookies), and remove (detach on our side, optional revoke on Riot's).

import { useCallback, useEffect, useState } from 'react';
import { useToast } from './Toast';

export type RiotAccountDto = {
  id: string;
  riotId: string;
  puuid: string;
  device: string;
  pushState: 'pending' | 'registered' | 'expired' | 'failed' | string;
  pushLastSyncAt: string | null;
  pushLastError: string | null;
  createdAt: string;
  updatedAt: string;
};

export default function RiotAccountsList({
  onAdd,
  onResign,
}: {
  onAdd: () => void;
  onResign?: (account: RiotAccountDto) => void;
}) {
  const [rows, setRows] = useState<RiotAccountDto[] | null>(null);
  const [pending, setPending] = useState<Record<string, 'register' | 'remove'>>({});
  const toast = useToast();

  const refresh = useCallback(async () => {
    try {
      const r = await fetch('/api/riot/accounts', { cache: 'no-store' });
      if (!r.ok) return;
      const j = (await r.json()) as { accounts: RiotAccountDto[] };
      setRows(j.accounts);
    } catch {
      /* next tick retries */
    }
  }, []);

  useEffect(() => {
    void refresh();
    const id = setInterval(() => void refresh(), 10_000);
    return () => clearInterval(id);
  }, [refresh]);

  async function registerPush(row: RiotAccountDto): Promise<void> {
    setPending((p) => ({ ...p, [row.id]: 'register' }));
    try {
      const r = await fetch(`/api/riot/accounts/${row.id}/register-push`, {
        method: 'POST',
      });
      if (!r.ok) {
        const j = (await r.json().catch(() => ({ error: `HTTP ${r.status}` }))) as {
          error?: string;
        };
        throw new Error(j.error ?? `HTTP ${r.status}`);
      }
      const j = (await r.json()) as { pushState: string; pushLastError?: string | null };
      toast.push(
        {
          text:
            j.pushState === 'registered'
              ? `push live on ${row.riotId}`
              : `push ${j.pushState}: ${j.pushLastError ?? 'see dashboard'}`,
        },
        2200,
      );
      await refresh();
    } catch (e) {
      toast.push({ text: `register: ${e instanceof Error ? e.message : String(e)}` });
    } finally {
      setPending((p) => {
        const next = { ...p };
        delete next[row.id];
        return next;
      });
    }
  }

  async function remove(row: RiotAccountDto, revoke: boolean): Promise<void> {
    if (
      !confirm(
        revoke
          ? `remove ${row.riotId} and revoke Riot Mobile on Riot's side?`
          : `remove ${row.riotId} from this vault?`,
      )
    )
      return;
    setPending((p) => ({ ...p, [row.id]: 'remove' }));
    try {
      const r = await fetch(
        `/api/riot/accounts/${row.id}${revoke ? '?revoke=1' : ''}`,
        { method: 'DELETE' },
      );
      if (!r.ok) {
        const j = (await r.json().catch(() => ({ error: `HTTP ${r.status}` }))) as {
          error?: string;
        };
        throw new Error(j.error ?? `HTTP ${r.status}`);
      }
      toast.push({ text: `removed ${row.riotId}` }, 1800);
      await refresh();
    } catch (e) {
      toast.push({ text: `remove: ${e instanceof Error ? e.message : String(e)}` });
    } finally {
      setPending((p) => {
        const next = { ...p };
        delete next[row.id];
        return next;
      });
    }
  }

  const connected = (row: RiotAccountDto): boolean => {
    if (row.pushState !== 'registered') return false;
    if (!row.pushLastSyncAt) return true;
    const age = Date.now() - new Date(row.pushLastSyncAt).getTime();
    return age < 24 * 60 * 60_000;
  };

  return (
    <div>
      <div className="flex items-center justify-between mb-4">
        <div>
          <h3 className="text-sm font-semibold tracking-tight">linked riot accounts</h3>
          <p className="text-[11px] text-ink-4 mt-0.5">
            push approvals land in the vault when an account is registered.
          </p>
        </div>
        <button className="btn btn-primary" onClick={onAdd}>
          <span className="text-base leading-none">+</span>
          <span>add account</span>
        </button>
      </div>

      {rows === null ? (
        <div className="space-y-2">
          {[0, 1].map((i) => (
            <div key={i} className="h-16 rounded-xl shimmer" style={{ opacity: 1 - i * 0.25 }} />
          ))}
        </div>
      ) : rows.length === 0 ? (
        <div
          className="rounded-xl py-10 text-center"
          style={{ border: '1px dashed var(--border)' }}
        >
          <p className="text-sm text-ink-2">no accounts linked yet</p>
          <p className="text-[11px] text-ink-4 mt-1">
            hit add account to sign in and enroll this vault as the authenticator.
          </p>
        </div>
      ) : (
        <div className="card overflow-hidden divide-line">
          {rows.map((row) => (
            <div
              key={row.id}
              className="px-4 py-3 flex flex-col sm:flex-row sm:items-center gap-3"
            >
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2">
                  <span className="font-medium truncate">{row.riotId}</span>
                  <StateBadge
                    state={row.pushState}
                    connected={connected(row)}
                    error={row.pushLastError}
                  />
                </div>
                <div className="text-[11px] text-ink-4 mt-0.5 flex flex-wrap gap-x-3 gap-y-0.5">
                  <span>{row.device}</span>
                  {row.pushLastSyncAt ? (
                    <span>last sync {timeAgo(row.pushLastSyncAt)}</span>
                  ) : null}
                </div>
                {row.pushLastError && row.pushState !== 'registered' ? (
                  <div className="text-[11px] text-accent-soft mt-1 truncate" title={row.pushLastError}>
                    {row.pushLastError}
                  </div>
                ) : null}
              </div>
              <div className="flex items-center gap-2 shrink-0">
                {row.pushState === 'expired' ? (
                  <button
                    className="btn"
                    onClick={() => onResign?.(row)}
                    disabled={!!pending[row.id]}
                  >
                    re-sign in
                  </button>
                ) : (
                  <button
                    className="btn"
                    onClick={() => void registerPush(row)}
                    disabled={!!pending[row.id]}
                  >
                    {pending[row.id] === 'register' ? (
                      <span className="spinner" />
                    ) : (
                      're-register'
                    )}
                  </button>
                )}
                <button
                  className="btn btn-ghost btn-icon"
                  onClick={() =>
                    void remove(
                      row,
                      // shift-click = also revoke on Riot
                      typeof window !== 'undefined' &&
                        (window.event as unknown as MouseEvent | undefined)?.shiftKey === true,
                    )
                  }
                  title="remove (shift-click: also revoke on Riot)"
                  disabled={!!pending[row.id]}
                  aria-label="remove"
                  style={{ color: 'var(--accent-soft)' }}
                >
                  {pending[row.id] === 'remove' ? (
                    <span className="spinner" />
                  ) : (
                    <svg
                      viewBox="0 0 24 24"
                      width="16"
                      height="16"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-hidden
                    >
                      <path d="M3 6h18M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2m2 0-1 14a2 2 0 0 1-2 2H9a2 2 0 0 1-2-2L6 6" />
                      <path d="M10 11v6M14 11v6" />
                    </svg>
                  )}
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function StateBadge({
  state,
  connected,
  error,
}: {
  state: string;
  connected: boolean;
  error: string | null;
}) {
  let tone: 'green' | 'amber' | 'red' | 'grey';
  let label: string;
  switch (state) {
    case 'registered':
      tone = connected ? 'green' : 'amber';
      label = connected ? 'live' : 'idle';
      break;
    case 'pending':
      tone = 'amber';
      label = 'pending';
      break;
    case 'expired':
      tone = 'grey';
      label = 'expired';
      break;
    case 'failed':
    default:
      tone = 'red';
      label = state;
      break;
  }
  const palette: Record<typeof tone, { bg: string; border: string; text: string }> = {
    green: {
      bg: 'rgba(80, 220, 140, 0.12)',
      border: 'rgba(80, 220, 140, 0.35)',
      text: '#7be5a7',
    },
    amber: {
      bg: 'rgba(240, 190, 90, 0.12)',
      border: 'rgba(240, 190, 90, 0.35)',
      text: '#ffcf7a',
    },
    red: {
      bg: 'rgba(255, 79, 79, 0.1)',
      border: 'rgba(255, 79, 79, 0.35)',
      text: 'var(--accent-soft)',
    },
    grey: {
      bg: 'rgba(255, 255, 255, 0.05)',
      border: 'rgba(255, 255, 255, 0.12)',
      text: 'var(--ink-3)',
    },
  };
  const c = palette[tone];
  return (
    <span
      className="text-[10px] tracking-wider uppercase px-2 py-0.5 rounded-full"
      style={{ background: c.bg, border: `1px solid ${c.border}`, color: c.text }}
      title={error ?? undefined}
    >
      {label}
    </span>
  );
}

function timeAgo(iso: string): string {
  const diff = Date.now() - new Date(iso).getTime();
  if (!Number.isFinite(diff) || diff < 0) return 'just now';
  const s = Math.floor(diff / 1000);
  if (s < 60) return `${s}s ago`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h}h ago`;
  const d = Math.floor(h / 24);
  return `${d}d ago`;
}
