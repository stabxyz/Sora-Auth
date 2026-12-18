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
      const j = (await r.json().catch(() => ({}))) as {
        users?: AllowedUser[];
        error?: string;
      };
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
      const j = (await r.json().catch(() => ({}))) as {
        user?: AllowedUser;
        created?: boolean;
        error?: string;
      };
      if (!r.ok || !j.user) throw new Error(j.error ?? 'add failed');
      setMsg(j.created ? `added ${j.user.id}` : `updated ${j.user.id}`);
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
      const r = await fetch(`/api/admin/users/${encodeURIComponent(id)}`, {
        method: 'DELETE',
      });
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
      const j = (await r.json().catch(() => ({}))) as {
        user?: AllowedUser;
        error?: string;
      };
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
      <div className="min-h-screen flex items-center justify-center text-ink-3 text-sm fade-in">
        <span className="spinner" />
      </div>
    );
  }
  if (me === 'err' || !me.admin) {
    return (
      <div className="min-h-screen flex items-center justify-center p-6 fade-in">
        <div className="card card-hero max-w-md w-full p-10 text-center">
          <div className="brand justify-center text-base mb-5">
            <span className="brand-dot" />
            Sora Auth
          </div>
          <h1 className="text-2xl font-semibold tracking-tight mb-2">not authorized</h1>
          <p className="text-sm text-ink-3 mb-6">
            {me === 'err'
              ? 'could not check your admin status'
              : me.discordId
              ? `${me.discordId} isn\u2019t an admin on this deployment`
              : 'sign in with discord first'}
          </p>
          <Link href="/" className="btn btn-primary w-full">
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
      <header className="app-header">
        <div className="max-w-4xl mx-auto flex items-center gap-3 px-5 h-16">
          <Link href="/" className="brand">
            <span className="brand-dot" />
            <span>Sora Auth</span>
          </Link>
          <span className="pill pill-admin">admin</span>
          <div className="flex-1" />
          <span className="text-xs text-ink-3 hidden sm:inline font-mono">{me.discordId}</span>
          <Link href="/" className="btn btn-ghost">
            ← vault
          </Link>
        </div>
      </header>

      <main className="max-w-4xl mx-auto px-5 py-8 space-y-6 fade-in">
        <section className="card p-6">
          <div className="flex items-center justify-between mb-5">
            <div>
              <h2 className="text-base font-semibold tracking-tight">add discord user</h2>
              <p className="text-xs text-ink-3 mt-0.5">
                pastes a 17–20 digit snowflake onto the allow list.
              </p>
            </div>
            <span className="pill pill-live hidden sm:inline-flex">
              <span className="w-1.5 h-1.5 rounded-full bg-current" />
              live
            </span>
          </div>
          <form
            onSubmit={addUser}
            className="grid grid-cols-1 md:grid-cols-[1fr_1fr_140px_auto] gap-3 items-end"
          >
            <div>
              <label className="block text-xs text-ink-3 mb-1.5 uppercase tracking-wider">
                discord id
              </label>
              <input
                className="input code-font"
                placeholder="566968627488620582"
                value={addId}
                onChange={(e) => setAddId(e.target.value)}
                autoComplete="off"
                required
                disabled={busy}
                pattern="\d{17,20}"
                title="17–20 digit snowflake"
              />
            </div>
            <div>
              <label className="block text-xs text-ink-3 mb-1.5 uppercase tracking-wider">
                note
              </label>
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
              <label className="block text-xs text-ink-3 mb-1.5 uppercase tracking-wider">
                role
              </label>
              <select
                className="input"
                value={addRole}
                onChange={(e) =>
                  setAddRole(e.target.value === 'admin' ? 'admin' : 'member')
                }
                disabled={busy}
              >
                <option value="member">member</option>
                <option value="admin">admin</option>
              </select>
            </div>
            <button className="btn btn-primary" type="submit" disabled={busy}>
              {busy ? <span className="spinner" /> : 'add user'}
            </button>
          </form>
          {err ? (
            <div
              className="text-sm mt-4 px-3 py-2 rounded-lg"
              style={{
                color: 'var(--accent-soft)',
                background: 'rgba(255, 79, 79, 0.08)',
                border: '1px solid rgba(255, 79, 79, 0.25)',
              }}
            >
              {err}
            </div>
          ) : null}
          {msg ? (
            <div
              className="text-sm mt-4 px-3 py-2 rounded-lg"
              style={{
                color: '#8ff0b4',
                background: 'rgba(74, 222, 128, 0.08)',
                border: '1px solid rgba(74, 222, 128, 0.25)',
              }}
            >
              {msg}
            </div>
          ) : null}
        </section>

        <section className="card overflow-hidden">
          <div className="flex items-center justify-between px-6 py-4 border-b border-white/5">
            <div>
              <h2 className="text-base font-semibold tracking-tight">
                allowed users
                {users ? (
                  <span className="text-ink-3 font-normal ml-2">{users.length}</span>
                ) : null}
              </h2>
              <p className="text-xs text-ink-3 mt-0.5">
                every row can open the shared TOTP vault.
              </p>
            </div>
            <div className="flex items-center gap-2 text-xs text-ink-3">
              <span>{admins.length} admin</span>
              <span className="text-ink-4">·</span>
              <span>{members.length} member</span>
            </div>
          </div>
          {users === null ? (
            <div className="px-5 py-10 text-sm text-ink-3 text-center">
              <span className="spinner" />
            </div>
          ) : users.length === 0 ? (
            <div className="px-5 py-10 text-sm text-ink-3 text-center">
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
  const initial = (u.note || u.id).trim().charAt(0).toUpperCase();
  return (
    <div className="px-6 py-4 flex items-center gap-4 row-hover">
      <div
        className="w-9 h-9 shrink-0 rounded-xl flex items-center justify-center text-xs font-semibold text-white"
        style={{
          background:
            u.role === 'admin'
              ? 'linear-gradient(135deg, rgba(255,79,79,0.4), rgba(198,42,42,0.2))'
              : 'linear-gradient(135deg, rgba(255,255,255,0.08), rgba(255,255,255,0.02))',
          border:
            u.role === 'admin'
              ? '1px solid rgba(255,79,79,0.5)'
              : '1px solid var(--border)',
        }}
      >
        {initial}
      </div>
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2 flex-wrap">
          <span className="code-font text-sm">{u.id}</span>
          <span className={u.role === 'admin' ? 'pill pill-admin' : 'pill'}>{u.role}</span>
          {isSelf ? <span className="pill pill-self">you</span> : null}
        </div>
        <div className="text-xs text-ink-3 mt-1 truncate">
          {u.note ? (
            <>
              <span className="text-ink-2">{u.note}</span>
              <span className="text-ink-4"> · </span>
            </>
          ) : null}
          added by {u.addedBy ?? 'unknown'} · {new Date(u.addedAt).toLocaleDateString()}
        </div>
      </div>
      <div className="flex items-center gap-1">
        <button
          className="btn btn-ghost text-xs"
          disabled={busy}
          onClick={() => props.onSetRole(u.role === 'admin' ? 'member' : 'admin')}
          title={u.role === 'admin' ? 'demote to member' : 'promote to admin'}
        >
          {u.role === 'admin' ? 'demote' : 'promote'}
        </button>
        <button
          className="btn btn-ghost text-xs hover:!text-accent-soft"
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
