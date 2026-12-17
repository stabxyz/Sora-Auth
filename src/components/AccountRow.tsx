'use client';
import { useEffect, useRef, useState } from 'react';
import { totp, secondsLeft } from '@/lib/totp';
import type { VaultPayload } from '@/types';

type Props = {
  id: string;
  label: string;
  issuer: string;
  payload: VaultPayload;
  pinned: boolean;
  onCopy: () => void;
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

  const pct = left / period;
  const C = 2 * Math.PI * 14;
  const warn = left <= 5;

  const formatted = code.length <= 6 ? `${code.slice(0, 3)} ${code.slice(3)}` : code;

  return (
    <div
      className={`group flex items-center gap-4 px-5 py-4 row-hover transition-colors ${p.dragging ? 'row-dragging' : ''}`}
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
        className={`drag-grip select-none text-lg leading-none ${p.dragEnabled ? '' : 'invisible'}`}
      >
        ⋮⋮
      </div>
      <div className={`${warn ? 'ring-warn' : ''} relative`}>
        <svg width="36" height="36" viewBox="0 0 36 36">
          <circle className="ring-track" cx="18" cy="18" r="14" strokeWidth="2.5" fill="none" />
          <circle
            className="ring-fill"
            cx="18"
            cy="18"
            r="14"
            strokeWidth="2.5"
            fill="none"
            strokeLinecap="round"
            strokeDasharray={C}
            strokeDashoffset={C * (1 - pct)}
            transform="rotate(-90 18 18)"
          />
          <text
            x="18"
            y="21"
            textAnchor="middle"
            className="code-font"
            fontSize="11"
            fill={warn ? '#e34b4b' : '#b5b5b5'}
          >
            {left}
          </text>
        </svg>
      </div>
      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-2 text-ink-100">
          <span className="truncate font-medium">{p.label}</span>
          {p.pinned ? (
            <span className="text-[10px] uppercase text-ink-400 border border-ink-600 rounded px-1">
              pinned
            </span>
          ) : null}
        </div>
        <div className="text-xs text-ink-400 truncate">{p.issuer}</div>
      </div>
      <button
        onClick={p.onCopy}
        className={`code-font text-2xl tracking-wide ${warn ? 'text-accent-400' : 'text-white'} hover:opacity-80`}
        title="copy code"
      >
        {formatted}
      </button>
      <div className="flex items-center gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
        <button className="btn-ghost btn text-xs px-2" onClick={p.onPin} title="pin">
          {p.pinned ? '★' : '☆'}
        </button>
        <button className="btn-ghost btn text-xs px-2" onClick={p.onRename} title="rename">
          ✎
        </button>
        <button
          className="btn-ghost btn text-xs px-2 hover:text-accent-400"
          onClick={p.onRemove}
          title="remove"
        >
          ✕
        </button>
      </div>
    </div>
  );
}
