import { NextRequest } from 'next/server';
import { cookies } from 'next/headers';
import {
  AdminFloorError,
  isAdmin,
  isValidDiscordId,
  removeAllowedUser,
  setUserRole,
} from '@/lib/allowlist';
import { verifyDiscordId } from '@/lib/signed-id';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function checkOrigin(req: NextRequest): Response | null {
  const host = req.headers.get('host');
  const origin = req.headers.get('origin');
  if (!origin || !host) {
    return Response.json({ error: 'bad origin' }, { status: 403 });
  }
  try {
    const o = new URL(origin).host;
    if (o !== host) return Response.json({ error: 'bad origin' }, { status: 403 });
  } catch {
    return Response.json({ error: 'bad origin' }, { status: 403 });
  }
  return null;
}

async function requireAdmin(req: NextRequest): Promise<string | Response> {
  const bad = checkOrigin(req);
  if (bad) return bad;
  const jar = await cookies();
  const id = verifyDiscordId(jar.get('sa_discord_id')?.value);
  if (!id) return Response.json({ error: 'not signed in' }, { status: 401 });
  if (!(await isAdmin(id))) {
    return Response.json({ error: 'admin only' }, { status: 403 });
  }
  return id;
}

export async function DELETE(
  req: NextRequest,
  ctx: { params: Promise<{ id: string }> },
): Promise<Response> {
  const guard = await requireAdmin(req);
  if (guard instanceof Response) return guard;
  const { id } = await ctx.params;
  if (!isValidDiscordId(id)) {
    return Response.json({ error: 'invalid discord id' }, { status: 400 });
  }
  if (id === guard) {
    return Response.json({ error: 'cannot remove yourself' }, { status: 400 });
  }
  try {
    const ok = await removeAllowedUser(id);
    if (!ok) return Response.json({ error: 'user not found' }, { status: 404 });
    return Response.json({ ok: true });
  } catch (e) {
    if (e instanceof AdminFloorError) {
      return Response.json({ error: e.reason }, { status: 400 });
    }
    throw e;
  }
}

export async function PATCH(
  req: NextRequest,
  ctx: { params: Promise<{ id: string }> },
): Promise<Response> {
  const guard = await requireAdmin(req);
  if (guard instanceof Response) return guard;
  const { id } = await ctx.params;
  if (!isValidDiscordId(id)) {
    return Response.json({ error: 'invalid discord id' }, { status: 400 });
  }
  const body = (await req.json().catch(() => ({}))) as { role?: unknown };
  if (body.role !== 'admin' && body.role !== 'member') {
    return Response.json({ error: 'role must be "admin" or "member"' }, { status: 400 });
  }
  try {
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
  } catch (e) {
    if (e instanceof AdminFloorError) {
      return Response.json({ error: e.reason }, { status: 400 });
    }
    throw e;
  }
}
