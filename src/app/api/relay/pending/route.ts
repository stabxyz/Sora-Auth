import { NextRequest } from 'next/server';
import { prisma } from '@/lib/db';
import { requireRelay } from '@/lib/relay-auth';
import { jsonError } from '@/lib/session';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest): Promise<Response> {
  try {
    const user = await requireRelay(req);
    const rows = await prisma.loginAttempt.findMany({
      where: {
        userId: user.id,
        source: 'relay',
        status: { in: ['allowed', 'refused'] },
        relayHandled: false,
      },
      orderBy: { respondedAt: 'asc' },
      take: 20,
    });
    return Response.json({
      responses: rows.map((r) => ({
        id: r.id,
        suuid: r.suuid,
        cluster: r.cluster,
        puuid: r.puuid,
        accountLabel: r.accountLabel,
        action: r.status === 'allowed' ? 'approve' : 'deny',
        respondedAt: r.respondedAt?.toISOString() ?? null,
      })),
    });
  } catch (e) {
    return jsonError(e);
  }
}
