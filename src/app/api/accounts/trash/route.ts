import { prisma } from '@/lib/db';
import { requireUser, jsonError } from '@/lib/session';
import type { AccountDto } from '@/types';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(): Promise<Response> {
  try {
    const user = await requireUser();
    const rows = await prisma.account.findMany({
      where: { userId: user.id, deletedAt: { not: null } },
      orderBy: { deletedAt: 'desc' },
    });
    const dto: AccountDto[] = rows.map((a) => ({
      id: a.id,
      label: a.label,
      issuer: a.issuer,
      cipherB64: a.cipherB64,
      ivB64: a.ivB64,
      pinned: a.pinned,
      position: a.position,
      deletedAt: a.deletedAt ? a.deletedAt.toISOString() : null,
      updatedAt: a.updatedAt.toISOString(),
    }));
    return Response.json({ accounts: dto });
  } catch (e) {
    return jsonError(e);
  }
}
