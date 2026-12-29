import { NextRequest } from 'next/server';
import { prisma } from '@/lib/db';
import { requireRelay } from '@/lib/relay-auth';
import { jsonError, HttpError } from '@/lib/session';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const TTL_SECONDS = 120;

export async function POST(req: NextRequest): Promise<Response> {
  try {
    const user = await requireRelay(req);
    const body = (await req.json().catch(() => ({}))) as {
      accountLabel?: string;
      location?: string;
      suuid?: string;
      cluster?: string;
      puuid?: string;
      latitude?: number;
      longitude?: number;
    };

    const label = (body.accountLabel ?? '').toString().trim().slice(0, 120);
    if (!label) throw new HttpError(400, 'accountLabel required');
    if (!body.suuid || !body.cluster || !body.puuid)
      throw new HttpError(400, 'suuid, cluster, puuid required');

    const suuid = body.suuid.toString().slice(0, 120);

    const existing = await prisma.loginAttempt.findFirst({
      where: { userId: user.id, suuid, status: 'pending' },
    });
    if (existing) {
      return Response.json({ attempt: { id: existing.id, duplicate: true } });
    }

    const expiresAt = new Date(Date.now() + TTL_SECONDS * 1000);
    const attempt = await prisma.loginAttempt.create({
      data: {
        userId: user.id,
        accountLabel: label,
        location: body.location ? body.location.toString().slice(0, 120) : null,
        source: 'relay',
        status: 'pending',
        suuid,
        cluster: body.cluster.toString().slice(0, 60),
        puuid: body.puuid.toString().slice(0, 120),
        latitude: typeof body.latitude === 'number' ? body.latitude : null,
        longitude: typeof body.longitude === 'number' ? body.longitude : null,
        expiresAt,
      },
    });

    return Response.json({
      attempt: {
        id: attempt.id,
        createdAt: attempt.createdAt.toISOString(),
        expiresAt: attempt.expiresAt.toISOString(),
      },
    });
  } catch (e) {
    return jsonError(e);
  }
}
