'use client';
import { useEffect, useState } from 'react';
import type { AccountDto, VaultPayload } from '@/types';
import { decryptJSON } from '@/lib/crypto-client';

type DecodedRow = AccountDto & { labelDisplay: string };

export default function Trash({
  encKey,
  onClose,
  onRestore,
  onForget,
}: {
  encKey: CryptoKey;
  onClose: () => void;
  onRestore: (id: string) => Promise<void>;
  onForget: (id: string) => Promise<void>;
}) {
  const [rows, setRows] = useState<DecodedRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const r = await fetch('/api/accounts/trash');
        if (!r.ok) throw new Error('fetch failed');
        const j = (await r.json()) as { accounts: AccountDto[] };
        const out: DecodedRow[] = [];
        for (const a of j.accounts) {
          try {
            await decryptJSON<VaultPayload>(encKey, a.cipherB64, a.ivB64);
            out.push({ ...a, labelDisplay: a.label });
          } catch {
            out.push({ ...a, labelDisplay: `${a.label} (undecryptable)` });
          }
        }
        if (alive) setRows(out);
      } catch (e) {
        if (alive) setErr(e instanceof Error ? e.message : String(e));
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => {
      alive = false;
    };
  }, [encKey]);

  return (
    <div className="fixed inset-0 bg-black/70 flex items-center justify-center z-40 p-4">
      <div className="card w-full max-w-lg p-6 max-h-[80vh] overflow-hidden flex flex-col">
        <div className="flex items-center justify-between mb-4">
          <h2 className="text-lg font-semibold">trash</h2>
          <button className="btn-ghost btn text-sm" onClick={onClose}>
            close
          </button>
        </div>
        <div className="overflow-auto flex-1">
          {loading ? (
            <div className="text-sm text-ink-400 py-6 text-center">loading…</div>
          ) : err ? (
            <div className="text-sm text-accent-400 py-6 text-center">{err}</div>
          ) : rows.length === 0 ? (
            <div className="text-sm text-ink-400 py-10 text-center">empty</div>
          ) : (
            <div className="divide-line border border-ink-700 rounded-lg">
              {rows.map((r) => (
                <div key={r.id} className="flex items-center gap-3 px-4 py-3">
                  <div className="flex-1 min-w-0">
                    <div className="truncate">{r.labelDisplay}</div>
                    <div className="text-xs text-ink-400">
                      {r.issuer} · deleted{' '}
                      {r.deletedAt ? new Date(r.deletedAt).toLocaleString() : '—'}
                    </div>
                  </div>
                  <button
                    className="btn btn-ghost text-sm"
                    onClick={async () => {
                      await onRestore(r.id);
                      setRows((cur) => cur.filter((x) => x.id !== r.id));
                    }}
                  >
                    restore
                  </button>
                  <button
                    className="btn btn-ghost text-sm hover:text-accent-400"
                    onClick={async () => {
                      if (!confirm(`forget "${r.label}" permanently?`)) return;
                      await onForget(r.id);
                      setRows((cur) => cur.filter((x) => x.id !== r.id));
                    }}
                  >
                    forget
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
