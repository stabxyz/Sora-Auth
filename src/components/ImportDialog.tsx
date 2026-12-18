'use client';
import { useState } from 'react';
import { deriveEncKey, decryptJSON, encryptJSON } from '@/lib/crypto-client';
import type { VaultPayload } from '@/types';

type Row = {
  label: string;
  issuer: string;
  cipherB64: string;
  ivB64: string;
};

export default function ImportDialog({
  encKey,
  onClose,
  onDone,
}: {
  encKey: CryptoKey;
  onClose: () => void;
  onDone: (added: number, skipped: number) => void;
}) {
  const [backup, setBackup] = useState<null | {
    encSaltB64: string;
    accounts: Array<Row & { id: string; pinned: boolean }>;
  }>(null);
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function onFile(f: File | null) {
    if (!f) return;
    setErr(null);
    try {
      const text = await f.text();
      const j = JSON.parse(text);
      if (!j.encSaltB64 || !Array.isArray(j.accounts))
        throw new Error('not a backup file');
      setBackup({ encSaltB64: j.encSaltB64, accounts: j.accounts });
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
  }

  async function doImport() {
    if (!backup) return;
    setErr(null);
    setBusy(true);
    try {
      const srcKey = await deriveEncKey(password, backup.encSaltB64);
      let added = 0;
      let skipped = 0;
      for (const a of backup.accounts) {
        try {
          const plain = await decryptJSON<VaultPayload>(srcKey, a.cipherB64, a.ivB64);
          const re = await encryptJSON(encKey, plain);
          const r = await fetch('/api/accounts', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              label: a.label,
              issuer: a.issuer,
              cipherB64: re.cipherB64,
              ivB64: re.ivB64,
            }),
          });
          if (r.ok) added++;
          else skipped++;
        } catch {
          skipped++;
        }
      }
      onDone(added, skipped);
      onClose();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="fixed inset-0 modal-backdrop flex items-center justify-center z-40 p-4">
      <div className="card modal-enter w-full max-w-md p-6">
        <div className="flex items-center justify-between mb-5">
          <h2 className="text-lg font-semibold tracking-tight">import backup</h2>
          <button className="btn btn-ghost btn-icon" onClick={onClose} aria-label="close">
            ✕
          </button>
        </div>
        {!backup ? (
          <div className="space-y-4">
            <p className="text-sm text-ink-3 leading-relaxed">
              pick a backup JSON exported from this app, or another instance of the
              upstream zero-knowledge build.
            </p>
            <label
              className="block border-2 border-dashed rounded-xl p-6 text-center cursor-pointer transition-colors"
              style={{
                borderColor: 'var(--border)',
                background: 'rgba(0,0,0,0.15)',
              }}
            >
              <input
                type="file"
                accept="application/json"
                className="hidden"
                onChange={(e) => onFile(e.target.files?.[0] ?? null)}
              />
              <div className="text-sm text-ink-2 mb-1">drop or click to select backup</div>
              <div className="text-xs text-ink-4">JSON file</div>
            </label>
          </div>
        ) : (
          <div className="space-y-4">
            <div
              className="text-xs px-3 py-2 rounded-lg"
              style={{
                color: 'var(--ink-2)',
                background: 'rgba(255,255,255,0.03)',
                border: '1px solid var(--border)',
              }}
            >
              <strong className="text-ink-1">{backup.accounts.length}</strong> account
              {backup.accounts.length === 1 ? '' : 's'} in file
            </div>
            <div>
              <label className="block text-xs text-ink-3 mb-1.5 uppercase tracking-wider">
                source vault password
              </label>
              <input
                className="input"
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="password used when exporting"
                autoFocus
              />
            </div>
          </div>
        )}
        {err ? (
          <div
            className="mt-4 text-sm px-3 py-2 rounded-lg"
            style={{
              color: 'var(--accent-soft)',
              background: 'rgba(255, 79, 79, 0.08)',
              border: '1px solid rgba(255, 79, 79, 0.25)',
            }}
          >
            {err}
          </div>
        ) : null}
        <div className="mt-6 flex gap-2 justify-end">
          <button className="btn btn-ghost" onClick={onClose} disabled={busy}>
            cancel
          </button>
          <button
            className="btn btn-primary"
            onClick={doImport}
            disabled={busy || !backup || !password}
          >
            {busy ? <span className="spinner" /> : 'import'}
          </button>
        </div>
      </div>
    </div>
  );
}
