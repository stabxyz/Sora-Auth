import { NextRequest } from 'next/server';
import { prisma } from '@/lib/db';
import { requireRelay } from '@/lib/relay-auth';
import { jsonError, HttpError } from '@/lib/session';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest): Promise<Response> {
  try {
    const user = await requireRelay(req);
    const body = (await req.json().catch(() => ({}))) as { ids?: string[] };
    if (!Array.isArray(body.ids) || body.ids.length === 0)
      throw new HttpError(400, 'ids array required');

    const ids = body.ids.filter((x): x is string => typeof x === 'string').slice(0, 50);
    if (ids.length === 0) throw new HttpError(400, 'no valid ids');

    const r = await prisma.loginAttempt.updateMany({
      where: { userId: user.id, id: { in: ids }, source: 'relay' },
      data: { relayHandled: true },
    });

    return Response.json({ acked: r.count });
  } catch (e) {
    return jsonError(e);
  }
}
