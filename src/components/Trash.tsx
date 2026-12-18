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
    <div className="fixed inset-0 modal-backdrop flex items-center justify-center z-40 p-4">
      <div className="card modal-enter w-full max-w-lg max-h-[80vh] overflow-hidden flex flex-col">
        <div className="flex items-center justify-between px-6 py-4 border-b border-white/5">
          <div>
            <h2 className="text-lg font-semibold tracking-tight">trash</h2>
            <p className="text-xs text-ink-3 mt-0.5">deleted entries, recoverable</p>
          </div>
          <button className="btn btn-ghost btn-icon" onClick={onClose} aria-label="close">
            ✕
          </button>
        </div>
        <div className="overflow-auto flex-1">
          {loading ? (
            <div className="text-sm text-ink-3 py-10 text-center">
              <span className="spinner" />
            </div>
          ) : err ? (
            <div className="text-sm text-accent-soft py-10 text-center">{err}</div>
          ) : rows.length === 0 ? (
            <div className="text-sm text-ink-3 py-12 text-center">trash is empty</div>
          ) : (
            <div className="divide-line">
              {rows.map((r) => (
                <div
                  key={r.id}
                  className="flex items-center gap-3 px-6 py-3 row-hover"
                >
                  <div className="flex-1 min-w-0">
                    <div className="truncate text-sm">{r.labelDisplay}</div>
                    <div className="text-xs text-ink-3 mt-0.5">
                      {r.issuer} · deleted{' '}
                      {r.deletedAt
                        ? new Date(r.deletedAt).toLocaleString()
                        : '—'}
                    </div>
                  </div>
                  <button
                    className="btn btn-ghost text-xs"
                    onClick={async () => {
                      await onRestore(r.id);
                      setRows((cur) => cur.filter((x) => x.id !== r.id));
                    }}
                  >
                    restore
                  </button>
                  <button
                    className="btn btn-ghost text-xs hover:!text-accent-soft"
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
