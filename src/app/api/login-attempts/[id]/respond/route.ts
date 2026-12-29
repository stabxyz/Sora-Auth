import { NextRequest } from 'next/server';
import { prisma } from '@/lib/db';
import { requireUser, jsonError, HttpError } from '@/lib/session';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  try {
    const user = await requireUser();
    const { id } = await params;
    const body = (await req.json().catch(() => ({}))) as { action?: string };
    const action = body.action;
    if (action !== 'allow' && action !== 'refuse')
      throw new HttpError(400, 'action must be allow or refuse');

    const found = await prisma.loginAttempt.findUnique({ where: { id } });
    if (!found || found.userId !== user.id)
      throw new HttpError(404, 'not found');
    if (found.status !== 'pending')
      throw new HttpError(409, `already ${found.status}`);

    const updated = await prisma.loginAttempt.update({
      where: { id },
      data: {
        status: action === 'allow' ? 'allowed' : 'refused',
        respondedAt: new Date(),
      },
    });

    return Response.json({ status: updated.status });
  } catch (e) {
    return jsonError(e);
  }
}
