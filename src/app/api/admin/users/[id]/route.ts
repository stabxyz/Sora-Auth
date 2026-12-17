import { NextRequest } from 'next/server';
import { cookies } from 'next/headers';
import {
  adminCount,
  isAdmin,
  isValidDiscordId,
  removeAllowedUser,
  setUserRole,
} from '@/lib/allowlist';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

async function requireAdmin(): Promise<string | Response> {
  const jar = await cookies();
  const id = jar.get('sa_discord_id')?.value ?? null;
  if (!id) return Response.json({ error: 'not signed in' }, { status: 401 });
  if (!(await isAdmin(id))) {
    return Response.json({ error: 'admin only' }, { status: 403 });
  }
  return id;
}

export async function DELETE(
  _req: NextRequest,
  ctx: { params: Promise<{ id: string }> },
): Promise<Response> {
  const guard = await requireAdmin();
  if (guard instanceof Response) return guard;
  const { id } = await ctx.params;
  if (!isValidDiscordId(id)) {
    return Response.json({ error: 'invalid discord id' }, { status: 400 });
  }
  if (id === guard) {
    return Response.json({ error: 'cannot remove yourself' }, { status: 400 });
  }
  const ok = await removeAllowedUser(id);
  if (!ok) return Response.json({ error: 'user not found' }, { status: 404 });
  return Response.json({ ok: true });
}

export async function PATCH(
  req: NextRequest,
  ctx: { params: Promise<{ id: string }> },
): Promise<Response> {
  const guard = await requireAdmin();
  if (guard instanceof Response) return guard;
  const adminId = guard;
  const { id } = await ctx.params;
  if (!isValidDiscordId(id)) {
    return Response.json({ error: 'invalid discord id' }, { status: 400 });
  }
  const body = (await req.json().catch(() => ({}))) as { role?: unknown };
  if (body.role !== 'admin' && body.role !== 'member') {
    return Response.json({ error: 'role must be "admin" or "member"' }, { status: 400 });
  }
  if (id === adminId && body.role === 'member') {
    const admins = await adminCount();
    if (admins <= 1) {
      return Response.json(
        { error: 'cannot demote yourself — no other admin remains' },
        { status: 400 },
      );
    }
  }
  const row = await setUserRole(id, body.role);
  if (!row) return Response.json({ error: 'user not found' }, { status: 404 });
  return Response.json({
    user: {
      id: row.id,
      role: row.role,
      note: row.note,
      addedBy: row.addedBy,
      addedAt: row.addedAt.toISOString(),
    },
  });
}
