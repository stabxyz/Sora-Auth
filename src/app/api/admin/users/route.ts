import { NextRequest } from 'next/server';
import { cookies } from 'next/headers';
import {
  addAllowedUser,
  isAdmin,
  isValidDiscordId,
  listAllowedUsers,
} from '@/lib/allowlist';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const MAX_NOTE_LEN = 200;

async function requireAdmin(): Promise<string | Response> {
  const jar = await cookies();
  const id = jar.get('sa_discord_id')?.value ?? null;
  if (!id) return Response.json({ error: 'not signed in' }, { status: 401 });
  if (!(await isAdmin(id))) {
    return Response.json({ error: 'admin only' }, { status: 403 });
  }
  return id;
}

function serializeRow(r: Awaited<ReturnType<typeof listAllowedUsers>>[number]) {
  return {
    id: r.id,
    role: r.role,
    note: r.note,
    addedBy: r.addedBy,
    addedAt: r.addedAt.toISOString(),
  };
}

export async function GET(): Promise<Response> {
  const guard = await requireAdmin();
  if (guard instanceof Response) return guard;
  const rows = await listAllowedUsers();
  return Response.json({ users: rows.map(serializeRow) });
}

export async function POST(req: NextRequest): Promise<Response> {
  const guard = await requireAdmin();
  if (guard instanceof Response) return guard;
  const adminId = guard;
  const body = (await req.json().catch(() => ({}))) as {
    id?: unknown;
    note?: unknown;
    role?: unknown;
  };
  if (typeof body.id !== 'string') {
    return Response.json({ error: 'id required' }, { status: 400 });
  }
  const id = body.id.trim();
  if (!isValidDiscordId(id)) {
    return Response.json({ error: 'id must be a 17–20 digit discord snowflake' }, { status: 400 });
  }
  const noteRaw = typeof body.note === 'string' ? body.note.trim() : '';
  if (noteRaw.length > MAX_NOTE_LEN) {
    return Response.json({ error: `note must be at most ${MAX_NOTE_LEN} chars` }, { status: 400 });
  }
  const note = noteRaw.length === 0 ? null : noteRaw;
  const role: 'admin' | 'member' = body.role === 'admin' ? 'admin' : 'member';
  const row = await addAllowedUser(id, adminId, note, role);
  return Response.json({ user: serializeRow(row) });
}
