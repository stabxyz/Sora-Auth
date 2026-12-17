'use client';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { AccountDto, VaultPayload } from '@/types';
import { decryptJSON, encryptJSON } from '@/lib/crypto-client';
import AccountRow from './AccountRow';
import AddAccountDialog from './AddAccountDialog';
import RenameDialog from './RenameDialog';
import Trash from './Trash';
import ImportDialog from './ImportDialog';
import { useToast } from './Toast';

type Row = AccountDto & { payload: VaultPayload | null };

export default function Vault({
  encKey,
  email,
  onLock,
  onLogout,
}: {
  encKey: CryptoKey;
  email: string;
  onLock: () => void;
  onLogout: () => Promise<void>;
}) {
  const [rows, setRows] = useState<Row[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [addOpen, setAddOpen] = useState(false);
  const [trashOpen, setTrashOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [renameFor, setRenameFor] = useState<Row | null>(null);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [isAdmin, setIsAdmin] = useState(false);
  const toast = useToast();

  useEffect(() => {
    let active = true;
    fetch('/api/admin/me', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((j: { admin?: boolean } | null) => {
        if (active && j?.admin) setIsAdmin(true);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, []);

  const dragIdxRef = useRef<{ fromIdx: number | null }>({ fromIdx: null });

  async function load() {
    const r = await fetch('/api/accounts');
    if (!r.ok) throw new Error('load failed');
    const j = (await r.json()) as { accounts: AccountDto[] };
    const decoded: Row[] = await Promise.all(
      j.accounts.map(async (a) => {
        try {
          const payload = await decryptJSON<VaultPayload>(encKey, a.cipherB64, a.ivB64);
          return { ...a, payload };
        } catch {
          return { ...a, payload: null };
        }
      }),
    );
    setRows(decoded);
    setLoading(false);
  }

  useEffect(() => {
    load().catch((e) => toast.push({ text: `load: ${String(e)}` }));

  }, [encKey]);

  const visible = useMemo(() => {
    const q = search.trim().toLowerCase();
    const base = [...rows].sort((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
      return a.position - b.position;
    });
    if (!q) return base;
    return base.filter(
      (r) =>
        r.label.toLowerCase().includes(q) || r.issuer.toLowerCase().includes(q),
    );
  }, [rows, search]);

  const onCopy = useCallback(
    async (row: Row) => {
      if (!row.payload) return;
      try {
        const { totp } = await import('@/lib/totp');
        const code = await totp({
          secret: row.payload.secret,
          digits: row.payload.digits,
          period: row.payload.period,
          algo: row.payload.algo,
        });
        await navigator.clipboard.writeText(code);
        toast.push({ text: `copied ${row.label}` }, 1500);
      } catch {
        toast.push({ text: 'copy failed' });
      }
    },
    [toast],
  );

  async function addAccount(label: string, issuer: string, payload: VaultPayload) {
    const { cipherB64, ivB64 } = await encryptJSON(encKey, payload);
    const r = await fetch('/api/accounts', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ label, issuer, cipherB64, ivB64 }),
    });
    if (!r.ok) throw new Error('save failed');
    toast.push({ text: `added ${label}` });
    await load();
  }

  async function togglePin(row: Row) {
    await fetch(`/api/accounts/${row.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ pinned: !row.pinned }),
    });
    await load();
  }

  async function renameSave(row: Row, label: string, issuer: string) {
    await fetch(`/api/accounts/${row.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ label, issuer }),
    });
    toast.push({ text: 'renamed' }, 1500);
    await load();
  }

  async function removeAccount(row: Row) {
    await fetch(`/api/accounts/${row.id}`, { method: 'DELETE' });
    setRows((cur) => cur.filter((r) => r.id !== row.id));
    toast.push(
      {
        text: `removed ${row.label}`,
        action: {
          label: 'undo',
          run: async () => {
            await fetch(`/api/accounts/${row.id}/restore`, { method: 'POST' });
            await load();
          },
        },
      },
      6000,
    );
  }

  async function restoreAccount(id: string) {
    await fetch(`/api/accounts/${id}/restore`, { method: 'POST' });
    await load();
  }
  async function forgetAccount(id: string) {
    await fetch(`/api/accounts/${id}/forget`, { method: 'DELETE' });
  }

  async function onDragEnd() {
    const dragging = draggingId;
    setDraggingId(null);
    dragIdxRef.current.fromIdx = null;
    if (!dragging) return;
    const ids = visible.map((r) => r.id);
    await fetch('/api/accounts/reorder', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ids }),
    });
    await load();
  }

  function reorderVisible(fromId: string, toId: string) {
    if (fromId === toId) return;
    setRows((cur) => {
      const copy = [...cur].sort((a, b) => a.position - b.position);
      const from = copy.findIndex((r) => r.id === fromId);
      const to = copy.findIndex((r) => r.id === toId);
      if (from < 0 || to < 0) return cur;
      const [moved] = copy.splice(from, 1);
      copy.splice(to, 0, moved);
      return copy.map((r, i) => ({ ...r, position: i }));
    });
  }

  return (
    <div className="min-h-screen">
      <header className="border-b border-ink-700 bg-ink-900/90 backdrop-blur sticky top-0 z-10">
        <div className="max-w-3xl mx-auto flex items-center gap-3 px-5 h-14">
          <div className="font-semibold">Authenticator</div>
          <div className="text-xs text-ink-400 truncate hidden sm:block">· {email}</div>
          <div className="flex-1" />
          <input
            className="input max-w-[220px]"
            placeholder="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <button className="btn btn-primary" onClick={() => setAddOpen(true)}>
            + add
          </button>
          <Menu
            onBackup={() => (window.location.href = '/api/backup')}
            onImport={() => setImportOpen(true)}
            onTrash={() => setTrashOpen(true)}
            onLock={onLock}
            onLogout={onLogout}
            showAdmin={isAdmin}
          />
        </div>
      </header>

      <main className="max-w-3xl mx-auto px-5 py-6">
        <div className="card overflow-hidden divide-line">
          {loading ? (
            <div className="px-5 py-10 text-center text-ink-400">loading…</div>
          ) : visible.length === 0 ? (
            <div className="px-5 py-14 text-center text-ink-400">
              {rows.length === 0
                ? 'empty vault. hit + add to put something in.'
                : 'nothing matches that search.'}
            </div>
          ) : (
            visible.map((r) =>
              r.payload ? (
                <AccountRow
                  key={r.id}
                  id={r.id}
                  label={r.label}
                  issuer={r.issuer}
                  payload={r.payload}
                  pinned={r.pinned}
                  dragging={draggingId === r.id}
                  dragEnabled={search.trim().length === 0}
                  onCopy={() => onCopy(r)}
                  onPin={() => togglePin(r)}
                  onRename={() => setRenameFor(r)}
                  onRemove={() => removeAccount(r)}
                  onDragStart={() => setDraggingId(r.id)}
                  onDragEnter={() => {
                    if (draggingId && draggingId !== r.id)
                      reorderVisible(draggingId, r.id);
                  }}
                  onDragEnd={onDragEnd}
                />
              ) : (
                <div
                  key={r.id}
                  className="px-5 py-4 flex items-center gap-3 text-ink-400"
                >
                  <span className="truncate">{r.label}</span>
                  <span className="text-accent-400 text-sm">undecryptable</span>
                </div>
              ),
            )
          )}
        </div>
        <p className="mt-4 text-[11px] text-ink-400 text-center">
          codes generate locally in your browser · ciphertext never leaves AES-GCM
        </p>
      </main>

      {addOpen ? (
        <AddAccountDialog onClose={() => setAddOpen(false)} onSubmit={addAccount} />
      ) : null}
      {trashOpen ? (
        <Trash
          encKey={encKey}
          onClose={() => {
            setTrashOpen(false);
            load();
          }}
          onRestore={restoreAccount}
          onForget={forgetAccount}
        />
      ) : null}
      {importOpen ? (
        <ImportDialog
          encKey={encKey}
          onClose={() => setImportOpen(false)}
          onDone={(added, skipped) => {
            toast.push({ text: `imported ${added}${skipped ? `, ${skipped} skipped` : ''}` });
            load();
          }}
        />
      ) : null}
      {renameFor ? (
        <RenameDialog
          initialLabel={renameFor.label}
          initialIssuer={renameFor.issuer}
          onClose={() => setRenameFor(null)}
          onSave={(l, i) => renameSave(renameFor, l, i)}
        />
      ) : null}
    </div>
  );
}

