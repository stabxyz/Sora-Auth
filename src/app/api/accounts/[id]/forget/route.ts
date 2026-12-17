import { NextRequest } from 'next/server';
import { prisma } from '@/lib/db';
import { requireUser, jsonError, HttpError } from '@/lib/session';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Ctx = { params: Promise<{ id: string }> };

export async function DELETE(_req: NextRequest, { params }: Ctx): Promise<Response> {
  try {
    const user = await requireUser();
    const { id } = await params;
    const row = await prisma.account.findUnique({ where: { id } });
    if (!row || row.userId !== user.id) throw new HttpError(404, 'not found');
    await prisma.account.delete({ where: { id } });
    return Response.json({ ok: true });
  } catch (e) {
    return jsonError(e);
  }
}
