import { prisma } from '@/lib/db';
import { requireUser, jsonError } from '@/lib/session';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(): Promise<Response> {
  try {
    const user = await requireUser();
    const rows = await prisma.account.findMany({
      where: { userId: user.id },
      orderBy: [{ pinned: 'desc' }, { position: 'asc' }],
    });
    const body = {
      v: 1,
      exportedAt: new Date().toISOString(),
      email: user.email,
      encSaltB64: user.encSaltB64,
      accounts: rows.map((a) => ({
        id: a.id,
        label: a.label,
        issuer: a.issuer,
        cipherB64: a.cipherB64,
        ivB64: a.ivB64,
        pinned: a.pinned,
        position: a.position,
        deletedAt: a.deletedAt?.toISOString() ?? null,
      })),
    };
    return new Response(JSON.stringify(body, null, 2), {
      headers: {
        'content-type': 'application/json',
        'content-disposition': `attachment; filename="authenticator-backup-${Date.now()}.json"`,
      },
    });
  } catch (e) {
    return jsonError(e);
  }
}
