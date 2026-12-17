import { NextRequest } from 'next/server';
import { prisma } from '@/lib/db';
import { requireUser, jsonError, HttpError } from '@/lib/session';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest): Promise<Response> {
  try {
    const user = await requireUser();
    const body = (await req.json().catch(() => ({}))) as { ids?: string[] };
    if (!Array.isArray(body.ids)) throw new HttpError(400, 'ids array required');
    const ids = body.ids.filter((x) => typeof x === 'string');
    const owned = await prisma.account.findMany({
      where: { id: { in: ids }, userId: user.id, deletedAt: null },
      select: { id: true },
    });
    const ownedSet = new Set(owned.map((o) => o.id));
    const clean = ids.filter((id) => ownedSet.has(id));
    await prisma.$transaction(
      clean.map((id, i) =>
        prisma.account.update({ where: { id }, data: { position: i } }),
      ),
    );
    return Response.json({ ok: true });
  } catch (e) {
    return jsonError(e);
  }
}
