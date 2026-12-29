'use client';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { AccountDto, VaultPayload } from '@/types';
import { decryptJSON, encryptJSON } from '@/lib/crypto-client';
import AccountRow from './AccountRow';
import AddAccountDialog from './AddAccountDialog';
import RenameDialog from './RenameDialog';
import Trash from './Trash';
import ImportDialog from './ImportDialog';
import LoginAttemptModal, { type LoginAttempt } from './LoginAttemptModal';
import RiotAccountsDialog from './RiotAccountsDialog';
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
  const [attempt, setAttempt] = useState<LoginAttempt | null>(null);
  const [riotAccountsOpen, setRiotAccountsOpen] = useState(false);
  const toast = useToast();

  useEffect(() => {
    let alive = true;
    async function tick() {
      try {
        const r = await fetch('/api/login-attempts/pending', { cache: 'no-store' });
        if (!r.ok) return;
        const j = (await r.json()) as {
          attempt: {
            id: string;
            accountLabel: string;
            gameName: string | null;
            tagLine: string | null;
            location: string | null;
            latitude: number | null;
            longitude: number | null;
            ipAddress?: string | null;
            cluster: string | null;
            puuid: string | null;
            suuid: string | null;
            source: string | null;
            createdAt: string;
          } | null;
        };
        if (!alive) return;
        if (!j.attempt) return;
        setAttempt((cur) => {
          if (cur && cur.id === j.attempt!.id) return cur;
          const a = j.attempt!;
          const created = new Date(a.createdAt);
          const riotIdFromParts =
            a.gameName && a.tagLine ? `${a.gameName}#${a.tagLine}` : null;
          return {
            id: a.id,
            accountTag: riotIdFromParts ?? a.accountLabel,
            location: a.location ?? 'Unknown',
            time: created.toLocaleTimeString([], {
              hour: '2-digit',
              minute: '2-digit',
              hour12: true,
            }),
            gameName: a.gameName,
            tagLine: a.tagLine,
            latitude: a.latitude,
            longitude: a.longitude,
            ipAddress: a.ipAddress ?? null,
            cluster: a.cluster,
          };
        });
      } catch {
        /* swallow — next tick retries */
      }
    }
    tick();
    const id = setInterval(tick, 3000);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, []);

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
      (r) => r.label.toLowerCase().includes(q) || r.issuer.toLowerCase().includes(q),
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

  const onCopyField = useCallback(
    async (row: Row, field: 'username' | 'password') => {
      if (!row.payload) return;
      const v = row.payload[field];
      if (!v) return;
      try {
        await navigator.clipboard.writeText(v);
        toast.push({ text: `copied ${field}` }, 1500);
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

  async function renameSave(
    row: Row,
    label: string,
    issuer: string,
    edit: {
      username?: string;
      password?: string;
      region?: VaultPayload['region'];
      rank?: string;
      rr?: number | null;
    },
  ) {
    const body: {
      label: string;
      issuer: string;
      cipherB64?: string;
      ivB64?: string;
    } = { label, issuer };
    if (row.payload) {
      const u = edit.username ?? row.payload.username ?? '';
      const p = edit.password ?? row.payload.password ?? '';
      const region = edit.region ?? row.payload.region;
      const rank = edit.rank ?? row.payload.rank ?? '';
      const rrVal =
        edit.rr === undefined
          ? row.payload.rr
          : edit.rr === null
            ? undefined
            : edit.rr;
      const nextPayload: VaultPayload = {
        secret: row.payload.secret,
        digits: row.payload.digits,
        period: row.payload.period,
        algo: row.payload.algo,
        ...(row.payload.riotId ? { riotId: row.payload.riotId } : {}),
        ...(row.payload.tagline ? { tagline: row.payload.tagline } : {}),
        ...(row.payload.notes ? { notes: row.payload.notes } : {}),
        ...(u ? { username: u } : {}),
        ...(p ? { password: p } : {}),
        ...(region ? { region } : {}),
        ...(rank ? { rank } : {}),
        ...(typeof rrVal === 'number' && Number.isFinite(rrVal) ? { rr: rrVal } : {}),
      };
      const sameUser = (row.payload.username ?? '') === u;
      const samePass = (row.payload.password ?? '') === p;
      const sameRegion = (row.payload.region ?? undefined) === (region ?? undefined);
      const sameRank = (row.payload.rank ?? '') === rank;
      const sameRr = (row.payload.rr ?? undefined) === (rrVal ?? undefined);
      if (!(sameUser && samePass && sameRegion && sameRank && sameRr)) {
        const { cipherB64, ivB64 } = await encryptJSON(encKey, nextPayload);
        body.cipherB64 = cipherB64;
        body.ivB64 = ivB64;
      }
    }
    await fetch(`/api/accounts/${row.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    toast.push({ text: 'saved' }, 1500);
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
      <header className="app-header">
        <div className="max-w-3xl mx-auto flex items-center gap-3 px-5 h-16">
          <div className="brand">
            <span className="brand-dot" />
            <span>Sora Auth</span>
          </div>
          {isAdmin ? <span className="pill pill-admin hidden sm:inline-flex">admin</span> : null}
          <div className="flex-1" />
          <div className="relative hidden sm:block">
            <SearchIcon />
            <input
              className="input input-icon max-w-[240px]"
              placeholder="search vault"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
          <button className="btn btn-primary" onClick={() => setAddOpen(true)}>
            <span className="text-base leading-none">+</span>
            <span className="hidden sm:inline">add</span>
          </button>
          <Menu
            onBackup={() => (window.location.href = '/api/backup')}
            onImport={() => setImportOpen(true)}
            onTrash={() => setTrashOpen(true)}
            onRiotAccounts={() => setRiotAccountsOpen(true)}
            onLock={onLock}
            onLogout={onLogout}
            showAdmin={isAdmin}
            onTestAttempt={async () => {
              const first = visible[0];
              const label = first?.label ?? 'yakult#Drnks';
              try {
                const r = await fetch('/api/login-attempts/create', {
                  method: 'POST',
                  headers: { 'content-type': 'application/json' },
                  body: JSON.stringify({
                    accountLabel: label,
                    location: 'Melbourne, Australia',
                    source: 'test',
                  }),
                });
                if (!r.ok) throw new Error('create failed');
                toast.push({ text: 'test attempt queued' }, 1500);
              } catch {
                toast.push({ text: 'test failed' });
              }
            }}
          />
        </div>
        <div className="sm:hidden px-5 pb-3 relative">
          <SearchIcon />
          <input
            className="input input-icon"
            placeholder="search vault"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
      </header>

      <main className="max-w-3xl mx-auto px-5 py-6 fade-in">
        <div className="card overflow-hidden divide-line">
          {loading ? (
            <LoadingRows />
          ) : visible.length === 0 ? (
            <EmptyState hasAny={rows.length > 0} />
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
                  onCopyUsername={() => onCopyField(r, 'username')}
                  onCopyPassword={() => onCopyField(r, 'password')}
                  onPin={() => togglePin(r)}
                  onRename={() => setRenameFor(r)}
                  onRemove={() => removeAccount(r)}
                  onDragStart={() => setDraggingId(r.id)}
                  onDragEnter={() => {
                    if (draggingId && draggingId !== r.id) reorderVisible(draggingId, r.id);
                  }}
                  onDragEnd={onDragEnd}
                />
              ) : (
                <div key={r.id} className="px-5 py-4 flex items-center gap-3 text-ink-3">
                  <span className="truncate">{r.label}</span>
                  <span className="text-accent-soft text-xs">undecryptable</span>
                </div>
              ),
            )
          )}
        </div>
        <p className="mt-5 text-[11px] text-ink-4 text-center">
          codes generate locally · AES-GCM ciphertext on disk · shared across every allowed
          discord account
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
          initialPayload={renameFor.payload}
          onClose={() => setRenameFor(null)}
          onSave={(l, i, edit) => renameSave(renameFor, l, i, edit)}
        />
      ) : null}
      {riotAccountsOpen ? (
        <RiotAccountsDialog onClose={() => setRiotAccountsOpen(false)} />
      ) : null}
      {attempt ? (
        <LoginAttemptModal
          attempt={attempt}
          onAllow={async () => {
            await respondAttempt(attempt.id, 'allow', toast);
            setAttempt(null);
          }}
          onRefuse={async () => {
            await respondAttempt(attempt.id, 'refuse', toast);
            setAttempt(null);
          }}
          onClose={() => setAttempt(null)}
        />
      ) : null}
    </div>
  );
}

function SearchIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      width="16"
      height="16"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="absolute left-3 top-1/2 -translate-y-1/2 text-ink-3 pointer-events-none"
      aria-hidden
    >
      <circle cx="11" cy="11" r="7" />
      <path d="m20 20-3.5-3.5" />
    </svg>
  );
}

function LoadingRows() {
  return (
    <div>
      {[0, 1, 2].map((i) => (
        <div
          key={i}
          className="px-5 py-4 flex items-center gap-4"
          style={{ opacity: 1 - i * 0.2 }}
        >
          <div className="w-10 h-10 rounded-xl shimmer" />
          <div className="w-12 h-12 rounded-full shimmer" />
          <div className="flex-1 space-y-2">
            <div className="h-3.5 w-40 rounded shimmer" />
            <div className="h-3 w-24 rounded shimmer" />
          </div>
          <div className="h-8 w-28 rounded-lg shimmer" />
        </div>
      ))}
    </div>
  );
}

function EmptyState({ hasAny }: { hasAny: boolean }) {
  return (
    <div className="px-5 py-16 text-center">
      <div className="mx-auto mb-4 w-14 h-14 rounded-2xl flex items-center justify-center text-2xl"
        style={{
          background: 'linear-gradient(135deg, rgba(255,79,79,0.18), rgba(255,79,79,0.03))',
          border: '1px solid rgba(255,79,79,0.3)',
        }}
      >
        <span className="brand-dot" style={{ width: '1.75rem', height: '1.75rem' }} />
      </div>
      <h3 className="text-base font-medium mb-1">
        {hasAny ? 'nothing matches' : 'empty vault'}
      </h3>
      <p className="text-sm text-ink-3">
        {hasAny
          ? 'try a different search term'
          : 'hit + add to drop your first TOTP seed in'}
      </p>
    </div>
  );
}

async function respondAttempt(
  id: string,
  action: 'allow' | 'refuse',
  toast: ReturnType<typeof useToast>,
): Promise<void> {
  try {
    const r = await fetch(`/api/login-attempts/${id}/respond`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action }),
    });
    if (!r.ok) {
      const j = (await r.json().catch(() => ({ error: 'failed' }))) as {
        error?: string;
      };
      throw new Error(j.error ?? 'failed');
    }
    toast.push({ text: action === 'allow' ? 'allowed' : 'refused' }, 1500);
  } catch (e) {
    toast.push({ text: `respond: ${String(e)}` });
  }
}

function Menu(props: {
  onBackup: () => void;
  onImport: () => void;
  onTrash: () => void;
  onRiotAccounts: () => void;
  onLock: () => void;
  onLogout: () => Promise<void>;
  showAdmin: boolean;
  onTestAttempt: () => void | Promise<void>;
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
        className="btn btn-ghost btn-icon"
        onClick={(e) => {
          e.stopPropagation();
          setOpen((v) => !v);
        }}
        title="menu"
      >
        <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor">
          <circle cx="5" cy="12" r="1.8" />
          <circle cx="12" cy="12" r="1.8" />
          <circle cx="19" cy="12" r="1.8" />
        </svg>
      </button>
      {open ? (
        <div
          className="absolute right-0 top-11 card w-48 py-1 z-30 modal-enter"
          onClick={(e) => e.stopPropagation()}
        >
          <MenuItem onClick={() => { setOpen(false); props.onImport(); }}>
            import backup
          </MenuItem>
          <MenuItem onClick={() => { setOpen(false); props.onBackup(); }}>
            export backup
          </MenuItem>
          <MenuItem onClick={() => { setOpen(false); props.onTrash(); }}>
            trash
          </MenuItem>
          <MenuItem onClick={() => { setOpen(false); props.onRiotAccounts(); }}>
            riot accounts
          </MenuItem>
          <MenuItem onClick={() => { setOpen(false); void props.onTestAttempt(); }}>
            fire test login attempt
          </MenuItem>
          {props.showAdmin ? (
            <>
              <div className="my-1 mx-2 border-t border-white/5" />
              <a
                className="block w-full text-left px-3 py-2 text-sm hover:bg-white/5 rounded transition-colors"
                href="/admin"
              >
                admin panel
              </a>
            </>
          ) : null}
          <div className="my-1 mx-2 border-t border-white/5" />
          <MenuItem
            onClick={async () => { setOpen(false); await props.onLogout(); }}
            danger
          >
            sign out
          </MenuItem>
        </div>
      ) : null}
    </div>
  );
}

function MenuItem({
  children,
  onClick,
  danger,
}: {
  children: React.ReactNode;
  onClick: () => void;
  danger?: boolean;
}) {
  return (
    <button
      className={
        'w-full text-left px-3 py-2 text-sm rounded transition-colors hover:bg-white/5 ' +
        (danger ? 'text-accent-soft' : '')
      }
      onClick={onClick}
    >
      {children}
    </button>
  );
}
