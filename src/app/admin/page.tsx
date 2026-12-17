'use client';
import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';

type AdminMe = { discordId: string | null; allowed: boolean; admin: boolean };
type AllowedUser = {
  id: string;
  role: 'admin' | 'member';
  note: string | null;
  addedBy: string | null;
  addedAt: string;
};

export default function AdminPage() {
  const [me, setMe] = useState<AdminMe | 'loading' | 'err'>('loading');
  const [users, setUsers] = useState<AllowedUser[] | null>(null);
  const [addId, setAddId] = useState('');
  const [addNote, setAddNote] = useState('');
  const [addRole, setAddRole] = useState<'admin' | 'member'>('member');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);

  const refreshUsers = useCallback(async () => {
    try {
      const r = await fetch('/api/admin/users', { cache: 'no-store' });
      const j = (await r.json().catch(() => ({}))) as { users?: AllowedUser[]; error?: string };
      if (!r.ok) throw new Error(j.error ?? 'could not load users');
      setUsers(j.users ?? []);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
  }, []);

  useEffect(() => {
    (async () => {
      try {
        const r = await fetch('/api/admin/me', { cache: 'no-store' });
        const j = (await r.json()) as AdminMe;
        setMe(j);
        if (j.admin) await refreshUsers();
      } catch {
        setMe('err');
      }
    })();
  }, [refreshUsers]);

  async function addUser(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    setMsg(null);
    try {
      const r = await fetch('/api/admin/users', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          id: addId.trim(),
          note: addNote.trim() || null,
          role: addRole,
        }),
      });
      const j = (await r.json().catch(() => ({}))) as { user?: AllowedUser; error?: string };
      if (!r.ok || !j.user) throw new Error(j.error ?? 'add failed');
      setMsg(`added ${j.user.id}`);
      setAddId('');
      setAddNote('');
      setAddRole('member');
      await refreshUsers();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function removeUser(id: string) {
    if (!confirm(`Remove ${id} from the allow list? They will lose access.`)) return;
    setBusy(true);
    setErr(null);
    setMsg(null);
    try {
      const r = await fetch(`/api/admin/users/${encodeURIComponent(id)}`, { method: 'DELETE' });
      const j = (await r.json().catch(() => ({}))) as { ok?: boolean; error?: string };
      if (!r.ok || !j.ok) throw new Error(j.error ?? 'remove failed');
      setMsg(`removed ${id}`);
      await refreshUsers();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function setRole(id: string, role: 'admin' | 'member') {
    setBusy(true);
    setErr(null);
    setMsg(null);
    try {
      const r = await fetch(`/api/admin/users/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ role }),
      });
      const j = (await r.json().catch(() => ({}))) as { user?: AllowedUser; error?: string };
      if (!r.ok || !j.user) throw new Error(j.error ?? 'role change failed');
      setMsg(`${id} → ${role}`);
      await refreshUsers();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  if (me === 'loading') {
    return (
      <div className="min-h-screen flex items-center justify-center text-ink-400 text-sm">
        loading…
      </div>
    );
  }
  if (me === 'err' || !me.admin) {
    return (
      <div className="min-h-screen flex items-center justify-center p-6">
        <div className="card max-w-sm w-full p-6 text-center">
          <h1 className="text-lg font-semibold mb-2">Not authorized</h1>
          <p className="text-sm text-ink-400 mb-4">
            {me === 'err'
              ? 'could not check your admin status'
              : me.discordId
              ? `${me.discordId} is not an admin`
              : 'sign in with discord first'}
          </p>
          <Link href="/" className="btn btn-primary inline-block">
            back to vault
          </Link>
        </div>
      </div>
    );
  }

  const admins = users?.filter((u) => u.role === 'admin') ?? [];
  const members = users?.filter((u) => u.role === 'member') ?? [];

  return (
    <div className="min-h-screen">
      <header className="border-b border-ink-700 bg-ink-900/90 backdrop-blur sticky top-0 z-10">
        <div className="max-w-4xl mx-auto flex items-center gap-3 px-5 h-14">
          <Link href="/" className="font-semibold">Sora Auth</Link>
          <div className="text-xs text-ink-400">· admin · {me.discordId}</div>
          <div className="flex-1" />
          <Link href="/" className="btn btn-ghost">back to vault</Link>
        </div>
      </header>

      <main className="max-w-4xl mx-auto px-5 py-6 space-y-8">
        <section className="card p-5">
          <h2 className="text-sm font-semibold mb-4">add discord user</h2>
          <form onSubmit={addUser} className="grid grid-cols-1 md:grid-cols-[1fr_1fr_auto_auto] gap-3 items-end">
            <div>
              <label className="block text-xs text-ink-400 mb-1">discord id</label>
              <input
                className="input"
                placeholder="17–20 digit snowflake"
                value={addId}
                onChange={(e) => setAddId(e.target.value)}
                autoComplete="off"
                required
                disabled={busy}
                pattern="\d{17,20}"
                title="Discord user ID is a 17–20 digit snowflake"
              />
            </div>
            <div>
              <label className="block text-xs text-ink-400 mb-1">note (optional)</label>
              <input
                className="input"
                placeholder="who are they?"
                value={addNote}
                onChange={(e) => setAddNote(e.target.value)}
                autoComplete="off"
                disabled={busy}
                maxLength={200}
              />
            </div>
            <div>
              <label className="block text-xs text-ink-400 mb-1">role</label>
              <select
                className="input"
                value={addRole}
                onChange={(e) => setAddRole(e.target.value === 'admin' ? 'admin' : 'member')}
                disabled={busy}
              >
                <option value="member">member</option>
                <option value="admin">admin</option>
              </select>
            </div>
            <button className="btn btn-primary" type="submit" disabled={busy}>
              {busy ? '…' : 'add'}
            </button>
          </form>
          {err ? <div className="text-sm text-accent-400 mt-3">{err}</div> : null}
          {msg ? <div className="text-sm text-ink-300 mt-3">{msg}</div> : null}
        </section>

        <section className="card overflow-hidden">
          <div className="flex items-center justify-between px-5 py-3 border-b border-ink-700">
            <h2 className="text-sm font-semibold">
              allowed users {users ? `(${users.length})` : ''}
            </h2>
            <div className="text-xs text-ink-400">
              {admins.length} admin · {members.length} member
            </div>
          </div>
          {users === null ? (
            <div className="px-5 py-8 text-sm text-ink-400 text-center">loading…</div>
          ) : users.length === 0 ? (
            <div className="px-5 py-8 text-sm text-ink-400 text-center">
              no users yet — add one above
            </div>
          ) : (
            <div className="divide-line">
              {users.map((u) => (
                <UserRow
                  key={u.id}
                  u={u}
                  busy={busy}
                  isSelf={u.id === me.discordId}
                  onRemove={() => removeUser(u.id)}
                  onSetRole={(r) => setRole(u.id, r)}
                />
              ))}
            </div>
          )}
        </section>
      </main>
    </div>
  );
}

function UserRow(props: {
  u: AllowedUser;
  busy: boolean;
  isSelf: boolean;
  onRemove: () => void;
  onSetRole: (r: 'admin' | 'member') => void;
}) {
  const { u, busy, isSelf } = props;
  return (
    <div className="px-5 py-3 grid grid-cols-[1fr_auto] gap-3 items-center row-hover">
      <div className="min-w-0">
        <div className="flex items-center gap-2">
          <span className="code-font text-sm">{u.id}</span>
          <span
            className={
              'text-[10px] uppercase px-1.5 py-0.5 rounded ' +
              (u.role === 'admin'
                ? 'bg-accent-400/15 text-accent-400'
                : 'bg-ink-700 text-ink-300')
            }
          >
            {u.role}
          </span>
          {isSelf ? (
            <span className="text-[10px] uppercase px-1.5 py-0.5 rounded bg-ink-700 text-ink-300">
              you
            </span>
          ) : null}
        </div>
        <div className="text-xs text-ink-400 mt-0.5 truncate">
          {u.note ? u.note + ' · ' : ''}
          added by {u.addedBy ?? 'unknown'} · {new Date(u.addedAt).toLocaleString()}
        </div>
      </div>
      <div className="flex items-center gap-2">
        <button
          className="btn btn-ghost text-xs"
          disabled={busy}
          onClick={() => props.onSetRole(u.role === 'admin' ? 'member' : 'admin')}
          title={u.role === 'admin' ? 'demote to member' : 'promote to admin'}
        >
          {u.role === 'admin' ? 'demote' : 'promote'}
        </button>
        <button
          className="btn btn-ghost text-xs text-accent-400"
          disabled={busy || isSelf}
          onClick={props.onRemove}
          title={isSelf ? 'you cannot remove yourself' : 'remove from allow list'}
        >
          remove
        </button>
      </div>
    </div>
  );
}
