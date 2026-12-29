import { prisma } from '@/lib/db';
import { requireUser, jsonError } from '@/lib/session';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(): Promise<Response> {
  try {
    const user = await requireUser();
    const now = new Date();

    await prisma.loginAttempt.updateMany({
      where: {
        userId: user.id,
        status: 'pending',
        expiresAt: { lt: now },
      },
      data: { status: 'expired', respondedAt: now },
    });

    const attempt = await prisma.loginAttempt.findFirst({
      where: { userId: user.id, status: 'pending' },
      orderBy: { createdAt: 'asc' },
    });

    if (!attempt) return Response.json({ attempt: null });

    return Response.json({
      attempt: {
        id: attempt.id,
        accountLabel: attempt.accountLabel,
        location: attempt.location,
        source: attempt.source,
        createdAt: attempt.createdAt.toISOString(),
        expiresAt: attempt.expiresAt.toISOString(),
      },
    });
  } catch (e) {
    return jsonError(e);
  }
}
