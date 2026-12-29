'use client';
import { useState } from 'react';
import type { VaultPayload, ValorantRegion } from '@/types';

type SavePayload = {
  username?: string;
  password?: string;
  region?: ValorantRegion;
  rank?: string;
  rr?: number | null;
};

const REGIONS: ValorantRegion[] = ['na', 'eu', 'ap', 'kr', 'latam', 'br'];

export default function RenameDialog({
  initialLabel,
  initialIssuer,
  initialPayload,
  onClose,
  onSave,
}: {
  initialLabel: string;
  initialIssuer: string;
  initialPayload: VaultPayload | null;
  onClose: () => void;
  onSave: (label: string, issuer: string, payloadEdit: SavePayload) => Promise<void>;
}) {
  const [label, setLabel] = useState(initialLabel);
  const [issuer, setIssuer] = useState(initialIssuer);
  const [username, setUsername] = useState(initialPayload?.username ?? '');
  const [password, setPassword] = useState(initialPayload?.password ?? '');
  const [region, setRegion] = useState<ValorantRegion>(initialPayload?.region ?? 'na');
  const [rank, setRank] = useState(initialPayload?.rank ?? '');
  const [rr, setRr] = useState<string>(
    typeof initialPayload?.rr === 'number' ? String(initialPayload.rr) : '',
  );
  const [showPw, setShowPw] = useState(false);
  const [busy, setBusy] = useState(false);

  async function save() {
    setBusy(true);
    try {
      const rrNum = rr.trim() === '' ? null : Number.parseInt(rr, 10);
      await onSave(label.trim(), issuer.trim(), {
        username: username.trim(),
        password,
        region,
        rank: rank.trim(),
        rr: Number.isFinite(rrNum) ? rrNum : null,
      });
      onClose();
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="fixed inset-0 modal-backdrop flex items-center justify-center z-40 p-4">
      <div className="card modal-enter w-full max-w-sm p-6">
        <div className="flex items-center justify-between mb-5">
          <h2 className="text-lg font-semibold tracking-tight">edit account</h2>
          <button className="btn btn-ghost btn-icon" onClick={onClose} aria-label="close">
            ✕
          </button>
        </div>
        <div className="space-y-4">
          <div>
            <label className="block text-xs text-ink-3 mb-1.5 uppercase tracking-wider">
              label
            </label>
            <input
              className="input"
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              autoFocus
            />
          </div>
          <div>
            <label className="block text-xs text-ink-3 mb-1.5 uppercase tracking-wider">
              issuer
            </label>
            <input
              className="input"
              value={issuer}
              onChange={(e) => setIssuer(e.target.value)}
            />
          </div>
          <div>
            <label className="block text-xs text-ink-3 mb-1.5 uppercase tracking-wider">
              username
            </label>
            <input
              className="input"
              autoComplete="off"
              spellCheck={false}
              value={username}
              onChange={(e) => setUsername(e.target.value)}
            />
          </div>
          <div>
            <label className="block text-xs text-ink-3 mb-1.5 uppercase tracking-wider">
              password
            </label>
            <div className="relative">
              <input
                className="input pr-20"
                type={showPw ? 'text' : 'password'}
                autoComplete="new-password"
                spellCheck={false}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
              <button
                type="button"
                onClick={() => setShowPw((v) => !v)}
                className="absolute right-2 top-1/2 -translate-y-1/2 text-xs text-ink-3 hover:text-ink-1 px-2 py-1 rounded"
              >
                {showPw ? 'hide' : 'show'}
              </button>
            </div>
          </div>
          <div>
            <label className="block text-xs text-ink-3 mb-1.5 uppercase tracking-wider">
              valorant region
            </label>
            <select
              className="input"
              value={region}
              onChange={(e) => setRegion(e.target.value as ValorantRegion)}
            >
              {REGIONS.map((r) => (
                <option key={r} value={r}>
                  {r.toUpperCase()}
                </option>
              ))}
            </select>
          </div>
          <div className="grid grid-cols-[1fr_96px] gap-2">
            <div>
              <label className="block text-xs text-ink-3 mb-1.5 uppercase tracking-wider">
                rank
              </label>
              <input
                className="input"
                placeholder="Immortal 2"
                value={rank}
                onChange={(e) => setRank(e.target.value)}
              />
            </div>
            <div>
              <label className="block text-xs text-ink-3 mb-1.5 uppercase tracking-wider">
                rr
              </label>
              <input
                className="input"
                type="number"
                placeholder="74"
                value={rr}
                onChange={(e) => setRr(e.target.value)}
              />
            </div>
          </div>
        </div>
        <div className="mt-6 flex gap-2 justify-end">
          <button className="btn btn-ghost" onClick={onClose} disabled={busy}>
            cancel
          </button>
          <button
            className="btn btn-primary"
            onClick={save}
            disabled={busy || !label.trim()}
          >
            {busy ? <span className="spinner" /> : 'save'}
          </button>
        </div>
      </div>
    </div>
  );
}