function Menu(props: {
  onBackup: () => void;
  onImport: () => void;
  onTrash: () => void;
  onLock: () => void;
  onLogout: () => Promise<void>;
  showAdmin: boolean;
}) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    const close = () => setOpen(false);
    document.addEventListener('click', close);
    return () => document.removeEventListener('click', close);
  }, [open]);
  return (
    <div className="relative">
      <button
        className="btn btn-ghost"
        onClick={(e) => {
          e.stopPropagation();
          setOpen((v) => !v);
        }}
      >
        ⋮
      </button>
      {open ? (
        <div className="absolute right-0 top-10 card w-44 py-1 z-20" onClick={(e) => e.stopPropagation()}>
          <button
            className="w-full text-left px-3 py-2 text-sm hover:bg-ink-800"
            onClick={() => {
              setOpen(false);
              props.onBackup();
            }}
          >
            export backup
          </button>
          <button
            className="w-full text-left px-3 py-2 text-sm hover:bg-ink-800"
            onClick={() => {
              setOpen(false);
              props.onImport();
            }}
          >
            import backup
          </button>
          <button
            className="w-full text-left px-3 py-2 text-sm hover:bg-ink-800"
            onClick={() => {
              setOpen(false);
              props.onTrash();
            }}
          >
            trash
          </button>
          {props.showAdmin ? (
            <>
              <div className="my-1 border-t border-ink-700" />
              <a
                className="block w-full text-left px-3 py-2 text-sm hover:bg-ink-800"
                href="/admin"
              >
                admin panel
              </a>
            </>
          ) : null}
          <div className="my-1 border-t border-ink-700" />
          <button
            className="w-full text-left px-3 py-2 text-sm hover:bg-ink-800"
            onClick={() => {
              setOpen(false);
              props.onLock();
            }}
          >
            lock vault
          </button>
          <button
            className="w-full text-left px-3 py-2 text-sm hover:bg-ink-800 text-accent-400"
            onClick={async () => {
              setOpen(false);
              await props.onLogout();
            }}
          >
            sign out
          </button>
        </div>
      ) : null}
    </div>
  );
}
