import { NextRequest } from 'next/server';
import { prisma } from '@/lib/db';
import { requireUser, jsonError, HttpError } from '@/lib/session';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const TTL_SECONDS = 120;

export async function POST(req: NextRequest): Promise<Response> {
  try {
    const user = await requireUser();
    const body = (await req.json().catch(() => ({}))) as {
      accountLabel?: string;
      location?: string;
      source?: string;
    };
    const label = (body.accountLabel ?? '').toString().trim().slice(0, 120);
    if (!label) throw new HttpError(400, 'accountLabel required');

    const location = body.location
      ? body.location.toString().trim().slice(0, 120)
      : null;
    const source = body.source
      ? body.source.toString().trim().slice(0, 60)
      : null;

    const expiresAt = new Date(Date.now() + TTL_SECONDS * 1000);
    const attempt = await prisma.loginAttempt.create({
      data: {
        userId: user.id,
        accountLabel: label,
        location,
        source,
        status: 'pending',
        expiresAt,
      },
    });

    return Response.json({
      attempt: {
        id: attempt.id,
        accountLabel: attempt.accountLabel,
        location: attempt.location,
        createdAt: attempt.createdAt.toISOString(),
        expiresAt: attempt.expiresAt.toISOString(),
      },
    });
  } catch (e) {
    return jsonError(e);
  }
}
