// POST /api/riot/cancel — abort an in-flight sign-in session.
// Body: { signinToken }. Returns { ok:true } whether or not the row still
// existed (so a double-click or refresh is idempotent).

import { NextRequest } from 'next/server';
import { prisma } from '@/lib/db';
import { requireUser, jsonError, HttpError } from '@/lib/session';
import { checkOrigin } from '@/lib/origin';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest): Promise<Response> {
  try {
    const bad = checkOrigin(req);
    if (bad) return bad;
    const user = await requireUser();
    const body = (await req.json().catch(() => ({}))) as { signinToken?: string };
    const signinToken = (body.signinToken || '').toString();
    if (!signinToken) throw new HttpError(400, 'signinToken required');

    const existing = await prisma.signinSession.findUnique({ where: { id: signinToken } });
    if (existing && existing.userId !== user.id)
      throw new HttpError(404, 'signin session not found');
    if (existing) {
      await prisma.signinSession.delete({ where: { id: signinToken } }).catch(() => {});
    }
    return Response.json({ ok: true });
  } catch (e) {
    return jsonError(e);
  }
}
