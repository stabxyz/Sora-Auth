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
      if (!j.encSaltB64 || !Array.isArray(j.accounts)) throw new Error('not a backup file');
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
    <div className="fixed inset-0 bg-black/70 flex items-center justify-center z-40 p-4">
      <div className="card w-full max-w-md p-6">
        <div className="flex items-center justify-between mb-4">
          <h2 className="text-lg font-semibold">import backup</h2>
          <button className="btn-ghost btn text-sm" onClick={onClose}>
            ✕
          </button>
        </div>
        {!backup ? (
          <>
            <p className="text-sm text-ink-400 mb-3">
              pick a backup JSON exported from this app (or another instance of it).
            </p>
            <input
              type="file"
              accept="application/json"
              className="input"
              onChange={(e) => onFile(e.target.files?.[0] ?? null)}
            />
          </>
        ) : (
          <>
            <p className="text-sm text-ink-400 mb-3">
              {backup.accounts.length} account(s) in file. enter the{' '}
              <strong>vault password used at export time</strong> to unlock them.
            </p>
            <input
              className="input"
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="source vault password"
            />
          </>
        )}
        {err ? <div className="mt-3 text-sm text-accent-400">{err}</div> : null}
        <div className="mt-5 flex gap-2 justify-end">
          <button className="btn btn-ghost" onClick={onClose} disabled={busy}>
            cancel
          </button>
          <button
            className="btn btn-primary"
            onClick={doImport}
            disabled={busy || !backup || !password}
          >
            {busy ? 'importing…' : 'import'}
          </button>
        </div>
      </div>
    </div>
  );
}
