'use client';
import { useEffect, useRef, useState } from 'react';
import { totp, secondsLeft } from '@/lib/totp';
import type { VaultPayload, ValorantRegion } from '@/types';

type Props = {
  id: string;
  label: string;
  issuer: string;
  payload: VaultPayload;
  pinned: boolean;
  onCopy: () => void;
  onCopyUsername?: () => void;
  onCopyPassword?: () => void;
  onPin: () => void;
  onRename: () => void;
  onRemove: () => void;
  onDragStart: () => void;
  onDragEnter: () => void;
  onDragEnd: () => void;
  dragging: boolean;
  dragEnabled: boolean;
};

export default function AccountRow(p: Props) {
  const [code, setCode] = useState('------');
  const [left, setLeft] = useState(30);
  const period = p.payload.period || 30;
  const codeRef = useRef(code);
  codeRef.current = code;

  useEffect(() => {
    let alive = true;
    async function tick() {
      try {
        const now = Date.now();
        const next = await totp(
          {
            secret: p.payload.secret,
            digits: p.payload.digits,
            period,
            algo: p.payload.algo,
          },
          now,
        );
        if (!alive) return;
        if (next !== codeRef.current) setCode(next);
        setLeft(secondsLeft(period, now));
      } catch {
        if (alive) setCode('------');
      }
    }
    tick();
    const id = setInterval(tick, 500);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, [p.payload.secret, p.payload.digits, p.payload.algo, period]);

  const r = 20;
  const C = 2 * Math.PI * r;
  const pct = left / period;
  const warn = left <= 5;

  const formatted = code.length <= 6 ? `${code.slice(0, 3)} ${code.slice(3)}` : code;

  const initial = (p.issuer || p.label || '?').trim().charAt(0).toUpperCase();

  return (
    <div
      className={`group flex items-center gap-4 px-5 py-4 row-hover ${p.dragging ? 'row-dragging' : ''}`}
      draggable={p.dragEnabled}
      onDragStart={(e) => {
        if (!p.dragEnabled) return;
        e.dataTransfer.effectAllowed = 'move';
        p.onDragStart();
      }}
      onDragEnter={(e) => {
        if (!p.dragEnabled) return;
        e.preventDefault();
        p.onDragEnter();
      }}
      onDragOver={(e) => p.dragEnabled && e.preventDefault()}
      onDragEnd={p.dragEnabled ? p.onDragEnd : undefined}
    >
      <div
        className={`drag-grip select-none text-base leading-none ${p.dragEnabled ? '' : 'invisible'}`}
      >
        ⋮⋮
      </div>

      {/* Issuer avatar */}
      <div
        className="w-10 h-10 shrink-0 rounded-xl flex items-center justify-center text-sm font-semibold text-white"
        style={{
          background:
            'linear-gradient(135deg, rgba(255,255,255,0.08), rgba(255,255,255,0.02))',
          border: '1px solid var(--border)',
        }}
      >
        {initial}
      </div>

      {/* Ring timer */}
      <div className={`${warn ? 'ring-warn' : ''} relative`}>
        <svg width="48" height="48" viewBox="0 0 48 48">
          <defs>
            <linearGradient id="ringGrad" x1="0" y1="0" x2="1" y2="1">
              <stop offset="0%" stopColor="#ff7676" />
              <stop offset="100%" stopColor="#ffffff" />
            </linearGradient>
          </defs>
          <circle
            className="ring-track"
            cx="24"
            cy="24"
            r={r}
            strokeWidth="3"
            fill="none"
          />
          <circle
            className="ring-fill"
            cx="24"
            cy="24"
            r={r}
            strokeWidth="3"
            fill="none"
            strokeLinecap="round"
            strokeDasharray={C}
            strokeDashoffset={C * (1 - pct)}
            transform="rotate(-90 24 24)"
          />
          <text
            x="24"
            y="28"
            textAnchor="middle"
            className="code-font"
            fontSize="12"
            fontWeight="600"
            fill={warn ? '#ff7676' : '#c6c6ce'}
          >
            {left}
          </text>
        </svg>
      </div>

      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-2 text-ink-1 flex-wrap">
          <span className="truncate font-medium">{p.label}</span>
          {p.pinned ? <span className="pill">pinned</span> : null}
          <RankPill
            label={p.label}
            region={p.payload.region}
            storedRank={p.payload.rank}
            storedRr={p.payload.rr}
          />
        </div>
        <div className="text-xs text-ink-3 truncate mt-0.5">{p.issuer}</div>
      </div>

      <button
        onClick={p.onCopy}
        className={`code-chip ${warn ? 'warn' : ''}`}
        title="copy code"
      >
        {formatted}
      </button>

      <div className="flex items-center gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
        {p.payload.username && p.onCopyUsername ? (
          <button
            className="btn btn-ghost btn-icon"
            onClick={p.onCopyUsername}
            title={`copy username (${p.payload.username})`}
          >
            <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
              <path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2" />
              <circle cx="12" cy="7" r="4" />
            </svg>
          </button>
        ) : null}
        {p.payload.password && p.onCopyPassword ? (
          <button
            className="btn btn-ghost btn-icon"
            onClick={p.onCopyPassword}
            title="copy password"
          >
            <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
              <rect x="3" y="11" width="18" height="11" rx="2" ry="2" />
              <path d="M7 11V7a5 5 0 0 1 10 0v4" />
            </svg>
          </button>
        ) : null}
        <button className="btn btn-ghost btn-icon" onClick={p.onPin} title="pin">
          {p.pinned ? '★' : '☆'}
        </button>
        <button className="btn btn-ghost btn-icon" onClick={p.onRename} title="edit">
          ✎
        </button>
        <button
          className="btn btn-ghost btn-icon hover:!text-accent-soft"
          onClick={p.onRemove}
          title="remove"
        >
          ✕
        </button>
      </div>
    </div>
  );
}

function splitRiotId(label: string): { name: string; tag: string } | null {
  const i = label.lastIndexOf('#');
  if (i <= 0 || i >= label.length - 1) return null;
  const name = label.slice(0, i).trim();
  const tag = label.slice(i + 1).trim();
  if (!name || !tag) return null;
  return { name, tag };
}

function RankPill({
  label,
  region,
  storedRank,
  storedRr,
}: {
  label: string;
  region?: ValorantRegion;
  storedRank?: string;
  storedRr?: number;
}) {
  const [rank, setRank] = useState<string | null>(storedRank ?? null);
  const [rr, setRr] = useState<number | null>(
    typeof storedRr === 'number' ? storedRr : null,
  );

  useEffect(() => {
    const parts = splitRiotId(label);
    if (!parts) return;
    const ac = new AbortController();
    const r = region ?? 'na';
    const q = new URLSearchParams({ name: parts.name, tag: parts.tag, region: r });
    fetch(`/api/valorant/rank?${q.toString()}`, { signal: ac.signal, cache: 'no-store' })
      .then((res) => (res.ok ? res.json() : null))
      .then((j: { rank?: string | null; rr?: number | null } | null) => {
        if (!j) return;
        if (typeof j.rank === 'string') setRank(j.rank);
        if (typeof j.rr === 'number') setRr(j.rr);
      })
      .catch(() => undefined);
    return () => ac.abort();
  }, [label, region]);

  if (!rank && rr === null) return null;
  return (
    <span
      className="pill"
      style={{
        background: 'rgba(255,79,79,0.08)',
        border: '1px solid rgba(255,79,79,0.22)',
        color: 'var(--accent-soft)',
      }}
      title={rank ?? ''}
    >
      {rank ?? 'rank'}
      {rr !== null ? ` · ${rr}RR` : ''}
    </span>
  );
}
