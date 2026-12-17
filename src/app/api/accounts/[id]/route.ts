import { NextRequest } from 'next/server';
import { prisma } from '@/lib/db';
import { requireUser, jsonError, HttpError } from '@/lib/session';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Ctx = { params: Promise<{ id: string }> };

async function own(userId: string, id: string): Promise<void> {
  const row = await prisma.account.findUnique({ where: { id }, select: { userId: true } });
  if (!row || row.userId !== userId) throw new HttpError(404, 'not found');
}

export async function PATCH(req: NextRequest, { params }: Ctx): Promise<Response> {
  try {
    const user = await requireUser();
    const { id } = await params;
    await own(user.id, id);
    const body = (await req.json().catch(() => ({}))) as {
      label?: string;
      issuer?: string;
      cipherB64?: string;
      ivB64?: string;
      pinned?: boolean;
    };
    const data: Record<string, unknown> = {};
    if (typeof body.label === 'string') data.label = body.label.slice(0, 120);
    if (typeof body.issuer === 'string') data.issuer = body.issuer.slice(0, 60);
    if (typeof body.cipherB64 === 'string' && typeof body.ivB64 === 'string') {
      data.cipherB64 = body.cipherB64;
      data.ivB64 = body.ivB64;
    }
    if (typeof body.pinned === 'boolean') data.pinned = body.pinned;
    const row = await prisma.account.update({ where: { id }, data });
    return Response.json({ ok: true, updatedAt: row.updatedAt.toISOString() });
  } catch (e) {
    return jsonError(e);
  }
}

export async function DELETE(_req: NextRequest, { params }: Ctx): Promise<Response> {
  try {
    const user = await requireUser();
    const { id } = await params;
    await own(user.id, id);
    await prisma.account.update({
      where: { id },
      data: { deletedAt: new Date(), pinned: false },
    });
    return Response.json({ ok: true });
  } catch (e) {
    return jsonError(e);
  }
}
